// Google OAuth login + cookie sessions.
// While GOOGLE_CLIENT_ID is unset, the app runs in "local mode": every request
// acts as the owner account (user 1) so local single-user usage keeps working.
// The first real Google login adopts user 1, keeping all existing data.
const crypto = require('crypto');
const db = require('./db');
const { loadEnv } = require('./notify');

const SESSION_DAYS = 30;

const baseUrl = env => env.BASE_URL || 'http://localhost:5173';

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare(`INSERT INTO sessions (token, user_id, created_at, expires_at)
              VALUES (?, ?, datetime('now'), datetime('now', '+${SESSION_DAYS} days'))`).run(token, userId);
  const secure = baseUrl(loadEnv()).startsWith('https') ? '; Secure' : '';
  res.setHeader('Set-Cookie', `session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`);
}

function currentSession(req) {
  const token = parseCookies(req).session;
  if (!token) return null;
  return db.prepare(`SELECT * FROM sessions WHERE token = ? AND expires_at > datetime('now')`).get(token) || null;
}

// Without a login, only a browser on this same computer may use the site. The
// Host check stops a web page that points its own domain name at 127.0.0.1.
// ALLOW_NO_LOGIN=1 turns this off (e.g. Docker on a private network).
function isThisComputer(req) {
  const peer = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  return (peer === '::1' || peer.startsWith('127.')) && ['localhost', '127.0.0.1', '[::1]'].includes(host);
}

function currentUser(req) {
  const env = loadEnv();
  if (!env.GOOGLE_CLIENT_ID) {
    if (env.ALLOW_NO_LOGIN !== '1' && !isThisComputer(req)) return null;
    return db.prepare('SELECT * FROM users WHERE id = 1').get() || null; // local mode
  }
  const sess = currentSession(req);
  if (!sess) return null;
  return db.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id) || null;
}

function requireAuth(req, res, next) {
  const env = loadEnv();
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth required' });
  // users with MFA enabled must verify a code once per session
  if (env.GOOGLE_CLIENT_ID && user.mfa_enabled) {
    const sess = currentSession(req);
    if (!sess || !sess.mfa_ok) return res.status(401).json({ error: 'mfa required', mfa: true });
  }
  req.user = user;
  next();
}

function mountAuth(app) {
  app.get('/api/me', (req, res) => {
    const env = loadEnv();
    const user = currentUser(req);
    if (!user) return res.status(401).json({ user: null, oauthConfigured: Boolean(env.GOOGLE_CLIENT_ID) });
    const sess = env.GOOGLE_CLIENT_ID ? currentSession(req) : null;
    res.json({
      user: { id: user.id, name: user.name, email: user.email, avatar: user.avatar },
      localMode: !env.GOOGLE_CLIENT_ID,
      mfaEnabled: Boolean(user.mfa_enabled),
      mfaRequired: Boolean(env.GOOGLE_CLIENT_ID && user.mfa_enabled && (!sess || !sess.mfa_ok))
    });
  });

  app.get('/auth/google', (req, res) => {
    const env = loadEnv();
    if (!env.GOOGLE_CLIENT_ID) return res.status(400).send('Google OAuth not configured — set GOOGLE_CLIENT_ID in server/.env');
    const state = crypto.randomBytes(16).toString('hex');
    res.setHeader('Set-Cookie', `oauth_state=${state}; HttpOnly; Path=/; SameSite=Lax; Max-Age=600`);
    const params = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: `${baseUrl(env)}/auth/google/callback`,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account'
    });
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
  });

  app.get('/auth/google/callback', async (req, res) => {
    try {
      const env = loadEnv();
      if (!req.query.state || req.query.state !== parseCookies(req).oauth_state) throw new Error('state mismatch — try again');
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: req.query.code,
          client_id: env.GOOGLE_CLIENT_ID,
          client_secret: env.GOOGLE_CLIENT_SECRET,
          redirect_uri: `${baseUrl(env)}/auth/google/callback`,
          grant_type: 'authorization_code'
        })
      });
      const tok = await tokenRes.json();
      if (!tok.id_token) throw new Error(tok.error_description || tok.error || 'token exchange failed');
      // The id_token arrives directly from Google over TLS, so decoding without
      // signature re-verification is safe in this flow.
      const claims = JSON.parse(Buffer.from(tok.id_token.split('.')[1], 'base64url').toString());
      const { sub, email, name, picture } = claims;

      let user = db.prepare('SELECT * FROM users WHERE google_id = ?').get(sub);
      if (!user) {
        const pending = db.prepare(`SELECT * FROM users WHERE google_id = 'pending-first-login'`).get();
        if (pending) {
          // first-ever Google login adopts the owner account (keeps existing data)
          db.prepare('UPDATE users SET google_id=?, email=?, name=?, avatar=? WHERE id=?')
            .run(sub, email || null, name || null, picture || null, pending.id);
          user = db.prepare('SELECT * FROM users WHERE id=?').get(pending.id);
        } else {
          const info = db.prepare(`INSERT INTO users (google_id, email, name, avatar, created_at)
                                   VALUES (?,?,?,?,datetime('now'))`).run(sub, email || null, name || null, picture || null);
          db.prepare('INSERT INTO watchlists (name, position, user_id) VALUES (?, 0, ?)')
            .run('My Watchlist', info.lastInsertRowid);
          user = db.prepare('SELECT * FROM users WHERE id=?').get(info.lastInsertRowid);
        }
      } else {
        db.prepare('UPDATE users SET email=?, name=?, avatar=? WHERE id=?')
          .run(email || user.email, name || user.name, picture || user.avatar, user.id);
      }
      createSession(res, user.id);
      res.redirect('/');
    } catch (e) {
      res.status(500).send(`Login failed: ${e.message}`);
    }
  });

  app.post('/auth/logout', (req, res) => {
    const token = parseCookies(req).session;
    if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    res.setHeader('Set-Cookie', 'session=; HttpOnly; Path=/; Max-Age=0');
    res.json({ ok: true });
  });
}

module.exports = { mountAuth, requireAuth, currentUser, currentSession };
