import { useEffect, useState } from 'react';
import { api } from './api';

export default function TelegramModal({ open, onClose, connected, onChanged }) {
  const [linkInfo, setLinkInfo] = useState(null);
  const [justConnected, setJustConnected] = useState(false);
  const [error, setError] = useState(null);

  // create a fresh personal link when the modal opens
  useEffect(() => {
    if (!open || connected) return;
    setJustConnected(false);
    setError(null);
    api.telegramLink().then(setLinkInfo).catch(e => setError(e.message));
  }, [open, connected]);

  // poll until the user presses Start in Telegram
  useEffect(() => {
    if (!open || connected || justConnected) return;
    const t = setInterval(async () => {
      try {
        const s = await api.telegramStatus();
        if (s.connected) {
          setJustConnected(true);
          onChanged();
        }
      } catch { /* transient */ }
    }, 3000);
    return () => clearInterval(t);
  }, [open, connected, justConnected, onChanged]);

  if (!open) return null;
  const isConnected = connected || justConnected;

  return (
    <div className="modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal tg-modal">
        <div className="modal-header">
          <span className="panel-title">Connect Telegram</span>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>

        {isConnected ? (
          <div className="tg-connected">
            <div className="tg-check">✓</div>
            <p>Telegram is connected — price alerts will reach your phone instantly.</p>
            <div className="tg-actions">
              <button className="scan-btn" onClick={onClose}>Done</button>
              <button className="link-btn danger" onClick={async () => { await api.telegramDisconnect(); onChanged(); onClose(); }}>Disconnect</button>
            </div>
          </div>
        ) : error ? (
          <div className="chart-error">⚠ {error}</div>
        ) : (
          <>
            <p className="tg-intro">Get price alerts as instant push notifications. No setup — two taps:</p>
            <ol className="tg-steps">
              <li>
                <a
                  className="scan-btn tg-open-btn"
                  href={linkInfo ? linkInfo.link : '#'}
                  target="_blank"
                  rel="noreferrer"
                >Open {linkInfo ? linkInfo.bot : 'the bot'} in Telegram</a>
              </li>
              <li>Press <b>Start</b> in the chat that opens.</li>
            </ol>
            <div className="tg-waiting">
              <span className="tg-spinner" /> Waiting for you to press Start — this window will confirm automatically.
            </div>
          </>
        )}
      </div>
    </div>
  );
}
