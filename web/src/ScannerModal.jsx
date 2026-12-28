import { useState } from 'react';
import { api } from './api';
import { Logo } from './symbolMeta';

const SECTORS = ['', 'Technology', 'Healthcare', 'Financial Services', 'Consumer Cyclical', 'Consumer Defensive',
  'Industrials', 'Energy', 'Basic Materials', 'Real Estate', 'Utilities', 'Communication Services'];

const CAP_OPTIONS = [
  { label: 'Any', min: 0, max: 0 },
  { label: 'Mega (>200B)', min: 200e9, max: 0 },
  { label: 'Large (10B-200B)', min: 10e9, max: 200e9 },
  { label: 'Mid (2B-10B)', min: 2e9, max: 10e9 },
  { label: 'Small (300M-2B)', min: 300e6, max: 2e9 },
  { label: 'Micro (<300M)', min: 0, max: 300e6 }
];

const SORTS = [
  { label: 'Market Cap', field: 'intradaymarketcap' },
  { label: '% Change', field: 'percentchange' },
  { label: 'Volume', field: 'dayvolume' },
  { label: 'Price', field: 'intradayprice' }
];

const fmtCompact = n => {
  if (n == null) return '—';
  const units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  for (const [v, u] of units) if (n >= v) return `${(n / v).toFixed(n >= 10 * v ? 1 : 2)}${u}`;
  return String(n);
};
const fmt = n => (n == null ? '—' : Number(n).toLocaleString(undefined, { maximumFractionDigits: 2, minimumFractionDigits: 2 }));

export default function ScannerModal({ open, onClose, onSelectSymbol, onAddToWatchlist }) {
  const [region, setRegion] = useState('us');
  const [sector, setSector] = useState('');
  const [capIdx, setCapIdx] = useState(0);
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [minChg, setMinChg] = useState('');
  const [minVol, setMinVol] = useState('');
  const [sortField, setSortField] = useState('intradaymarketcap');
  const [sortType, setSortType] = useState('DESC');
  const [rows, setRows] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  if (!open) return null;

  const scan = async e => {
    if (e) e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const cap = CAP_OPTIONS[capIdx];
      const results = await api.screener({
        region,
        sector: sector || undefined,
        minCap: cap.min || undefined,
        maxCap: cap.max || undefined,
        minPrice: parseFloat(minPrice) || undefined,
        maxPrice: parseFloat(maxPrice) || undefined,
        minChg: minChg === '' ? undefined : parseFloat(minChg),
        minVol: parseFloat(minVol) ? parseFloat(minVol) * 1e6 : undefined,
        sortField,
        sortType,
        size: 50
      });
      setRows(results);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal scanner-modal">
        <div className="modal-header">
          <span className="panel-title">Stock Scanner</span>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>

        <form className="scanner-filters" onSubmit={scan}>
          <label>Region
            <select value={region} onChange={e => setRegion(e.target.value)}>
              <option value="us">🇺🇸 US</option>
              <option value="il">🇮🇱 Israel</option>
            </select>
          </label>
          <label>Sector
            <select value={sector} onChange={e => setSector(e.target.value)}>
              {SECTORS.map(s => <option key={s} value={s}>{s || 'Any'}</option>)}
            </select>
          </label>
          <label>Market Cap
            <select value={capIdx} onChange={e => setCapIdx(Number(e.target.value))}>
              {CAP_OPTIONS.map((c, i) => <option key={c.label} value={i}>{c.label}</option>)}
            </select>
          </label>
          <label>Price $
            <span className="range-inputs">
              <input type="number" step="any" placeholder="min" value={minPrice} onChange={e => setMinPrice(e.target.value)} />
              <input type="number" step="any" placeholder="max" value={maxPrice} onChange={e => setMaxPrice(e.target.value)} />
            </span>
          </label>
          <label>Chg % today ≥
            <input type="number" step="any" placeholder="e.g. 3" value={minChg} onChange={e => setMinChg(e.target.value)} />
          </label>
          <label>Volume ≥ (M)
            <input type="number" step="any" placeholder="e.g. 1" value={minVol} onChange={e => setMinVol(e.target.value)} />
          </label>
          <label>Sort by
            <span className="range-inputs">
              <select value={sortField} onChange={e => setSortField(e.target.value)}>
                {SORTS.map(s => <option key={s.field} value={s.field}>{s.label}</option>)}
              </select>
              <select value={sortType} onChange={e => setSortType(e.target.value)}>
                <option value="DESC">↓</option>
                <option value="ASC">↑</option>
              </select>
            </span>
          </label>
          <button type="submit" className="scan-btn" disabled={loading}>{loading ? 'Scanning…' : 'Scan'}</button>
        </form>

        {error && <div className="chart-error">⚠ {error}</div>}

        {rows && (
          <div className="scanner-results">
            <div className="sc-row sc-head">
              <span className="sc-tick">Ticker</span>
              <span className="sc-name">Company</span>
              <span className="sc-sector">Exchange</span>
              <span className="sc-num">MCap</span>
              <span className="sc-num">Price</span>
              <span className="sc-num">Chg %</span>
              <span className="sc-num">Volume</span>
              <span className="sc-add" />
            </div>
            {rows.length === 0 && <div className="empty">No matches — loosen the filters</div>}
            {rows.map(r => (
              <div key={r.symbol} className="sc-row" onClick={() => { onSelectSymbol(r.symbol, r.name); onClose(); }}>
                <span className="sc-tick"><Logo symbol={r.symbol} size={18} /> {r.symbol}</span>
                <span className="sc-name">{r.name}</span>
                <span className="sc-sector">{r.sector || r.exchange || '—'}</span>
                <span className="sc-num">{fmtCompact(r.marketCap)}</span>
                <span className="sc-num">{fmt(r.price)}</span>
                <span className={`sc-num ${r.changePercent >= 0 ? 'up' : 'down'}`}>{r.changePercent != null ? `${r.changePercent >= 0 ? '+' : ''}${fmt(r.changePercent)}%` : '—'}</span>
                <span className="sc-num">{fmtCompact(r.volume)}</span>
                <span className="sc-add">
                  <button className="add-btn" title="Add to current watchlist" onClick={e => { e.stopPropagation(); onAddToWatchlist(r.symbol, r.name); }}>＋</button>
                </span>
              </div>
            ))}
          </div>
        )}
        {!rows && !error && <div className="empty" style={{ padding: '18px 4px' }}>Set filters and hit <b>Scan</b> — e.g. US · Chg % ≥ 3 · Volume ≥ 1M for today's movers.</div>}
      </div>
    </div>
  );
}
