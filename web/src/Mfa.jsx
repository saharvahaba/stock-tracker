import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api } from './api';

// Full-screen gate shown after Google login when the account has MFA enabled
export function MfaGate({ onDone }) {
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async e => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await api.mfaVerify(code);
      onDone();
    } catch (err) {
      setMsg(err.message);
    } finally {
      setBusy(false);
    }
  };

  const sendEmail = async () => {
    setMsg(null);
    try {
      await api.mfaEmailCode();
      setMsg('📧 Code sent — check your email (valid 10 minutes).');
    } catch (err) {
      setMsg(err.message);
    }
  };

  return (
    <div className="login-screen">
      <div className="login-card">
        <div className="login-logo">🔐</div>
        <h1>Two-factor verification</h1>
        <p>Enter the 6-digit code from your authenticator app.</p>
        <form onSubmit={submit} className="mfa-form">
          <input
            autoFocus inputMode="numeric" maxLength={6} placeholder="123456"
            className="mfa-code-input"
            value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))}
          />
          <button type="submit" className="scan-btn" disabled={busy || code.length !== 6}>{busy ? 'Checking…' : 'Verify'}</button>
        </form>
        {msg && <p className="mfa-msg">{msg}</p>}
        <button className="link-btn" onClick={sendEmail}>Send a code by email instead</button>
      </div>
    </div>
  );
}

// Settings modal: enable (QR) / disable MFA
export function MfaModal({ open, onClose, mfaEnabled, onChanged }) {
  const [setup, setSetup] = useState(null); // {secret, otpauth}
  const [qr, setQr] = useState(null);
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    if (!open) { setSetup(null); setQr(null); setCode(''); setMsg(null); }
  }, [open]);

  if (!open) return null;

  const begin = async () => {
    setMsg(null);
    try {
      const s = await api.mfaSetup();
      setSetup(s);
      setQr(await QRCode.toDataURL(s.otpauth, { width: 220, margin: 1 }));
    } catch (e) {
      setMsg(e.message);
    }
  };

  const confirm = async e => {
    e.preventDefault();
    setMsg(null);
    try {
      await api.mfaVerifySetup(code);
      setMsg('✓ MFA enabled');
      onChanged();
      setTimeout(onClose, 900);
    } catch (err) {
      setMsg(err.message);
    }
  };

  const disable = async e => {
    e.preventDefault();
    setMsg(null);
    try {
      await api.mfaDisable(code);
      setMsg('MFA disabled');
      onChanged();
      setTimeout(onClose, 900);
    } catch (err) {
      setMsg(err.message);
    }
  };

  return (
    <div className="modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal tg-modal">
        <div className="modal-header">
          <span className="panel-title">🔐 Two-Factor Authentication</span>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>

        {mfaEnabled ? (
          <>
            <p className="tg-intro">MFA is <b className="up">enabled</b> — every login requires a code. To disable, enter a current code:</p>
            <form onSubmit={disable} className="mfa-form">
              <input inputMode="numeric" maxLength={6} placeholder="123456" className="mfa-code-input" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} />
              <button type="submit" className="tool-btn danger" disabled={code.length !== 6}>Disable MFA</button>
            </form>
          </>
        ) : !setup ? (
          <>
            <p className="tg-intro">Protect your login with an authenticator app — Google Authenticator, Microsoft Authenticator, 1Password, etc.</p>
            <button className="scan-btn" onClick={begin}>Start setup</button>
          </>
        ) : (
          <>
            <p className="tg-intro">1. Scan this QR with your authenticator app:</p>
            {qr && <img className="mfa-qr" src={qr} alt="MFA QR code" />}
            <p className="mfa-secret">Can't scan? Enter manually: <code>{setup.secret}</code></p>
            <p className="tg-intro">2. Enter the 6-digit code the app shows:</p>
            <form onSubmit={confirm} className="mfa-form">
              <input autoFocus inputMode="numeric" maxLength={6} placeholder="123456" className="mfa-code-input" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} />
              <button type="submit" className="scan-btn" disabled={code.length !== 6}>Confirm & enable</button>
            </form>
          </>
        )}
        {msg && <p className="mfa-msg">{msg}</p>}
      </div>
    </div>
  );
}
