import { useEffect, useMemo, useRef, useState } from 'react';
import { Logo, StockHover } from './symbolMeta';
import { priceDigits } from './chartMath';

const fmt = (n, digits = 2) => (n == null ? '—' : Number(n).toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits }));

const fmtCompact = n => {
  if (n == null) return '—';
  const units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  for (const [v, u] of units) if (n >= v) return `${(n / v).toFixed(n >= 10 * v ? 1 : 2)}${u}`;
  return String(n);
};

// Price cell that flashes green/red when the value ticks up/down
function FlashPrice({ price }) {
  const prevRef = useRef(price);
  const [flash, setFlash] = useState(null);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = price;
    if (prev != null && price != null && price !== prev) {
      setFlash(price > prev ? 'up' : 'down');
      const t = setTimeout(() => setFlash(null), 900);
      return () => clearTimeout(t);
    }
  }, [price]);

  return <span className={`price ${flash ? `flash-${flash}` : ''}`}>{price != null ? fmt(price, priceDigits(price)) : '…'}</span>;
}

// effective values: extended-hours price/chg when a pre/post session is live
const effPrice = q => (q && q.ext && q.ext.price != null ? q.ext.price : q && q.price);
const effChg = q => (q && q.ext && q.ext.changePercent != null ? q.ext.changePercent : q && q.changePercent);
const extIcon = q => (q && q.ext ? (q.ext.session === 'pre' ? '☀' : '🌙') : null);

// short sector labels for the narrow column (full name + industry on hover)
const SECTOR_SHORT = {
  'Technology': 'Tech', 'Healthcare': 'Health', 'Industrials': 'Industrial', 'Communication Services': 'Comm',
  'Consumer Cyclical': 'Cons Cyc', 'Consumer Defensive': 'Cons Def', 'Energy': 'Energy', 'Financial Services': 'Finance',
  'Basic Materials': 'Materials', 'Utilities': 'Utilities', 'Real Estate': 'Real Estate'
};

// column value/render receive (quote, ctx) where ctx = { symbol, sector }
const COLUMN_DEFS = [
  {
    key: 'price', label: 'Price', value: effPrice,
    render: q => (
      <span title={q && q.ext ? `${q.ext.session === 'pre' ? 'Pre-market' : 'After-hours'} · regular close: ${fmt(q.price)}` : undefined}>
        {extIcon(q) && <span className="ext-ico">{extIcon(q)}</span>}<FlashPrice price={effPrice(q)} />
      </span>
    )
  },
  {
    key: 'changePercent', label: 'Chg %', value: effChg,
    render: q => {
      const v = effChg(q);
      return v != null ? <span className={`chg ${v >= 0 ? 'up' : 'down'}`}>{v >= 0 ? '+' : ''}{fmt(v)}%</span> : '—';
    }
  },
  { key: 'marketCap', label: 'MCap', value: q => q.marketCap, render: q => (q && (q.marketCapFmt || fmtCompact(q.marketCap))) || '—' },
  { key: 'volume', label: 'Vol', value: q => q.volume, render: q => fmtCompact(q && q.volume) },
  { key: 'dayHigh', label: 'High', value: q => q.dayHigh, render: q => fmt(q && q.dayHigh) },
  { key: 'dayLow', label: 'Low', value: q => q.dayLow, render: q => fmt(q && q.dayLow) },
  { key: 'prevClose', label: 'Prev', value: q => q.prevClose, render: q => fmt(q && q.prevClose) },
  {
    key: 'sector', label: 'Sector', firstDir: 'asc',
    // sort key: sectors A→Z, then ETFs, then unknown
    value: (q, ctx) => { const s = ctx.sector; if (!s) return null; return s.sector || (s.quoteType === 'ETF' ? 'ZZZ ETF' : null); },
    render: (q, ctx) => {
      const s = ctx.sector;
      if (s === undefined) return <span className="sector-cell muted">…</span>;
      if (s && s.sector) return <span className="sector-cell" title={s.industry ? `${s.sector} · ${s.industry}` : s.sector}>{SECTOR_SHORT[s.sector] || s.sector}</span>;
      if (s && s.quoteType === 'ETF') return <span className="sector-cell muted" title="Exchange-traded fund">ETF</span>;
      return <span className="sector-cell muted">—</span>;
    }
  }
];
const DEFAULT_COLS = ['price', 'changePercent'];
const MAX_COLS = 4;
// default column widths (px) — "Price" fits 1,811.67 plus the ☀/🌙 session icon
const DEFAULT_W = { price: 76, changePercent: 60, marketCap: 54, volume: 54, dayHigh: 62, dayLow: 62, prevClose: 62, sector: 68 };
const MIN_W = 40, MAX_W = 200;

