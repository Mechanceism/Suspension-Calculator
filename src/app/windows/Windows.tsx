/**
 * Round 24, windows: the side docks (their tabs), floating windows, windows popped out into a browser window of their
 * own, and the Window menu. What each window shows comes from the app (it changes with the tab: Corner, Vehicle…).
 */
import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import {
  useWindows, updateWindows, resetWindows, placeWin, openWin, raiseWin, setRect, setDockWidth, docked, shownAt, WIN_IDS, DEFAULT_WIDTH,
  type WinId, type Dock, type Place,
} from './windowStore';
import { useApp } from '../store';

/** What a window shows now: its title, its contents, whether its contents scroll as one (else they lay out their own). */
export interface WinContent { title: string; body: ReactNode; scroll?: boolean }
export type WinContents = Record<WinId, WinContent>;

const PLACE_WORDS: Record<Place, string> = { left: 'Docked left', right: 'Docked right', float: 'Floating', popout: 'Own window', closed: 'Closed' };

/** The buttons on a window's title bar: dock left / right, float, pop out, close. */
function WinTools({ id, place }: { id: WinId; place: Place }) {
  const to = (p: Place) => () => updateWindows((s) => placeWin(s, id, p));
  return (
    <span className="win-tools">
      {place !== 'left' && <button className="icon-btn" onClick={to('left')} title="Dock at the left side">⇤</button>}
      {place !== 'right' && <button className="icon-btn" onClick={to('right')} title="Dock at the right side">⇥</button>}
      {place !== 'float' && <button className="icon-btn" onClick={to('float')} title="Float over the page (move it by its title bar, size it from its corner)">❐</button>}
      {place !== 'popout' && <button className="icon-btn" onClick={to('popout')} title="Open in a window of its own (drag it to another screen); closing that window docks it again">⧉</button>}
      <button className="icon-btn" onClick={to('closed')} title="Close (the Window menu opens it again)">✕</button>
    </span>
  );
}

const Body = ({ id, c }: { id: WinId; c: WinContent }) => <div className={`win-body win-${id}${c.scroll ? ' scroll' : ''}`}>{c.body}</div>;

/** A side: its windows as tabs, the shown one's contents. */
export function DockArea({ side, contents }: { side: Dock; contents: WinContents }) {
  const s = useWindows();
  const ids = docked(s, side);
  const shown = shownAt(s, side);
  if (!shown) return null;
  return (
    <aside className={`${side} dock`} data-dock={side}>
      <div className="win-head">
        <span className="win-tabs" role="tablist">
          {ids.map((id) => (
            <button key={id} role="tab" aria-selected={id === shown} className={`win-tab${id === shown ? ' on' : ''}`}
              onClick={() => updateWindows((x) => ({ ...x, active: { ...x.active, [side]: id } }))}>{contents[id].title}</button>
          ))}
        </span>
        <WinTools id={shown} place={side} />
      </div>
      <Body id={shown} c={contents[shown]} />
    </aside>
  );
}

/** Drag handle between a side and the view (its width saved with the layout). */
export function DockSplitter({ side }: { side: Dock }) {
  const width = useWindows((s) => s.width[side]);
  const [drag, setDrag] = useState<{ x: number; w: number } | null>(null);
  const sign = side === 'left' ? 1 : -1;
  const set = (w: number) => updateWindows((s) => setDockWidth(s, side, Math.min(w, window.innerWidth * 0.6)));
  return (
    <div
      className={`splitter${drag ? ' active' : ''}`} style={{ gridArea: side === 'left' ? 'lsplit' : 'rsplit' }}
      role="separator" aria-orientation="vertical" title="Drag to resize · double-click to reset"
      onPointerDown={(e: RPointerEvent) => { (e.target as Element).setPointerCapture(e.pointerId); setDrag({ x: e.clientX, w: width }); }}
      onPointerMove={(e: RPointerEvent) => { if (drag) set(drag.w + sign * (e.clientX - drag.x)); }}
      onPointerUp={(e: RPointerEvent) => { (e.target as Element).releasePointerCapture(e.pointerId); setDrag(null); }}
      onDoubleClick={() => set(DEFAULT_WIDTH[side])}
    />
  );
}

const page = () => ({ w: window.innerWidth, h: window.innerHeight });

