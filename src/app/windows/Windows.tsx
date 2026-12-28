/**
 * Round 24, windows: the docks (left, right, bottom; their tabs), floating windows, windows popped out into a browser
 * window of their own, and the Window menu. What each window shows comes from the app (it changes with the tab:
 * Corner, Vehicle…). Any window can be dragged around the page: a floating one by its title bar, a docked one by its
 * tab or title bar (it comes out floating under the pointer); dropped near the left, right or bottom edge it docks
 * there.
 */
import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import {
  useWindows, useDropHint, updateWindows, resetWindows, placeWin, openWin, raiseWin, setRect, setDockSize, edgeAt, docked, shownAt,
  WIN_IDS, DEFAULT_SIZE, type WinId, type Dock, type Place,
} from './windowStore';
import { useApp } from '../store';

/** What a window shows now: its title, its contents, whether its contents scroll as one (else they lay out their own). */
export interface WinContent { title: string; body: ReactNode; scroll?: boolean }
export type WinContents = Record<WinId, WinContent>;

const PLACE_WORDS: Record<Place, string> = { left: 'Docked left', right: 'Docked right', bottom: 'Docked at the bottom', float: 'Floating', popout: 'Own window', closed: 'Closed' };
const PLACE_CHIPS: [Place, string, string][] = [
  ['left', 'Left', 'Docked at the left side'], ['right', 'Right', 'Docked at the right side'], ['bottom', 'Bottom', 'Docked at the bottom, under the view'],
  ['float', 'Float', 'Floating over the page'], ['popout', 'Own window', 'In a window of its own (drag it to another screen)'],
];

const page = () => ({ w: window.innerWidth, h: window.innerHeight });

/**
 * Drag a floating window with the pointer (from where it was grabbed); dropped near a page edge, it docks there. The
 * pointer is followed on the whole page, so the window can be re-rendered (or come out of a dock) mid-drag.
 */
function dragWindow(id: WinId, grab: { dx: number; dy: number }) {
  document.body.classList.add('win-dragging');
  const move = (e: PointerEvent) => {
    const r = useWindows.getState().wins[id].rect;
    updateWindows((s) => setRect(s, id, { ...r, x: e.clientX - grab.dx, y: e.clientY - grab.dy }, page()));
    const dock = edgeAt(e.clientX, e.clientY, page());
    if (useDropHint.getState().dock !== dock) useDropHint.setState({ dock });
  };
  const end = (e: PointerEvent) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    document.body.classList.remove('win-dragging');
    const dock = e.type === 'pointerup' ? edgeAt(e.clientX, e.clientY, page()) : null;
    useDropHint.setState({ dock: null });
    if (dock) updateWindows((s) => placeWin(s, id, dock));
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}

/** Pressing on a docked window's tab or title bar: a click as before; moved a few pixels, it comes out floating and follows. */
function undockOnDrag(id: WinId, e: RPointerEvent) {
  if (e.button !== 0 || (e.target as HTMLElement).closest('.win-tools')) return;
  const x0 = e.clientX, y0 = e.clientY;
  const move = (m: PointerEvent) => {
    if (Math.hypot(m.clientX - x0, m.clientY - y0) < 6) return;
    stop();
    const grab = { dx: 60, dy: 14 };
    updateWindows((s) => {
      const r = s.wins[id].rect;
      return setRect(placeWin(s, id, 'float'), id, { ...r, x: m.clientX - grab.dx, y: m.clientY - grab.dy }, page());
    });
    dragWindow(id, grab);
  };
  const stop = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', stop);
}

/** The buttons on a window's title bar: dock left / bottom / right, float, pop out, close. */
function WinTools({ id, place }: { id: WinId; place: Place }) {
  const to = (p: Place) => () => updateWindows((s) => placeWin(s, id, p));
  return (
    <span className="win-tools">
      {place !== 'left' && <button className="icon-btn" onClick={to('left')} title="Dock at the left side">⇤</button>}
      {place !== 'bottom' && <button className="icon-btn" onClick={to('bottom')} title="Dock at the bottom, under the view">⤓</button>}
      {place !== 'right' && <button className="icon-btn" onClick={to('right')} title="Dock at the right side">⇥</button>}
      {place !== 'float' && <button className="icon-btn" onClick={to('float')} title="Float over the page (move it by its title bar, size it from its corner)">❐</button>}
      {place !== 'popout' && <button className="icon-btn" onClick={to('popout')} title="Open in a window of its own (drag it to another screen); closing that window docks it again">⧉</button>}
      <button className="icon-btn" onClick={to('closed')} title="Close (the Window menu opens it again)">✕</button>
    </span>
  );
}

const Body = ({ id, c }: { id: WinId; c: WinContent }) => <div className={`win-body win-${id}${c.scroll ? ' scroll' : ''}`}>{c.body}</div>;

