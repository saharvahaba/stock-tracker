import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// klinecharts 9.8: Canvas.update() compares the requested size with the size it
// measured on its last draw. On a mismatch it only sets the CSS size and waits
// for a ResizeObserver event to redraw. When that event never comes (a 1px
// rounding difference, a size that is already applied) the canvas is never
// drawn again — one pane freezes while the others keep moving. Make it resize
// and redraw itself immediately instead of waiting.
const klinechartsCanvasFix = () => ({
  // the browser caches the patched library for a year under a key made from this name:
  // change the name whenever a patch below changes
  name: 'klinecharts-patches-3',
  enforce: 'pre',
  transform(code, id) {
    if (!id.includes('klinecharts') || !code.includes('_supportedDevicePixelContentBox')) return null;
    const re = /if \(!this\._supportedDevicePixelContentBox\) \{(\s*)var pixelRatio = getPixelRatio\(this\._element\);/;
    if (!re.test(code)) { this.warn('klinecharts canvas fix: pattern not found — library version changed?'); return null; }
    // the library also refuses candles narrower than 1px, so zooming out on daily
    // candles gets stuck after ~3 years — allow the whole history to fit
    const min = /(BarSpaceLimitConstants = \{\s*MIN: )1,/;
    if (!min.test(code)) this.warn('klinecharts zoom limit: pattern not found — library version changed?');
    // …and it rounds a 2px candle body down to 1px, the width of the wick, so candles
    // turn into plain lines too early — keep the 2px body
    const body = 'if (gapBarSpace % 2 === 0) {';
    if (!code.includes(body)) this.warn('klinecharts candle body: pattern not found — library version changed?');
    return {
      code: code
        .replace(body, 'if (gapBarSpace % 2 === 0 && gapBarSpace > 2) {')
        .replace(re, 'if (true) { /* patched: redraw now, never wait for ResizeObserver */$1var pixelRatio = getPixelRatio(this._element);')
        .replace(min, '$10.04,'),
      map: null
    };
  }
});

const api = `http://127.0.0.1:${process.env.API_PORT || 3001}`;

export default defineConfig({
  plugins: [klinechartsCanvasFix(), react()],
  optimizeDeps: { exclude: ['klinecharts'] }, // let the plugin above see the real module in dev
  resolve: { dedupe: ['react', 'react-dom'] }, // the optional add-on (src/addon.js) uses the same copy
  server: {
    port: 5173,
    fs: { allow: ['.', '../private'].map(p => fileURLToPath(new URL(p, import.meta.url))) },
    proxy: {
      '/api': api,
      '/auth': api
    }
  }
});
