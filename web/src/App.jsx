import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import Search from './Search';
import Chart from './Chart';
import { RANGES, priceDigits } from './chartMath';
import Watchlists from './Watchlists';
import AlertsModal from './AlertsModal';
import ScannerModal from './ScannerModal';
import TelegramModal from './TelegramModal';
import BrokerModal from './BrokerModal';
import BrokerHub from './BrokerHub';
import { addon } from './addon';
import { MfaGate, MfaModal } from './Mfa';
import Notes from './Notes';
import ReturnWidget from './ReturnWidget';
import { Logo, StockHover, flagFor, fmtMarketCap } from './symbolMeta';

const QUOTE_POLL_MS = 5 * 1000;

function LoginScreen({ oauthConfigured }) {
  return (
    <div className="login-screen">
      <div className="login-card">
        <div className="login-logo">📈</div>
        <h1>Stock Tracker</h1>
        <p>Watchlists, live charts and price alerts — your own private setup.</p>
        {oauthConfigured ? (
          <a className="google-btn" href="/auth/google">
            <svg width="18" height="18" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.4 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.4 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.3 0-9.7-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg>
            Sign in with Google
          </a>
        ) : (
          <p className="login-hint">Google login isn't configured yet — set GOOGLE_CLIENT_ID in server/.env.</p>
        )}
      </div>
    </div>
  );
}