// "1T", "500M", "2.5B", "100k", "-3%", "1,200" → number (null when empty / unreadable)
export function parseShorthand(text) {
  if (text == null) return null;
  const t = String(text).trim().replace(/[,\s%$]/g, '').toLowerCase();
  if (!t) return null;
  const m = t.match(/^(-?\d*\.?\d+)([kmbt])?$/);
  if (!m) return null;
  const mult = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[m[2]] || 1;
  return parseFloat(m[1]) * mult;
}
const FILTERABLE = new Set(['price', 'changePercent', 'marketCap', 'sector']);
const NUMERIC_HINT = { price: 'e.g. 50 or 1,200', changePercent: 'e.g. 2 or -3', marketCap: 'e.g. 1T, 500B, 100M' };

// per-watchlist filters: { [listId]: { price: {min, max}, changePercent: {…}, marketCap: {…}, sector: [labels] } }
function loadFilters() {
  try {
    const saved = JSON.parse(localStorage.getItem('wl-filters'));
    if (saved && typeof saved === 'object') return saved;
  } catch { /* fall through */ }
  return {};
}
const filterActive = f => !!f && (f.min != null && f.min !== '' || f.max != null && f.max !== '' || (Array.isArray(f) && f.length > 0));

function loadWidths() {
  try {
    const saved = JSON.parse(localStorage.getItem('wl-colw'));
    if (saved && typeof saved === 'object') return saved;
  } catch { /* fall through */ }
  return {};
}

function loadCols() {
  try {
    const saved = JSON.parse(localStorage.getItem('wl-columns'));
    if (Array.isArray(saved) && saved.length) return saved.filter(k => COLUMN_DEFS.some(c => c.key === k));
  } catch { /* fall through */ }
  return DEFAULT_COLS;
}

// px the side panel needs so the Stock column keeps ~95px next to the chosen columns
// (panel padding + row padding/border + logo + ✕ + gaps + columns + name)
const panelMinWidth = widths => 28 + 2 + 12 + 22 + 20 + 8 * (2 + widths.length) + widths.reduce((a, b) => a + b, 0) + 95;

