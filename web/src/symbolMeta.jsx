import { useEffect, useRef, useState } from 'react';
import { api } from './api';

// Country flag by Yahoo symbol suffix (no suffix = US)
const SUFFIX_FLAGS = {
  TA: '🇮🇱', L: '🇬🇧', PA: '🇫🇷', DE: '🇩🇪', F: '🇩🇪', MI: '🇮🇹', AS: '🇳🇱',
  TO: '🇨🇦', V: '🇨🇦', HK: '🇭🇰', T: '🇯🇵', SS: '🇨🇳', SZ: '🇨🇳', AX: '🇦🇺',
  SW: '🇨🇭', ST: '🇸🇪', OL: '🇳🇴', MC: '🇪🇸', SA: '🇧🇷', KS: '🇰🇷', KQ: '🇰🇷',
  NS: '🇮🇳', BO: '🇮🇳', BR: '🇧🇪', VI: '🇦🇹', HE: '🇫🇮', CO: '🇩🇰', LS: '🇵🇹', WA: '🇵🇱'
};

export function flagFor(symbol) {
  const dot = symbol.lastIndexOf('.');
  if (dot === -1) return '🇺🇸';
  return SUFFIX_FLAGS[symbol.slice(dot + 1).toUpperCase()] || '🌐';
}

export function fmtMarketCap(raw, fmt, currency) {
  if (fmt) return `${fmt}${currency ? ' ' + currency : ''}`;
  if (raw == null) return null;
  const units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M']];
  for (const [v, u] of units) if (raw >= v) return `${(raw / v).toFixed(2)}${u}`;
  return String(raw);
}

// Hover card: shows company description + sector/industry when hovering a stock name
const hoverCache = new Map();

export function StockHover({ symbol, children }) {
  const [card, setCard] = useState(null); // {left, top, above}
  const [prof, setProf] = useState(null);
  const timerRef = useRef(null);
  const wrapRef = useRef(null);

  const enter = () => {
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(async () => {
      const rect = wrapRef.current && wrapRef.current.getBoundingClientRect();
      if (!rect) return;
      const width = 340;
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 12));
      const above = rect.bottom > window.innerHeight - 260;
      setCard({ left, top: above ? rect.top : rect.bottom + 6, above });
      if (hoverCache.has(symbol)) { setProf(hoverCache.get(symbol)); return; }
      try {
        const p = await api.profile(symbol);
        hoverCache.set(symbol, p);
        setProf(p);
      } catch {
        setProf({ error: true });
      }
    }, 350);
  };

  const leave = () => {
    clearTimeout(timerRef.current);
    setCard(null);
    setProf(null);
  };

  useEffect(() => () => clearTimeout(timerRef.current), []);

  return (
    <span className="hover-wrap" ref={wrapRef} onMouseEnter={enter} onMouseLeave={leave}>
      {children}
      {card && (
        <div
          className="hover-card"
          style={{ left: card.left, top: card.top, transform: card.above ? 'translateY(calc(-100% - 6px))' : 'none' }}
        >
          {!prof ? (
            <div className="hc-loading">Loading…</div>
          ) : prof.error ? (
            <div className="hc-loading">No company info available</div>
          ) : (
            <>
              <div className="hc-head">
                <b>{symbol}</b>
                {prof.sector && <span className="hc-tag">{prof.sector}</span>}
                {prof.industry && <span className="hc-tag">{prof.industry}</span>}
              </div>
              {prof.description
                ? <p className="hc-desc">{prof.description}</p>
                : <p className="hc-desc muted">No description available.</p>}
              <div className="hc-foot">
                {prof.marketCapFmt && <span>MCap {prof.marketCapFmt}</span>}
                {prof.employees && <span>{prof.employees.toLocaleString()} employees</span>}
                {prof.country && <span>{prof.country}</span>}
              </div>
            </>
          )}
        </div>
      )}
    </span>
  );
}

// Company logo: try parqet's ticker CDN, then the company site's favicon, else initials
export function Logo({ symbol, domain, size = 28 }) {
  const [idx, setIdx] = useState(0);
  useEffect(() => { setIdx(0); }, [symbol, domain]);
  const sources = [
    `https://assets.parqet.com/logos/symbol/${encodeURIComponent(symbol.split('.')[0])}?format=png&size=64`,
    domain ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64` : null
  ].filter(Boolean);

  if (idx >= sources.length) {
    return <span className="logo-fallback" style={{ width: size, height: size, fontSize: size * 0.42 }}>{symbol.slice(0, 2)}</span>;
  }
  return (
    <img
      className="logo-img"
      style={{ width: size, height: size }}
      src={sources[idx]}
      alt=""
      onError={() => setIdx(i => i + 1)}
    />
  );
}