/** A floating window: moved by its title bar (to a page edge: docked there), sized from its corner. */
function FloatWin({ id, c }: { id: WinId; c: WinContent }) {
  const w = useWindows((s) => s.wins[id]);
  const [drag, setDrag] = useState<{ kind: 'move' | 'size'; x: number; y: number; r: typeof w.rect } | null>(null);
  const [edge, setEdge] = useState<Dock | null>(null);
  const r = w.rect;
  const start = (kind: 'move' | 'size') => (e: RPointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    updateWindows((s) => raiseWin(s, id));
    setDrag({ kind, x: e.clientX, y: e.clientY, r });
  };
  const move = (e: RPointerEvent) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    const next = drag.kind === 'move' ? { ...drag.r, x: drag.r.x + dx, y: drag.r.y + dy } : { ...drag.r, w: drag.r.w + dx, h: drag.r.h + dy };
    updateWindows((s) => setRect(s, id, next, page()));
    if (drag.kind === 'move') setEdge(e.clientX < 24 ? 'left' : e.clientX > window.innerWidth - 24 ? 'right' : null);
  };
  const end = (e: RPointerEvent) => {
    if (!drag) return;
    (e.currentTarget as Element).releasePointerCapture(e.pointerId);
    if (drag.kind === 'move' && edge) updateWindows((s) => placeWin(s, id, edge));
    setDrag(null); setEdge(null);
  };
  return (
    <>
      {edge && <div className={`dock-hint ${edge}`} />}
      <div className={`float-win${drag ? ' dragging' : ''}`} style={{ left: r.x, top: r.y, width: r.w, height: r.h, zIndex: 60 + w.z }}
        onPointerDownCapture={() => updateWindows((s) => raiseWin(s, id))} role="dialog" aria-label={c.title}>
        <div className="win-head" onPointerDown={start('move')} onPointerMove={move} onPointerUp={end} title="Drag to move · to a page edge to dock it there">
          <span className="win-title">{c.title}</span>
          <WinTools id={id} place="float" />
        </div>
        <Body id={id} c={c} />
        <div className="float-size" onPointerDown={start('size')} onPointerMove={move} onPointerUp={end} title="Drag to size" />
      </div>
    </>
  );
}

/**
 * A window popped out into a browser window of its own (to drag to another screen): the page's styles copied into it
 * and the contents drawn there (the same app, so it stays live). Closing it docks the window again; Ctrl+Z / Ctrl+Y
 * there undo and redo the design as in the page.
 */
/** Windows of their own about to close (closed a moment later, so one put back at once is kept, not flashed shut). */
const closing = new Map<WinId, { win: Window; timer: ReturnType<typeof setTimeout> }>();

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

/** The floating and popped-out windows (drawn over the page, or in their own windows). */
export function WindowLayer({ contents }: { contents: WinContents }) {
  // (Only where each is: a floating window's moves re-render it alone.)
  const places = useWindows(useShallow((s) => WIN_IDS.map((id) => s.wins[id].place)));
  return (
    <>
      {WIN_IDS.filter((_, i) => places[i] === 'float').map((id) => <FloatWin key={id} id={id} c={contents[id]} />)}
      {WIN_IDS.filter((_, i) => places[i] === 'popout').map((id) => <PopoutWin key={id} id={id} c={contents[id]} />)}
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
        title="The windows: the inputs, the results and the node view — open or close them, dock them left or right, float them, or give them a window of their own">Window</button>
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
                  {(['left', 'right', 'float', 'popout'] as const).map((to) => (
                    <button key={to} className={`chip${p === to ? ' on' : ''}`} onClick={() => go(id, to)}
                      title={to === 'popout' ? 'In a window of its own (drag it to another screen)' : PLACE_WORDS[to]}>
                      {to === 'left' ? 'Left' : to === 'right' ? 'Right' : to === 'float' ? 'Float' : 'Own window'}
                    </button>
                  ))}
                </span>
              </div>
            );
          })}
          <div className="menu-sep" />
          <button role="menuitem" onClick={() => { resetWindows(); setOpen(false); }} title="The inputs on the left, the results on the right, the node view closed">Reset the layout</button>
          <p className="hint">A side with more than one window shows them as tabs. Saved in this browser, not in the project.</p>
        </div>
      )}
    </div>
  );
}

export { docked, shownAt };
