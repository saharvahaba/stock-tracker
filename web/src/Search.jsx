import { useEffect, useRef, useState } from 'react';
import { api } from './api';

export default function Search({ onSelect, onAddToWatchlist }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const boxRef = useRef(null);
  const timerRef = useRef(null);

  useEffect(() => {
    clearTimeout(timerRef.current);
    if (!q.trim()) { setResults([]); return; }
    timerRef.current = setTimeout(async () => {
      try {
        const r = await api.search(q.trim());
        setResults(r);
        setOpen(true);
      } catch { /* ignore */ }
    }, 300);
    return () => clearTimeout(timerRef.current);
  }, [q]);

  useEffect(() => {
    const close = e => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  return (
    <div className="search-box" ref={boxRef}>
      <input
        className="search-input"
        placeholder="Search stocks, ETFs, indices…  (US + Tel Aviv)"
        value={q}
        onChange={e => setQ(e.target.value)}
        onFocus={() => results.length && setOpen(true)}
      />
      {open && results.length > 0 && (
        <div className="search-results">
          {results.map(r => (
            <div key={r.symbol} className="search-row" onClick={() => { onSelect(r.symbol, r.name); setOpen(false); setQ(''); }}>
              <span className="sym">{r.symbol}</span>
              <span className="name">{r.name}</span>
              <span className="exch">{r.exchange}</span>
              <button
                className="add-btn"
                title="Add to current watchlist"
                onClick={e => { e.stopPropagation(); onAddToWatchlist(r.symbol, r.name); setOpen(false); setQ(''); }}
              >＋</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
