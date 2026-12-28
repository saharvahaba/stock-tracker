import { useEffect, useRef, useState } from 'react';

// Small dropdown: options = [{ key, label, hint? }] (null = a dividing line)
export default function Menu({ label, value, options, onPick, title, columns = 1 }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const items = () => [...box.current.querySelectorAll('[role="menuitemradio"]')];

  useEffect(() => {
    if (!open) return;
    const all = items();
    (all.find(b => b.getAttribute('aria-checked') === 'true') || all[0]).focus({ preventScroll: true });
    const away = e => { if (!box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const onKey = e => {
    if (!open) return;
    if (e.key === 'Escape' || e.key === 'Tab') { setOpen(false); box.current.querySelector('.menu-btn').focus(); return; }
    const step = { ArrowDown: columns, ArrowUp: -columns, ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const all = items();
    all[(all.indexOf(document.activeElement) + step + all.length) % all.length].focus();
  };

  return (
    <div className="menu" ref={box} onKeyDown={onKey}>
      <button className={`menu-btn ${open ? 'open' : ''}`} title={title} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        {label}<svg width="9" height="6" viewBox="0 0 9 6" aria-hidden="true"><path d="M1 1l3.5 3.5L8 1" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
      </button>
      {open && (
        <div className="menu-drop" role="menu" style={{ gridTemplateColumns: `repeat(${columns}, auto)` }}>
          {options.map((o, i) => (o === null ? <hr key={i} /> : (
            <button key={o.key} role="menuitemradio" aria-checked={o.key === value} className={o.key === value ? 'on' : ''} onClick={() => { setOpen(false); onPick(o.key); }}>
              {o.label}{o.hint && <small>{o.hint}</small>}
            </button>
          )))}
        </div>
      )}
    </div>
  );
}
