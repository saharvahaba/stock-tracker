import { useEffect, useState } from 'react';
import { api } from './api';
import { Logo } from './symbolMeta';
import { priceDigits } from './chartMath';

const fmt = (n, d = 2) => (n == null || Number.isNaN(Number(n)) ? '—' : Number(n).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d }));

const PROVIDERS = [
  { key: 'ibkr', name: 'Interactive Brokers', icon: 'IBKR', color: '#d81222', live: true, ownerOnly: true, desc: 'Your live accounts and positions (view only), via TWS or IB Gateway' },
  { key: 'manual', name: 'Manual Portfolio', icon: '📋', color: '#2f81f7', live: true, desc: 'Any broker — enter or import your holdings, get live P&L' },
  { key: 'onezero', name: 'One Zero', icon: '1Z', color: '#7c4dff', live: false, desc: 'No public API yet — use Manual Portfolio meanwhile' },
  { key: 'fmr', name: 'FMR', icon: 'FMR', color: '#00897b', live: false, desc: 'No public API yet — use Manual Portfolio meanwhile' },
  { key: 'colmex', name: 'Colmex Pro', icon: 'CLX', color: '#e65100', live: false, desc: 'No public API — CSV export → Manual Portfolio works today (MT4 bridge possible on request)' }
];

function ManualPortfolio({ onSelectSymbol, onClose }) {
  const [rows, setRows] = useState(null);
  const [symbol, setSymbol] = useState('');
  const [quantity, setQuantity] = useState('');
  const [avgCost, setAvgCost] = useState('');
  const [csvOpen, setCsvOpen] = useState(false);
  const [csv, setCsv] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = () => api.manualList().then(setRows).catch(e => setMsg(e.message));
  useEffect(() => {
    load();
    const t = setInterval(load, 15 * 1000);
    return () => clearInterval(t);
  }, []);

  const add = async e => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      await api.manualAdd(symbol, Number(quantity), Number(avgCost));
      setSymbol(''); setQuantity(''); setAvgCost('');
      load();
    } catch (err) { setMsg(err.message); } finally { setBusy(false); }
  };

  const runImport = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api.manualImport(csv);
      setMsg(`Imported ${r.added.length} holdings${r.skipped.length ? ` · skipped: ${r.skipped.join(', ')}` : ''}`);
      setCsv(''); setCsvOpen(false);
      load();
    } catch (err) { setMsg(err.message); } finally { setBusy(false); }
  };

  // totals in US dollars; agorot, pence and other currencies are converted first
  const priced = (rows || []).filter(r => r.usdRate && r.marketValue != null);
  const unpriced = (rows || []).filter(r => !priced.includes(r)).map(r => r.symbol);
  const totals = priced.reduce((t, r) => ({
    value: t.value + r.marketValue * r.usdRate,
    pnl: t.pnl + r.unrealizedPNL * r.usdRate,
    cost: t.cost + r.avgCost * r.quantity * r.usdRate
  }), { value: 0, pnl: 0, cost: 0 });

  return (
    <>
      <form className="alert-form" onSubmit={add}>
        <input className="alert-sym-input" placeholder="Symbol" value={symbol} onChange={e => setSymbol(e.target.value.toUpperCase())} />
        <input type="number" step="any" min="0" placeholder="Quantity" value={quantity} onChange={e => setQuantity(e.target.value)} />
        <input type="number" step="any" min="0" placeholder="Avg cost" value={avgCost} onChange={e => setAvgCost(e.target.value)} />
        <button type="submit" disabled={busy || !symbol || !(Number(quantity) > 0)}>Add</button>
        <button type="button" className="link-btn" onClick={() => setCsvOpen(o => !o)}>📄 Import CSV</button>
      </form>

      {csvOpen && (
        <div className="csv-import">
          <textarea
            placeholder={'Paste your broker CSV export, e.g.:\nsymbol,quantity,avg cost\nAAPL,10,180.5\nTEVA.TA,100,3600'}
            value={csv} onChange={e => setCsv(e.target.value)} rows={5}
          />
          <button className="scan-btn" onClick={runImport} disabled={busy || !csv.trim()}>{busy ? 'Importing…' : 'Import'}</button>
        </div>
      )}
      {msg && <div className="test-result">{msg}</div>}

      {rows && rows.length > 0 && (
        <>
          <div className="broker-cards">
            <div className="broker-card"><div className="bc-label">Portfolio Value (USD)</div><div className="bc-value">{fmt(totals.value)}</div></div>
            <div className="broker-card"><div className="bc-label">Total Cost (USD)</div><div className="bc-value">{fmt(totals.cost)}</div></div>
            <div className="broker-card"><div className="bc-label">Unrealized P&L (USD)</div><div className={`bc-value ${totals.pnl >= 0 ? 'up' : 'down'}`}>{totals.pnl >= 0 ? '+' : ''}{fmt(totals.pnl)}</div></div>
          </div>
          {unpriced.length > 0 && <div className="test-result">⚠ Not in the totals (no price right now): {unpriced.join(', ')}</div>}
          <div className="broker-table">
            <div className="bt-row bt-head">
              <span className="bt-sym">Symbol</span>
              <span className="bt-num">Qty</span>
              <span className="bt-num">Avg Cost</span>
              <span className="bt-num">Price</span>
              <span className="bt-num">Value</span>
              <span className="bt-num">P&L</span>
              <span style={{ width: 20 }} />
            </div>
            {rows.map(r => (
              <div key={r.symbol} className="bt-row" onClick={() => { onSelectSymbol(r.symbol, r.name); onClose(); }}>
                <span className="bt-sym"><Logo symbol={r.symbol} size={18} /> {r.symbol}</span>
                <span className="bt-num">{Number(r.quantity).toLocaleString(undefined, { maximumFractionDigits: 6 })}</span>
                <span className="bt-num">{fmt(r.avgCost)}</span>
                <span className="bt-num">{fmt(r.price, r.price == null ? 2 : priceDigits(r.price))} <small>{r.currency || ''}</small></span>
                <span className="bt-num">{fmt(r.marketValue)}</span>
                <span className={`bt-num ${(r.unrealizedPNL || 0) >= 0 ? 'up' : 'down'}`}>{r.unrealizedPNL != null ? `${r.unrealizedPNL >= 0 ? '+' : ''}${fmt(r.unrealizedPNL)}` : '—'}</span>
                <button className="remove-btn" style={{ width: 20 }} title="Remove"
                  onClick={async e => { e.stopPropagation(); await api.manualDelete(r.symbol); load(); }}>✕</button>
              </div>
            ))}
          </div>
        </>
      )}
      {rows && rows.length === 0 && <div className="empty">Add your first holding above — works with any broker.</div>}
    </>
  );
}

