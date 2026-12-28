// Per-user Telegram linking via deep links: the app generates a one-time code,
// the user opens https://t.me/<bot>?start=<code> and presses Start, and the bot
// receives "/start <code>" — which we match back to the user and store chat_id.
const crypto = require('crypto');
const db = require('./db');
const { loadEnv } = require('./notify');

let botUsernameCache = null;
const pendingLinks = new Map(); // code -> { userId, expires }
let updatesOffset = 0;

async function getBotUsername() {
  if (botUsernameCache) return botUsernameCache;
  const env = loadEnv();
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error('Telegram bot is not configured on the server');
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getMe`);
  const d = await r.json();
  if (!d.ok) throw new Error('Telegram getMe failed');
  botUsernameCache = d.result.username;
  return botUsernameCache;
}

function createLink(userId) {
  for (const [code, v] of pendingLinks) {
    if (v.userId === userId || v.expires < Date.now()) pendingLinks.delete(code);
  }
  const code = crypto.randomBytes(6).toString('hex');
  pendingLinks.set(code, { userId, expires: Date.now() + 10 * 60 * 1000 });
  return code;
}

// Scan bot updates for pending "/start <code>" messages and complete the link.
async function checkPending() {
  if (!pendingLinks.size) return;
  const env = loadEnv();
  if (!env.TELEGRAM_BOT_TOKEN) return;
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getUpdates?offset=${updatesOffset}&timeout=0`);
  const d = await r.json();
  if (!d.ok) return;
  for (const u of d.result) {
    updatesOffset = Math.max(updatesOffset, u.update_id + 1);
    const msg = u.message;
    if (!msg || !msg.text || !msg.chat) continue;
    const m = msg.text.match(/^\/start\s+([a-f0-9]{12})/i);
    if (!m) continue;
    const pending = pendingLinks.get(m[1].toLowerCase());
    if (!pending || pending.expires < Date.now()) continue;
    db.prepare('UPDATE users SET telegram_chat_id = ? WHERE id = ?').run(String(msg.chat.id), pending.userId);
    pendingLinks.delete(m[1].toLowerCase());
    fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: msg.chat.id, text: '✅ Connected! Price alerts from Stock Tracker will arrive here.' })
    }).catch(() => {});
  }
}

module.exports = { getBotUsername, createLink, checkPending };
