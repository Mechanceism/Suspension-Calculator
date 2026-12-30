/**
 * View menu (top bar): what is drawn, in every viewport (Corner and Vehicle). Replaces the old
 * Browser tab. Stays open while you toggle; closes on a click outside or Esc.
 */
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../store';
import { SHOWN_PARTS, SHOWN_MARKS } from '../viewItems';
import { COLORS } from '../viewport/Scene';
import { GRIP_STOPS, LOAD_STOPS } from '../gripColors';
import { useCarFlags, setCarFlags } from '../viewport/CarTags';

function Row({ label, color, checked, onToggle, onEdit }: { label: string; color: string; checked: boolean; onToggle: () => void; onEdit?: () => void }) {
  return (
    <div className="view-row">
      <label>
        <input type="checkbox" checked={checked} onChange={onToggle} />
        <span className="swatch" style={{ background: color }} />
        <span>{label}</span>
      </label>
      {onEdit && <button className="icon-btn" title="Select and edit (Corner view)" onClick={onEdit}>✎</button>}
    </div>
  );
}

export function ViewMenu() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const vis = useApp((s) => s.visibility);
  const toggle = useApp((s) => s.toggleVisibility);
  const select = useApp((s) => s.select);
  const workspace = useApp((s) => s.workspace);
  const follow = useApp((s) => s.followFocus);
  const trails = useApp((s) => s.trails);
  const ghosts = useApp((s) => s.ghosts);
  const simpleTire = useApp((s) => s.simpleTire);
  const gripColors = useApp((s) => s.gripColors);
  const tireColorBy = useApp((s) => s.tireColorBy);
  const wheelSpin = useApp((s) => s.wheelSpin);
  const carFlags = useCarFlags((s) => s.on);
  const set = useApp((s) => s.set);
  const focusOn = useApp((s) => s.focusOn);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc); };
  }, [open]);

  return (
    <div className="file-menu view-menu" ref={root}>
      <button className={`menu-btn${open ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}>View</button>
      {open && (
        <div className="menu view-menu-panel" role="menu">
          <div className="menu-head">Parts <span className="muted">(all views)</span></div>
          {SHOWN_PARTS.map((c) => (
            <Row
              key={c.key} label={c.label} color={c.color} checked={vis[c.key]} onToggle={() => toggle(c.key)}
              onEdit={workspace === 'corner' ? () => { select({ kind: 'component', id: c.select }); setOpen(false); } : undefined}
            />
          ))}
          <div className="menu-sep" />
          <div className="menu-head">Construction</div>
          {SHOWN_MARKS.map((c) => <Row key={c.key} label={c.label} color={c.color} checked={vis[c.key]} onToggle={() => toggle(c.key)} />)}
          <div className="menu-sep" />
          <div className="menu-head">Motion & display</div>
          <Row label="Motion trails (corner)" color="#ffffff" checked={trails} onToggle={() => set('trails', !trails)} />
          <Row label="Ghost at travel limits (corner)" color="#ffffff" checked={ghosts} onToggle={() => set('ghosts', !ghosts)} />
          <Row label="Camera follows focused part" color="#ffffff" checked={follow} onToggle={() => set('followFocus', !follow)} />
          <Row label="Plain cylinder tire (no shoulders)" color={COLORS.wheel} checked={simpleTire} onToggle={() => set('simpleTire', !simpleTire)} />
          <Row label="Tire colours (key at the view's bottom right)" color={tireColorBy === 'grip' ? GRIP_STOPS[2]!.color : LOAD_STOPS[0]!.color} checked={gripColors} onToggle={() => set('gripColors', !gripColors)} />
          <Row label="Wheels turn in playback (spokes and tread marks)" color={COLORS.wheel} checked={wheelSpin} onToggle={() => set('wheelSpin', !wheelSpin)} />
          <Row label="Car numbers (a flag over each car compared: ①②③, its Results column)" color="#ffffff" checked={carFlags} onToggle={() => setCarFlags(!carFlags)} />
          {gripColors && (
            <div className="view-row view-subrow">
              {(['grip', 'load'] as const).map((b) => (
                <label key={b}>
                  <input type="radio" name="tire-color-by" checked={tireColorBy === b} onChange={() => set('tireColorBy', b)} />
                  <span>{b === 'grip' ? 'by grip use (grey → yellow → orange, red past the grip)' : 'by load vs. at rest (blue lighter, orange heavier)'}</span>
                </label>
              ))}
            </div>
          )}
          <div className="menu-sep" />
          <button role="menuitem" onClick={() => { focusOn('corner'); setOpen(false); }}>Fit everything in view<kbd>double middle-click</kbd></button>
        </div>
      )}
    </div>
  );
}
