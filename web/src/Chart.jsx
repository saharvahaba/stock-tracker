import { useEffect, useRef, useState, useCallback } from 'react';
import { init, dispose, FormatDateType } from 'klinecharts';
import { api } from './api';
import {
  RANGES, rangeStart, baseInterval, deriveCandles, autoInterval, settleInterval, isIntraday,
  createGesture, zoomFactor, easeOut, priceDigits, roundPrice
} from './chartMath';
import { extras } from './chartExtras';
import Menu from './Menu';
import { storeKey, getSet, loadRange, loadFull, refreshSet } from './candleStore';

// Axis labels: "Jul 2026" / "Jul 14" / "16:30"; crosshair "Jul 30, 2026".
// Daily and longer candles show the exchange's date, intraday ones the viewer's time.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dateParts = (ts, info) => {
  if (info.intraday) { const d = new Date(ts); return [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]; }
  const d = new Date(ts + info.off + 2 * 3600000); // slack: see chartMath
  return [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0];
};
const fmtDate = (ts, info) => { const [y, m, d] = dateParts(ts, info); return `${MONTHS[m]} ${d}, ${y}`; };
const axisDateFormatter = infoRef => (_dtf, timestamp, format, type) => {
  const info = infoRef.current;
  const [yr, m, day, hh, mm] = dateParts(timestamp, info);
  const mon = MONTHS[m];
  const hm = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  if (type === FormatDateType.XAxis) {
    // the library labels the first tick with the time; on daily+ charts show the day instead
    if (format === 'HH:mm') return info.intraday ? hm : `${mon} ${day}`;
    if (format === 'YYYY') return String(yr);
    if (format === 'YYYY-MM') return `${mon} ${yr}`;
    if (format === 'MM-DD') return `${mon} ${day}`;
    return info.intraday ? `${mon} ${day} ${hm}` : `${mon} ${day}, ${yr}`;
  }
  return info.intraday ? `${mon} ${day}, ${yr} ${hm}` : `${mon} ${day}, ${yr}`;
};

const RANGE_NAMES = {
  '1D': '1 day', '1W': '1 week', MTD: 'This month', '1M': '1 month', QTD: 'This quarter', '3M': '3 months', '6M': '6 months',
  YTD: 'This year', '1Y': '1 year', '3Y': '3 years', '5Y': '5 years', '10Y': '10 years', ALL: 'Everything'
};
const RANGE_OPTIONS = RANGES.map(r => ({ key: r, label: r === 'ALL' ? 'All' : r, hint: RANGE_NAMES[r] }));

const CANDLE_NAMES = { '5m': '5 min', '15m': '15 min', '60m': '1 hour', '1d': 'Daily', '1wk': 'Weekly', '1mo': 'Monthly' };
const CANDLE_OPTIONS = [
  { key: 'auto', label: 'Auto', hint: 'fits the zoom' }, null,
  ...Object.entries(CANDLE_NAMES).map(([key, label]) => ({ key, label }))
];

const icon = d => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><path d={d} /></svg>;
const TOOLS = [
  { key: 'horizontalStraightLine', name: 'Support / resistance line', icon: icon('M1 8h14M8 6.6v2.8') },
  { key: 'segment', name: 'Trend line', icon: icon('M2.5 13.5l11-11M1.6 14.4h1.8v-1.8H1.6zM12.6 3.4h1.8V1.6h-1.8z') },
  { key: 'rayLine', name: 'Ray (one end goes on)', icon: icon('M2.5 12.5L15 4M1.6 13.4h1.8v-1.8H1.6z') },
  { key: 'priceChannelLine', name: 'Channel', icon: icon('M1.5 9.5l9-8M5.5 14.5l9-8') },
  { key: 'fibonacciLine', name: 'Fibonacci levels', icon: icon('M1.5 2.5h13M1.5 6h13M1.5 9h13M1.5 13.5h13M3 13.5l10-11') }
];

const DRAW_COLORS = ['#f5a623', '#2f81f7', '#26a69a', '#ef5350', '#ab47bc', '#ffee58', '#ffffff', '#8b949e'];
// alert lines get a color that exists nowhere else on the chart
const ALERT_LINE_COLOR = '#ff45b5';
// room past the last candle (px)
const RIGHT_MARGIN = 28;
const MAX_BAR_PX = 50;
const LAST_PRICE_COLOR = '#2f6feb'; // blue last-price tag
const DRAW_WEIGHTS = [1, 2, 3, 4];

const genKey = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

const overlayStyles = (color, size, lineStyle) => ({
  line: { color, size, style: lineStyle, dashedValue: [4, 4] },
  point: { color, borderColor: `${color}59` },
  text: { backgroundColor: color }
});

function chartStyles(theme, logScale = true, axisWidth = 64) {
  const dark = theme !== 'light';
  const grid = dark ? '#1c2230' : '#e8ebf0';
  const axis = dark ? '#2a2e39' : '#d7dce4';
  const tick = dark ? '#8b949e' : '#5f6874';
  const text = dark ? '#d1d4dc' : '#1c2430';
  const crossLine = dark ? '#4c5567' : '#9aa4b2';
  const crossBg = dark ? '#363a45' : '#3d4757';
  return {
    grid: {
      horizontal: { color: grid },
      vertical: { color: grid }
    },
    candle: {
      bar: { upColor: '#26a69a', downColor: '#ef5350', upBorderColor: '#26a69a', downBorderColor: '#ef5350', upWickColor: '#26a69a', downWickColor: '#ef5350' },
      priceMark: {
        high: { color: tick },
        low: { color: tick },
        // a blue price tag on the axis, no line across the chart
        last: { upColor: LAST_PRICE_COLOR, downColor: LAST_PRICE_COLOR, noChangeColor: LAST_PRICE_COLOR, line: { show: false } }
      },
      // OHLC row only while the crosshair is on the chart (keeps the plot clean)
      tooltip: { showRule: 'follow_cross', text: { color: text } }
    },
    indicator: {
      tooltip: { showRule: 'follow_cross', showName: false, showParams: false, text: { color: tick } },
      bars: [{ upColor: 'rgba(38,166,154,.5)', downColor: 'rgba(239,83,80,.5)', noChangeColor: 'rgba(136,136,136,.5)' }]
    },
    xAxis: { axisLine: { color: axis }, tickText: { color: tick }, tickLine: { color: axis } },
    // a fixed width: an axis that resizes with its labels makes the candles shake while zooming
    yAxis: { size: axisWidth, type: logScale ? 'log' : 'normal', axisLine: { color: axis }, tickText: { color: tick }, tickLine: { color: axis } },
    separator: { color: axis },
    crosshair: {
      horizontal: { line: { color: crossLine }, text: { backgroundColor: crossBg } },
      vertical: { line: { color: crossLine }, text: { backgroundColor: crossBg } }
    },
    overlay: {
      line: { color: '#f5a623' },
      point: { color: '#f5a623', borderColor: 'rgba(245,166,35,.35)' },
      text: { backgroundColor: '#f5a623' }
    }
  };
}

