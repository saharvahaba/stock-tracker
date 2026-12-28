// Runs the real server against a temporary database and a fake Yahoo.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, request } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DAY = 86400;
const thu = Date.parse('2026-12-24T14:30:00Z') / 1000;
const PRICES = { AAPL: [345, 'USD'], 'TEVA.TA': [13300, 'ILA'], 'ILSUSD=X': [0.3, 'USD'] };
const reply = u => {
  const url = new URL(u);
  if (url.pathname.endsWith('/quote')) {
    return { quoteResponse: { result: url.searchParams.get('symbols').split(',').filter(s => PRICES[s])
      .map(s => ({ symbol: s, regularMarketPrice: PRICES[s][0], currency: PRICES[s][1], marketState: 'CLOSED', regularMarketTime: thu })) } };
  }
  const sym = decodeURIComponent(url.pathname.split('/').pop());
  if (!PRICES[sym]) return null;
  const timestamp = [thu - 2 * DAY, thu - DAY, thu, thu + 12600]; // the last one is Yahoo's extra copy of "today"
  const close = [300, 320, 345, 345];
  return { chart: { result: [{ timestamp, meta: { symbol: sym, currency: PRICES[sym][1], gmtoffset: -18000, regularMarketPrice: PRICES[sym][0] },
    indicators: { quote: [{ open: close, high: close, low: close, close, volume: [1, 1, 1, 1] }] } }] } };
};

let yahoo, app, base, dir;
const free = () => new Promise(r => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'stock-test-'));
  yahoo = createServer((req, res) => {
    const body = reply(new URL(req.url, 'http://x').searchParams.get('url'));
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json' }).end(JSON.stringify(body || {}));
  });
  await new Promise(r => yahoo.listen(0, '127.0.0.1', r));
  const port = await free();
  base = `http://127.0.0.1:${port}`;
  app = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, API_PORT: String(port), DB_PATH: path.join(dir, 't.sqlite'), YF_PROXY: `http://127.0.0.1:${yahoo.address().port}/yf`,
      GOOGLE_CLIENT_ID: '', TELEGRAM_BOT_TOKEN: 'test', RESEND_API_KEY: 'test', GOOGLE_CLIENT_SECRET: 'test' },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  await new Promise((ok, no) => { app.stdout.on('data', d => String(d).includes('API server') && ok()); app.on('exit', () => no(new Error('server stopped'))); });
});
after(async () => {
  app.removeAllListeners('exit');
  const gone = new Promise(r => app.once('exit', r));
  app.kill();
  yahoo.close(); yahoo.closeAllConnections();
  await gone;
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); // Windows frees the file a moment later
});

const get = async p => (await fetch(base + p)).json();
const send = async (method, p, body) => { const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };

test('1-day return compares with the previous trading day', async () => {
  const r = await get('/api/return?symbol=AAPL&days=1');
  assert.equal(r.fromPrice, 320);
  assert.ok(Math.abs(r.returnPct - 7.8125) < 1e-6);
});

test('today appears once in the history', async () => {
  const h = await get('/api/history?symbol=AAPL&range=3M&interval=1d');
  assert.equal(h.candles.length, 3);
  assert.equal(h.gmtoffset, -18000);
});

test('agorot are converted before they are added to dollars', async () => {
  await send('POST', '/api/manual', { symbol: 'TEVA.TA', quantity: 100, avgCost: 10000 });
  const [row] = await get('/api/manual');
  assert.equal(row.currency, 'ILA');
  assert.ok(Math.abs(row.marketValue * row.usdRate - 3990) < 1e-6); // 100 × 133.00 ILS × 0.30
});

test('lines, notes and views are kept per stock', async () => {
  const lines = [{ name: 'horizontalStraightLine', points: [{ timestamp: 1, value: 180 }], styles: null, key: 'k' }];
  const view = { range: '1Y', interval: 'auto', iv: '1wk', window: { days: 90 } };
  await send('PUT', '/api/drawings/AAPL', lines);
  await send('PUT', '/api/notes/AAPL', { text: 'hello' });
  await send('PUT', '/api/views/AAPL', view);
  assert.deepEqual(await get('/api/drawings/AAPL'), lines);
  assert.deepEqual(await get('/api/drawings/NVDA'), []);
  assert.equal((await get('/api/notes/AAPL')).text, 'hello');
  assert.deepEqual(await get('/api/views'), { AAPL: view });
});

test('without a login only this computer gets in', async () => {
  const status = await new Promise((ok, no) => request(`${base}/api/watchlists`, { headers: { Host: 'evil.example' } }, r => { r.resume(); ok(r.statusCode); }).on('error', no).end());
  assert.equal(status, 401);
  assert.equal((await fetch(`${base}/api/watchlists`)).status, 200);
});

test('nobody can send an order without a login', async () => {
  const r = await send('POST', '/api/broker/order', { symbol: 'AAPL', action: 'BUY', quantity: 1, orderType: 'MKT' });
  assert.ok([403, 404].includes(r.status)); // 404: this project has no such route at all
});