// "+ Watchlist" dropdown in the symbol header — pick which list(s) hold this stock
function AddToListMenu({ lists, symbol, name, onToggle }) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef(null);

  useEffect(() => {
    const close = e => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const inCount = lists.filter(l => l.items.some(i => i.symbol === symbol)).length;

  return (
    <div className="add-menu" ref={boxRef}>
      <button className={`add-menu-btn ${inCount ? 'in' : ''}`} onClick={() => setOpen(o => !o)}>
        {inCount ? `✓ In ${inCount} list${inCount > 1 ? 's' : ''}` : '＋ Watchlist'} ▾
      </button>
      {open && (
        <div className="add-menu-drop">
          {lists.map(l => {
            const inList = l.items.some(i => i.symbol === symbol);
            return (
              <div key={l.id} className="add-menu-row" onClick={() => onToggle(l, inList)}>
                <span className="amr-name">{l.name}</span>
                <span className={`amr-check ${inList ? 'on' : ''}`}>{inList ? '✓' : '＋'}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

const MARKET_STATES = { REGULAR: '● live', PRE: 'pre-market', POST: 'after hours' };

const loadSavedView = () => {
  try { return JSON.parse(localStorage.getItem('last-view')) || {}; } catch { return {}; }
};

export default function App() {
  const [session, setSession] = useState(undefined); // undefined=loading, {user:null}=logged out
  const [savedView] = useState(loadSavedView);
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('theme') || 'dark'; } catch { return 'dark'; }
  });
  const [lists, setLists] = useState([]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('theme', theme); } catch { /* private mode */ }
  }, [theme]);
  const [activeListId, setActiveListId] = useState(null);
  const [selected, setSelected] = useState(null); // {symbol, name}
  // how the chart looks at the selected stock (see Chart.jsx). Every stock you changed
  // keeps its own; the others follow whatever you are using now.
  const [view, setView] = useState({
    range: RANGES.includes(savedView.range) ? savedView.range : '6M', interval: savedView.interval || 'auto', iv: null, window: null
  });
  const viewsRef = useRef({});
  const viewSaves = useRef(new Map()); // symbol → timer
  const saveView = (symbol, next) => {
    viewsRef.current[symbol] = next;
    clearTimeout(viewSaves.current.get(symbol));
    viewSaves.current.set(symbol, setTimeout(() => { viewSaves.current.delete(symbol); api.saveChartView(symbol, next).catch(() => {}); }, 400));
  };
  useEffect(() => {
    const flush = () => { for (const [s, t] of viewSaves.current) { clearTimeout(t); api.saveChartView(s, viewsRef.current[s]).catch(() => {}); } viewSaves.current.clear(); };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, []);
  const viewFor = (symbol, cur) => {
    const v = viewsRef.current[symbol];
    return v && RANGES.includes(v.range) ? { iv: null, window: null, ...v } : { ...cur, iv: null, window: null };
  };
  const [quotes, setQuotes] = useState({});
  const [sectors, setSectors] = useState({});   // symbol -> { sector, industry, quoteType }
  const [sidebarW, setSidebarW] = useState(() => {
    try { const v = parseInt(localStorage.getItem('sidebar-w'), 10); return v >= 300 && v <= 700 ? v : 360; } catch { return 360; }
  });
  useEffect(() => { try { localStorage.setItem('sidebar-w', String(sidebarW)); } catch { /* private mode */ } }, [sidebarW]);
  const [sidebarMin, setSidebarMin] = useState(300);   // what the watchlist columns need
  const sidebarWidth = Math.max(sidebarW, sidebarMin);
  const startSidebarResize = e => {
    e.preventDefault();
    const startX = e.clientX, startW = sidebarWidth;
    const move = ev => setSidebarW(Math.max(300, Math.min(700, startW + (startX - ev.clientX))));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.style.cursor = ''; };
    document.body.style.cursor = 'col-resize';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const [alerts, setAlerts] = useState([]);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [telegramOpen, setTelegramOpen] = useState(false);
  const [brokerOpen, setBrokerOpen] = useState(false);
  const [hub, setHub] = useState({ open: false, view: 'hub' });
  const [mfaOpen, setMfaOpen] = useState(false);
  const [actionPrice, setActionPrice] = useState(null); // price picked for the add-on's dialog
  const [notifyStatus, setNotifyStatus] = useState(null);
  const [profile, setProfile] = useState(null);

  const loadLists = useCallback(async () => {
    const data = await api.watchlists();
    setLists(data);
    setActiveListId(id => (id && data.some(l => l.id === id) ? id : (data[0] && data[0].id) || null));
    return data;
  }, []);

  const loadAlerts = useCallback(() => api.alerts().then(setAlerts).catch(() => {}), []);

  useEffect(() => {
    api.me().then(setSession).catch(() => setSession({ user: null }));
  }, []);

  useEffect(() => {
    if (!session || !session.user) return;
    // the saved views first, so the opening stock comes up the way it was left
    api.chartViews().then(v => { viewsRef.current = v; }).catch(() => {}).then(loadLists).then(data => {
      const first = savedView.symbol || (data.flatMap(l => l.items)[0] || {}).symbol;
      if (first) setView(cur => viewFor(first, cur));
      // restore where the user left off (stock + watchlist), else sensible defaults
      if (savedView.listId && data.some(l => l.id === savedView.listId)) {
        setActiveListId(savedView.listId);
      }
      if (savedView.symbol) {
        setSelected(s => s || { symbol: savedView.symbol, name: savedView.name || null });
      } else {
        const first = data.flatMap(l => l.items)[0];
        if (first) setSelected(s => s || { symbol: first.symbol, name: first.name });
      }
    }).catch(() => {});
    loadAlerts();
    api.notifyStatus().then(setNotifyStatus).catch(() => {});
  }, [session, loadLists, loadAlerts, savedView]);

  // remember the current view (stock, watchlist, range, candle size) across refreshes
  useEffect(() => {
    if (!session || !session.user) return;
    try {
      localStorage.setItem('last-view', JSON.stringify({
        symbol: selected && selected.symbol,
        name: selected && selected.name,
        listId: activeListId,
        range: view.range,
        interval: view.interval
      }));
    } catch { /* private mode */ }
  }, [session, selected, activeListId, view]);

  // company profile (market cap etc.) for the selected symbol
  useEffect(() => {
    setProfile(null);
    if (!selected) return;
    let cancelled = false;
    api.profile(selected.symbol).then(p => { if (!cancelled) setProfile(p); }).catch(() => {});
    return () => { cancelled = true; };
  }, [selected && selected.symbol]);

  // symbols to keep live
  const watchedSymbols = useMemo(() => {
    const activeList = lists.find(l => l.id === activeListId);
    const syms = new Set((activeList ? activeList.items : []).map(i => i.symbol));
    if (selected) syms.add(selected.symbol);
    return [...syms];
  }, [lists, activeListId, selected]);

  useEffect(() => {
    if (!watchedSymbols.length) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const data = await api.quote(watchedSymbols);
        if (cancelled) return;
        setQuotes(prev => {
          const next = { ...prev };
          for (const q of data) next[q.symbol] = q;
          return next;
        });
      } catch { /* transient */ }
    };
    poll();
    const t = setInterval(poll, QUOTE_POLL_MS);
    return () => { cancelled = true; clearInterval(t); };
  }, [watchedSymbols.join(',')]);

  // sector / industry for the visible symbols: served from the server's cache,
  // missing ones are looked up in the background → poll until all are known
  useEffect(() => {
    const need = watchedSymbols.filter(s => !sectors[s]);
    if (!need.length) return;
    let cancelled = false, tries = 0, timer;
    const fetchSectors = async () => {
      try {
        const data = await api.sectors(need);
        if (cancelled) return;
        setSectors(prev => ({ ...prev, ...data.sectors }));
        const left = need.filter(s => !data.sectors[s]);
        if (left.length && ++tries < 30) timer = setTimeout(fetchSectors, 2500);
      } catch { /* transient */ }
    };
    fetchSectors();
    return () => { cancelled = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchedSymbols.join(',')]);

  // refresh alerts periodically so triggered ones show up
  useEffect(() => {
    const t = setInterval(loadAlerts, 30 * 1000);
    return () => clearInterval(t);
  }, [loadAlerts]);

  const selectSymbol = (symbol, name) => {
    if (!selected || selected.symbol !== symbol) setView(cur => viewFor(symbol, cur));
    setSelected({ symbol, name });
  };

  const addToWatchlist = async (symbol, name) => {
    if (!activeListId) return;
    await api.addItem(activeListId, symbol, name);
    await loadLists();
    selectSymbol(symbol, name);
  };

  const toggleInList = async (list, inList) => {
    if (!selected) return;
    if (inList) await api.removeItem(list.id, selected.symbol);
    else await api.addItem(list.id, selected.symbol, selected.name);
    loadLists();
  };

  const q = selected ? quotes[selected.symbol] : null;
  const up = q && q.changePercent >= 0;
  const px = n => fmt(n, n == null ? 2 : priceDigits(n));
  const fmt = (n, d = 2) => (n == null ? '—' : Number(n).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d }));
  const activeAlertCount = alerts.filter(a => a.status === 'active').length;
  const marketCap = profile && fmtMarketCap(profile.marketCap, profile.marketCapFmt, profile.currency);

  if (session === undefined) return <div className="login-screen"><div className="login-card"><div className="login-logo">📈</div></div></div>;
  if (!session.user) return <LoginScreen oauthConfigured={session.oauthConfigured} />;
  if (session.mfaRequired) return <MfaGate onDone={() => api.me().then(setSession)} />;

  return (
    <div className="app">
      <header className="topbar">
        <div className="logo">📈 Stock Tracker</div>
        <Search onSelect={selectSymbol} onAddToWatchlist={addToWatchlist} />
        <button
          className="bell-btn"
          title="Broker connections & portfolio"
          onClick={() => {
            let pref = null;
            try { pref = localStorage.getItem('default-broker'); } catch { /* */ }
            if (pref === 'ibkr' && session.user.id === 1) setBrokerOpen(true);
            else if (pref === 'manual') setHub({ open: true, view: 'manual' });
            else setHub({ open: true, view: 'hub' });
          }}
        >💼 Broker</button>
        <button className="bell-btn" onClick={() => setScannerOpen(true)} title="Stock scanner">
          🔍 Scanner
        </button>
        <button className="bell-btn" onClick={() => setAlertsOpen(true)} title="All price alerts">
          🔔 Alerts{activeAlertCount > 0 && <span className="bell-count">{activeAlertCount}</span>}
        </button>
        <button
          className="theme-btn"
          title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          onClick={() => setTheme(t => (t === 'dark' ? 'light' : 'dark'))}
        >{theme === 'dark' ? '☀️' : '🌙'}</button>
        {!session.localMode && (
          <button className="theme-btn" title={session.mfaEnabled ? 'MFA: enabled' : 'Set up two-factor authentication'} onClick={() => setMfaOpen(true)}>
            {session.mfaEnabled ? '🛡️' : '🔓'}
          </button>
        )}
        <div className="profile-chip" title={session.user.email || ''}>
          {session.user.avatar
            ? <img className="profile-avatar" src={session.user.avatar} alt="" referrerPolicy="no-referrer" />
            : <span className="profile-avatar fallback">{(session.user.name || '?')[0]}</span>}
          <span className="profile-name">{session.localMode ? `${session.user.name} · local` : session.user.name}</span>
          {!session.localMode && (
            <button className="link-btn" onClick={async () => { await api.logout(); window.location.reload(); }}>Logout</button>
          )}
        </div>
      </header>

      <div className="layout">
        <main className="main">
          {selected ? (
            <>
              <div className="symbol-header">
                <div className="symbol-title">
                  <Logo symbol={selected.symbol} domain={profile && profile.domain} size={30} />
                  <span className="big-sym">{selected.symbol}</span>
                  <span className="flag" title={q && q.exchange}>{flagFor(selected.symbol)}</span>
                  <StockHover symbol={selected.symbol}>
                    <span className="big-name">{(q && q.name) || selected.name || ''}</span>
                  </StockHover>
                  {marketCap && <span className="mcap" title="Market cap">MCap {marketCap}</span>}
                  {q && <span className={`market-state ${q.marketState === 'REGULAR' ? 'open' : ''}`}>{MARKET_STATES[q.marketState] || 'closed'}</span>}
                  <AddToListMenu lists={lists} symbol={selected.symbol} name={selected.name} onToggle={toggleInList} />
                </div>
                {q && (
                  <div className="symbol-price">
                    <span className={`big-price ${up ? 'up' : 'down'}`}>{px(q.price)} <small>{q.currency}</small></span>
                    <span className={`big-chg ${up ? 'up' : 'down'}`}>{up ? '+' : ''}{q.change == null ? '—' : fmt(q.change, priceDigits(q.price))} ({up ? '+' : ''}{fmt(q.changePercent)}%)</span>
                    {q.ext && (
                      <span className="ext-price" title="Extended-hours trading (low liquidity — prices can move fast)">
                        {q.ext.session === 'pre' ? '☀️ Pre-market' : '🌙 After-hours'}: <b>{px(q.ext.price)}</b>
                        {q.ext.changePercent != null && (
                          <span className={q.ext.changePercent >= 0 ? 'up' : 'down'}> {q.ext.changePercent >= 0 ? '+' : ''}{fmt(q.ext.changePercent)}%</span>
                        )}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <ReturnWidget symbol={selected.symbol} />
              <Chart
                symbol={selected.symbol}
                view={view}
                onView={patch => {
                  const next = { ...view, ...patch };
                  setView(next);
                  saveView(selected.symbol, next);
                }}
                livePrice={q && q.price}
                extPrice={q && q.ext && q.ext.price}
                theme={theme}
                alertLines={alerts.filter(a => a.status === 'active' && a.symbol === selected.symbol)}
                priceAction={session.user.id === 1 && addon.priceAction ? { ...addon.priceAction, run: setActionPrice } : null}
                onCreateAlert={async (condition, price, drawingKey) => {
                  await api.createAlert({ symbol: selected.symbol, name: (q && q.name) || selected.name, condition, price, drawingKey });
                  loadAlerts();
                }}
                onUpdateAlert={async (id, patch) => {
                  await api.updateAlert(id, patch);
                  loadAlerts();
                }}
                onDeleteAlert={async id => {
                  await api.deleteAlert(id);
                  loadAlerts();
                }}
              />
            </>
          ) : (
            <div className="welcome">
              <h2>Welcome 👋</h2>
              <p>Search for a stock above (try <b>AAPL</b>, <b>SMCI</b> or <b>TEVA.TA</b>) and click ＋ to add it to your watchlist.</p>
            </div>
          )}
        </main>

        <aside className="sidebar" style={{ width: sidebarWidth }}>
          <div className="sidebar-grip" title="Drag to resize the side panel" onPointerDown={startSidebarResize} />
          <Watchlists
            lists={lists}
            activeId={activeListId}
            onSwitch={setActiveListId}
            onCreate={async name => { const l = await api.createWatchlist(name); await loadLists(); setActiveListId(l.id); }}
            onRename={async (id, name) => { await api.renameWatchlist(id, name); loadLists(); }}
            onReorder={async (dragId, targetId) => {
              // optimistic reorder: move the dragged tab to the target's slot
              const order = lists.map(l => l.id);
              const from = order.indexOf(dragId);
              const to = order.indexOf(targetId);
              if (from === -1 || to === -1) return;
              order.splice(to, 0, order.splice(from, 1)[0]);
              setLists(cur => order.map(id => cur.find(l => l.id === id)).filter(Boolean));
              await api.reorderWatchlists(order).catch(() => {});
              loadLists();
            }}
            onDelete={async id => { await api.deleteWatchlist(id); loadLists(); }}
            quotes={quotes}
            sectors={sectors}
            onMinWidth={setSidebarMin}
            selectedSymbol={selected && selected.symbol}
            onSelectSymbol={selectSymbol}
            onRemoveItem={async (id, symbol) => { await api.removeItem(id, symbol); loadLists(); }}
          />
          <Notes symbol={selected && selected.symbol} />
        </aside>
      </div>

      <ScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onSelectSymbol={selectSymbol}
        onAddToWatchlist={addToWatchlist}
      />

      <AlertsModal
        open={alertsOpen}
        onClose={() => setAlertsOpen(false)}
        alerts={alerts}
        selectedSymbol={selected && selected.symbol}
        selectedName={selected && selected.name}
        currentPrice={q && q.price}
        notifyStatus={notifyStatus}
        onCreate={async a => { await api.createAlert(a); loadAlerts(); }}
        onDelete={async id => { await api.deleteAlert(id); loadAlerts(); }}
        onReactivate={async id => { await api.reactivateAlert(id); loadAlerts(); }}
        onTest={() => api.notifyTest()}
        onConnectTelegram={() => setTelegramOpen(true)}
        onSelectSymbol={selectSymbol}
      />

      <BrokerHub
        open={hub.open}
        initialView={hub.view}
        onClose={() => setHub({ open: false, view: 'hub' })}
        isOwner={session.user.id === 1}
        onOpenIbkr={() => setBrokerOpen(true)}
        onSelectSymbol={selectSymbol}
      />

      <BrokerModal
        open={brokerOpen}
        onClose={() => setBrokerOpen(false)}
        onSelectSymbol={selectSymbol}
        onSwitchBroker={() => { try { localStorage.removeItem('default-broker'); } catch { /* */ } setHub({ open: true, view: 'hub' }); }}
      />

      <MfaModal
        open={mfaOpen}
        onClose={() => setMfaOpen(false)}
        mfaEnabled={Boolean(session.mfaEnabled)}
        onChanged={() => api.me().then(setSession).catch(() => {})}
      />

      {selected && actionPrice != null && addon.priceAction && (
        <addon.priceAction.Dialog
          onClose={() => setActionPrice(null)}
          symbol={selected.symbol}
          name={selected.name}
          currentPrice={q && q.price}
          prefillPrice={actionPrice}
          mfaEnabled={Boolean(session.mfaEnabled)}
          onNeedMfa={() => setMfaOpen(true)}
        />
      )}

      <TelegramModal
        open={telegramOpen}
        onClose={() => setTelegramOpen(false)}
        connected={Boolean(notifyStatus && notifyStatus.telegram)}
        onChanged={() => api.notifyStatus().then(setNotifyStatus).catch(() => {})}
      />
    </div>
  );
}