// view = { range, interval, iv, window }: iv = candle size picked while zooming in Auto,
// window = hand-made zoom ({ from, to } or { days } back from the newest candle), else null.
// onView(patch) reports what the user changed; the app remembers it per stock.
export default function Chart({ symbol, view, onView, livePrice, extPrice, theme, onCreateAlert, onUpdateAlert, onDeleteAlert, alertLines, priceAction }) {
  const { range, interval } = view;
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const overlaysRef = useRef(new Map());
  const saveTimerRef = useRef(null);
  const symbolRef = useRef(symbol);
  const lastCandleRef = useRef(null);
  const alertOverlayIdsRef = useRef([]); // dashed magenta lines for active alerts
  const draggingAlertRef = useRef(false); // don't redraw alert lines mid-drag
  const livePriceRef = useRef(livePrice);
  livePriceRef.current = livePrice;
  const alertsRef = useRef([]);
  alertsRef.current = alertLines || [];
  const linkedAlertFor = key => key && alertsRef.current.find(a => a.drawing_key === key);
  // Parent callbacks arrive as fresh closures on every render; effects must
  // never depend on their identity or the chart reloads on every quote tick.
  const cbRef = useRef({});
  cbRef.current = { onCreateAlert, onUpdateAlert, onDeleteAlert, onView };
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState(null);
  const [failed, setFailed] = useState(null);   // this stock has no chart data to show
  const [reloadN, setReloadN] = useState(0);     // "Try again"
  const [busy, setBusy] = useState(false);       // the chart still shows the previous stock
  const [activeTool, setActiveTool] = useState(null);
  const [editor, setEditor] = useState(null); // selected drawing being edited
  const [alertMenu, setAlertMenu] = useState(null); // right-click: {x, y, price}
  const [toast, setToast] = useState(null);
  const [switching, setSwitching] = useState(false); // dim the chart while a new dataset loads
  const [logScale, setLogScale] = useState(() => {
    try { return localStorage.getItem('chart-log') !== '0'; } catch { return true; } // default: log
  });
  useEffect(() => { try { localStorage.setItem('chart-log', logScale ? '1' : '0'); } catch { /* */ } }, [logScale]);
  const logScaleRef = useRef(logScale);
  logScaleRef.current = logScale;
  const [readout, setReadout] = useState(null);  // dates on screen, as text
  const [customView, setCustomView] = useState(false);     // user zoomed/panned away from the preset
  const customViewRef = useRef(false);
  customViewRef.current = customView;
  const [prePost, setPrePost] = useState(() => {
    try { return localStorage.getItem('chart-eth') === '1'; } catch { return false; }
  });
  useEffect(() => { try { localStorage.setItem('chart-eth', prePost ? '1' : '0'); } catch { /* */ } }, [prePost]);

  symbolRef.current = symbol;

  // ----- saving drawings -----
  // The lines on screen belong to drawingsForRef, which is NOT always the selected
  // stock: after a switch the old chart stays up until the new data lands. null =
  // the saved lines could not be loaded, so saving now would overwrite them.
  const drawingsForRef = useRef(null);
  const pendingSaveRef = useRef(null);   // { sym, drawings } waiting for the timer
  const savingRef = useRef(Promise.resolve());

  const flushSave = useCallback(() => {
    clearTimeout(saveTimerRef.current);
    const p = pendingSaveRef.current;
    pendingSaveRef.current = null;
    if (p) {
      savingRef.current = savingRef.current.then(() => api.saveDrawings(p.sym, p.drawings)).catch(() => {
        setToast(`⚠ Lines on ${p.sym} were not saved — is the server running?`);
        setTimeout(() => setToast(null), 5000);
      });
    }
    return savingRef.current;
  }, []);

  const scheduleSave = useCallback(() => {
    const sym = drawingsForRef.current;
    if (!sym) return;
    if (pendingSaveRef.current && pendingSaveRef.current.sym !== sym) flushSave();
    clearTimeout(saveTimerRef.current);
    // copy the lines now — by the time the timer fires another stock may be on screen
    pendingSaveRef.current = { sym, drawings: JSON.parse(JSON.stringify([...overlaysRef.current.values()])) };
    saveTimerRef.current = setTimeout(flushSave, 400);
  }, [flushSave]);

  // closing or reloading the page must not drop the last edit
  useEffect(() => {
    window.addEventListener('pagehide', flushSave);
    return () => { window.removeEventListener('pagehide', flushSave); flushSave(); };
  }, [flushSave]);

  const openEditor = useCallback(overlay => {
    const entry = overlaysRef.current.get(overlay.id);
    const st = (entry && entry.styles && entry.styles.line) || {};
    setEditor({
      id: overlay.id,
      name: overlay.name,
      color: st.color || '#f5a623',
      size: st.size || 1,
      lineStyle: st.style || 'solid',
      singlePoint: overlay.points.length === 1,
      price: overlay.points.length === 1 ? overlay.points[0].value : null,
      entryKey: entry && entry.key
    });
  }, []);

  // an alert that belongs to a line always sits at the line's price
  const moveLinkedAlert = entry => {
    const linked = entry.points.length === 1 && linkedAlertFor(entry.key);
    if (!linked) return;
    const price = roundPrice(entry.points[0].value);
    const lp = livePriceRef.current;
    const condition = lp != null ? (price >= lp ? 'above' : 'below') : undefined;
    cbRef.current.onUpdateAlert(linked.id, { price, condition }).catch(e => {
      setToast(`⚠ The alert did not move: ${e.message}`);
      setTimeout(() => setToast(null), 4000);
    });
  };

  const overlayEvents = useCallback(() => {
    const record = e => {
      const prev = overlaysRef.current.get(e.overlay.id) || {};
      const entry = {
        name: e.overlay.name,
        // a point placed right of the last candle has no date yet: pin it to that candle
        points: e.overlay.points.map(p => ({ timestamp: p.timestamp || (lastCandleRef.current && lastCandleRef.current.timestamp), value: p.value })),
        styles: prev.styles || null,
        key: prev.key || genKey()
      };
      overlaysRef.current.set(e.overlay.id, entry);
      scheduleSave();
      return entry;
    };
    return {
      onDrawEnd: e => { record(e); setActiveTool(null); return true; },
      onPressedMoveEnd: e => {
        const entry = record(e);
        // a line with a linked alert drags the alert with it
        moveLinkedAlert(entry);
        return true;
      },
      onSelected: e => { openEditor(e.overlay); return true; },
      // right-click no longer deletes drawings (it opens the alert menu instead);
      // deletion lives in the drawing editor bar
      onRightClick: () => true,
      onDeselected: e => { setEditor(ed => (ed && ed.id === e.overlay.id ? null : ed)); return true; },
      onRemoved: e => {
        const entry = overlaysRef.current.get(e.overlay.id);
        const linked = entry && linkedAlertFor(entry.key);
        if (linked && cbRef.current.onDeleteAlert) cbRef.current.onDeleteAlert(linked.id).catch(() => {});
        overlaysRef.current.delete(e.overlay.id);
        setEditor(ed => (ed && ed.id === e.overlay.id ? null : ed));
        scheduleSave();
        return true;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheduleSave, openEditor]);

  // ----- drawing editor actions -----

  const applyDrawStyle = patch => {
    if (!editor || !chartRef.current) return;
    const next = { ...editor, ...patch };
    const styles = overlayStyles(next.color, next.size, next.lineStyle);
    chartRef.current.overrideOverlay({ id: next.id, styles });
    const entry = overlaysRef.current.get(next.id);
    if (entry) { entry.styles = styles; scheduleSave(); }
    setEditor(next);
  };

  const applyDrawPrice = raw => {
    const price = parseFloat(raw);
    const entry = editor && overlaysRef.current.get(editor.id);
    if (!(price > 0) || !entry || !chartRef.current || entry.points[0].value === price) return;
    entry.points = entry.points.map(p => ({ ...p, value: price }));
    chartRef.current.overrideOverlay({ id: editor.id, points: entry.points });
    scheduleSave();
    moveLinkedAlert(entry);
    setEditor({ ...editor, price });
  };

  const duplicateDrawing = () => {
    if (!editor || !chartRef.current) return;
    const entry = overlaysRef.current.get(editor.id);
    if (!entry) return;
    const points = entry.points.map(p => ({ ...p, value: p.value * 1.01 }));
    const id = chartRef.current.createOverlay({
      name: entry.name,
      points,
      ...(entry.styles ? { styles: entry.styles } : {}),
      ...overlayEvents()
    });
    if (id) {
      overlaysRef.current.set(id, { name: entry.name, points, styles: entry.styles || null, key: genKey() });
      scheduleSave();
    }
  };

  const deleteDrawing = () => {
    if (!editor || !chartRef.current) return;
    chartRef.current.removeOverlay({ id: editor.id });
    setEditor(null);
  };

  // ----- what is on screen -----
  const themeChartRef = useRef(theme);
  themeChartRef.current = theme;
  const viewRef = useRef(view);
  viewRef.current = view;
  const baseRef = useRef(null);             // { key, symbol, iv, set }: the candles behind the chart (intraday or daily)
  const shownIvRef = useRef(null);          // candle size drawn right now
  const infoRef = useRef({ intraday: false, off: 0 });
  const axisWidthRef = useRef(64);
  const visibleRef = useRef(null);          // { from, to } on screen, to notice when a mouse drag moved the chart
  const motionRef = useRef(null);           // the one running movement: { stop }
  const settleTimerRef = useRef(null);
  const zoomWishRef = useRef(null);         // zoomed out further than the candles loaded so far
  const kickRef = useRef(() => {});         // starts the zoom/pan movement
  const zoomToRef = useRef(null);           // { bar, anchor }: a zoom gliding to this candle width, and where it started

  // ----- geometry: a view is "candle width" + "how many candles are hidden on the right" -----

  const paneWidth = () => {
    const size = chartRef.current && chartRef.current.getSize('candle_pane', 'main');
    return size && size.width > 0 ? size.width : Math.max(200, ((containerRef.current && containerRef.current.clientWidth) || 800) - axisWidthRef.current);
  };
  const plotWidth = () => Math.max(100, paneWidth() - RIGHT_MARGIN);

  const readPose = () => {
    const c = chartRef.current;
    const n = c ? c.getDataList().length : 0;
    if (!n) return null;
    const bar = c.getBarSpace();
    const p = c.convertToPixel({ dataIndex: n - 1 }, { paneId: 'candle_pane' });
    return { bar, hidden: (p.x - (plotWidth() - bar / 2)) / bar };
  };

  const applyPose = ({ bar, hidden }) => {
    const c = chartRef.current;
    const n = c ? c.getDataList().length : 0;
    if (!n) return;
    c.setBarSpace(bar);
    const p = c.convertToPixel({ dataIndex: n - 1 }, { paneId: 'candle_pane' });
    c.scrollByDistance(plotWidth() - bar / 2 + hidden * bar - p.x, 0);
  };

  // smallest candle width: the whole history exactly fills the plot
  const minBar = () => Math.min(MAX_BAR_PX, Math.max(0.05, plotWidth() / Math.max(2, chartRef.current.getDataList().length)));

  // pose that shows the candles between two dates (from = null: everything; to = null: up to now)
  const poseFor = ({ from, to }) => {
    const list = chartRef.current.getDataList();
    const n = list.length;
    let last = n - 1;
    if (to != null) { while (last > 0 && list[last].timestamp > to) last--; }
    let first = from == null ? 0 : list.findIndex(k => k.timestamp >= from);
    if (first < 0 || first > last) first = Math.max(0, last - 1);
    const count = Math.max(2, last - first + 1);
    return { bar: Math.max(minBar(), Math.min(MAX_BAR_PX, plotWidth() / count)), hidden: n - 1 - last, count };
  };

  // the dates on screen; to = null while the newest candle is in view
  const shownWindow = () => {
    const pose = readPose();
    if (!pose) return null;
    const list = chartRef.current.getDataList(), n = list.length;
    const last = Math.max(0, Math.min(n - 1, n - 1 - Math.round(pose.hidden)));
    const first = Math.max(0, last - Math.round(plotWidth() / pose.bar) + 1);
    return { from: list[first].timestamp, to: pose.hidden * pose.bar < RIGHT_MARGIN ? null : list[last].timestamp };
  };

  // the view the user asked for: their own zoom, or else the range button
  const wantedWindow = () => {
    const list = chartRef.current.getDataList();
    const lastTs = list[list.length - 1].timestamp;
    const w = viewRef.current.window;
    if (w && w.days) return { from: lastTs - w.days * 86400000, to: null };
    if (w) return w;
    return { from: rangeStart(viewRef.current.range, lastTs, infoRef.current.off), to: null };
  };

  const stopMotion = () => {
    zoomToRef.current = null;
    zoomWishRef.current = null;
    if (motionRef.current) { motionRef.current.stop(); motionRef.current = null; }
  };

  // one short slide from the current view to another one
  const slideTo = win => {
    stopMotion();
    const from = readPose(), to = poseFor(win);
    const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!from || still || document.hidden) { applyPose(to); return; }
    const t0 = performance.now(), ms = 320;
    let id;
    const step = now => {
      const t = Math.min(1, Math.max(0, now - t0) / ms), k = easeOut(t);
      applyPose(t === 1 ? to : { bar: from.bar * Math.pow(to.bar / from.bar, k), hidden: from.hidden + (to.hidden - from.hidden) * k });
      if (t < 1) id = requestAnimationFrame(step); else motionRef.current = null;
    };
    id = requestAnimationFrame(step);
    motionRef.current = { stop: () => cancelAnimationFrame(id) };
  };

  // The user stopped moving: remember the view, and in Auto pick the candle size that reads best
  const settle = () => {
    const c = chartRef.current, vis = shownWindow(), base = baseRef.current;
    if (!c || !vis || !base || base.symbol !== symbolRef.current) return;
    const list = c.getDataList();
    const win = vis.to == null
      ? { days: Math.max(0.05, Math.round((list[list.length - 1].timestamp - vis.from) / 864000) / 100) }
      : { from: vis.from, to: vis.to };
    const patch = { window: win };
    if (viewRef.current.interval === 'auto') patch.iv = settleInterval(shownIvRef.current, c.getBarSpace(), vis.from);
    cbRef.current.onView(patch);
  };
  const settleSoon = () => { clearTimeout(settleTimerRef.current); settleTimerRef.current = setTimeout(settle, 220); };

  // ----- chart instance -----

  // A new instance per stock: it resets any hand-made price scale. Only called once
  // the new candles are here, so the old chart stays until the new one can paint.
  const buildChart = useCallback(() => {
    if (!containerRef.current) return null;
    stopMotion();
    clearTimeout(settleTimerRef.current);
    if (chartRef.current) dispose(containerRef.current);
    lastCandleRef.current = null;
    baseRef.current = null;
    overlaysRef.current.clear();
    drawingsForRef.current = null;   // set again once this stock's lines are restored
    alertOverlayIdsRef.current = [];
    setEditor(null);
    const chart = init(containerRef.current, {
      styles: chartStyles(themeChartRef.current, logScaleRef.current, axisWidthRef.current),
      customApi: { formatDate: axisDateFormatter(infoRef) }
    });
    // volume sits at the bottom of the price chart; the gap keeps the candles above it
    chart.createIndicator('VOLUME_STRIP', true, { id: 'candle_pane' });
    chart.setPaneOptions({ id: 'candle_pane', gap: { top: 0.1, bottom: 0.19 } });
    // a little breathing room after the last candle; panning into the future is capped
    chart.setOffsetRightDistance(RIGHT_MARGIN);
    chart.setMaxOffsetRightDistance(RIGHT_MARGIN + 60);
    chart.subscribeAction('onVisibleRangeChange', () => {
      const c = chartRef.current;
      const list = c ? c.getDataList() : [];
      if (!list.length) return;
      const vr = c.getVisibleRange();
      const at = i => list[Math.max(0, Math.min(list.length - 1, i))].timestamp;
      const from = at(vr.realFrom + 1), to = at(vr.realTo - 1);
      visibleRef.current = { from, to };
      // a weekly/monthly candle carries its first day; at the right edge show the real last day
      const base = baseRef.current && baseRef.current.set.candles;
      const end = vr.realTo >= list.length && base && base.length ? base[base.length - 1].timestamp : to;
      const text = `${fmtDate(from, infoRef.current)} – ${fmtDate(end, infoRef.current)}`;
      setReadout(cur => (cur === text ? cur : text));
    });
    chartRef.current = chart;
    if (import.meta.env.DEV) window.__chart = chart; // dev-only debug handle
    return chart;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // draw base candles at a candle size
  const paint = iv => {
    const chart = chartRef.current, { set } = baseRef.current;
    const candles = deriveCandles(set.candles, iv, set.off);
    infoRef.current = { intraday: isIntraday(iv), off: set.off };
    shownIvRef.current = iv;
    const last = candles[candles.length - 1];
    const digits = last ? priceDigits(livePriceRef.current || last.close) : 2;
    chart.setPriceVolumePrecision(digits, 0);
    const top = candles.reduce((m, c) => Math.max(m, c.high), 0);
    const width = Math.max(58, Math.round(top.toFixed(digits).length * 7.4 + 20));
    if (width !== axisWidthRef.current) {
      axisWidthRef.current = width;
      chart.setStyles(chartStyles(themeChartRef.current, logScaleRef.current, width));
    }
    chart.applyNewData(candles, false);
    lastCandleRef.current = last ? { ...last } : null;
    extras.lastPrice = last ? last.close : null;
    setMeta({ currency: set.currency, exchange: set.exchange, count: candles.length, interval: iv });
  };

  // same stock, other candles: keep the same dates on screen, no reload, no dimming
  const repaint = iv => {
    stopMotion();
    const vis = shownWindow();
    paint(iv);
    if (vis) applyPose(poseFor(vis));
    else applyPose(poseFor(wantedWindow()));
  };

  useEffect(() => {
    buildChart();
    const el = containerRef.current;
    const wrap = el.parentElement;
    // The flex layout can hand the chart a fractional size (e.g. 416.5px). The
    // chart library rounds that differently in two places and can stop redrawing
    // a pane — so size the chart box ourselves, to whole pixels.
    const sizeToWrap = () => {
      const r = wrap.getBoundingClientRect();
      el.style.width = `${Math.floor(r.width)}px`;
      el.style.height = `${Math.floor(r.height)}px`;
    };
    sizeToWrap();
    let lastW = 0;
    const ro = new ResizeObserver(() => {
      sizeToWrap();
      const c = chartRef.current;
      if (!c) return;
      c.resize();
      const w = Math.floor(wrap.getBoundingClientRect().width);
      // keep showing the same dates when the width changes
      if (w !== lastW && baseRef.current && c.getDataList().length && !motionRef.current) applyPose(poseFor(wantedWindow()));
      lastW = w;
    });
    ro.observe(wrap);

    // ----- trackpad and wheel -----
    // Fingers sideways move, up/down or pinch zoom — decided once per gesture. All
    // events feed ONE movement that draws once per frame and glides to a stop.
    const gesture = createGesture();
    let pan = 0, raf = 0, prev = 0;

    const frame = now => {
      raf = 0;
      const c = chartRef.current;
      if (!c || !c.getDataList().length) { pan = 0; zoomToRef.current = null; return; }
      const dt = Math.min(50, now - prev || 16); prev = now;
      if (pan) { c.scrollByDistance(pan, 0); pan = 0; }
      if (zoomToRef.current) {
        const { bar: zoomTo, anchor } = zoomToRef.current;
        const pose = readPose();
        const k = 1 - Math.exp(-dt / 55);
        const bar = Math.abs(Math.log(zoomTo / pose.bar)) < 0.004 ? zoomTo : pose.bar * Math.pow(zoomTo / pose.bar, k);
        // newest candle on screen → it stays exactly where it is; else the right-hand date stays
        // (measured once, at the start: re-reading it every frame would add up rounding errors)
        const hidden = anchor.hidden <= 0.5 ? anchor.hidden * anchor.bar / bar : anchor.hidden;
        applyPose({ bar, hidden });
        if (bar === zoomTo) zoomToRef.current = null;
      }
      if (zoomToRef.current != null) raf = requestAnimationFrame(frame);
    };
    const kick = () => {
      if (!raf) { prev = performance.now(); raf = requestAnimationFrame(frame); }
      settleSoon();
      setCustomView(true);
    };
    kickRef.current = kick;

    const onWheel = e => {
      const c = chartRef.current;
      if (!c || !c.getDataList().length) return;
      e.preventDefault();    // also stops the browser's swipe-back and page zoom
      e.stopPropagation();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 120 : 1;
      let dx = e.deltaX * unit, dy = e.deltaY * unit;
      if (e.shiftKey && !dx) { dx = dy; dy = 0; } // shift + mouse wheel moves sideways
      const mode = gesture(dx, dy, e.ctrlKey, performance.now());
      if (!mode) return;
      const gliding = zoomToRef.current, wish = zoomWishRef.current;
      stopMotion();
      if (mode === 'pan') { pan -= dx; kick(); return; }
      const now = gliding ? gliding.bar : c.getBarSpace();
      const wanted = (wish || now) * zoomFactor(dy, e.ctrlKey);
      const next = Math.max(minBar(), Math.min(MAX_BAR_PX, wanted));
      // the older candles are still on their way: go on zooming when they land
      if (wanted < next && baseRef.current && !baseRef.current.set.full) { zoomWishRef.current = Math.max(0.05, wanted); setCustomView(true); }
      if (!gliding && Math.abs(next / now - 1) < 1e-4) return;
      zoomToRef.current = { bar: next, anchor: gliding ? gliding.anchor : readPose() };
      kick();
    };
    el.addEventListener('wheel', onWheel, { capture: true, passive: false });

    // dragging with the mouse
    let down = null;
    const onDown = () => { stopMotion(); down = visibleRef.current; };
    const onUp = () => {
      const v = visibleRef.current;
      if (down && v && (v.from !== down.from || v.to !== down.to)) { setCustomView(true); settleSoon(); }
      down = null;
    };
    el.addEventListener('pointerdown', onDown);
    window.addEventListener('pointerup', onUp);
    return () => {
      cancelAnimationFrame(raf);
      stopMotion();
      clearTimeout(settleTimerRef.current);
      ro.disconnect();
      el.removeEventListener('wheel', onWheel, { capture: true });
      el.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      if (containerRef.current) dispose(containerRef.current);
      chartRef.current = null;
      baseRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildChart]);

  // ----- data -----

  const effInterval = interval !== 'auto' ? interval : (view.iv || autoInterval(range, plotWidth()));
  const baseIv = baseInterval(effInterval);
  const effRef = useRef(effInterval);
  effRef.current = effInterval;

  useEffect(() => {
    if (!symbol || !chartRef.current) return;
    let cancelled = false, timer, dimTimer, warmTimer;
    const key = storeKey(symbol, baseIv, prePost);
    const sameStock = () => baseRef.current && baseRef.current.symbol === symbol;
    const mine = () => !cancelled && chartRef.current && baseRef.current && baseRef.current.key === key;

    const showSet = (set, saved) => {
      const fresh = !sameStock();
      if (fresh) {
        if (!buildChart()) return;
        visibleRef.current = null;
      }
      baseRef.current = { key, symbol, iv: baseIv, set };
      if (fresh) {
        paint(effRef.current);
        applyPose(poseFor(wantedWindow()));
        for (const d of saved || []) {
          const id = chartRef.current.createOverlay({
            name: d.name, points: d.points, ...(d.styles ? { styles: d.styles } : {}), ...overlayEvents()
          });
          if (id) overlaysRef.current.set(id, d.key ? d : { ...d, key: genKey() });
        }
        if (saved) drawingsForRef.current = symbol;
        else {
          setToast('⚠ Your saved lines could not load. New lines will not be saved until you reopen this stock.');
          setTimeout(() => setToast(null), 6000);
        }
        drawAlertLines();
      } else {
        // e.g. hourly → daily: start from the same dates, then slide to the new range
        const vis = shownWindow();
        paint(effRef.current);
        const start = vis && poseFor(vis);
        if (start && start.count >= 12) { applyPose(start); slideTo(wantedWindow()); }
        else applyPose(poseFor(wantedWindow()));
      }
      setCustomView(Boolean(viewRef.current.window));
    };

    // swap in more/newer candles without moving the view
    const updateSet = set => {
      if (!mine()) return;
      const moving = Boolean(motionRef.current), pose = readPose(), wish = zoomWishRef.current;
      baseRef.current = { ...baseRef.current, set };
      paint(shownIvRef.current);
      applyPose(pose);
      if (wish) {
        zoomWishRef.current = null;
        zoomToRef.current = { bar: Math.max(minBar(), wish), anchor: pose };
        kickRef.current();
      } else if (moving) slideTo(wantedWindow());
      else if (!viewRef.current.window && !customViewRef.current) applyPose(poseFor(wantedWindow()));
    };

    const refresh = async () => {
      if (!mine()) return;
      const next = await refreshSet(baseRef.current.set, symbol, baseIv, prePost);
      if (!mine()) return;
      baseRef.current = { ...baseRef.current, set: next };
      // only new/changed candles: zoom, position and lines stay exactly as they are
      const lastTs = lastCandleRef.current ? lastCandleRef.current.timestamp : 0;
      for (const c of deriveCandles(next.candles, shownIvRef.current, next.off)) {
        if (c.timestamp >= lastTs) { chartRef.current.updateData(c); lastCandleRef.current = { ...c }; }
      }
    };

    const open = async () => {
      try {
        const have = getSet(key);
        const switchingStock = !sameStock();
        if (switchingStock) { setBusy(true); setEditor(null); }
        dimTimer = setTimeout(() => setSwitching(true), switchingStock ? 250 : 900); // most loads finish before this
        const [set, saved] = await Promise.all([
          have || loadRange(symbol, viewRef.current.range, viewRef.current.window, baseIv, prePost),
          // after any save in progress, so we never read back an older version; null = failed
          switchingStock ? flushSave().then(() => api.getDrawings(symbol)).catch(() => api.getDrawings(symbol)).catch(() => null) : null
        ]);
        if (cancelled) return;
        if (!set.candles.length) throw new Error('Yahoo has no candles for it');
        setError(null); setFailed(null);
        showSet(set, saved);
        if (have && Date.now() - have.ts > 30000) refresh().catch(() => {});
        if (!set.full) {
          loadFull(symbol, baseIv, prePost).then(full => {
            if (!mine()) return;
            const short = baseRef.current.set.candles.length < full.candles.length;
            if (short) updateSet(full); else baseRef.current.set = full;
          }).catch(() => { /* the visible range is there; try again on the next visit */ });
        }
        // the other kinds of candles, so the range buttons answer at once
        warmTimer = setTimeout(async () => {
          for (const iv of ['1d', '60m', '15m', '5m']) {
            if (cancelled) return;
            if (iv !== baseIv) await loadFull(symbol, iv, prePost).catch(() => {});
          }
        }, 1500);
      } catch (e) {
        if (cancelled) return;
        if (sameStock()) setError(e.message);
        else { buildChart(); setReadout(null); setMeta(null); setError(null); setFailed({ symbol, message: e.message }); }
      } finally {
        clearTimeout(dimTimer);
        if (!cancelled) { setBusy(false); setSwitching(false); }
      }
    };

    // the right candles are already on screen (only the lines above changed) → nothing to load
    // e.g. back again before the other stock arrived: end its "loading" look
    if (baseRef.current && baseRef.current.key === key) { setBusy(false); setSwitching(false); } else open();
    timer = setInterval(() => (mine() ? refresh().then(() => setError(null)) : open()).catch?.(e => { if (!cancelled) setError(e.message); }), 60 * 1000);
    return () => { cancelled = true; clearInterval(timer); clearTimeout(dimTimer); clearTimeout(warmTimer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, baseIv, prePost, reloadN]);

  // other candle size from the same data (daily ↔ weekly ↔ monthly): instant
  useEffect(() => {
    const b = baseRef.current;
    if (b && b.symbol === symbol && b.iv === baseIv && shownIvRef.current !== effInterval) repaint(effInterval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effInterval, symbol, baseIv]);

  // a range button: slide there. Runs after the two effects above.
  const [picked, setPicked] = useState(0);
  const pickRange = r => {
    clearTimeout(settleTimerRef.current);
    setCustomView(false);
    onView({ range: r, iv: null, window: null });
    setPicked(n => n + 1);
  };
  useEffect(() => {
    const b = baseRef.current;
    if (picked && b && b.symbol === symbol && b.iv === baseIv) slideTo(wantedWindow());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked]);

  // Re-skin the chart when the app theme changes
  useEffect(() => {
    extras.muted = theme === 'light' ? '#5f6874' : '#8b949e';
    if (chartRef.current) chartRef.current.setStyles(chartStyles(theme, logScale, axisWidthRef.current));
  }, [theme, logScale]);

  // Keep the last candle in sync with the live quote so chart and watchlist always match.
  // In ETH mode with intraday candles, the last candle tracks the extended-hours trade.
  useEffect(() => {
    const chart = chartRef.current;
    const last = lastCandleRef.current;
    const base = baseRef.current;
    // while a switch is loading, the chart still holds the previous stock
    if (!chart || !last || !base || base.symbol !== symbol) return;
    const price = prePost && infoRef.current.intraday && extPrice != null ? extPrice : livePrice;
    if (price == null) return;
    const withPrice = c => ({ ...c, close: price, high: Math.max(c.high, price), low: Math.min(c.low, price) });
    lastCandleRef.current = withPrice(last);
    extras.lastPrice = price;
    chart.updateData({ ...lastCandleRef.current });
    // the daily candles behind a weekly/monthly chart must know the price too
    const list = base.set.candles;
    if (list.length) base.set = { ...base.set, candles: [...list.slice(0, -1), withPrice(list[list.length - 1])] };
  }, [symbol, livePrice, extPrice, prePost, meta]);

  const startTool = (name) => {
    if (!chartRef.current) return;
    setActiveTool(name);
    chartRef.current.createOverlay({ name, ...overlayEvents() });
  };

  // ----- active-alert lines (dashed, alert-only color, not saved as drawings) -----

  const drawAlertLines = useCallback(() => {
    const chart = chartRef.current;
    if (!chart || !lastCandleRef.current || draggingAlertRef.current) return;
    if (!baseRef.current || baseRef.current.symbol !== symbolRef.current) return; // previous stock still on screen
    for (const id of alertOverlayIdsRef.current) chart.removeOverlay({ id });
    alertOverlayIdsRef.current = [];
    for (const a of alertsRef.current) {
      if (a.drawing_key) continue; // linked to a user drawing — that line IS the marker
      const id = chart.createOverlay({
        name: 'horizontalStraightLine',
        points: [{ timestamp: lastCandleRef.current.timestamp, value: a.price }],
        styles: {
          line: { color: ALERT_LINE_COLOR, size: 1, style: 'dashed', dashedValue: [6, 4] },
          point: { color: ALERT_LINE_COLOR, borderColor: 'rgba(255,69,181,.3)' },
          text: { backgroundColor: ALERT_LINE_COLOR }
        },
        onPressedMoveStart: () => { draggingAlertRef.current = true; return true; },
        // drag the line → move the alert to the new price
        onPressedMoveEnd: async e => {
          draggingAlertRef.current = false;
          const raw = e.overlay.points[0] && e.overlay.points[0].value;
          if (!(raw > 0)) return true;
          const price = roundPrice(raw);
          const lp = livePriceRef.current;
          const condition = lp != null ? (price >= lp ? 'above' : 'below') : undefined;
          try {
            await cbRef.current.onUpdateAlert(a.id, { price, condition });
            setToast(`🔔 Alert moved: ${symbolRef.current} ${condition === 'below' ? '≤' : '≥'} ${price}`);
          } catch (err) {
            setToast(`⚠ ${err.message}`);
          }
          setTimeout(() => setToast(null), 3000);
          return true;
        },
        onRightClick: () => true
      });
      if (id) alertOverlayIdsRef.current.push(id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // redraw only when alert CONTENT changes (not array identity) or after a dataset loads
  const alertsSig = JSON.stringify((alertLines || []).map(a => [a.id, a.price, a.drawing_key || 0]));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { drawAlertLines(); }, [drawAlertLines, alertsSig, meta]);

  const clearDrawings = () => {
    if (!chartRef.current || !overlaysRef.current.size) return;
    const n = overlaysRef.current.size;
    if (!confirm(`Delete ${n === 1 ? 'the line' : `all ${n} lines`} on ${symbol}, with their alerts?`)) return;
    // drop alerts linked to the drawings being cleared
    if (onDeleteAlert) {
      for (const entry of overlaysRef.current.values()) {
        const linked = linkedAlertFor(entry.key);
        if (linked) onDeleteAlert(linked.id).catch(() => {});
      }
    }
    chartRef.current.removeOverlay();
    overlaysRef.current.clear();
    alertOverlayIdsRef.current = [];
    scheduleSave();
    drawAlertLines(); // alert lines are not user drawings — put them back
  };

  // 🔔 toggle on a horizontal line: create/remove an alert bound to the line
  const toggleLineAlert = async () => {
    if (!editor || !editor.entryKey) return;
    const linked = linkedAlertFor(editor.entryKey);
    try {
      if (linked) {
        await onDeleteAlert(linked.id);
        setToast('🔕 Line alert removed');
      } else {
        const entry = overlaysRef.current.get(editor.id);
        const raw = entry && entry.points[0] && entry.points[0].value;
        if (!(raw > 0)) return;
        const price = roundPrice(raw);
        const lp = livePriceRef.current;
        const condition = lp != null && price < lp ? 'below' : 'above';
        await onCreateAlert(condition, price, editor.entryKey);
        setToast(`🔔 Alert on line: ${symbol} ${condition === 'above' ? '≥' : '≤'} ${price}`);
      }
    } catch (e) {
      setToast(`⚠ ${e.message}`);
    }
    setTimeout(() => setToast(null), 3000);
  };

  // ----- right-click → price alert -----

  const onChartContextMenu = e => {
    e.preventDefault();
    const chart = chartRef.current;
    if (!chart || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const point = chart.convertFromPixel(
      { x: e.clientX - rect.left, y: e.clientY - rect.top },
      { paneId: 'candle_pane' }
    );
    const price = point && point.value;
    if (!(price > 0)) return;
    const rounded = roundPrice(price);
    setAlertMenu({
      x: Math.min(e.clientX, window.innerWidth - 250),
      y: Math.min(e.clientY, window.innerHeight - 100),
      price: rounded
    });
  };

  useEffect(() => {
    if (!alertMenu) return;
    const close = () => setAlertMenu(null);
    const onKey = e => { if (e.key === 'Escape') setAlertMenu(null); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', onKey); };
  }, [alertMenu]);

  const createAlertAt = async condition => {
    const price = alertMenu.price;
    setAlertMenu(null);
    try {
      await onCreateAlert(condition, price);
      setToast(`🔔 Alert set: ${symbol} ${condition === 'above' ? '≥' : '≤'} ${price}`);
    } catch (e) {
      setToast(`⚠ ${e.message}`);
    }
    setTimeout(() => setToast(null), 3000);
  };

  return (
    <div className="chart-panel">
      <div className="chart-toolbar">
        {readout && <span className="range-readout">{readout}</span>}
        <Menu
          title="Time range" options={RANGE_OPTIONS} onPick={pickRange}
          value={customView ? null : range} label={customView ? 'Custom' : range === 'ALL' ? 'All' : range}
        />
        <Menu
          title="Candle size" options={CANDLE_OPTIONS} value={interval}
          onPick={iv => onView({ interval: iv, iv: null })}
          label={interval === 'auto' ? <>{CANDLE_NAMES[effInterval]} <small>auto</small></> : CANDLE_NAMES[interval]}
        />
        <button
          className={`tool-btn ${logScale ? 'active' : ''}`} aria-pressed={logScale}
          title="Logarithmic price axis: equal % moves look equal. Click to switch."
          onClick={() => setLogScale(v => !v)}
        >Log</button>
        {isIntraday(effInterval) && (
          <button
            className={`tool-btn ${prePost ? 'active' : ''}`} aria-pressed={prePost}
            title="Show pre-market and after-hours candles"
            onClick={() => setPrePost(p => !p)}
          >☾ Extended</button>
        )}
        <span className="tb-sep" />
        <div className="tools" role="group" aria-label="Drawing tools">
          {TOOLS.map(t => (
            <button key={t.key} className={`tool-btn icon ${activeTool === t.key ? 'active' : ''}`} title={t.name} aria-label={t.name} onClick={() => startTool(t.key)}>{t.icon}</button>
          ))}
          <button className="tool-btn icon danger" title="Delete all lines on this stock" aria-label="Delete all lines on this stock" onClick={clearDrawings}>{icon('M2.5 4.5h11M6 4.5V2.8h4v1.7M4 4.5l.7 9h6.6l.7-9M6.7 7v4M9.3 7v4')}</button>
        </div>
        {meta && <div className="chart-meta">{meta.exchange} · {meta.currency}</div>}
      </div>
      {editor && (
        <div className="draw-editor">
          <span className="de-title">✏ {editor.name.replace(/([A-Z])/g, ' $1').replace('Line', 'line').toLowerCase()}</span>
          {editor.singlePoint && (
            <label className="de-field">
              Price
              <input
                key={editor.id}
                type="number" step="any"
                defaultValue={editor.price != null ? Number(editor.price.toFixed(4)) : ''}
                onBlur={e => applyDrawPrice(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { applyDrawPrice(e.target.value); e.target.blur(); } }}
              />
            </label>
          )}
          <span className="de-field">
            Color
            <span className="de-swatches">
              {DRAW_COLORS.map(c => (
                <button key={c} className={`de-swatch ${editor.color === c ? 'active' : ''}`} style={{ background: c }} onClick={() => applyDrawStyle({ color: c })} />
              ))}
            </span>
          </span>
          <span className="de-field">
            Weight
            {DRAW_WEIGHTS.map(w => (
              <button key={w} className={`tool-btn ${editor.size === w ? 'active' : ''}`} onClick={() => applyDrawStyle({ size: w })}>{w}</button>
            ))}
          </span>
          <span className="de-field">
            <button className={`tool-btn ${editor.lineStyle === 'solid' ? 'active' : ''}`} onClick={() => applyDrawStyle({ lineStyle: 'solid' })}>Solid</button>
            <button className={`tool-btn ${editor.lineStyle === 'dashed' ? 'active' : ''}`} onClick={() => applyDrawStyle({ lineStyle: 'dashed' })}>Dashed</button>
          </span>
          {editor.singlePoint && (() => {
            const linked = linkedAlertFor(editor.entryKey);
            return (
              <>
                <button
                  className={`tool-btn ${linked ? 'linked-on' : ''}`}
                  title={linked ? `Alert active at ${linked.price} — click to remove` : 'Notify me when the price touches this line (the alert follows the line when dragged)'}
                  onClick={toggleLineAlert}
                >{linked ? `🔔 Alert @ ${linked.price}` : '🔔 Alert'}</button>
                {priceAction && (
                  <button
                    className="tool-btn"
                    title={priceAction.title}
                    onClick={() => {
                      const entry = overlaysRef.current.get(editor.id);
                      const raw = entry && entry.points[0] && entry.points[0].value;
                      if (raw > 0) priceAction.run(roundPrice(raw));
                    }}
                  >{priceAction.button}</button>
                )}
              </>
            );
          })()}
          <button className="tool-btn" onClick={duplicateDrawing}>⧉ Duplicate</button>
          <button className="tool-btn danger" onClick={deleteDrawing}>🗑 Delete</button>
          <button className="icon-btn" title="Close" onClick={() => setEditor(null)}>✕</button>
        </div>
      )}
      {error && <div className="chart-error">⚠ {error}</div>}
      <div className="chart-wrap">
        <div ref={containerRef} className={`chart-container ${busy ? 'busy' : ''} ${switching ? 'switching' : ''}`} onContextMenu={onChartContextMenu} />
        {failed && failed.symbol === symbol && !switching && (
          <div className="chart-failed">
            <b>No chart data for {symbol}</b>
            <span>{failed.message}</span>
            <button className="scan-btn" onClick={() => setReloadN(n => n + 1)}>Try again</button>
          </div>
        )}
        {switching && (
          <div className="chart-loading">
            <span className="tg-spinner" /> Loading {symbol}…
          </div>
        )}
      </div>
      {alertMenu && (
        <div className="ctx-menu" style={{ left: alertMenu.x, top: alertMenu.y }} onMouseDown={e => e.stopPropagation()}>
          {(livePrice == null || alertMenu.price >= livePrice
            ? ['above', 'below']
            : ['below', 'above']
          ).map(cond => (
            <div key={cond} className="ctx-item" onClick={() => createAlertAt(cond)}>
              🔔 Alert when {cond === 'above' ? 'crosses above' : 'drops below'} <b>{alertMenu.price}</b>
            </div>
          ))}
          {priceAction && (
            <div className="ctx-item" onClick={() => { const p = alertMenu.price; setAlertMenu(null); priceAction.run(p); }}>
              {priceAction.menu} <b>{alertMenu.price}</b>…
            </div>
          )}
        </div>
      )}
      {toast && <div className="chart-toast">{toast}</div>}
      <div className="chart-hint">Two fingers sideways to move · up/down or pinch to zoom · right-click the chart to set a price alert · click a drawing to edit it</div>
    </div>
  );
}
