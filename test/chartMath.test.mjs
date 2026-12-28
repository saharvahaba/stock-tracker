import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as m from '../web/src/chartMath.js';
const { tidyCandles } = createRequire(import.meta.url)('../server/candles.js');
const iso = t => new Date(t).toISOString().slice(0, 10);
const NY = -5 * 3600000, SYD = 11 * 3600000;
const c = (ts, o, h, l, cl, v = 1) => ({ timestamp: Date.parse(ts), open: o, high: h, low: l, close: cl, volume: v });

test('range starts follow the exchange calendar', () => {
  const last = Date.parse('2026-12-24T14:30:00Z');
  const at = k => iso(m.rangeStart(k, last, NY) + NY);
  assert.deepEqual(['1D', 'MTD', '1M', 'QTD', '3M', 'YTD', '1Y', '10Y'].map(at),
    ['2026-12-24', '2026-12-01', '2026-11-24', '2026-10-01', '2026-09-24', '2026-01-01', '2025-12-24', '2016-12-24']);
  assert.equal(m.rangeStart('ALL', last, NY), null);
  assert.equal(iso(m.rangeStart('1M', Date.parse('2026-03-31T15:00:00Z'), 0)), '2026-02-28');
});

test('1D keeps the whole session when after-hours pass midnight for the viewer', () => {
  const last = Date.parse('2026-12-24T00:55:00Z'); // 19:55 in New York, already the 24th in UTC
  assert.equal(m.rangeStart('1D', last - 2 * 3600000, NY), Date.parse('2026-12-23T05:00:00Z'));
});

test('weekly and monthly candles add up', () => {
  const d = [c('2026-12-18T14:30Z', 9, 9, 9, 9, 5), c('2026-12-21T14:30Z', 10, 12, 9, 11, 10), c('2026-12-22T14:30Z', 11, 15, 10, 14, 20), c('2026-12-24T14:30Z', 14, 14, 8, 13, 30)];
  const w = m.deriveCandles(d, '1wk', NY);
  assert.equal(w.length, 2);
  assert.deepEqual({ ...w[1], timestamp: iso(w[1].timestamp) }, { timestamp: '2026-12-21', open: 10, high: 15, low: 8, close: 13, volume: 60 });
  assert.equal(m.deriveCandles(d, '1mo', NY).length, 1);
  const copy = m.deriveCandles(d, '1d'); copy[0].low = -1;
  assert.equal(d[0].low, 9, 'the original list must never change');
});

test('an Australian Monday belongs to the new week although it is Sunday in UTC', () => {
  const d = [c('2026-12-17T23:00Z', 1, 1, 1, 1), c('2026-12-20T23:00Z', 2, 2, 2, 2)];
  assert.equal(m.deriveCandles(d, '1wk', SYD).length, 2);
});

test('summer candles keep their day although the offset is from winter', () => {
  const d = [c('2026-06-30T13:30Z', 1, 1, 1, 1), c('2026-07-01T13:30Z', 2, 2, 2, 2)];
  assert.equal(m.deriveCandles(d, '1mo', NY).length, 2);
});

test('refresh replaces the open candle and adds new ones', () => {
  const a = [{ timestamp: 1, close: 1 }, { timestamp: 2, close: 2 }];
  assert.deepEqual(m.mergeTail(a, [{ timestamp: 2, close: 5 }, { timestamp: 3, close: 6 }]).map(k => k.close), [1, 5, 6]);
  assert.equal(m.mergeTail(a, []), a);
});

test('a shaky sideways swipe only moves the chart', () => {
  const g = m.createGesture();
  const modes = new Set();
  for (let i = 0; i < 24; i++) modes.add(g(-9 + (i % 2) * 2, i % 2 ? 8 : 3, false, i * 16));
  assert.deepEqual([...modes], ['pan']);
});

test('a shaky vertical swipe only zooms, pinch always zooms, a pause starts over', () => {
  const g = m.createGesture();
  for (let i = 0; i < 20; i++) assert.equal(g(i % 2 ? 6 : 1, 9, false, i * 16), 'zoom');
  assert.equal(g(20, 1, false, 1000), 'pan');
  assert.equal(g(0, 2, true, 1010), 'zoom');
});

test('turning clearly in the middle of a gesture switches it', () => {
  const g = m.createGesture();
  let t = 0;
  for (let i = 0; i < 10; i++) g(12, 0, false, t += 16);
  let mode; for (let i = 0; i < 12; i++) mode = g(0, 14, false, t += 16);
  assert.equal(mode, 'zoom');
});

test('candle size settles without flipping back and forth', () => {
  const now = Date.parse('2026-12-24T20:00Z'), old = Date.parse('2015-01-01');
  assert.equal(m.settleInterval('1d', 3, old, now), '1d');
  const up = m.settleInterval('1d', 1.5, old, now);
  assert.equal(up, '1wk');
  assert.equal(m.settleInterval(up, 1.5 * 4.83, old, now), '1wk', 'stays after the switch');
  assert.equal(m.settleInterval('1d', 0.2, old, now), '1mo');
  assert.equal(m.settleInterval('1wk', 30, old, now), '1d');
  assert.equal(m.settleInterval('1d', 45, now - 9 * 86400000, now), '1d');
  assert.equal(m.settleInterval('60m', 1, now - 90 * 86400000, now), '1d');
});

test('auto candle size for the presets', () => {
  assert.deepEqual(['1D', '1M', '3M', '1Y', '5Y', '10Y', 'ALL'].map(r => m.autoInterval(r, 900)), ['5m', '60m', '1d', '1d', '1wk', '1mo', '1mo']);
});

test('price digits', () => {
  assert.deepEqual([345.67, 0.0485, 0.0021, 0].map(m.priceDigits), [2, 4, 6, 2]);
  assert.equal(m.roundPrice(0.048523), 0.0485);
});

test("server folds Yahoo's extra copy of today into its period", () => {
  const w = [c('2026-12-14T05:00Z', 1, 1, 1, 1, 100), c('2026-12-21T05:00Z', 336, 345.8, 336, 345.67, 109), c('2026-12-24T18:00Z', 343, 346, 342, 345.7, 13)];
  const r = tidyCandles(w, '1wk', -18000);
  assert.equal(r.length, 2);
  assert.deepEqual([r[1].open, r[1].high, r[1].low, r[1].close, r[1].volume], [336, 346, 336, 345.7, 109]);
  assert.equal(tidyCandles([c('2026-12-23T23:00Z', 1, 2, 1, 2), c('2026-12-24T03:18Z', 1, 2, 1, 2)], '1d', 39600).length, 1, 'same Sydney day');
  assert.equal(tidyCandles(w.slice(0, 2), '1wk', -18000).length, 2, 'normal lists stay as they are');
  assert.equal(tidyCandles(w, '5m', 0), w);
});
