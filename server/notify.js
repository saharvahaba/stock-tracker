// Notification channels: Telegram bot + email (Resend).
// Configure via server/.env — see README.md for setup steps.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// Secrets live in the macOS Keychain (service "stock-tracker.<KEY>"), not in .env.
// Cached after first read; delete/rotate with:  security delete-generic-password -s stock-tracker.<KEY>
const SECRET_KEYS = ['TELEGRAM_BOT_TOKEN', 'RESEND_API_KEY', 'GOOGLE_CLIENT_SECRET'];
const keychainCache = {};

function fromKeychain(key) {
  if (process.platform !== 'darwin') return null;
  if (key in keychainCache) return keychainCache[key];
  try {
    const value = execFileSync('security',
      ['find-generic-password', '-a', 'stock-tracker', '-s', `stock-tracker.${key}`, '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    keychainCache[key] = value || null;
  } catch {
    keychainCache[key] = null;
  }
  return keychainCache[key];
}

function loadEnv() {
  const envPath = path.join(__dirname, '.env');
  const env = {};
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  const merged = { ...env, ...process.env };
  for (const key of SECRET_KEYS) {
    if (!merged[key]) merged[key] = fromKeychain(key);
  }
  return merged;
}

async function sendTelegram(text, chatIdOverride) {
  const env = loadEnv();
  const token = env.TELEGRAM_BOT_TOKEN;
  const chatId = chatIdOverride || env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return { ok: false, skipped: true, channel: 'telegram', reason: 'TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set' };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' })
    });
    const body = await res.json();
    return { ok: body.ok === true, channel: 'telegram', reason: body.ok ? undefined : JSON.stringify(body) };
  } catch (e) {
    return { ok: false, channel: 'telegram', reason: e.message };
  }
}

async function sendEmail(subject, html) {
  const env = loadEnv();
  const apiKey = env.RESEND_API_KEY;
  const to = env.ALERT_EMAIL_TO;
  const from = env.ALERT_EMAIL_FROM || 'onboarding@resend.dev';
  if (!apiKey || !to) return { ok: false, skipped: true, channel: 'email', reason: 'RESEND_API_KEY / ALERT_EMAIL_TO not set' };
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ from, to: [to], subject, html })
    });
    const body = await res.json();
    return { ok: res.ok, channel: 'email', reason: res.ok ? undefined : JSON.stringify(body) };
  } catch (e) {
    return { ok: false, channel: 'email', reason: e.message };
  }
}

// chatId: per-user Telegram chat (falls back to the env TELEGRAM_CHAT_ID when null).
// includeEmail: only the owner's account gets email — Resend's free sender can
// deliver solely to the account owner until a domain is verified.
async function notifyAlert({ symbol, name, condition, targetPrice, currentPrice, chatId, includeEmail = true }) {
  const dir = condition === 'above' ? '📈 crossed above' : '📉 dropped below';
  const text = `🔔 <b>Price alert: ${symbol}</b>${name ? ` (${name})` : ''}\n${dir} <b>${targetPrice}</b>\nCurrent price: <b>${currentPrice}</b>`;
  const html = `<h2>🔔 Price alert: ${symbol}${name ? ` (${name})` : ''}</h2><p>${dir} <b>${targetPrice}</b></p><p>Current price: <b>${currentPrice}</b></p>`;
  // chatId === null means "this user has not connected Telegram" — never fall
  // back to the env default there (that would ping the owner's phone instead).
  const jobs = [
    chatId === null
      ? Promise.resolve({ ok: false, skipped: true, channel: 'telegram', reason: 'user has no Telegram connected' })
      : sendTelegram(text, chatId)
  ];
  if (includeEmail) jobs.push(sendEmail(`Price alert: ${symbol} ${dir} ${targetPrice}`, html));
  return Promise.all(jobs);
}

module.exports = { notifyAlert, sendTelegram, sendEmail, loadEnv };
