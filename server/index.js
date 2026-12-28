const express = require('express');
const path = require('path');
const fs = require('fs');
const db = require('./db');
const { notifyAlert, sendTelegram, sendEmail, loadEnv } = require('./notify');

const yahoo = require('./yahoo');
const telegram = require('./telegram');
const ipo = require('./ipo');
const { mountAuth, requireAuth, currentSession } = require('./auth');
const { mountMfa } = require('./mfa');

const app = express();
app.use(express.json({ limit: '2mb' }));

// API_PORT (dev, set in the dev:server script) wins over the host-injected PORT
// (Railway/production) so a dev harness that sets PORT can't collide with Vite.
const PORT = process.env.API_PORT || process.env.PORT || 3001;

// /api/me + /auth/* are registered first (no auth needed);
// every /api route below requires a logged-in user (req.user).
mountAuth(app);
mountMfa(app, { requireAuth, currentSession });
app.use('/api', requireAuth);

// ---------- Market data ----------

app.get('/api/search', async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json([]);
  try {
    res.json(await yahoo.search(q));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/quote', async (req, res) => {
  const symbols = (req.query.symbols || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!symbols.length) return res.json([]);
  try {
    res.json(await yahoo.quotes(symbols));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/screener', async (req, res) => {
  try {
    res.json(await yahoo.screener(req.body || {}));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/profile/:symbol', async (req, res) => {
  try {
    res.json(await yahoo.profile(req.params.symbol.toUpperCase()));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Return over the last N calendar days, computed from daily closes
app.get('/api/return', async (req, res) => {
  const symbol = (req.query.symbol || '').trim();
  const days = parseInt(req.query.days, 10);
  if (!symbol || !(days > 0) || days > 5 * 365) return res.status(400).json({ error: 'symbol and days (1-1825) required' });
  try {
    const [quote, hist] = await Promise.all([
      yahoo.quoteOne(symbol),
      yahoo.history(symbol, { years: Math.min(5, Math.ceil((days + 14) / 365)), interval: '1d' })
    ]);
    const cutoff = Date.now() - days * 24 * 3600 * 1000;
    // last close at or before the cutoff; fall back to the oldest candle we have
    let base = null;
    for (const c of hist.candles) {
      if (c.timestamp <= cutoff) base = c;
      else break;
    }
    if (!base) base = hist.candles[0];
    // "1 day" means the last trading day, also on weekends and holidays
    if (days === 1 && hist.candles.length > 1) base = hist.candles[hist.candles.length - 2];
    if (!base || quote.price == null) throw new Error('not enough data');
    res.json({
      symbol,
      days,
      fromDate: new Date(base.timestamp).toISOString().slice(0, 10),
      fromPrice: base.close,
      currentPrice: quote.price,
      returnPct: ((quote.price - base.close) / base.close) * 100
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

const RANGE_MAP = {
  '1D': { range: '1d', interval: '5m' },
  '1W': { range: '5d', interval: '15m' },
  '1M': { range: '1mo', interval: '60m' },
  '3M': { range: '3mo', interval: '1d' },
  '6M': { range: '6mo', interval: '1d' },
  '1Y': { range: '1y', interval: '1d' },
  '2Y': { range: '2y', interval: '1d' },
  '3Y': { years: 3, interval: '1d' },
  '4Y': { years: 4, interval: '1d' },
  '5Y': { range: '5y', interval: '1d' },
  'MTD': { range: '1mo', interval: '60m' },
  'QTD': { range: '3mo', interval: '1d' },
  'YTD': { range: 'ytd', interval: '1d' },
  '10Y': { range: '10y', interval: '1wk' },
  'ALL': { range: 'max', interval: '1mo' }
};

// "everything Yahoo has" per candle size — the chart keeps this in memory so
// zooming out always reveals more history without a round-trip
const FULL_DAYS = { '5m': 59, '15m': 59, '30m': 59, '60m': 729 };

const ALLOWED_INTERVALS = new Set(['5m', '15m', '30m', '60m', '1d', '1wk', '1mo']);

// how far back one "load more" chunk reaches, per candle interval (days)
const CHUNK_DAYS = { '5m': 7, '15m': 15, '30m': 30, '60m': 90, '1d': 365, '1wk': 5 * 365, '1mo': 15 * 365 };

app.get('/api/history', async (req, res) => {
  const symbol = (req.query.symbol || '').trim();

  // pre/after-hours candles only exist for intraday intervals
  const wantPrePost = req.query.prePost === '1';
  const isIntraday = iv => /^(\d+m)$/.test(iv || '');

  // paging mode: fetch candles OLDER than `before` (ms) for infinite zoom-out
  if (req.query.before) {
    const before = parseInt(req.query.before, 10);
    const interval = ALLOWED_INTERVALS.has(req.query.interval) ? req.query.interval : '1d';
    if (!symbol || !(before > 0)) return res.status(400).json({ error: 'bad symbol or before' });
    try {
      const period2 = Math.floor(before / 1000);
      const period1 = period2 - CHUNK_DAYS[interval] * 86400;
      const data = await yahoo.history(symbol, { period1, period2, interval, prePost: wantPrePost && isIntraday(interval) });
      return res.json({ symbol, interval, ...data });
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  }

  // full mode: the complete available history for one candle size
  if (req.query.full === '1') {
    const interval = ALLOWED_INTERVALS.has(req.query.interval) ? req.query.interval : '1d';
    if (!symbol) return res.status(400).json({ error: 'bad symbol' });
    const cfg = { interval, prePost: wantPrePost && isIntraday(interval), ttlMs: 10 * 60 * 1000, cacheKey: 'full' };
    // note: range=max silently downgrades daily candles to monthly — an explicit
    // window from 1970 keeps the requested candle size
    const now = Math.floor(Date.now() / 1000);
    cfg.period1 = FULL_DAYS[interval] ? now - FULL_DAYS[interval] * 86400 : 0;
    cfg.period2 = now;
    try {
      const data = await yahoo.history(symbol, cfg);
      return res.json({ symbol, interval, full: true, ...data });
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  }

  const rangeKey = req.query.range || '6M';
  const base = RANGE_MAP[rangeKey];
  if (!symbol || !base) return res.status(400).json({ error: 'bad symbol or range' });
  const cfg = { ...base };
  const override = req.query.interval;
  if (override && ALLOWED_INTERVALS.has(override)) {
    cfg.interval = override;
    // Yahoo limits minute data to ~60 days and hourly to ~2 years — clamp the window
    if (['5m', '15m', '30m'].includes(override) && !['1D', '1W', '1M', 'MTD'].includes(rangeKey)) {
      cfg.range = '1mo'; delete cfg.years;
    } else if (override === '60m' && ['2Y', '3Y', '4Y', '5Y', '10Y', 'ALL'].includes(rangeKey)) {
      cfg.range = '1y'; delete cfg.years;
    }
  }
  cfg.prePost = wantPrePost && isIntraday(cfg.interval);
  if (cfg.range === 'max') {
    // range=max lets Yahoo pick the candle size itself — pin it with an explicit window
    delete cfg.range;
    cfg.period1 = 0;
    cfg.period2 = Math.floor(Date.now() / 1000);
    cfg.cacheKey = 'max';
  }
  try {
    const data = await yahoo.history(symbol, cfg);
    res.json({ symbol, range: rangeKey, interval: cfg.interval, prePost: cfg.prePost, ...data });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- Sectors (cached company profile → sector / industry) ----------

const SECTOR_TTL_MS = 30 * 86400000;      // a known sector is good for a month
const SECTOR_RETRY_MS = 86400000;         // a failed lookup is retried after a day
const sectorQueue = new Set();
let sectorWorkers = 0;
const upsertSector = db.prepare(`INSERT INTO symbol_sectors (symbol, sector, industry, quote_type, updated_at)
  VALUES (?, ?, ?, ?, datetime('now'))
  ON CONFLICT(symbol) DO UPDATE SET sector = excluded.sector, industry = excluded.industry,
    quote_type = excluded.quote_type, updated_at = excluded.updated_at`);

function pumpSectors() {
  while (sectorWorkers < 3 && sectorQueue.size) {
    const symbol = sectorQueue.values().next().value;
    sectorQueue.delete(symbol);
    sectorWorkers++;
    yahoo.profile(symbol)
      .then(p => upsertSector.run(symbol, p.sector || null, p.industry || null, p.quoteType || null))
      .catch(() => upsertSector.run(symbol, null, null, null))
      .finally(() => { sectorWorkers--; pumpSectors(); });
  }
}

app.get('/api/sectors', (req, res) => {
  const symbols = [...new Set(String(req.query.symbols || '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean))].slice(0, 400);
  if (!symbols.length) return res.json({ sectors: {}, pending: 0 });
  const rows = db.prepare(`SELECT symbol, sector, industry, quote_type, updated_at FROM symbol_sectors
    WHERE symbol IN (${symbols.map(() => '?').join(',')})`).all(...symbols);
  const bySymbol = new Map(rows.map(r => [r.symbol, r]));
  const sectors = {};
  let pending = 0;
  const now = Date.now();
  for (const s of symbols) {
    const r = bySymbol.get(s);
    const age = r ? now - Date.parse(r.updated_at + 'Z') : Infinity;
    const stale = !r || age > (r.sector ? SECTOR_TTL_MS : SECTOR_RETRY_MS);
    if (r) sectors[s] = { sector: r.sector, industry: r.industry, quoteType: r.quote_type };
    if (stale) { sectorQueue.add(s); if (!r) pending++; }
  }
  pumpSectors();
  res.json({ sectors, pending });
});

// ---------- Watchlists ----------

const ownsWatchlist = (req, id) =>
  db.prepare('SELECT 1 AS ok FROM watchlists WHERE id = ? AND user_id = ?').get(id, req.user.id);

app.get('/api/watchlists', (req, res) => {
  const lists = db.prepare('SELECT * FROM watchlists WHERE user_id = ? ORDER BY position, id').all(req.user.id);
  const itemsStmt = db.prepare('SELECT id, symbol, name, position FROM watchlist_items WHERE watchlist_id = ? ORDER BY position, id');
  res.json(lists.map(l => ({ ...l, items: itemsStmt.all(l.id) })));
});

app.post('/api/watchlists', (req, res) => {
  const name = (req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'name required' });
  const pos = db.prepare('SELECT COALESCE(MAX(position),0)+1 AS p FROM watchlists WHERE user_id = ?').get(req.user.id).p;
  const info = db.prepare('INSERT INTO watchlists (name, position, user_id) VALUES (?, ?, ?)').run(name, pos, req.user.id);
  res.json({ id: info.lastInsertRowid, name, position: pos, items: [] });
});

// registered before /:id so "reorder" isn't captured as an id
app.put('/api/watchlists/reorder', (req, res) => {
  const ids = req.body.ids;
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'ids array required' });
  const stmt = db.prepare('UPDATE watchlists SET position = ? WHERE id = ? AND user_id = ?');
  ids.forEach((id, i) => stmt.run(i, id, req.user.id));
  res.json({ ok: true });
});

app.put('/api/watchlists/:id', (req, res) => {
  const name = (req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'name required' });
  db.prepare('UPDATE watchlists SET name = ? WHERE id = ? AND user_id = ?').run(name, req.params.id, req.user.id);
  res.json({ ok: true });
});

app.delete('/api/watchlists/:id', (req, res) => {
  db.prepare('DELETE FROM watchlists WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  res.json({ ok: true });
});

app.post('/api/watchlists/:id/items', (req, res) => {
  if (!ownsWatchlist(req, req.params.id)) return res.status(404).json({ error: 'watchlist not found' });
  const symbol = (req.body.symbol || '').trim().toUpperCase();
  const name = req.body.name || null;
  if (!symbol) return res.status(400).json({ error: 'symbol required' });
  const pos = db.prepare('SELECT COALESCE(MAX(position),0)+1 AS p FROM watchlist_items WHERE watchlist_id = ?').get(req.params.id).p;
  try {
    db.prepare('INSERT INTO watchlist_items (watchlist_id, symbol, name, position) VALUES (?, ?, ?, ?)')
      .run(req.params.id, symbol, name, pos);
  } catch (e) {
    if (!String(e.message).includes('UNIQUE')) throw e;
  }
  res.json({ ok: true });
});

app.delete('/api/watchlists/:id/items/:symbol', (req, res) => {
  if (!ownsWatchlist(req, req.params.id)) return res.status(404).json({ error: 'watchlist not found' });
  db.prepare('DELETE FROM watchlist_items WHERE watchlist_id = ? AND symbol = ?')
    .run(req.params.id, req.params.symbol.toUpperCase());
  res.json({ ok: true });
});

// ---------- Notes ----------

app.get('/api/notes/:symbol', (req, res) => {
  const row = db.prepare('SELECT * FROM notes WHERE user_id = ? AND symbol = ?').get(req.user.id, req.params.symbol.toUpperCase());
  res.json(row || { symbol: req.params.symbol.toUpperCase(), text: '' });
});

app.put('/api/notes/:symbol', (req, res) => {
  const symbol = req.params.symbol.toUpperCase();
  db.prepare(`INSERT INTO notes (user_id, symbol, text, updated_at) VALUES (?, ?, ?, datetime('now'))
              ON CONFLICT(user_id, symbol) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at`)
    .run(req.user.id, symbol, req.body.text || '');
  res.json({ ok: true });
});

// ---------- Drawings (chart overlays, persisted per symbol) ----------

app.get('/api/drawings/:symbol', (req, res) => {
  const row = db.prepare('SELECT json FROM drawings WHERE user_id = ? AND symbol = ?').get(req.user.id, req.params.symbol.toUpperCase());
  res.json(row ? JSON.parse(row.json) : []);
});

app.put('/api/drawings/:symbol', (req, res) => {
  const symbol = req.params.symbol.toUpperCase();
  db.prepare(`INSERT INTO drawings (user_id, symbol, json, updated_at) VALUES (?, ?, ?, datetime('now'))
              ON CONFLICT(user_id, symbol) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`)
    .run(req.user.id, symbol, JSON.stringify(req.body || []));
  res.json({ ok: true });
});

// ---------- Chart views (range / candle size / zoom, per stock) ----------

app.get('/api/views', (req, res) => {
  const out = {};
  for (const r of db.prepare('SELECT symbol, json FROM chart_views WHERE user_id = ?').all(req.user.id)) {
    try { out[r.symbol] = JSON.parse(r.json); } catch { /* skip a damaged row */ }
  }
  res.json(out);
});

app.put('/api/views/:symbol', (req, res) => {
  const json = JSON.stringify(req.body || {});
  if (json.length > 1000) return res.status(400).json({ error: 'view too large' });
  db.prepare(`INSERT INTO chart_views (user_id, symbol, json, updated_at) VALUES (?, ?, ?, datetime('now'))
              ON CONFLICT(user_id, symbol) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`)
    .run(req.user.id, req.params.symbol.toUpperCase(), json);
  res.json({ ok: true });
});

// ---------- Alerts ----------

app.get('/api/alerts', (req, res) => {
  res.json(db.prepare('SELECT * FROM alerts WHERE user_id = ? ORDER BY status, created_at DESC').all(req.user.id));
});

app.post('/api/alerts', (req, res) => {
  const { symbol, name, condition, price, eth, drawingKey } = req.body;
  if (!symbol || !['above', 'below'].includes(condition) || !(price > 0)) {
    return res.status(400).json({ error: 'symbol, condition (above/below) and positive price required' });
  }
  const info = db.prepare(`INSERT INTO alerts (symbol, name, condition, price, created_at, user_id, eth, drawing_key) VALUES (?, ?, ?, ?, datetime('now'), ?, ?, ?)`)
    .run(symbol.toUpperCase(), name || null, condition, price, req.user.id, eth ? 1 : 0, drawingKey || null);
  res.json({ id: info.lastInsertRowid });
});

// move an active alert to a new price (e.g. by dragging its line on the chart)
app.put('/api/alerts/:id', (req, res) => {
  const { price, condition } = req.body;
  if (!(price > 0)) return res.status(400).json({ error: 'positive price required' });
  if (condition && !['above', 'below'].includes(condition)) return res.status(400).json({ error: 'bad condition' });
  db.prepare(`UPDATE alerts SET price = ?, condition = COALESCE(?, condition)
              WHERE id = ? AND user_id = ? AND status = 'active'`)
    .run(price, condition || null, req.params.id, req.user.id);
  res.json({ ok: true });
});

app.delete('/api/alerts/:id', (req, res) => {
  db.prepare('DELETE FROM alerts WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  res.json({ ok: true });
});

app.post('/api/alerts/:id/reactivate', (req, res) => {
  db.prepare(`UPDATE alerts SET status='active', triggered_at=NULL, triggered_price=NULL WHERE id = ? AND user_id = ?`)
    .run(req.params.id, req.user.id);
  res.json({ ok: true });
});

// ---------- Interactive Brokers (owner-only, read-only) ----------

const IB_BRIDGE = `http://127.0.0.1:${process.env.IB_BRIDGE_PORT || 8463}`;

// shared secret with ibbridge.py (created by the bridge on its first run)
const bridgeFetch = (route, opts = {}) => {
  const token = fs.readFileSync(path.join(__dirname, '.bridge-token'), 'utf8').trim();
  return fetch(`${IB_BRIDGE}${route}`, { ...opts, headers: { ...opts.headers, 'X-Bridge-Token': token } });
};

const requireOwner = (req, res, next) => {
  if (req.user.id !== 1) return res.status(403).json({ error: 'broker access is owner-only' });
  next();
};

app.get('/api/broker/:what(health|account|positions)', requireOwner, async (req, res) => {
  try {
    const r = await bridgeFetch(`/${req.params.what}`, { signal: AbortSignal.timeout(20000) });
    const body = await r.json();
    // when the bridge falls back to the bare positions channel (no market data),
    // enrich rows with our own live quotes so P&L still shows
    if (r.ok && req.params.what === 'positions' && Array.isArray(body.positions)) {
      const missing = body.positions.filter(p => p.marketPrice == null && p.secType === 'STK');
      if (missing.length) {
        await Promise.all(missing.map(async p => {
          try {
            // same ticker, different exchange = different company: match the currency too
            const listing = { USD: '', CAD: '.TO', AUD: '.AX' }[p.currency];
            if (listing == null) return; // no sure match → show no price rather than a wrong one
            const q = await yahoo.quoteOne(p.symbol.replace(' ', '-') + listing);
            if (q && q.price != null && q.currency === p.currency) {
              const price = q.price;
              p.marketPrice = price;
              p.marketValue = Math.round(price * p.position * 100) / 100;
              p.unrealizedPNL = Math.round((price - p.avgCost) * p.position * 100) / 100;
            }
          } catch { /* leave row bare */ }
        }));
      }
    }
    res.status(r.status).json(body);
  } catch {
    res.status(503).json({ error: 'broker bridge is not running' });
  }
});

// ---------- Add-on ----------

// A folder named "private" next to this one can add its own routes and screens.
// It is not part of this project (git ignores it) and nothing here needs it.
const addon = path.join(__dirname, '..', 'private', 'server.js');
if (fs.existsSync(addon)) require(addon)({ app, db, bridgeFetch, requireOwner, currentSession });

// ---------- Manual portfolio (any broker, per user) ----------

app.get('/api/manual', async (req, res) => {
  const rows = db.prepare('SELECT * FROM manual_holdings WHERE user_id = ? ORDER BY symbol').all(req.user.id);
  try {
    const quotes = rows.length ? await yahoo.quotes(rows.map(r => r.symbol)) : [];
    const bySym = Object.fromEntries(quotes.map(q => [q.symbol, q]));
    const usd = await yahoo.usdRates(quotes.map(q => q.currency)).catch(() => ({}));
    res.json(rows.map(r => {
      const q = bySym[r.symbol];
      const price = q && q.price != null ? q.price : null;
      return {
        symbol: r.symbol,
        name: r.name || (q && q.name) || null,
        quantity: r.quantity,
        avgCost: r.avg_cost,
        price,
        currency: q ? q.currency : null,
        usdRate: (q && usd[q.currency]) || null,
        marketValue: price != null ? Math.round(price * r.quantity * 100) / 100 : null,
        unrealizedPNL: price != null ? Math.round((price - r.avg_cost) * r.quantity * 100) / 100 : null,
        changePercent: q ? q.changePercent : null
      };
    }));
  } catch {
    res.json(rows.map(r => ({ symbol: r.symbol, name: r.name, quantity: r.quantity, avgCost: r.avg_cost, price: null, marketValue: null, unrealizedPNL: null })));
  }
});

app.post('/api/manual', async (req, res) => {
  const symbol = (req.body.symbol || '').trim().toUpperCase();
  const quantity = Number(req.body.quantity);
  const avgCost = Number(req.body.avgCost);
  if (!symbol || !(quantity > 0) || !(avgCost >= 0)) return res.status(400).json({ error: 'symbol, positive quantity and avg cost required' });
  let name = null;
  try {
    const q = await yahoo.quoteOne(symbol);
    if (!q || q.price == null) throw new Error('bad');
    name = q.name;
  } catch {
    return res.status(400).json({ error: `unknown symbol: ${symbol}` });
  }
  db.prepare(`INSERT INTO manual_holdings (user_id, symbol, name, quantity, avg_cost, updated_at)
              VALUES (?, ?, ?, ?, ?, datetime('now'))
              ON CONFLICT(user_id, symbol) DO UPDATE SET quantity = excluded.quantity, avg_cost = excluded.avg_cost, updated_at = excluded.updated_at`)
    .run(req.user.id, symbol, name, quantity, avgCost);
  res.json({ ok: true });
});

app.delete('/api/manual/:symbol', (req, res) => {
  db.prepare('DELETE FROM manual_holdings WHERE user_id = ? AND symbol = ?').run(req.user.id, req.params.symbol.toUpperCase());
  res.json({ ok: true });
});

// CSV import: flexible columns — symbol/ticker, quantity/qty/shares, cost/avg/price
app.post('/api/manual/import', async (req, res) => {
  const text = String(req.body.csv || '').trim();
  if (!text) return res.status(400).json({ error: 'csv text required' });
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(0, 120);
  const split = l => l.split(/[,;\t]/).map(c => c.trim().replace(/^"|"$/g, ''));
  let idx = { sym: 0, qty: 1, cost: 2 };
  let start = 0;
  const header = split(lines[0]).map(c => c.toLowerCase());
  const find = names => header.findIndex(h => names.some(n => h.includes(n)));
  const hSym = find(['symbol', 'ticker']);
  if (hSym !== -1) {
    idx = {
      sym: hSym,
      qty: find(['quantity', 'qty', 'shares', 'units', 'position']),
      cost: find(['avg', 'cost', 'price', 'basis'])
    };
    start = 1;
  }
  const added = [], skipped = [];
  for (const line of lines.slice(start)) {
    const cols = split(line);
    const symbol = (cols[idx.sym] || '').toUpperCase();
    const quantity = Number(cols[idx.qty]);
    const avgCost = Number(cols[idx.cost]);
    if (!/^[A-Z0-9.\-]{1,12}$/.test(symbol) || !(quantity > 0) || !(avgCost >= 0)) { skipped.push(symbol || line.slice(0, 20)); continue; }
    try {
      const q = await yahoo.quoteOne(symbol);
      if (!q || q.price == null) throw new Error('bad');
      db.prepare(`INSERT INTO manual_holdings (user_id, symbol, name, quantity, avg_cost, updated_at)
                  VALUES (?, ?, ?, ?, ?, datetime('now'))
                  ON CONFLICT(user_id, symbol) DO UPDATE SET quantity = excluded.quantity, avg_cost = excluded.avg_cost, updated_at = excluded.updated_at`)
        .run(req.user.id, symbol, q.name, quantity, avgCost);
      added.push(symbol);
    } catch {
      skipped.push(symbol);
    }
  }
  res.json({ added, skipped });
});

// ---------- Pre-IPO watch ----------

app.get('/api/ipo', (req, res) => {
  res.json(db.prepare('SELECT * FROM ipo_watch WHERE user_id = ? ORDER BY status, created_at DESC').all(req.user.id));
});

app.post('/api/ipo', async (req, res) => {
  const companyName = (req.body.companyName || '').trim();
  const expectedSymbol = (req.body.expectedSymbol || '').trim().toUpperCase() || null;
  if (companyName.length < 2) return res.status(400).json({ error: 'company name required' });
  const info = db.prepare(`INSERT INTO ipo_watch (user_id, company_name, expected_symbol, created_at) VALUES (?, ?, ?, datetime('now'))`)
    .run(req.user.id, companyName, expectedSymbol);
  // immediate check — surfaces "already trading" right away
  ipo.checkIpoWatch().catch(() => {});
  res.json({ id: info.lastInsertRowid });
});

app.delete('/api/ipo/:id', (req, res) => {
  db.prepare('DELETE FROM ipo_watch WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  res.json({ ok: true });
});

app.post('/api/ipo/check', async (req, res) => {
  await ipo.checkIpoWatch().catch(() => {});
  res.json(db.prepare('SELECT * FROM ipo_watch WHERE user_id = ? ORDER BY status, created_at DESC').all(req.user.id));
});

// ---------- Telegram linking (per user) ----------

app.post('/api/telegram/link', async (req, res) => {
  try {
    const username = await telegram.getBotUsername();
    const code = telegram.createLink(req.user.id);
    res.json({ bot: `@${username}`, link: `https://t.me/${username}?start=${code}` });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/telegram/status', async (req, res) => {
  await telegram.checkPending().catch(() => {});
  const row = db.prepare('SELECT telegram_chat_id FROM users WHERE id = ?').get(req.user.id);
  res.json({ connected: Boolean(row && row.telegram_chat_id) });
});

app.delete('/api/telegram/link', (req, res) => {
  db.prepare('UPDATE users SET telegram_chat_id = NULL WHERE id = ?').run(req.user.id);
  res.json({ ok: true });
});

// Notification config status + test — per logged-in user
const userChannels = user => {
  const env = loadEnv();
  const isOwner = user.id === 1;
  return {
    env,
    isOwner,
    // owner falls back to the env-configured chat; others need their own link
    chatId: user.telegram_chat_id || (isOwner ? undefined : null),
    telegram: Boolean(env.TELEGRAM_BOT_TOKEN && (user.telegram_chat_id || (isOwner && env.TELEGRAM_CHAT_ID))),
    email: Boolean(isOwner && env.RESEND_API_KEY && env.ALERT_EMAIL_TO)
  };
};

app.get('/api/notify/status', (req, res) => {
  const ch = userChannels(req.user);
  res.json({ telegram: ch.telegram, email: ch.email });
});

app.post('/api/notify/test', async (req, res) => {
  const ch = userChannels(req.user);
  const results = await Promise.all([
    ch.chatId === null
      ? Promise.resolve({ ok: false, skipped: true, channel: 'telegram', reason: 'not connected' })
      : sendTelegram('✅ Stock Tracker: test notification — Telegram is working!', ch.chatId),
    ch.isOwner
      ? sendEmail('Stock Tracker test', '<p>✅ Test notification — email is working!</p>')
      : Promise.resolve({ ok: false, skipped: true, channel: 'email', reason: 'email alerts need a verified domain' })
  ]);
  res.json(results);
});

// ---------- Alert checker loop ----------

const CHECK_INTERVAL_MS = 45 * 1000;
async function checkAlerts() {
  const active = db.prepare(`
    SELECT a.*, u.telegram_chat_id AS owner_chat_id
    FROM alerts a JOIN users u ON u.id = a.user_id
    WHERE a.status = 'active'`).all();
  if (!active.length) return;
  const symbols = [...new Set(active.map(a => a.symbol))];
  let quotes;
  try {
    quotes = await yahoo.quotes(symbols);
  } catch (e) {
    console.error('[alerts] quote fetch failed:', e.message);
    return;
  }
  const quoteBySymbol = {};
  for (const q of quotes) quoteBySymbol[q.symbol] = q;

  for (const alert of active) {
    const q = quoteBySymbol[alert.symbol];
    if (!q) continue;
    // default: regular-session prices only; eth=1 alerts also watch pre/after-market.
    // During extended sessions the regular price is the (stale) last close, so
    // RTH-only alerts naturally wait for the next regular session.
    let current = q.price;
    if (alert.eth && q.ext && q.ext.price != null) current = q.ext.price;
    else if (!alert.eth && q.marketState && q.marketState !== 'REGULAR') continue;
    if (current == null) continue;
    const hit = alert.condition === 'above' ? current >= alert.price : current <= alert.price;
    if (!hit) continue;
    db.prepare(`UPDATE alerts SET status='triggered', triggered_at=datetime('now'), triggered_price=? WHERE id=?`)
      .run(current, alert.id);
    console.log(`[alerts] TRIGGERED ${alert.symbol} ${alert.condition} ${alert.price} (current ${current})`);
    // user 1 (owner) falls back to the env-configured channels;
    // other users need their own telegram_chat_id (email needs a verified domain)
    const isOwner = alert.user_id === 1;
    notifyAlert({
      symbol: alert.symbol,
      name: alert.name,
      condition: alert.condition,
      targetPrice: alert.price,
      currentPrice: current,
      chatId: alert.owner_chat_id || (isOwner ? undefined : null),
      includeEmail: isOwner
    }).then(results => {
      for (const r of results) {
        if (r.skipped) console.log(`[alerts] ${r.channel} skipped: ${r.reason}`);
        else if (!r.ok) console.error(`[alerts] ${r.channel} failed: ${r.reason}`);
        else console.log(`[alerts] ${r.channel} sent`);
      }
    });
  }
}
setInterval(() => checkAlerts().catch(e => console.error('[alerts]', e)), CHECK_INTERVAL_MS);

// IPO listings don't need second-level polling — every 30 minutes is plenty
const IPO_CHECK_INTERVAL_MS = 30 * 60 * 1000;
setInterval(() => ipo.checkIpoWatch().catch(e => console.error('[ipo]', e)), IPO_CHECK_INTERVAL_MS);
setTimeout(() => ipo.checkIpoWatch().catch(e => console.error('[ipo]', e)), 20 * 1000);

// ---------- Static (production build) ----------

const dist = path.join(__dirname, '..', 'web', 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^(?!\/api).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')));
}

// Only this computer can connect, unless HOST says otherwise (Docker / hosting)
const HOST = process.env.HOST || '127.0.0.1';
app.listen(PORT, HOST, () => console.log(`API server on http://localhost:${PORT}`));

