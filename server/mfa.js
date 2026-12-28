// MFA: TOTP (RFC 6238, authenticator apps) + email codes (owner fallback).
// Limits: email code max 1 per 5 min; 3 failed verifications lock for 5 min.
const crypto = require('crypto');
const db = require('./db');
const { sendEmail, loadEnv } = require('./notify');

const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += B32_ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  let bits = 0, value = 0;
  const out = [];
  for (const ch of str.replace(/=+$/, '').toUpperCase()) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function totpCode(secretB32, timeStep) {
  const key = base32Decode(secretB32);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(timeStep));
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const bin = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

function verifyTotp(secretB32, code) {
  const now = Math.floor(Date.now() / 1000 / 30);
  return [-1, 0, 1].some(w => totpCode(secretB32, now + w) === code); // ±30s clock drift
}

const getUser = id => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
const nowIso = () => new Date().toISOString();

function isLocked(user) {
  return user.mfa_locked_until && new Date(user.mfa_locked_until) > new Date();
}

function registerFailure(userId) {
  const user = getUser(userId);
  const failed = (user.mfa_failed || 0) + 1;
  if (failed >= 3) {
    const until = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    db.prepare('UPDATE users SET mfa_failed = 0, mfa_locked_until = ? WHERE id = ?').run(until, userId);
    return { locked: true, until };
  }
  db.prepare('UPDATE users SET mfa_failed = ? WHERE id = ?').run(failed, userId);
  return { locked: false, remaining: 3 - failed };
}

function verifyAnyCode(user, code) {
  code = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) return false;
  if (user.mfa_secret && verifyTotp(user.mfa_secret, code)) return true;
  if (user.mfa_email_code && user.mfa_email_expires && new Date(user.mfa_email_expires) > new Date()) {
    const ok = crypto.timingSafeEqual(
      Buffer.from(crypto.createHash('sha256').update(code).digest('hex')),
      Buffer.from(user.mfa_email_code)
    );
    if (ok) {
      db.prepare('UPDATE users SET mfa_email_code = NULL, mfa_email_expires = NULL WHERE id = ?').run(user.id);
      return true;
    }
  }
  return false;
}

function mountMfa(app, { requireAuth, currentSession }) {
  // begin setup: create a pending secret, return the otpauth URI for the QR
  app.post('/api/mfa/setup', requireAuth, (req, res) => {
    const user = getUser(req.user.id);
    if (user.mfa_enabled) return res.status(400).json({ error: 'MFA is already enabled' });
    const secret = base32Encode(crypto.randomBytes(20));
    db.prepare('UPDATE users SET mfa_secret = ? WHERE id = ?').run(secret, user.id);
    const label = encodeURIComponent(`Stock Tracker (${user.email || user.name || 'user'})`);
    res.json({ secret, otpauth: `otpauth://totp/${label}?secret=${secret}&issuer=Stock%20Tracker` });
  });

  // confirm setup with a first valid code
  app.post('/api/mfa/verify-setup', requireAuth, (req, res) => {
    const user = getUser(req.user.id);
    if (!user.mfa_secret) return res.status(400).json({ error: 'run setup first' });
    if (!verifyTotp(user.mfa_secret, String(req.body.code || '').trim())) {
      return res.status(400).json({ error: 'code does not match — check the app and try again' });
    }
    db.prepare('UPDATE users SET mfa_enabled = 1, mfa_failed = 0 WHERE id = ?').run(user.id);
    const sess = currentSession(req);
    if (sess) db.prepare('UPDATE sessions SET mfa_ok = 1 WHERE token = ?').run(sess.token);
    res.json({ ok: true });
  });

  // login-time verification (TOTP or emailed code)
  app.post('/api/mfa/verify', (req, res) => {
    const sess = currentSession(req);
    if (!sess) return res.status(401).json({ error: 'not logged in' });
    const user = getUser(sess.user_id);
    if (!user || !user.mfa_enabled) return res.status(400).json({ error: 'MFA not enabled' });
    if (isLocked(user)) return res.status(429).json({ error: 'too many attempts — try again in a few minutes' });
    if (!verifyAnyCode(user, req.body.code)) {
      const f = registerFailure(user.id);
      return res.status(400).json({
        error: f.locked ? 'too many attempts — locked for 5 minutes' : `wrong code — ${f.remaining} attempts left`
      });
    }
    db.prepare('UPDATE users SET mfa_failed = 0, mfa_locked_until = NULL WHERE id = ?').run(user.id);
    db.prepare('UPDATE sessions SET mfa_ok = 1 WHERE token = ?').run(sess.token);
    res.json({ ok: true });
  });

  // email fallback: 6-digit code, max one send per 5 minutes, valid 10 minutes
  app.post('/api/mfa/email-code', async (req, res) => {
    const sess = currentSession(req);
    if (!sess) return res.status(401).json({ error: 'not logged in' });
    const user = getUser(sess.user_id);
    if (!user || !user.mfa_enabled) return res.status(400).json({ error: 'MFA not enabled' });
    const env = loadEnv();
    if (user.id !== 1 || !env.RESEND_API_KEY) {
      return res.status(400).json({ error: 'email codes are not available for this account — use the authenticator app' });
    }
    if (user.mfa_email_last && Date.now() - new Date(user.mfa_email_last).getTime() < 5 * 60 * 1000) {
      return res.status(429).json({ error: 'a code was already sent — wait 5 minutes between emails' });
    }
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    db.prepare(`UPDATE users SET mfa_email_code = ?, mfa_email_expires = ?, mfa_email_last = ? WHERE id = ?`)
      .run(crypto.createHash('sha256').update(code).digest('hex'),
           new Date(Date.now() + 10 * 60 * 1000).toISOString(), nowIso(), user.id);
    const r = await sendEmail('Stock Tracker login code', `<h2>Login code</h2><p style="font-size:26px;letter-spacing:4px"><b>${code}</b></p><p>Valid for 10 minutes.</p>`);
    if (!r.ok) return res.status(500).json({ error: 'email send failed' });
    res.json({ ok: true });
  });

  app.post('/api/mfa/disable', requireAuth, (req, res) => {
    const user = getUser(req.user.id);
    if (!user.mfa_enabled) return res.status(400).json({ error: 'MFA not enabled' });
    if (isLocked(user)) return res.status(429).json({ error: 'too many attempts — try again later' });
    if (!verifyAnyCode(user, req.body.code)) {
      const f = registerFailure(user.id);
      return res.status(400).json({ error: f.locked ? 'too many attempts — locked for 5 minutes' : 'wrong code' });
    }
    db.prepare('UPDATE users SET mfa_enabled = 0, mfa_secret = NULL, mfa_failed = 0 WHERE id = ?').run(user.id);
    res.json({ ok: true });
  });
}

module.exports = { mountMfa, verifyTotp };
