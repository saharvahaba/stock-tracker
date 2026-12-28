// Yahoo appends the current, unfinished session as an extra candle stamped with
// the time of the last trade, although the regular candle already includes it.
// On weekly/monthly (and some daily) charts that shows today twice, and a new copy
// arrives on every refresh. Fold such a candle into the period it belongs to.
const DAY = 86400000;
const SLACK = 2 * 3600000; // the offset is today's; DST moves older candles by an hour

function periodKey(ts, interval, offsetMs) {
  const d = new Date(ts + offsetMs + SLACK);
  if (interval === '1mo') return d.getUTCFullYear() * 12 + d.getUTCMonth();
  const day = Math.floor(d.getTime() / DAY);
  return interval === '1wk' ? Math.floor((day + 3) / 7) : day; // day 0 was a Thursday → weeks start on Monday
}

function tidyCandles(candles, interval, offsetSec = 0) {
  if (!['1d', '1wk', '1mo'].includes(interval) || candles.length < 2) return candles;
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  if (periodKey(last.timestamp, interval, offsetSec * 1000) !== periodKey(prev.timestamp, interval, offsetSec * 1000)) return candles;
  return [...candles.slice(0, -2), {
    ...prev,
    high: Math.max(prev.high, last.high),
    low: Math.min(prev.low, last.low),
    close: last.close,
    volume: Math.max(prev.volume, last.volume) // the regular candle already counts today
  }];
}

module.exports = { tidyCandles };