/** A dock: its windows as tabs (drag one out to move it), the shown one's contents. */
export function DockArea({ side, contents }: { side: Dock; contents: WinContents }) {
  const s = useWindows();
  const ids = docked(s, side);
  const shown = shownAt(s, side);
  if (!shown) return null;
  return (
    <aside className={`${side === 'bottom' ? 'dock-bottom' : side} dock`} data-dock={side} style={{ gridArea: side }}>
      <div className="win-head" onPointerDown={(e) => undockOnDrag(shown, e)} title="Drag a tab (or here) to move the window: to an edge to dock it there, anywhere else to float it">
        <span className="win-tabs" role="tablist">
          {ids.map((id) => (
            <button key={id} role="tab" aria-selected={id === shown} className={`win-tab${id === shown ? ' on' : ''}`}
              onPointerDown={(e) => { e.stopPropagation(); undockOnDrag(id, e); }}
              onClick={() => updateWindows((x) => ({ ...x, active: { ...x.active, [side]: id } }))}>{contents[id].title}</button>
          ))}
        </span>
        <WinTools id={shown} place={side} />
      </div>
      <Body id={shown} c={contents[shown]} />
    </aside>
  );
}

/** Drag handle between a dock and the view (its size saved with the layout). */
export function DockSplitter({ side }: { side: Dock }) {
  const size = useWindows((s) => s.size[side]);
  const [drag, setDrag] = useState<{ at: number; size: number } | null>(null);
  const across = side === 'bottom';
  const sign = side === 'right' || side === 'bottom' ? -1 : 1;
  const at = (e: RPointerEvent) => (across ? e.clientY : e.clientX);
  const set = (px: number) => updateWindows((s) => setDockSize(s, side, Math.min(px, (across ? window.innerHeight : window.innerWidth) * 0.6)));
  return (
    <div
      className={`splitter${across ? ' across' : ''}${drag ? ' active' : ''}`} style={{ gridArea: side === 'left' ? 'lsplit' : side === 'right' ? 'rsplit' : 'bsplit' }}
      role="separator" aria-orientation={across ? 'horizontal' : 'vertical'} title="Drag to resize · double-click to reset"
      onPointerDown={(e: RPointerEvent) => { (e.target as Element).setPointerCapture(e.pointerId); setDrag({ at: at(e), size }); }}
      onPointerMove={(e: RPointerEvent) => { if (drag) set(drag.size + sign * (at(e) - drag.at)); }}
      onPointerUp={(e: RPointerEvent) => { (e.target as Element).releasePointerCapture(e.pointerId); setDrag(null); }}
      onDoubleClick={() => set(DEFAULT_SIZE[side])}
    />
  );
}

/** A floating window: moved by its title bar (to a page edge: docked there), sized from its corner. */
function FloatWin({ id, c }: { id: WinId; c: WinContent }) {
  const w = useWindows((s) => s.wins[id]);
  const [size, setSize] = useState<{ x: number; y: number; r: typeof w.rect } | null>(null);
  const r = w.rect;
  const startMove = (e: RPointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    updateWindows((s) => raiseWin(s, id));
    dragWindow(id, { dx: e.clientX - r.x, dy: e.clientY - r.y });
  };
  return (
    <div className={`float-win${size ? ' sizing' : ''}`} style={{ left: r.x, top: r.y, width: r.w, height: r.h, zIndex: 60 + w.z }}
      onPointerDownCapture={() => updateWindows((s) => raiseWin(s, id))} role="dialog" aria-label={c.title}>
      <div className="win-head" onPointerDown={startMove} title="Drag to move · to the left, right or bottom edge to dock it there">
        <span className="win-title">{c.title}</span>
        <WinTools id={id} place="float" />
      </div>
      <Body id={id} c={c} />
      <div className="float-size" title="Drag to size"
        onPointerDown={(e) => { (e.currentTarget as Element).setPointerCapture(e.pointerId); setSize({ x: e.clientX, y: e.clientY, r }); }}
        onPointerMove={(e) => { if (size) updateWindows((s) => setRect(s, id, { ...size.r, w: size.r.w + e.clientX - size.x, h: size.r.h + e.clientY - size.y }, page())); }}
        onPointerUp={(e) => { (e.currentTarget as Element).releasePointerCapture(e.pointerId); setSize(null); }} />
    </div>
  );
}

/** Windows of their own about to close (closed a moment later, so one put back at once is kept, not flashed shut). */
const closing = new Map<WinId, { win: Window; timer: ReturnType<typeof setTimeout> }>();

/**
 * A window popped out into a browser window of its own (to drag to another screen): the page's styles copied into it
 * and the contents drawn there (the same app, so it stays live). Closing it docks the window again; Ctrl+Z / Ctrl+Y
 * there undo and redo the design as in the page.
 */
