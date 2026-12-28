// Pre-IPO watch: detect when a private company starts trading.
// Two detection paths per entry:
//  1. expected_symbol — quote it; a real price means it's live (reliable).
//  2. company_name — Yahoo search for a newly-listed EQUITY whose name matches.
const db = require('./db');
const yahoo = require('./yahoo');
const { sendTelegram, sendEmail } = require('./notify');

// normalize company names for matching: lowercase, strip punctuation and
// corporate suffixes so "SpaceX Corp." matches "Space Exploration Technologies"-style listings loosely
const norm = s => (s || '')
  .toLowerCase()
  .replace(/[^a-z0-9 ]/g, ' ')
  .replace(/\b(inc|incorporated|ltd|limited|corp|corporation|company|co|plc|holdings|holding|group|technologies|technology|labs)\b/g, '')
  .replace(/\s+/g, ' ')
  .trim();

// Funds, ETNs and leveraged products often carry a company's brand in their
// name (e.g. "Ninepoint SpaceX HighShares ETF") — and exchanges sometimes
// mislabel them as EQUITY. Reject anything that *reads* like a fund.
const FUND_NAME = /\b(etf|etn|fund|trust|index|leveraged|inverse|short|long|daily|2x|3x|highshares|income|floating|rate|yield|dividend|enhanced|enhncd|shares|portfolio|tokenized|derivatives)\b/i;

async function detect(entry) {
  if (entry.expected_symbol) {
    try {
      const q = await yahoo.quoteOne(entry.expected_symbol.toUpperCase());
      if (q && q.price != null) return { symbol: q.symbol, name: q.name };
    } catch { /* not listed yet */ }
  }
  const nWatch = norm(entry.company_name);
  const brand = entry.company_name.toLowerCase().trim();
  if (nWatch.length < 3) return null;

  let candidate = null;
  try {
    const results = (await yahoo.search(entry.company_name) || [])
      .filter(r => r.type === 'EQUITY' && r.name && !FUND_NAME.test(r.name));

    // 1) direct name match (brand appears in the listed name, or vice versa).
    //    Very short brands ("xAI") match inside too many unrelated names —
    //    they require the normalized names to be exactly equal.
    candidate = nWatch.length <= 3
      ? results.find(r => norm(r.name) === nWatch)
      : results.find(r => norm(r.name).includes(nWatch) || nWatch.includes(norm(r.name)));

    // 2) brands often list under a different legal name ("SpaceX" → "Space
    //    Exploration Technologies"). Yahoo's search relevance finds those, so
    //    verify the top candidates via their company profile: the description
    //    or profile name must actually mention the brand.
    if (!candidate && brand.length >= 4) {
      for (const r of results.slice(0, 3)) {
        try {
          const p = await yahoo.profile(r.symbol);
          const haystack = `${p.description || ''} ${r.name}`.toLowerCase();
          if (haystack.includes(brand)) { candidate = r; break; }
        } catch { /* no profile yet — skip */ }
      }
    }

    // 3) compound brands ("SpaceX") vs legal names ("Space Exploration
    //    Technologies"): accept Yahoo's TOP non-fund equity hit when the
    //    collapsed names share a root of 5+ letters. Strict on purpose —
    //    "openai" vs "opentext" share only 4 and are rejected.
    if (!candidate && results.length && brand.length >= 6) {
      const collapse = s => norm(s).replace(/ /g, '');
      const a = collapse(entry.company_name);
      const b = collapse(results[0].name);
      let i = 0;
      while (i < a.length && i < b.length && a[i] === b[i]) i++;
      // the root must also cover most of the brand — otherwise "General
      // Atomics" would root-match "General Dynamics" on "general" alone
      if (i >= 5 && i >= a.length * 0.6) candidate = results[0];
    }
  } catch { /* search hiccup — try next round */ }

  if (candidate) {
    try {
      const q = await yahoo.quoteOne(candidate.symbol);
      if (q && q.price != null) return { symbol: q.symbol, name: q.name };
    } catch { /* quote unavailable */ }
  }
  return null;
}

// The stock's actual first public trading day = its earliest daily candle
async function firstTradingDay(symbol) {
  try {
    const h = await yahoo.history(symbol, { range: 'max', interval: '1d' });
    if (h.candles && h.candles.length) return new Date(h.candles[0].timestamp).toISOString().slice(0, 10);
  } catch { /* fine — fall back to detection time */ }
  return null;
}

async function notifyIpo(entry, hit, price, firstDay) {
  const isOwner = entry.user_id === 1;
  const chatId = entry.owner_chat_id || (isOwner ? undefined : null);
  const since = firstDay ? `\nFirst trading day: <b>${firstDay}</b>` : '';
  const line = `🚀 IPO ALERT: ${entry.company_name} is now TRADING as ${hit.symbol}${price != null ? ` (${price})` : ''}`;
  const jobs = [];
  if (chatId !== null) {
    jobs.push(sendTelegram(`🚀 <b>IPO ALERT</b>\n<b>${entry.company_name}</b> is now trading as <b>${hit.symbol}</b>${hit.name ? ` (${hit.name})` : ''}${price != null ? `\nCurrent price: <b>${price}</b>` : ''}${since}`, chatId));
  }
  if (isOwner) {
    jobs.push(sendEmail(`🚀 IPO: ${entry.company_name} is now trading as ${hit.symbol}`,
      `<h2>🚀 IPO Alert</h2><p><b>${entry.company_name}</b> is now trading as <b>${hit.symbol}</b>${hit.name ? ` (${hit.name})` : ''}.</p>${price != null ? `<p>Current price: <b>${price}</b></p>` : ''}${firstDay ? `<p>First trading day: <b>${firstDay}</b></p>` : ''}`));
  }
  const results = await Promise.all(jobs);
  for (const r of results) {
    if (r && !r.ok && !r.skipped) console.error(`[ipo] ${r.channel} failed: ${r.reason}`);
  }
  console.log(`[ipo] ${line}`);
}

async function checkIpoWatch() {
  const pending = db.prepare(`
    SELECT w.*, u.telegram_chat_id AS owner_chat_id
    FROM ipo_watch w JOIN users u ON u.id = w.user_id
    WHERE w.status = 'pending'`).all();
  for (const entry of pending) {
    const hit = await detect(entry);
    if (!hit) continue;
    const firstDay = await firstTradingDay(hit.symbol);
    db.prepare(`UPDATE ipo_watch SET status='listed', listed_symbol=?, listed_name=?, listed_at=COALESCE(?, datetime('now')) WHERE id=?`)
      .run(hit.symbol, hit.name || null, firstDay, entry.id);
    let price = null;
    try { price = (await yahoo.quoteOne(hit.symbol)).price; } catch { /* optional */ }
    notifyIpo(entry, hit, price, firstDay).catch(e => console.error('[ipo] notify failed:', e.message));
  }
}

module.exports = { checkIpoWatch };
