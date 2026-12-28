import { useEffect, useState } from 'react';
import { api } from './api';

// Pre-IPO watch: track private companies, alert when they start trading
function IpoWatch({ onSelectListed }) {
  const [rows, setRows] = useState([]);
  const [companyName, setCompanyName] = useState('');
  const [expectedSymbol, setExpectedSymbol] = useState('');
  const [checking, setChecking] = useState(false);

  const load = () => api.ipoList().then(setRows).catch(() => {});
  useEffect(() => { load(); }, []);

  const add = async e => {
    e.preventDefault();
    if (companyName.trim().length < 2) return;
    await api.ipoAdd(companyName.trim(), expectedSymbol.trim() || undefined);
    setCompanyName('');
    setExpectedSymbol('');
    setTimeout(load, 1500); // give the immediate server-side check a moment
    load();
  };

  const checkNow = async () => {
    setChecking(true);
    try { setRows(await api.ipoCheck()); } catch { /* transient */ }
    setChecking(false);
  };

  return (
    <>
      <div className="modal-section-title ipo-title">
        <span>🚀 IPO Watch — private companies ({rows.length})</span>
        <button className="link-btn" onClick={checkNow} disabled={checking}>{checking ? 'checking…' : 'Check now'}</button>
      </div>
      <form className="alert-form" onSubmit={add}>
        <input className="ipo-name-input" placeholder="Company name (e.g. SpaceX)" value={companyName} onChange={e => setCompanyName(e.target.value)} />
        <input className="alert-sym-input" placeholder="ticker?" title="Expected ticker, if announced (optional)" value={expectedSymbol} onChange={e => setExpectedSymbol(e.target.value.toUpperCase())} />
        <button type="submit" disabled={companyName.trim().length < 2}>Watch</button>
      </form>
      <div className="alert-rows">
        {rows.length === 0 && <div className="empty">Add a private company — you'll be alerted the moment it starts trading</div>}
        {rows.map(r => (
          <div key={r.id} className={`alert-row ${r.status === 'listed' ? 'triggered' : ''}`}>
            <span className="sym">{r.company_name}</span>
            {r.expected_symbol && r.status === 'pending' && <span className="cond">expects {r.expected_symbol}</span>}
            {r.status === 'listed'
              ? <span className="status triggered ipo-listed" title={r.listed_name || ''} onClick={() => onSelectListed(r.listed_symbol, r.listed_name)}>
                  🚀 trading as <b>{r.listed_symbol}</b>{r.listed_at ? ` · since ${r.listed_at.slice(0, 10)}` : ''}
                </span>
              : <span className="status active">watching for listing</span>}
            <button className="remove-btn" onClick={async () => { await api.ipoDelete(r.id); load(); }}>✕</button>
          </div>
        ))}
      </div>
    </>
  );
}

export default function AlertsModal({ open, onClose, alerts, selectedSymbol, selectedName, currentPrice, notifyStatus, onCreate, onDelete, onReactivate, onTest, onConnectTelegram, onSelectSymbol }) {
  const [symbol, setSymbol] = useState('');
  const [condition, setCondition] = useState('above');
  const [price, setPrice] = useState('');
  const [eth, setEth] = useState(false);
  const [testResult, setTestResult] = useState(null);

  if (!open) return null;

  const effectiveSymbol = (symbol || selectedSymbol || '').toUpperCase();
  const active = alerts.filter(a => a.status === 'active');
  const history = alerts.filter(a => a.status === 'triggered');

  const submit = e => {
    e.preventDefault();
    const p = parseFloat(price);
    if (!effectiveSymbol || !(p > 0)) return;
    onCreate({ symbol: effectiveSymbol, name: effectiveSymbol === selectedSymbol ? selectedName : null, condition, price: p, eth });
    setPrice('');
  };

  const runTest = async () => {
    setTestResult('sending…');
    try {
      const results = await onTest();
      setTestResult(results.map(r => `${r.channel}: ${r.ok ? '✓ sent' : r.skipped ? 'not configured' : '✗ ' + (r.reason || 'failed')}`).join(' · '));
    } catch (e) {
      setTestResult('test failed: ' + e.message);
    }
  };

  const Row = ({ a, isHistory }) => (
    <div className={`alert-row ${a.status}`}>
      <span className="sym">{a.symbol}</span>
      <span className="alert-name">{a.name || ''}</span>
      <span className="cond">{a.condition === 'above' ? '≥' : '≤'} {a.price}{a.eth ? <span title="Triggers in extended hours too"> ☾</span> : ''}{a.drawing_key ? <span title="Linked to a chart line — follows it when dragged"> 📐</span> : ''}</span>
      {isHistory
        ? <span className="status triggered">🔔 @ {a.triggered_price} · {a.triggered_at ? a.triggered_at.slice(0, 16) : ''} UTC</span>
        : <span className="status active">watching</span>}
      {isHistory && <button className="link-btn" onClick={() => onReactivate(a.id)}>re-arm</button>}
      <button className="remove-btn" onClick={() => onDelete(a.id)}>✕</button>
    </div>
  );

  return (
    <div className="modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal">
        <div className="modal-header">
          <span className="panel-title">Price Alerts — all symbols</span>
          <div className="notify-chips">
            <span className={`chip ${notifyStatus?.telegram ? 'on' : 'off'}`}>Telegram</span>
            <span className={`chip ${notifyStatus?.email ? 'on' : 'off'}`}>Email</span>
            {!notifyStatus?.telegram && <button className="link-btn" onClick={onConnectTelegram}>Connect Telegram</button>}
            <button className="link-btn" onClick={runTest}>Test</button>
          </div>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>
        {testResult && <div className="test-result">{testResult}</div>}

        <form className="alert-form" onSubmit={submit}>
          <input
            className="alert-sym-input"
            placeholder={selectedSymbol || 'symbol'}
            value={symbol}
            onChange={e => setSymbol(e.target.value.toUpperCase())}
          />
          <select value={condition} onChange={e => setCondition(e.target.value)}>
            <option value="above">crosses above</option>
            <option value="below">drops below</option>
          </select>
          <input type="number" step="any" min="0" placeholder={currentPrice && effectiveSymbol === selectedSymbol ? `e.g. ${currentPrice}` : 'price'} value={price} onChange={e => setPrice(e.target.value)} />
          <label className="eth-check" title="Also trigger on pre-market / after-hours trades (thin sessions — prices can spike)">
            <input type="checkbox" checked={eth} onChange={e => setEth(e.target.checked)} /> ☾ ETH
          </label>
          <button type="submit" disabled={!effectiveSymbol}>Add</button>
        </form>

        <div className="modal-section-title">Active ({active.length})</div>
        <div className="alert-rows">
          {active.length === 0 && <div className="empty">No active alerts</div>}
          {active.map(a => <Row key={a.id} a={a} />)}
        </div>

        <div className="modal-section-title">History ({history.length})</div>
        <div className="alert-rows history">
          {history.length === 0 && <div className="empty">No triggered alerts yet</div>}
          {history.map(a => <Row key={a.id} a={a} isHistory />)}
        </div>

        <IpoWatch onSelectListed={(symbol, name) => { if (symbol) { onSelectSymbol(symbol, name); onClose(); } }} />
      </div>
    </div>
  );
}
