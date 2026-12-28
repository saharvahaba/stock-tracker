// Downloaded candles, kept in memory so ranges and stocks you already saw open at once.
// Only intraday and daily candles live here; weekly/monthly are derived from daily.
import { api } from './api';
import { mergeTail } from './chartMath';

const TTL_MS = 10 * 60 * 1000;
const MAX_SETS = 40;
const sets = new Map();     // key → { candles, full, ts, off, currency, exchange }
const loading = new Map();  // key → promise of the full history

export const storeKey = (symbol, iv, eth) => `${symbol}|${iv}|${eth && /m$/.test(iv) ? 1 : 0}`;

const toSet = (d, full) => ({
  candles: d.candles || [], full, ts: Date.now(),
  off: (d.gmtoffset || 0) * 1000, currency: d.currency, exchange: d.exchange
});

function put(key, set) {
  sets.delete(key);
  sets.set(key, set); // newest last
  for (const k of sets.keys()) { if (sets.size <= MAX_SETS) break; sets.delete(k); }
  return set;
}

export function getSet(key) {
  const s = sets.get(key);
  return s && Date.now() - s.ts < TTL_MS ? s : null;
}

// smallest download that covers this many days back
const rangeFor = (days, iv) => (/m$/.test(iv)
  ? [['1D', 0.9], ['1W', 6], ['1M', Infinity]]
  : [['3M', 85], ['6M', 175], ['1Y', 355], ['3Y', 1050], ['5Y', 1800], ['ALL', Infinity]]).find(([, max]) => days <= max)[0];

// just the visible part — small and quick. window = saved zoom, or null for the range button
export async function loadRange(symbol, range, window, iv, eth) {
  const r = window ? rangeFor(window.days || (Date.now() - window.from) / 86400000, iv) : range;
  return toSet(await api.history(symbol, r, iv, eth), r === 'ALL' && iv === '1d');
}

// everything available; two callers asking at once share one download
export function loadFull(symbol, iv, eth) {
  const key = storeKey(symbol, iv, eth);
  const have = getSet(key);
  if (have && have.full) return Promise.resolve(have);
  if (!loading.has(key)) {
    loading.set(key, api.historyFull(symbol, iv, eth).then(d => put(key, toSet(d, true))).finally(() => loading.delete(key)));
  }
  return loading.get(key);
}

// newest candles only; returns a new set, the old one stays untouched
export async function refreshSet(set, symbol, iv, eth) {
  const d = await api.history(symbol, /m$/.test(iv) ? '1D' : '3M', iv, eth);
  const next = { ...set, candles: mergeTail(set.candles, d.candles || []), ts: Date.now() };
  if (next.full) put(storeKey(symbol, iv, eth), next);
  return next;
}