export default function Watchlists({ lists, activeId, onSwitch, onCreate, onRename, onDelete, onReorder, quotes, sectors = {}, selectedSymbol, onSelectSymbol, onRemoveItem, onMinWidth }) {
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [cols, setCols] = useState(loadCols);
  const [colW, setColW] = useState(loadWidths);  // user-resized column widths
  useEffect(() => { try { localStorage.setItem('wl-colw', JSON.stringify(colW)); } catch { /* private mode */ } }, [colW]);
  const widthOf = key => colW[key] || DEFAULT_W[key] || 58;
  // drag the grip at a header cell's right edge to resize that column
  const startResize = (key, e) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX, startW = widthOf(key);
    const move = ev => setColW(cur => ({ ...cur, [key]: Math.max(MIN_W, Math.min(MAX_W, startW + ev.clientX - startX)) }));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.style.cursor = ''; };
    document.body.style.cursor = 'col-resize';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const resetWidth = key => setColW(cur => { const next = { ...cur }; delete next[key]; return next; });
  const ctxFor = symbol => ({ symbol, sector: sectors[symbol] });

  // ----- column filters (saved per watchlist) -----
  const [filters, setFilters] = useState(loadFilters);
  useEffect(() => { try { localStorage.setItem('wl-filters', JSON.stringify(filters)); } catch { /* private mode */ } }, [filters]);
  const [filterOpen, setFilterOpen] = useState(null); // { key, left, top }
  const listFilters = (activeId != null && filters[activeId]) || {};
  const setListFilter = (key, value) => setFilters(cur => {
    const forList = { ...(cur[activeId] || {}) };
    if (value == null) delete forList[key]; else forList[key] = value;
    const next = { ...cur };
    if (Object.keys(forList).length) next[activeId] = forList; else delete next[activeId];
    return next;
  });
  const clearFilters = () => setFilters(cur => { const next = { ...cur }; delete next[activeId]; return next; });
  const activeFilterKeys = Object.keys(listFilters).filter(k => filterActive(listFilters[k]));
  useEffect(() => {
    if (!filterOpen) return;
    const close = e => { if (!e.target.closest('.filter-pop') && !e.target.closest('.col-filter-btn')) setFilterOpen(null); };
    const onKey = e => { if (e.key === 'Escape') setFilterOpen(null); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', onKey); };
  }, [filterOpen]);
  const openFilter = (key, e) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    setFilterOpen(cur => (cur && cur.key === key ? null : { key, left: Math.min(r.right - 230, window.innerWidth - 240), top: r.bottom + 6 }));
  };
  // sector label shown in the filter list for one item ("Tech", "ETF", "Unknown")
  const sectorLabel = symbol => {
    const s = sectors[symbol];
    if (s === undefined) return null;                       // not loaded yet
    if (s && s.sector) return SECTOR_SHORT[s.sector] || s.sector;
    return s && s.quoteType === 'ETF' ? 'ETF' : 'Unknown';
  };
  const [colsOpen, setColsOpen] = useState(false);
  const [sort, setSort] = useState(() => {
    try { return JSON.parse(localStorage.getItem('wl-sort')) || null; } catch { return null; }
  });
  const [ctxMenu, setCtxMenu] = useState(null); // {list, x, y}
  const [dragId, setDragId] = useState(null);   // watchlist tab being dragged
  const [dragOverId, setDragOverId] = useState(null);
  const colsRef = useRef(null);
  const active = lists.find(l => l.id === activeId);

  // close the right-click menu on any click elsewhere or Escape
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = e => { if (e.key === 'Escape') setCtxMenu(null); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', onKey); };
  }, [ctxMenu]);

  useEffect(() => { localStorage.setItem('wl-columns', JSON.stringify(cols)); }, [cols]);

  useEffect(() => {
    const close = e => { if (colsRef.current && !colsRef.current.contains(e.target)) setColsOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const toggleCol = key => setCols(cur => {
    if (cur.includes(key)) return cur.length > 1 ? cur.filter(k => k !== key) : cur; // keep at least one
    if (cur.length >= MAX_COLS) return cur;                                          // cap at MAX_COLS
    return COLUMN_DEFS.map(c => c.key).filter(k => cur.includes(k) || k === key);   // preserve natural order
  });

  const visibleCols = COLUMN_DEFS.filter(c => cols.includes(c.key));
  // more / wider columns → ask the app to widen the side panel so names stay readable
  const minWidth = panelMinWidth(visibleCols.map(c => widthOf(c.key)));
  useEffect(() => { if (onMinWidth) onMinWidth(minWidth); }, [minWidth, onMinWidth]);

  // click a header: desc → asc → back to manual order
  const toggleSort = key => setSort(cur => {
    let next;
    const def = COLUMN_DEFS.find(c => c.key === key);
    const firstDir = key === 'symbol' || (def && def.firstDir) ? 'asc' : 'desc'; // text A→Z first, numbers big→small first
    if (!cur || cur.key !== key) next = { key, dir: firstDir };
    else if (cur.dir === firstDir) next = { key, dir: firstDir === 'desc' ? 'asc' : 'desc' };
    else next = null;
    try { localStorage.setItem('wl-sort', JSON.stringify(next)); } catch { /* private mode */ }
    return next;
  });

  const sortArrow = key => (sort && sort.key === key ? (sort.dir === 'desc' ? ' ↓' : ' ↑') : '');

  const sectorOptions = useMemo(() => {
    if (!active) return [];
    const counts = new Map();
    for (const it of active.items) { const l = sectorLabel(it.symbol); if (l) counts.set(l, (counts.get(l) || 0) + 1); }
    return [...counts.entries()].sort((a, b) => (a[0] === 'ETF' || a[0] === 'Unknown') - (b[0] === 'ETF' || b[0] === 'Unknown') || a[0].localeCompare(b[0]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, sectors]);

  const passesFilters = item => {
    const q = quotes[item.symbol];
    for (const key of activeFilterKeys) {
      const f = listFilters[key];
      if (key === 'sector') {
        if (!f.includes(sectorLabel(item.symbol))) return false;
        continue;
      }
      const def = COLUMN_DEFS.find(c => c.key === key);
      const v = def ? def.value(q || {}, ctxFor(item.symbol)) : null;
      if (v == null) return false;                           // no data → cannot match a numeric filter
      const min = parseShorthand(f.min), max = parseShorthand(f.max);
      if (min != null && !(v > min)) return false;
      if (max != null && !(v < max)) return false;
    }
    return true;
  };

  const sortedItems = useMemo(() => {
    if (!active) return [];
    const items = activeFilterKeys.length ? active.items.filter(passesFilters) : [...active.items];
    if (!sort) return items;
    const def = COLUMN_DEFS.find(c => c.key === sort.key);
    const getVal = item => {
      if (sort.key === 'symbol') return item.symbol;
      const q = quotes[item.symbol];
      return def ? def.value(q || {}, ctxFor(item.symbol)) : null;
    };
    items.sort((a, b) => {
      const va = getVal(a), vb = getVal(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;   // missing values sink to the bottom
      if (vb == null) return -1;
      const cmp = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
      return sort.dir === 'asc' ? cmp : -cmp;
    });
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, sort, quotes, sectors, filters]);

  return (
    <div className="panel watchlists">
      <div className="panel-header">
        <span className="panel-title">My Watchlists</span>
        <div className="panel-header-actions">
          <div className="cols-menu" ref={colsRef}>
            <button className="icon-btn" title="Choose columns" onClick={() => setColsOpen(o => !o)}>⚙</button>
            {colsOpen && (
              <div className="cols-drop">
                <div className="cols-drop-title">Columns · max {MAX_COLS}</div>
                {COLUMN_DEFS.map(c => {
                  const checked = cols.includes(c.key);
                  const disabled = !checked && cols.length >= MAX_COLS;
                  return (
                    <label key={c.key} className={`cols-row ${disabled ? 'disabled' : ''}`}>
                      <input type="checkbox" checked={checked} disabled={disabled} onChange={() => toggleCol(c.key)} />
                      {c.label}
                    </label>
                  );
                })}
              </div>
            )}
          </div>
          <button className="icon-btn" title="New watchlist" onClick={() => setAdding(a => !a)}>＋</button>
        </div>
      </div>

      <div className="wl-tabs">
        {lists.map(l => (
          <button
            key={l.id}
            className={`wl-tab ${l.id === activeId ? 'active' : ''} ${dragOverId === l.id && dragId !== l.id ? 'drag-over' : ''}`}
            onClick={() => onSwitch(l.id)}
            draggable
            onDragStart={e => { setDragId(l.id); e.dataTransfer.effectAllowed = 'move'; }}
            onDragOver={e => { e.preventDefault(); setDragOverId(l.id); }}
            onDragLeave={() => setDragOverId(cur => (cur === l.id ? null : cur))}
            onDrop={e => {
              e.preventDefault();
              if (dragId != null && dragId !== l.id) onReorder(dragId, l.id);
              setDragId(null); setDragOverId(null);
            }}
            onDragEnd={() => { setDragId(null); setDragOverId(null); }}
            onContextMenu={e => {
              e.preventDefault();
              setCtxMenu({ list: l, x: Math.min(e.clientX, window.innerWidth - 160), y: e.clientY });
            }}
            title="Drag to reorder · right-click to rename / delete"
          >
            {l.name} <span className="count">{l.items.length}</span>
          </button>
        ))}
      </div>

      {ctxMenu && (
        <div className="ctx-menu" style={{ left: ctxMenu.x, top: ctxMenu.y }} onMouseDown={e => e.stopPropagation()}>
          <div className="ctx-item" onClick={() => {
            const name = prompt('Rename watchlist:', ctxMenu.list.name);
            setCtxMenu(null);
            if (name && name.trim()) onRename(ctxMenu.list.id, name.trim());
          }}>✏️ Rename</div>
          {lists.length > 1 && (
            <div className="ctx-item danger" onClick={() => {
              const target = ctxMenu.list;
              setCtxMenu(null);
              if (confirm(`Delete watchlist "${target.name}"?`)) onDelete(target.id);
            }}>🗑 Delete</div>
          )}
        </div>
      )}

      {adding && (
        <form className="wl-add-form" onSubmit={e => { e.preventDefault(); if (newName.trim()) { onCreate(newName.trim()); setNewName(''); setAdding(false); } }}>
          <input autoFocus value={newName} onChange={e => setNewName(e.target.value)} placeholder="Watchlist name" />
          <button type="submit">Create</button>
        </form>
      )}

      {active && activeFilterKeys.length > 0 && (
        <div className="wl-filter-bar">
          <span>Showing <b>{sortedItems.length}</b> of {active.items.length}</span>
          <button className="link-btn" onClick={clearFilters}>Clear filters</button>
        </div>
      )}

      {filterOpen && active && (() => {
        const key = filterOpen.key;
        const def = COLUMN_DEFS.find(c => c.key === key);
        const f = listFilters[key];
        return (
          <div className="filter-pop" style={{ left: filterOpen.left, top: filterOpen.top }}>
            <div className="filter-pop-title">Filter · {def.label}</div>
            {key === 'sector' ? (
              <div className="filter-sectors">
                {sectorOptions.length === 0 && <div className="empty">Sectors are still loading…</div>}
                {sectorOptions.map(([label, n]) => {
                  const sel = Array.isArray(f) && f.includes(label);
                  return (
                    <label key={label} className="cols-row">
                      <input type="checkbox" checked={sel} onChange={() => {
                        const cur = Array.isArray(f) ? f : [];
                        const next = sel ? cur.filter(x => x !== label) : [...cur, label];
                        setListFilter('sector', next.length ? next : null);
                      }} />
                      <span className="fs-label">{label}</span><span className="fs-count">{n}</span>
                    </label>
                  );
                })}
              </div>
            ) : (
              <div className="filter-nums">
                <label>Above <input autoFocus placeholder={NUMERIC_HINT[key]} value={(f && f.min) || ''} onChange={e => setListFilter(key, { ...(f || {}), min: e.target.value })} /></label>
                <label>Below <input placeholder={NUMERIC_HINT[key]} value={(f && f.max) || ''} onChange={e => setListFilter(key, { ...(f || {}), max: e.target.value })} /></label>
                {f && ((f.min && parseShorthand(f.min) == null) || (f.max && parseShorthand(f.max) == null)) && <div className="filter-warn">Use numbers like 100M, 2.5B, 1T or -3</div>}
                <div className="filter-hint">Shorthand: K · M · B · T. Leave a box empty for no limit.</div>
              </div>
            )}
            <div className="filter-pop-actions">
              <button className="link-btn" onClick={() => setListFilter(key, null)}>Clear</button>
              <button className="link-btn" onClick={() => setFilterOpen(null)}>Done</button>
            </div>
          </div>
        );
      })()}

      {active && (
        <>
          <div className="wl-rows">
            {active.items.length > 0 && (
              <div className="wl-header-row">
                <span className="wl-h-logo" />
                <span className="wl-h-name sortable" onClick={() => toggleSort('symbol')}>Stock{sortArrow('symbol')}</span>
                {visibleCols.map(c => (
                  <span key={c.key} className="wl-cell head sortable" style={{ width: widthOf(c.key) }} onClick={() => toggleSort(c.key)}>
                    {c.label}{sortArrow(c.key)}
                    {FILTERABLE.has(c.key) && (
                      <button
                        className={`col-filter-btn ${filterActive(listFilters[c.key]) ? 'on' : ''}`}
                        title={filterActive(listFilters[c.key]) ? 'Filter active — click to edit' : 'Filter this column'}
                        onClick={e => openFilter(c.key, e)}
                      >
                        <svg width="9" height="9" viewBox="0 0 10 10"><path d="M0 0h10L6 5v4L4 10V5z" fill="currentColor" /></svg>
                      </button>
                    )}
                    <span
                      className="col-grip"
                      title="Drag to resize · double-click to reset"
                      onPointerDown={e => startResize(c.key, e)}
                      onClick={e => e.stopPropagation()}
                      onDoubleClick={e => { e.stopPropagation(); resetWidth(c.key); }}
                    />
                  </span>
                ))}
                <span className="wl-h-x" />
              </div>
            )}
            {active.items.length === 0 && <div className="empty">Search above and click ＋ to add stocks</div>}
            {sortedItems.map(item => {
              const q = quotes[item.symbol];
              return (
                <div key={item.symbol}
                     className={`wl-row ${selectedSymbol === item.symbol ? 'selected' : ''}`}
                     onClick={() => onSelectSymbol(item.symbol, item.name || (q && q.name))}>
                  <Logo symbol={item.symbol} size={22} />
                  <div className="wl-row-main">
                    <span className="sym">{item.symbol}</span>
                    <StockHover symbol={item.symbol}>
                      <span className="name">{item.name || (q && q.name) || ''}</span>
                    </StockHover>
                  </div>
                  {visibleCols.map(c => <span key={c.key} className="wl-cell" style={{ width: widthOf(c.key) }}>{c.render(q, ctxFor(item.symbol))}</span>)}
                  <button className="remove-btn" title="Remove" onClick={e => { e.stopPropagation(); onRemoveItem(active.id, item.symbol); }}>✕</button>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
