// Direct Yahoo Finance client: no API key needed, covers US + Tel Aviv (.TA).
// Handles cookie bootstrap, host rotation, retries with backoff, and short-lived caching.

const { tidyCandles } = require('./candles');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];

const PROXY = process.env.YF_PROXY || 'http://127.0.0.1:3002/yf';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Yahoo rejects non-browser TLS fingerprints with HTTP 429, so we route requests
// through the local curl_cffi sidecar (yproxy.py) and only fall back to direct fetch.
// A refused localhost connection fails instantly, so trying the proxy first is free.
async function fetchYahoo(fullUrl) {
  try {
    const r = await fetch(`${PROXY}?url=${encodeURIComponent(fullUrl)}`);
    // 501 = curl_cffi missing, 502 = sidecar couldn't reach Yahoo — fall back to direct fetch
    if (r.status !== 501 && r.status !== 502) return r;
  } catch { /* sidecar not running */ }
  return fetch(fullUrl, { headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*' } });
}

async function yfJson(path, params) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    const host = HOSTS[attempt % HOSTS.length];
    try {
      const r = await fetchYahoo(`${host}${path}?${params}`);
      if (r.status === 429) {
        lastErr = new Error('Yahoo rate limit (HTTP 429). Make sure the data proxy is running (pip3 install --user curl_cffi).');
        await sleep(600 * (attempt + 1));
        continue;
      }
      if (!r.ok) throw new Error(`Yahoo HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      lastErr = e;
      await sleep(300 * (attempt + 1));
    }
  }
  throw lastErr;
}

// ---------- search ----------

async function search(q) {
  const params = new URLSearchParams({ q, quotesCount: '12', newsCount: '0', listsCount: '0' });
  const body = await yfJson('/v1/finance/search', params);
  return (body.quotes || [])
    .filter(x => x.symbol && ['EQUITY', 'ETF', 'INDEX', 'MUTUALFUND', 'CRYPTOCURRENCY'].includes(x.quoteType))
    .map(x => ({
      symbol: x.symbol,
      name: x.shortname || x.longname || x.symbol,
      exchange: x.exchDisp || x.exchange,
      type: x.quoteType
    }));
}

// ---------- quotes (via chart meta — works without auth crumb) ----------

const quoteCache = new Map(); // symbol -> { data, ts }
const QUOTE_TTL_MS = 4 * 1000;

function inferMarketState(meta) {
  try {
    const now = Math.floor(Date.now() / 1000);
    const reg = meta.currentTradingPeriod.regular;
    return now >= reg.start && now < reg.end ? 'REGULAR' : 'CLOSED';
  } catch {
    return null;
  }
}

async function quoteOne(symbol) {
  const cached = quoteCache.get(symbol);
  if (cached && Date.now() - cached.ts < QUOTE_TTL_MS) return cached.data;

  const params = new URLSearchParams({ range: '1d', interval: '5m', includePrePost: 'false' });
  const body = await yfJson(`/v8/finance/chart/${encodeURIComponent(symbol)}`, params);
  const result = body.chart && body.chart.result && body.chart.result[0];
  if (!result) throw new Error((body.chart && body.chart.error && body.chart.error.description) || `no data for ${symbol}`);
  const m = result.meta || {};
  const prevClose = m.previousClose != null ? m.previousClose : m.chartPreviousClose;
  const price = m.regularMarketPrice;
  const data = {
    symbol: m.symbol || symbol,
    name: m.longName || m.shortName || symbol,
    price,
    change: price != null && prevClose != null ? price - prevClose : null,
    changePercent: price != null && prevClose ? ((price - prevClose) / prevClose) * 100 : null,
    currency: m.currency,
    marketState: inferMarketState(m),
    exchange: m.fullExchangeName || m.exchangeName,
    time: m.regularMarketTime,
    prevClose,
    dayHigh: m.regularMarketDayHigh,
    dayLow: m.regularMarketDayLow,
    volume: m.regularMarketVolume
  };
  // Enrich with market cap from the profile cache; warm it in the background
  // so it fills in on the next poll without slowing this one down.
  const prof = profileCache.get(symbol);
  if (prof && Date.now() - prof.ts < PROFILE_TTL_MS) {
    data.marketCap = prof.data.marketCap;
    data.marketCapFmt = prof.data.marketCapFmt;
  } else {
    profile(symbol).catch(() => {});
  }
  quoteCache.set(symbol, { data, ts: Date.now() });
  return data;
}

function mapV7(q) {
  // extended-hours price (US stocks): pre-market before the bell,
  // after-hours (and the last AH trade while closed) after it
  let ext = null;
  const state = q.marketState || '';
  if (state.startsWith('PRE') && q.preMarketPrice != null) {
    ext = { session: 'pre', price: q.preMarketPrice, changePercent: q.preMarketChangePercent };
  } else if (state !== 'REGULAR' && q.postMarketPrice != null) {
    ext = { session: 'post', price: q.postMarketPrice, changePercent: q.postMarketChangePercent };
  }
  return {
    ext,
    symbol: q.symbol,
    name: q.shortName || q.longName || q.symbol,
    price: q.regularMarketPrice,
    change: q.regularMarketChange,
    changePercent: q.regularMarketChangePercent,
    currency: q.currency,
    marketState: q.marketState,
    exchange: q.fullExchangeName || q.exchange,
    time: q.regularMarketTime,
    prevClose: q.regularMarketPreviousClose,
    dayHigh: q.regularMarketDayHigh,
    dayLow: q.regularMarketDayLow,
    volume: q.regularMarketVolume,
    marketCap: q.marketCap,
    marketCapFmt: null
  };
}

// Batch quotes: ONE Yahoo v7 request per ~50 symbols (with per-symbol cache),
// instead of a chart-meta request per symbol — this is what keeps big
// watchlists instant. Falls back to per-symbol quoteOne if v7 hiccups.
async function quotes(symbols) {
  const now = Date.now();
  const out = [];
  const need = [];
  for (const s of symbols) {
    const c = quoteCache.get(s);
    if (c && now - c.ts < QUOTE_TTL_MS) out.push(c.data);
    else need.push(s);
  }
  for (let i = 0; i < need.length; i += 50) {
    const chunk = need.slice(i, i + 50);
    try {
      const params = new URLSearchParams({ symbols: chunk.join(',') });
      const body = await yfJson('/v7/finance/quote', params);
      const results = (body.quoteResponse && body.quoteResponse.result) || [];
      const seen = new Set();
      for (const q of results) {
        if (!q.symbol) continue;
        const data = mapV7(q);
        quoteCache.set(q.symbol, { data, ts: Date.now() });
        seen.add(q.symbol);
        out.push(data);
      }
      const missing = chunk.filter(s => !seen.has(s));
      if (missing.length) {
        const settled = await Promise.allSettled(missing.map(quoteOne));
        for (const r of settled) if (r.status === 'fulfilled') out.push(r.value);
      }
    } catch {
      const settled = await Promise.allSettled(chunk.map(quoteOne));
      for (const r of settled) if (r.status === 'fulfilled') out.push(r.value);
    }
  }
  return out;
}

// ---------- company profile (market cap, sector, website) ----------

const profileCache = new Map(); // symbol -> { data, ts }
const PROFILE_TTL_MS = 10 * 60 * 1000;

async function profile(symbol) {
  const cached = profileCache.get(symbol);
  if (cached && Date.now() - cached.ts < PROFILE_TTL_MS) return cached.data;

  const params = new URLSearchParams({ modules: 'price,summaryProfile' });
  const body = await yfJson(`/v10/finance/quoteSummary/${encodeURIComponent(symbol)}`, params);
  const result = body.quoteSummary && body.quoteSummary.result && body.quoteSummary.result[0];
  if (!result) throw new Error((body.quoteSummary && body.quoteSummary.error && body.quoteSummary.error.description) || 'no profile');
  const price = result.price || {};
  const prof = result.summaryProfile || {};
  let domain = null;
  try { domain = new URL(prof.website).hostname.replace(/^www\./, ''); } catch { /* no website */ }
  const data = {
    symbol,
    marketCap: price.marketCap && price.marketCap.raw,
    marketCapFmt: price.marketCap && price.marketCap.fmt,
    currency: price.currency,
    quoteType: price.quoteType || null,
    sector: prof.sector || null,
    industry: prof.industry || null,
    website: prof.website || null,
    employees: prof.fullTimeEmployees || null,
    country: prof.country || null,
    description: prof.longBusinessSummary || null,
    domain
  };
  profileCache.set(symbol, { data, ts: Date.now() });
  return data;
}

// ---------- screener (finviz-style scan via Yahoo's screener API) ----------

async function screener({ region = 'us', sector, minCap, maxCap, minPrice, maxPrice, minChg, maxChg, minVol, sortField = 'intradaymarketcap', sortType = 'DESC', size = 50 }) {
  const operands = [{ operator: 'eq', operands: ['region', region] }];
  if (sector) operands.push({ operator: 'eq', operands: ['sector', sector] });
  if (minCap > 0) operands.push({ operator: 'gt', operands: ['intradaymarketcap', minCap] });
  if (maxCap > 0) operands.push({ operator: 'lt', operands: ['intradaymarketcap', maxCap] });
  if (minPrice > 0) operands.push({ operator: 'gt', operands: ['intradayprice', minPrice] });
  if (maxPrice > 0) operands.push({ operator: 'lt', operands: ['intradayprice', maxPrice] });
  if (minChg != null && !Number.isNaN(minChg)) operands.push({ operator: 'gt', operands: ['percentchange', minChg] });
  if (maxChg != null && !Number.isNaN(maxChg)) operands.push({ operator: 'lt', operands: ['percentchange', maxChg] });
  if (minVol > 0) operands.push({ operator: 'gt', operands: ['dayvolume', minVol] });

  const body = JSON.stringify({
    size: Math.min(size, 100),
    offset: 0,
    sortField,
    sortType,
    quoteType: 'EQUITY',
    query: { operator: 'AND', operands },
    userId: '',
    userIdType: 'guid'
  });

  let r;
  try {
    r = await fetch(`${PROXY}?url=${encodeURIComponent(`${HOSTS[0]}/v1/finance/screener`)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body
    });
  } catch {
    throw new Error('screener needs the data proxy (yproxy.py) running');
  }
  if (!r.ok) throw new Error(`Yahoo screener HTTP ${r.status}`);
  const data = await r.json();
  const quotesArr = (((data.finance || {}).result || [])[0] || {}).quotes || [];
  return quotesArr.map(q => ({
    symbol: q.symbol,
    name: q.shortName || q.longName || q.symbol,
    sector: q.sector || null,
    industry: q.industry || null,
    price: q.regularMarketPrice,
    changePercent: q.regularMarketChangePercent,
    marketCap: q.marketCap,
    volume: q.regularMarketVolume,
    avgVolume: q.averageDailyVolume3Month,
    exchange: q.fullExchangeName || q.exchange,
    peRatio: q.trailingPE || null
  }));
}

// ---------- history / candles ----------

const historyCache = new Map(); // key -> { data, ts }
const HISTORY_TTL_MS = 20 * 1000;

async function history(symbol, cfg) {
  const key = `${symbol}|${cfg.cacheKey || cfg.range || (cfg.period1 != null ? `${cfg.period1}-${cfg.period2}` : cfg.years + 'y')}|${cfg.interval}|${cfg.prePost ? 'eth' : 'rth'}`;
  const cached = historyCache.get(key);
  if (cached && Date.now() - cached.ts < (cfg.ttlMs || HISTORY_TTL_MS)) return cached.data;
  const data = await fetchHistory(symbol, cfg);
  historyCache.set(key, { data, ts: Date.now() });
  // full histories are big: keep the most recent ones only
  for (const old of historyCache.keys()) { if (historyCache.size <= 150) break; historyCache.delete(old); }
  return data;
}

async function fetchHistory(symbol, cfg) {
  const params = new URLSearchParams({
    interval: cfg.interval,
    includePrePost: cfg.prePost ? 'true' : 'false',
    events: 'div,split'
  });
  if (cfg.range) {
    params.set('range', cfg.range);
  } else if (cfg.period1 != null) {
    params.set('period1', String(cfg.period1));
    params.set('period2', String(cfg.period2 != null ? cfg.period2 : Math.floor(Date.now() / 1000)));
  } else {
    const now = Math.floor(Date.now() / 1000);
    params.set('period1', String(now - cfg.years * 365 * 24 * 3600));
    params.set('period2', String(now));
  }
  const body = await yfJson(`/v8/finance/chart/${encodeURIComponent(symbol)}`, params);
  const result = body.chart && body.chart.result && body.chart.result[0];
  if (!result) throw new Error((body.chart && body.chart.error && body.chart.error.description) || 'no data');
  const ts = result.timestamp || [];
  const q = (result.indicators && result.indicators.quote && result.indicators.quote[0]) || {};
  const candles = [];
  for (let i = 0; i < ts.length; i++) {
    if (q.open[i] == null || q.close[i] == null) continue;
    candles.push({
      timestamp: ts[i] * 1000,
      open: q.open[i],
      high: q.high[i],
      low: q.low[i],
      close: q.close[i],
      volume: q.volume[i] || 0
    });
  }
  const meta = result.meta || {};
  return {
    currency: meta.currency,
    exchange: meta.exchangeName,
    gmtoffset: meta.gmtoffset || 0, // seconds; lets the chart use the exchange's calendar days
    candles: tidyCandles(candles, cfg.interval, meta.gmtoffset || 0)
  };
}

// ---------- money: everything to US dollars ----------

// London, Tel Aviv and Johannesburg quote in 1/100 of the currency
const MINOR = { ILA: 'ILS', GBp: 'GBP', GBX: 'GBP', ZAc: 'ZAR' };

// { ILA: 0.0031, EUR: 1.09, … } — a currency we could not price is left out
async function usdRates(currencies) {
  const wanted = [...new Set(currencies.filter(Boolean))];
  const majors = [...new Set(wanted.map(c => MINOR[c] || c))].filter(c => c !== 'USD');
  const fx = { USD: 1 };
  if (majors.length) {
    for (const q of await quotes(majors.map(c => `${c}USD=X`))) if (q.price > 0) fx[q.symbol.slice(0, 3)] = q.price;
  }
  const out = {};
  for (const c of wanted) { const r = fx[MINOR[c] || c]; if (r) out[c] = MINOR[c] ? r / 100 : r; }
  return out;
}

module.exports = { usdRates, search, quotes, quoteOne, history, profile, screener };
