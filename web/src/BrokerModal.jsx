import { useEffect, useRef, useState } from 'react';
import { addon } from './addon';
import { api } from './api';
import { Logo } from './symbolMeta';

const fmt = (n, d = 2) => (n == null || Number.isNaN(Number(n)) ? '—' : Number(n).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d }));

const SUMMARY_CARDS = [
  { tag: 'NetLiquidation', label: 'Net Liquidation' },
  { tag: 'TotalCashValue', label: 'Cash' },
  { tag: 'DailyPnL', label: 'Daily P&L', pnl: true },
  { tag: 'UnrealizedPnL', label: 'Unrealized P&L', pnl: true },
  { tag: 'RealizedPnL', label: 'Realized P&L (today)', pnl: true },
  { tag: 'BuyingPower', label: 'Buying Power' },
  { tag: 'GrossPositionValue', label: 'Positions Value' }
];

const shortAcct = id => (id && id.length > 5 ? `…${id.slice(-4)}` : id);

const COLS = [
  { key: 'account', label: 'Acct', w: 70, allOnly: true, value: p => p.account, render: p => <span title={p.account}>{shortAcct(p.account)}</span> },
  { key: 'position', label: 'Qty', w: 80, value: p => p.position, render: p => fmt(p.position, 0) },
  { key: 'avgCost', label: 'Avg Px', w: 90, value: p => p.avgCost, render: p => fmt(p.avgCost) },
  { key: 'marketPrice', label: 'Mkt Px', w: 90, value: p => p.marketPrice, render: p => fmt(p.marketPrice) },
  { key: 'marketValue', label: 'Mkt Value', w: 110, value: p => p.marketValue, render: p => fmt(p.marketValue) },
  {
    key: 'unrealizedPNL', label: 'Unrl P&L', w: 110, value: p => p.unrealizedPNL,
    render: p => <span className={(p.unrealizedPNL || 0) >= 0 ? 'up' : 'down'}>{p.unrealizedPNL != null ? `${p.unrealizedPNL >= 0 ? '+' : ''}${fmt(p.unrealizedPNL)}` : '—'}</span>
  }
];

const loadJson = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};