export default function BrokerHub({ open, onClose, isOwner, initialView, onOpenIbkr, onSelectSymbol }) {
  const [view, setView] = useState('hub');

  useEffect(() => { if (open) setView(initialView || 'hub'); }, [open, initialView]);
  if (!open) return null;

  const setDefault = key => { try { localStorage.setItem('default-broker', key); } catch { /* */ } };
  const clearDefault = () => { try { localStorage.removeItem('default-broker'); } catch { /* */ } };

  return (
    <div className="modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal broker-modal">
        <div className="modal-header">
          {view !== 'hub' && <button className="icon-btn" title="Back to broker list" onClick={() => setView('hub')}>←</button>}
          <span className="panel-title">
            {view === 'hub' ? '💼 Broker Connections' : '📋 Manual Portfolio — any broker'}
          </span>
          {view !== 'hub' && <button className="link-btn" title="Choose a different broker" onClick={() => { clearDefault(); setView('hub'); }}>⇄ Switch broker</button>}
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>

        {view === 'hub' && (
          <div className="provider-grid">
            {PROVIDERS.map(p => {
              const usable = p.live && (!p.ownerOnly || isOwner);
              return (
                <button
                  key={p.key}
                  className={`provider-tile ${usable ? '' : 'disabled'}`}
                  onClick={() => {
                    if (!usable) return;
                    setDefault(p.key); // remembered — next 💼 click opens this broker directly
                    if (p.key === 'ibkr') { onClose(); onOpenIbkr(); }
                    else if (p.key === 'manual') setView('manual');
                  }}
                >
                  <span className="provider-icon" style={{ background: p.color }}>{p.icon}</span>
                  <span className="provider-name">{p.name}</span>
                  <span className="provider-desc">
                    {p.ownerOnly && !isOwner ? 'Runs on the site owner\'s machine' : p.desc}
                  </span>
                  <span className={`chip ${usable ? 'on' : 'off'}`}>{p.live ? (usable ? 'available' : 'unavailable') : 'coming soon'}</span>
                </button>
              );
            })}
          </div>
        )}

        {view === 'manual' && <ManualPortfolio onSelectSymbol={onSelectSymbol} onClose={onClose} />}
      </div>
    </div>
  );
}
