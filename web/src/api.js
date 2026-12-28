export async function j(url, opts) {
  const res = await fetch(url, opts);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { msg = (await res.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  return res.json();
}

export const json = (method, body) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});

export const api = {
  // returns {user, localMode} or null when not logged in
  me: async () => {
    const res = await fetch('/api/me');
    const body = await res.json().catch(() => null);
    if (res.status === 401) return { user: null, oauthConfigured: body && body.oauthConfigured };
    return body;
  },
  logout: () => j('/auth/logout', { method: 'POST' }),
  telegramLink: () => j('/api/telegram/link', { method: 'POST' }),
  telegramStatus: () => j('/api/telegram/status'),
  telegramDisconnect: () => j('/api/telegram/link', { method: 'DELETE' }),
  ipoList: () => j('/api/ipo'),
  ipoAdd: (companyName, expectedSymbol) => j('/api/ipo', json('POST', { companyName, expectedSymbol })),
  ipoDelete: id => j(`/api/ipo/${id}`, { method: 'DELETE' }),
  ipoCheck: () => j('/api/ipo/check', { method: 'POST' }),
  brokerHealth: () => j('/api/broker/health'),
  brokerAccount: () => j('/api/broker/account'),
  brokerPositions: () => j('/api/broker/positions'),
  manualList: () => j('/api/manual'),
  manualAdd: (symbol, quantity, avgCost) => j('/api/manual', json('POST', { symbol, quantity, avgCost })),
  manualDelete: symbol => j(`/api/manual/${encodeURIComponent(symbol)}`, { method: 'DELETE' }),
  manualImport: csv => j('/api/manual/import', json('POST', { csv })),
  mfaSetup: () => j('/api/mfa/setup', { method: 'POST' }),
  mfaVerifySetup: code => j('/api/mfa/verify-setup', json('POST', { code })),
  mfaVerify: code => j('/api/mfa/verify', json('POST', { code })),
  mfaEmailCode: () => j('/api/mfa/email-code', { method: 'POST' }),
  mfaDisable: code => j('/api/mfa/disable', json('POST', { code })),

  search: q => j(`/api/search?q=${encodeURIComponent(q)}`),
  quote: symbols => j(`/api/quote?symbols=${encodeURIComponent(symbols.join(','))}`),
  history: (symbol, range, interval, prePost) => j(`/api/history?symbol=${encodeURIComponent(symbol)}&range=${range}${interval && interval !== 'auto' ? `&interval=${interval}` : ''}${prePost ? '&prePost=1' : ''}`),
  historyFull: (symbol, interval, prePost) => j(`/api/history?symbol=${encodeURIComponent(symbol)}&interval=${interval}&full=1${prePost ? '&prePost=1' : ''}`),
  historyBefore: (symbol, interval, before, prePost) => j(`/api/history?symbol=${encodeURIComponent(symbol)}&interval=${interval}&before=${before}${prePost ? '&prePost=1' : ''}`),
  profile: symbol => j(`/api/profile/${encodeURIComponent(symbol)}`),
  sectors: symbols => j(`/api/sectors?symbols=${encodeURIComponent(symbols.join(','))}`),
  screener: params => j('/api/screener', json('POST', params)),
  returnPct: (symbol, days) => j(`/api/return?symbol=${encodeURIComponent(symbol)}&days=${days}`),

  watchlists: () => j('/api/watchlists'),
  createWatchlist: name => j('/api/watchlists', json('POST', { name })),
  renameWatchlist: (id, name) => j(`/api/watchlists/${id}`, json('PUT', { name })),
  reorderWatchlists: ids => j('/api/watchlists/reorder', json('PUT', { ids })),
  deleteWatchlist: id => j(`/api/watchlists/${id}`, { method: 'DELETE' }),
  addItem: (id, symbol, name) => j(`/api/watchlists/${id}/items`, json('POST', { symbol, name })),
  removeItem: (id, symbol) => j(`/api/watchlists/${id}/items/${encodeURIComponent(symbol)}`, { method: 'DELETE' }),

  getNote: symbol => j(`/api/notes/${encodeURIComponent(symbol)}`),
  saveNote: (symbol, text) => j(`/api/notes/${encodeURIComponent(symbol)}`, { ...json('PUT', { text }), keepalive: text.length < 20000 }),

  chartViews: () => j('/api/views'),
  saveChartView: (symbol, view) => j(`/api/views/${encodeURIComponent(symbol)}`, { ...json('PUT', view), keepalive: true }),

  getDrawings: symbol => j(`/api/drawings/${encodeURIComponent(symbol)}`),
  // keepalive: still delivered when the page is closing (browsers cap such requests at 64 KB)
  saveDrawings: (symbol, drawings) => {
    const opts = json('PUT', drawings);
    return j(`/api/drawings/${encodeURIComponent(symbol)}`, { ...opts, keepalive: opts.body.length < 60000 });
  },

  alerts: () => j('/api/alerts'),
  createAlert: a => j('/api/alerts', json('POST', a)),
  updateAlert: (id, patch) => j(`/api/alerts/${id}`, json('PUT', patch)),
  deleteAlert: id => j(`/api/alerts/${id}`, { method: 'DELETE' }),
  reactivateAlert: id => j(`/api/alerts/${id}/reactivate`, { method: 'POST' }),
  notifyStatus: () => j('/api/notify/status'),
  notifyTest: () => j('/api/notify/test', { method: 'POST' })
};
