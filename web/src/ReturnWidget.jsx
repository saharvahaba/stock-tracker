import { useEffect, useState } from 'react';
import { api } from './api';

const PERIODS = [
  { label: '1D', days: 1 },
  { label: '1W', days: 7 },
  { label: '1M', days: 30 },
  { label: '3M', days: 91 },
  { label: '6M', days: 182 },
  { label: '1Y', days: 365 }
];

export default function ReturnWidget({ symbol }) {
  const [days, setDays] = useState(30);
  const [custom, setCustom] = useState('');
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => { setResult(null); setCustom(''); setDays(30); }, [symbol]);

  useEffect(() => {
    if (!symbol || !(days > 0)) return;
    let cancelled = false;
    setLoading(true);
    api.returnPct(symbol, days)
      .then(r => { if (!cancelled) setResult(r); })
      .catch(() => { if (!cancelled) setResult(null); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [symbol, days]);

  const submitCustom = e => {
    e.preventDefault();
    const n = parseInt(custom, 10);
    if (n > 0 && n <= 1825) setDays(n);
  };

  const up = result && result.returnPct >= 0;

  return (
    <div className="return-widget">
      <span className="rw-label">Return</span>
      {PERIODS.map(p => (
        <button key={p.label} className={`rw-btn ${days === p.days ? 'active' : ''}`} onClick={() => { setCustom(''); setDays(p.days); }}>
          {p.label}
        </button>
      ))}
      <form onSubmit={submitCustom} className="rw-custom">
        <input
          type="number" min="1" max="1825" placeholder="days"
          value={custom}
          onChange={e => setCustom(e.target.value)}
          onBlur={submitCustom}
        />
      </form>
      <span className={`rw-result ${up ? 'up' : 'down'}`}>
        {loading ? '…' : result ? `${up ? '+' : ''}${result.returnPct.toFixed(2)}%` : '—'}
      </span>
      {result && <span className="rw-since">since {result.fromDate} ({result.days}d)</span>}
    </div>
  );
}
