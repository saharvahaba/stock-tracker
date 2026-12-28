import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';

export default function Notes({ symbol }) {
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  const timerRef = useRef(null);
  const pendingRef = useRef(null);              // { symbol, text } not saved yet
  const savingRef = useRef(Promise.resolve());
  const [loadedFor, setLoadedFor] = useState(null); // whose note is in the box

  const flush = useCallback(() => {
    clearTimeout(timerRef.current);
    const p = pendingRef.current;
    pendingRef.current = null;
    if (p) {
      savingRef.current = savingRef.current.then(() => api.saveNote(p.symbol, p.text))
        .then(() => setStatus('saved ✓'), () => setStatus(`⚠ ${p.symbol}: save failed`));
    }
    return savingRef.current;
  }, []);

  useEffect(() => {
    if (!symbol) return;
    let cancelled = false; // a slow answer for the previous stock must not land here
    setLoadedFor(null); setText(''); setStatus('');
    flush().then(() => api.getNote(symbol)).then(n => {
      if (cancelled) return;
      setText(n.text || ''); setLoadedFor(symbol); setStatus('');
    }).catch(() => { if (!cancelled) setStatus('⚠ could not load'); });
    return () => { cancelled = true; };
  }, [symbol, flush]);

  // closing the page must not drop the last words
  useEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('pagehide', flush); flush(); };
  }, [flush]);

  const onChange = e => {
    setText(e.target.value);
    setStatus('typing…');
    pendingRef.current = { symbol, text: e.target.value };
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(flush, 600);
  };

  return (
    <div className="panel notes">
      <div className="panel-header">
        <span className="panel-title">Notes {symbol ? `· ${symbol}` : ''}</span>
        <span className="note-status">{status}</span>
      </div>
      <textarea
        className="note-area"
        placeholder={symbol ? `Your notes on ${symbol}…` : 'Select a stock to write notes'}
        value={text}
        onChange={onChange}
        disabled={!symbol || loadedFor !== symbol}
      />
    </div>
  );
}
