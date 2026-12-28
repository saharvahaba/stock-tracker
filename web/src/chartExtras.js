// Additions to the chart library: volume inside the price chart, price tags for lines.
import { registerIndicator, registerOverlay } from 'klinecharts';

// what the drawing code below needs to know about the chart on screen
export const extras = { muted: '#8b949e', lastPrice: null };

const VOLUME_SHARE = 0.17; // of the chart height, at the bottom
const short = n => { for (const [v, u] of [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) if (n >= v) return `${+(n / v).toFixed(n >= 10 * v ? 0 : 1)}${u}`; return String(Math.round(n)); };

registerIndicator({
  name: 'VOLUME_STRIP',
  shortName: '',
  zLevel: -1,      // behind the candles
  figures: [],     // nothing on the price scale: volume must not squeeze the candles
  calc: list => list.map(() => ({})),
  draw: ({ ctx, kLineDataList, visibleRange, bounding, barSpace, xAxis }) => {
    const from = Math.max(0, visibleRange.from), to = Math.min(kLineDataList.length, visibleRange.to);
    let max = 0;
    for (let i = from; i < to; i++) max = Math.max(max, kLineDataList[i].volume || 0);
    if (!max) return true; // currencies and some indices have no volume
    const room = Math.round(bounding.height * VOLUME_SHARE);
    // one path per color: fast even with thousands of candles
    for (const up of [true, false]) {
      ctx.beginPath();
      for (let i = from; i < to; i++) {
        const k = kLineDataList[i];
        if (!k.volume || (k.close >= k.open) !== up) continue;
        const h = Math.max(1, Math.round(k.volume / max * room));
        ctx.rect(xAxis.convertToPixel(i) - barSpace.halfGapBar, bounding.height - h, barSpace.gapBar, h);
      }
      ctx.fillStyle = up ? 'rgba(38,166,154,.42)' : 'rgba(239,83,80,.42)';
      ctx.fill();
    }
    ctx.font = '10px -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = extras.muted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`Vol ${short(max)}`, bounding.width - 4, bounding.height - room - 1);
    return true;
  }
});

const readableOn = hex => {
  const m = /^#(..)(..)(..)$/.exec(hex || '');
  if (!m) return '#fff';
  const [r, g, b] = m.slice(1).map(x => parseInt(x, 16));
  return (r * 299 + g * 587 + b * 114) / 1000 > 160 ? '#111' : '#fff';
};

// the library's horizontal line, plus a tag with its price that is always visible
registerOverlay({
  name: 'horizontalStraightLine',
  totalStep: 2,
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: true,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ coordinates, bounding }) => [{
    type: 'line',
    attrs: { coordinates: [{ x: 0, y: coordinates[0].y }, { x: bounding.width, y: coordinates[0].y }] }
  }],
  createYAxisFigures: ({ overlay, coordinates, bounding, precision, yAxis }) => {
    const value = overlay.points[0] && overlay.points[0].value;
    if (!coordinates.length || value == null) return [];
    let { y } = coordinates[0];
    if (y < 0 || y > bounding.height) return [];
    // never cover the blue tag with the current price: step aside
    if (extras.lastPrice != null && yAxis) {
      const py = yAxis.convertToPixel(extras.lastPrice);
      if (Math.abs(y - py) < 19) y = value >= extras.lastPrice ? py - 19 : py + 19;
    }
    const color = (overlay.styles && overlay.styles.line && overlay.styles.line.color) || '#f5a623';
    return [{
      type: 'text',
      ignoreEvent: true,
      attrs: { x: 0, y, text: value.toFixed(precision.price), align: 'left', baseline: 'middle' },
      styles: { style: 'fill', color: readableOn(color), backgroundColor: color, size: 11, borderSize: 0, borderRadius: 2, paddingLeft: 5, paddingRight: 5, paddingTop: 3, paddingBottom: 3 }
    }];
  }
});