function PopoutWin({ id, c }: { id: WinId; c: WinContent }) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const title = useRef(c.title);
  title.current = c.title;
  useEffect(() => {
    const r = useWindows.getState().wins[id].rect;
    const kept = closing.get(id);
    closing.delete(id);
    if (kept) clearTimeout(kept.timer);
    const win = kept && !kept.win.closed ? kept.win
      : window.open('', `susp-${id}`, `popup,width=${r.w},height=${r.h},left=${Math.round(window.screenX + r.x)},top=${Math.round(window.screenY + r.y)}`);
    if (!win) {
      useApp.getState().notify('The browser blocked the new window: allow pop-ups for this page to open a window of its own.', 'warn');
      updateWindows((s) => placeWin(s, id, 'float'));
      return;
    }
    const doc = win.document;
    doc.title = `${title.current} · Suspension Calculator`;
    doc.head.replaceChildren(...[...document.head.querySelectorAll('style, link[rel="stylesheet"]')].map((n) => n.cloneNode(true)));
    doc.body.replaceChildren();
    doc.body.className = 'popout-body';
    const div = doc.createElement('div');
    div.className = 'popout-root';
    doc.body.appendChild(div);
    // Undo / redo from there (not while typing in a box: the box's own undo).
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) return;
      if ((e.ctrlKey || e.metaKey) && /^[zZyY]$/.test(e.key)) { e.preventDefault(); window.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey })); }
    };
    win.addEventListener('keydown', key);
    // Its window closed by the user: docked again where it was.
    const gone = () => updateWindows((s) => (s.wins[id].place === 'popout' ? placeWin(s, id, s.wins[id].last) : s));
    win.addEventListener('pagehide', gone);
    // Remember where it was put (its place and size on the screen, as the page's).
    const keep = () => updateWindows((s) => setRect(s, id, { x: win.screenX - window.screenX, y: win.screenY - window.screenY, w: win.innerWidth, h: win.innerHeight }, { w: 1e5, h: 1e5 }));
    win.addEventListener('resize', keep);
    // The page reloaded or closed: its windows go with it (they come back docked: readWindows).
    const bye = () => win.close();
    window.addEventListener('pagehide', bye);
    setRoot(div);
    return () => {
      window.removeEventListener('pagehide', bye);
      win.removeEventListener('pagehide', gone);
      win.removeEventListener('resize', keep);
      win.removeEventListener('keydown', key);
      closing.set(id, { win, timer: setTimeout(() => { closing.delete(id); win.close(); }, 50) });
      setRoot(null);
    };
  }, [id]);
  useEffect(() => { if (root) root.ownerDocument.title = `${c.title} · Suspension Calculator`; }, [root, c.title]);
  return root ? createPortal(<><div className="win-head"><span className="win-title">{c.title}</span><WinTools id={id} place="popout" /></div><Body id={id} c={c} /></>, root) : null;
}

/** Where a dragged window would dock if dropped now. */
function DropHint() {
  const dock = useDropHint((s) => s.dock);
  const size = useWindows((s) => (dock ? s.size[dock] : 0));
  if (!dock) return null;
  return <div className={`dock-hint ${dock}`} style={dock === 'bottom' ? { height: size } : { width: size }} />;
}

/** The floating and popped-out windows (drawn over the page, or in their own windows), and the drop hint. */
export function WindowLayer({ contents }: { contents: WinContents }) {
  // (Only where each is: a floating window's moves re-render it alone.)
  const places = useWindows(useShallow((s) => WIN_IDS.map((id) => s.wins[id].place)));
  return (
    <>
      {WIN_IDS.filter((_, i) => places[i] === 'float').map((id) => <FloatWin key={id} id={id} c={contents[id]} />)}
      {WIN_IDS.filter((_, i) => places[i] === 'popout').map((id) => <PopoutWin key={id} id={id} c={contents[id]} />)}
      <DropHint />
    </>
  );
}

/** Window menu (top bar): each window, where it is, and where to put it; reset the layout. */
export function WindowMenu({ titles }: { titles: Record<WinId, string> }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const s = useWindows();
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc); };
  }, [open]);
  const go = (id: WinId, p: Place) => updateWindows((x) => placeWin(x, id, p));
  return (
    <div className="file-menu" ref={root}>
      <button className={`menu-btn${open ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}
        title="The windows: the inputs, the results and the node view — open or close them, dock them left, right or at the bottom, float them, or give them a window of their own">Window</button>
      {open && (
        <div className="menu window-menu" role="menu">
          {WIN_IDS.map((id) => {
            const p = s.wins[id].place;
            return (
              <div key={id} className="window-row">
                <label className="window-name">
                  <input type="checkbox" checked={p !== 'closed'} onChange={(e) => updateWindows((x) => (e.target.checked ? openWin(x, id) : placeWin(x, id, 'closed')))} />
                  <b>{titles[id]}</b> <span className="muted small-text">{PLACE_WORDS[p]}</span>
                </label>
                <span className="window-places">
                  {PLACE_CHIPS.map(([to, label, title]) => (
                    <button key={to} className={`chip${p === to ? ' on' : ''}`} onClick={() => go(id, to)} title={title}>{label}</button>
                  ))}
                </span>
              </div>
            );
          })}
          <div className="menu-sep" />
          <button role="menuitem" onClick={() => { resetWindows(); setOpen(false); }} title="The inputs on the left, the results on the right, the node view closed">Reset the layout</button>
          <p className="hint">Drag a window by its tab or title bar to move it: to the left, right or bottom edge to dock it there. A dock with more than one window shows them as tabs. Saved on this computer, not in the project.</p>
        </div>
      )}
    </div>
  );
}

export { docked, shownAt };