export default function BrokerModal({ open, onClose, onSelectSymbol, onSwitchBroker }) {
  const [accounts, setAccounts] = useState(null);
  const [positions, setPositions] = useState(null);
  const [scope, setScope] = useState('ALL');
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [maximized, setMaximized] = useState(() => loadJson('broker-max', false));
  const [sort, setSort] = useState(() => loadJson('broker-sort', null));
  const [widths, setWidths] = useState(() => loadJson('broker-col-widths', {}));
  const resizingRef = useRef(null);

  useEffect(() => { try { localStorage.setItem('broker-max', JSON.stringify(maximized)); } catch { /* */ } }, [maximized]);
  useEffect(() => { try { localStorage.setItem('broker-sort', JSON.stringify(sort)); } catch { /* */ } }, [sort]);
  useEffect(() => { try { localStorage.setItem('broker-col-widths', JSON.stringify(widths)); } catch { /* */ } }, [widths]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        const [acct, pos] = await Promise.all([api.brokerAccount(), api.brokerPositions()]);
        if (cancelled) return;
        setAccounts(acct.accounts || {});
        setPositions(pos.positions || []);
        setError(null);
      } catch (e) {
        if (!cancelled) setError(e.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    const t = setInterval(load, 10 * 1000);
    return () => { cancelled = true; clearInterval(t); };
  }, [open]);

  if (!open) return null;

  // ----- column resize (drag the header edge) -----
  const startResize = (key, defaultW) => e => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = widths[key] || defaultW;
    const move = ev => setWidths(w => ({ ...w, [key]: Math.max(54, Math.min(300, startW + ev.clientX - startX)) }));
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); resizingRef.current = null; };
    resizingRef.current = key;
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  // ----- sorting -----
  const toggleSort = key => setSort(cur => {
    if (resizingRef.current) return cur; // ignore the click that ends a resize
    const firstDir = key === 'symbol' ? 'asc' : 'desc';
    if (!cur || cur.key !== key) return { key, dir: firstDir };
    if (cur.dir === firstDir) return { key, dir: firstDir === 'desc' ? 'asc' : 'desc' };
    return null;
  });
  const arrow = key => (sort && sort.key === key ? (sort.dir === 'desc' ? ' ↓' : ' ↑') : '');

  const acctIds = accounts ? Object.keys(accounts).sort() : [];
  const cardValue = tag => {
    if (!accounts) return null;
    if (scope === 'ALL') {
      let sum = 0, any = false, cur = 'USD';
      for (const id of acctIds) {
        const v = accounts[id] && accounts[id][tag];
        if (v && !Number.isNaN(Number(v.value))) { sum += Number(v.value); any = true; if (v.currency && v.currency !== 'BASE') cur = v.currency; }
      }
      return any ? { value: sum, currency: cur } : null;
    }
    const v = accounts[scope] && accounts[scope][tag];
    return v ? { value: Number(v.value), currency: v.currency === 'BASE' ? '' : v.currency } : null;
  };

  const activeCols = COLS.filter(c => !c.allOnly || scope === 'ALL');
  let visiblePositions = (positions || []).filter(p => scope === 'ALL' || p.account === scope);
  if (sort) {
    const def = COLS.find(c => c.key === sort.key);
    const getVal = p => (sort.key === 'symbol' ? p.symbol : def ? def.value(p) : null);
    visiblePositions = [...visiblePositions].sort((a, b) => {
      const va = getVal(a), vb = getVal(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      const cmp = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
      return sort.dir === 'asc' ? cmp : -cmp;
    });
  }
  const totalUpnl = visiblePositions.reduce((s, p) => s + (p.unrealizedPNL || 0), 0);

  const colStyle = c => ({ width: widths[c.key] || c.w });

  return (
    <div className="modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal broker-modal ${maximized ? 'maximized' : ''}`}>
        <div className="modal-header">
          <span className="panel-title">💼 IBKR Portfolio <span className="chip on">read-only view</span></span>
          {loading && <span className="note-status">refreshing…</span>}
          <button className="link-btn" title="Choose a different broker" onClick={() => { onClose(); onSwitchBroker(); }}>⇄ Switch broker</button>
          <button className="icon-btn" title={maximized ? 'Restore size' : 'Maximize'} onClick={() => setMaximized(m => !m)}>{maximized ? '🗗' : '⛶'}</button>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>

        {error && (
          <div className="broker-error">
            ⚠ {error}
            <div className="broker-hint">Make sure IB Gateway (or TWS) is running and logged in, with API enabled.</div>
          </div>
        )}

        {acctIds.length > 0 && (
          <div className="acct-tabs">
            <button className={`wl-tab ${scope === 'ALL' ? 'active' : ''}`} onClick={() => setScope('ALL')}>
              All accounts <span className="count">{acctIds.length}</span>
            </button>
            {acctIds.map(id => (
              <button key={id} className={`wl-tab ${scope === id ? 'active' : ''}`} onClick={() => setScope(id)} title={id}>
                {id}
              </button>
            ))}
          </div>
        )}

        {accounts && (
          <div className="broker-cards">
            {SUMMARY_CARDS.map(c => {
              const v = cardValue(c.tag);
              return (
                <div key={c.tag} className="broker-card">
                  <div className="bc-label">{c.label}</div>
                  <div className={`bc-value ${c.pnl && v ? (v.value >= 0 ? 'up' : 'down') : ''}`}>
                    {v ? fmt(v.value) : '—'} {v && v.currency && <small>{v.currency}</small>}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {addon.BrokerSection && <addon.BrokerSection scope={scope} />}

        {positions && (
          <>
            <div className="modal-section-title">
              Positions ({visiblePositions.length}) · total unrealized <span className={totalUpnl >= 0 ? 'up' : 'down'}>{totalUpnl >= 0 ? '+' : ''}{fmt(totalUpnl)}</span>
            </div>
            <div className="broker-table">
              <div className="bt-row bt-head">
                <span className="bt-sym sortable" onClick={() => toggleSort('symbol')}>Symbol{arrow('symbol')}</span>
                {activeCols.map(c => (
                  <span key={c.key} className="bt-num bt-resizable sortable" style={colStyle(c)} onClick={() => toggleSort(c.key)}>
                    {c.label}{arrow(c.key)}
                    <span className="col-resizer" onMouseDown={startResize(c.key, c.w)} onClick={e => e.stopPropagation()} />
                  </span>
                ))}
              </div>
              {visiblePositions.map(p => (
                <div key={`${p.account}-${p.symbol}-${p.secType}`} className="bt-row" onClick={() => { onSelectSymbol(p.symbol, null); onClose(); }}>
                  <span className="bt-sym"><Logo symbol={p.symbol} size={18} /> {p.symbol}</span>
                  {activeCols.map(c => (
                    <span key={c.key} className="bt-num" style={colStyle(c)}>{c.render(p)}</span>
                  ))}
                </div>
              ))}
              {visiblePositions.length === 0 && <div className="empty">No open positions in this account</div>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
