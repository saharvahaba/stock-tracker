// Pure chart logic (no DOM, no React) — covered by test/chartMath.test.mjs

const DAY = 86400000;
// Weekly/monthly periods start at local midnight. The exchange offset we get is
// today's, so candles from the other half of the year are off by one hour (DST).
// Two hours of slack keeps them on the right calendar day.
const SLACK = 2 * 3600000;

export const RANGES = ['1D', '1W', 'MTD', '1M', 'QTD', '3M', '6M', 'YTD', '1Y', '3Y', '5Y', '10Y', 'ALL'];

export const isIntraday = iv => /m$/.test(iv || '');
// weekly and monthly candles are built here from daily ones — never downloaded
export const baseInterval = iv => (iv === '1wk' || iv === '1mo' ? '1d' : iv);

// ---------- calendar ----------

// first timestamp of a range preset, counted back from the newest candle on the
// exchange's own calendar. null = everything.
export function rangeStart(key, lastTs, off = 0) {
  const d = new Date(lastTs + off + SLACK);
  const y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate();
  const at = (yy, mm, dd) => {
    const daysInMonth = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
    return Date.UTC(yy, mm, Math.min(dd, daysInMonth)) - off; // Mar 31 − 1M = Feb 28, not Mar 3
  };
  switch (key) {
    case '1D': return at(y, m, day);
    case '1W': return lastTs - 7 * DAY;
    case 'MTD': return at(y, m, 1);
    case '1M': return at(y, m - 1, day);
    case 'QTD': return at(y, m - (m % 3), 1);
    case '3M': return at(y, m - 3, day);
    case '6M': return at(y, m - 6, day);
    case 'YTD': return at(y, 0, 1);
    default: {
      const years = parseInt(key, 10);
      return years > 0 ? at(y - years, m, day) : null;
    }
  }
}

export function periodStart(ts, iv, off = 0) {
  const local = Math.floor((ts + off + SLACK) / DAY) * DAY;
  if (iv === '1mo') { const d = new Date(local); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - off; }
  if (iv === '1wk') return local - ((new Date(local).getUTCDay() + 6) % 7) * DAY - off; // Monday
  return local - off;
}

// daily candles → weekly / monthly. Always returns a new list of new objects.
export function deriveCandles(daily, iv, off = 0) {
  if (iv !== '1wk' && iv !== '1mo') return daily.map(c => ({ ...c }));
  const out = [];
  let cur = null;
  for (const c of daily) {
    const start = periodStart(c.timestamp, iv, off);
    if (!cur || cur.timestamp !== start) {
      cur = { timestamp: start, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 };
      out.push(cur);
    } else {
      cur.high = Math.max(cur.high, c.high);
      cur.low = Math.min(cur.low, c.low);
      cur.close = c.close;
      cur.volume += c.volume || 0;
    }
  }
  return out;
}

// replace the tail of `list` with newer data (both sorted by time)
export function mergeTail(list, fresh) {
  if (!fresh.length) return list;
  if (!list.length) return fresh.slice();
  const lastTs = list[list.length - 1].timestamp;
  const tail = fresh.filter(c => c.timestamp >= lastTs);
  return tail.length ? [...list.filter(c => c.timestamp < tail[0].timestamp), ...tail] : list;
}

// ---------- automatic candle size ----------

const FIXED_AUTO = { '1D': '5m', '1W': '15m', 'MTD': '60m', '1M': '60m', 'ALL': '1mo' };
const LADDER = ['5m', '15m', '60m', '1d', '1wk', '1mo'];
const PER_DAY = { '5m': 78, '15m': 26, '60m': 7, '1d': 1, '1wk': 1 / 4.83, '1mo': 1 / 21 };
const HISTORY_DAYS = { '5m': 58, '15m': 58, '60m': 725 }; // Yahoo keeps no more than this
const READABLE_PX = 3;    // below this a candle's body and wick melt into one line

export function autoInterval(range, plotPx = 800, now = Date.now()) {
  if (FIXED_AUTO[range]) return FIXED_AUTO[range];
  const days = (now - rangeStart(range, now)) / DAY * (252 / 365);
  return ['1d', '1wk'].find(iv => plotPx / (days * PER_DAY[iv]) >= READABLE_PX) || '1mo';
}

// Called only after the user STOPS zooming: which candle size reads best now?
// Generous limits on both sides, so small moves never flip it back and forth.
export function settleInterval(iv, barPx, fromTs, now = Date.now()) {
  const i = LADDER.indexOf(iv);
  const pxFor = other => barPx * PER_DAY[iv] / PER_DAY[other];
  if (barPx < 2) return LADDER.slice(i + 1).find(o => pxFor(o) >= READABLE_PX) || '1mo';
  if (barPx > 22) {
    for (const o of LADDER.slice(0, i)) { // finest first
      if (pxFor(o) < 5) continue;
      if (iv === '1d' || (isIntraday(o) && !isIntraday(iv))) continue; // daily charts stay daily when zooming in
      if (HISTORY_DAYS[o] && fromTs < now - HISTORY_DAYS[o] * DAY) continue;
      return o;
    }
  }
  return iv;
}

// ---------- trackpad / wheel ----------

// Decides once per gesture whether the fingers move the chart or zoom it, so a
// slightly diagonal swipe does not do both. Clearly turning mid-gesture is allowed.
export function createGesture({ idleMs = 140 } = {}) {
  let mode = null, last = -Infinity, ax = 0, ay = 0;
  return (dx, dy, pinch, now) => {
    if (now - last > idleMs) { mode = null; ax = 0; ay = 0; }
    last = now;
    if (pinch) { mode = 'zoom'; return mode; }
    ax = ax * 0.8 + Math.abs(dx);
    ay = ay * 0.8 + Math.abs(dy);
    if (!mode) {
      if (ax + ay < 3) return null; // too small to tell yet
      mode = ax > ay ? 'pan' : 'zoom';
    } else if (mode === 'pan' && ay > 12 && ay > ax * 4) mode = 'zoom';
    else if (mode === 'zoom' && ax > 12 && ax > ay * 4) mode = 'pan';
    return mode;
  };
}

// wheel movement (px) → zoom factor. A pinch reports small numbers, a mouse notch ~100.
export const zoomFactor = (dy, pinch) => Math.exp(-Math.max(-120, Math.min(120, dy)) * (pinch ? 0.0067 : 0.00145));

export const easeOut = t => 1 - Math.pow(1 - t, 3);

// ---------- prices ----------

export const priceDigits = p => { const a = Math.abs(p); return !(a > 0) || a >= 1 ? 2 : a >= 0.01 ? 4 : 6; };
export const roundPrice = p => Number(p.toFixed(p >= 2 ? 2 : p >= 0.01 ? 4 : 6));
