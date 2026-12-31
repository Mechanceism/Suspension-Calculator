/**
 * Round 24, round 38 (U3): the page as a grid of windows. Every window — the 3D view, the motion bar, the inputs, the
 * results, the nodes, the console, Optimize, Strength — is a tile clicked to the others, a tab in one, floating over
 * the page, or in a window of its own on another screen. Drag one by its tab or title bar (the view and the motion
 * bar by the grip at their top): guides show where it can go; anywhere else it floats; Esc puts it back. What each
 * shows comes from the app. The windows are drawn side by side in one list, placed by the layout, so moving one never
 * rebuilds it (the 3D view keeps its scene).
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  useWindows, useWinDrag, useMotionHeight, updateLayout, layoutNow, pageBoxes, page, whereIs, openWindow, closeWindow, tileWindow, popOut, popIn, fillPage,
  applyPreset, applyLayout, beginArranging, endArranging, layoutForAll, saveLayout, forgetLayout, WIN_IDS, TOPBAR,
} from './windowStore';
import {
  boxesOf, clampRect, dropAt, dropWin, floatWin, moveFloat, presetFor, raiseWin, resetSplit, resizeSplit, showTab, GUIDE, HEAD, MIN_TILE, PRESETS,
  type Layout, type SplitBox, type TileBox, type WinId, type WinRect,
} from './layout';
import { useApp } from '../store';
import { addDoc } from './docs';

/** What a window shows now: its title, its contents, whether its contents scroll as one (else they lay out their own). */
export interface WinContent {
  title: string; body: ReactNode; scroll?: boolean;
  /** Not in this tab (its contents are the tab's own): only in a window of its own. */
  off?: boolean;
}
export type WinContents = Record<WinId, WinContent>;

const onResize = (f: () => void) => { window.addEventListener('resize', f); return () => window.removeEventListener('resize', f); };
let size = { w: 0, h: 0 };
const readSize = () => { const p = page(); if (p.w !== size.w || p.h !== size.h) size = p; return size; };
const usePageSize = () => useSyncExternalStore(onResize, readSize);
const pageArea = (): WinRect => ({ x: 0, y: TOPBAR, w: page().w, h: page().h - TOPBAR });
const boxesNow = () => pageBoxes(useWindows.getState(), page(), useMotionHeight.getState().h);
/** These have no title bar when they are alone in their tile: a grip shows at their top. */
const BARE: WinId[] = ['view', 'motion'];

// ── Dragging ────────────────────────────────────────────────────────────────────────────────────────────────

/** Where the window dragged would go, and the room that place has. */
function targetAt(tiles: TileBox[], x: number, y: number, id: WinId) {
  const to = dropAt(tiles, pageArea(), x, y, id);
  if (!to) return null;
  const at = to.win === null ? pageArea() : tiles.find((t) => t.tabs.includes(to.win!))!.rect;
  return { to, room: { w: at.w, h: at.h } };
}

/**
 * Pressing on a window's tab, title bar or grip: a click as before; moved a few pixels, the window comes out and
 * follows the pointer. The pointer is followed on the whole page, so the window can be drawn anew mid-drag.
 */
function startDrag(id: WinId, e: RPointerEvent) {
  if (e.button !== 0) return;
  // (No text picked while dragging; the press still takes the focus from a box being typed in.)
  e.preventDefault();
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  const x0 = e.clientX, y0 = e.clientY;
  let grab: { dx: number; dy: number } | null = null, before: Layout | null = null;
  const take = (m: PointerEvent) => {
    before = layoutNow();
    const f = before.floats[id]?.rect;
    if (f && !before.full) { grab = { dx: x0 - f.x, dy: y0 - f.y }; return; }
    // (Out of the grid: its own size, or where it floated last, a smaller one for something large.)
    const box = boxesNow().tiles.find((t) => t.tabs.includes(id))?.rect;
    const last = before.rects[id], w = last?.w ?? Math.min(box?.w ?? 420, 640), h = last?.h ?? Math.min(box?.h ?? 420, 520);
    grab = { dx: Math.min(70, w / 3), dy: 14 };
    const at = clampRect({ x: m.clientX - grab.dx, y: m.clientY - grab.dy, w, h }, page());
    updateLayout((l) => floatWin({ ...l, full: null }, id, at));
  };
  const move = (m: PointerEvent) => {
    if (!grab) {
      if (Math.hypot(m.clientX - x0, m.clientY - y0) < 6) return;
      beginArranging();
      take(m);
      document.body.classList.add('win-dragging');
      window.getSelection()?.removeAllRanges();
    }
    updateLayout((l) => (l.floats[id] ? moveFloat(l, id, { ...l.floats[id]!.rect, x: m.clientX - grab!.dx, y: m.clientY - grab!.dy }, page()) : l));
    useWinDrag.setState({ id, x: m.clientX, y: m.clientY });
  };
  const stop = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', back);
    window.removeEventListener('keydown', key, true);
    document.body.classList.remove('win-dragging');
    useWinDrag.setState({ id: null });
  };
  const up = (m: PointerEvent) => {
    stop();
    if (!grab) return;
    const t = targetAt(boxesNow().tiles, m.clientX, m.clientY, id);
    if (t) updateLayout((l) => dropWin(l, id, t.to, t.room));
    endArranging();
  };
  const back = () => { stop(); if (before) updateLayout(() => before!); if (grab) endArranging(); };
  const key = (k: KeyboardEvent) => { if (k.key === 'Escape') { k.preventDefault(); k.stopPropagation(); back(); } };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', back);
  window.addEventListener('keydown', key, true);
}

const GUIDES: ['left' | 'right' | 'top' | 'bottom' | 'tab', number, number, string][] = [
  ['tab', 0, 0, 'M3 5h6v3h8v9H3z'], ['left', -1, 0, 'M3 3h14v14H3zM10 3v14'], ['right', 1, 0, 'M3 3h14v14H3zM10 3v14'], ['top', 0, -1, 'M3 3h14v14H3zM3 10h14'], ['bottom', 0, 1, 'M3 3h14v14H3zM3 10h14'],
];
const HALF = { left: 'M3 3h7v14H3z', right: 'M10 3h7v14h-7z', top: 'M3 3h14v7H3z', bottom: 'M3 10h14v7H3z', tab: 'M3 8h14v9H3z' };

/** While a window is dragged: the guides on the tile under the pointer, and the place it would take if dropped now. */
function DragLayer() {
  const { id, x, y } = useWinDrag();
  const l = useWindows((s) => s.tabs[s.tab]);
  if (!id) return null;
  const { tiles } = boxesNow();
  const over = tiles.find((t) => t.tabs.some((w) => w !== id) && x >= t.rect.x && x <= t.rect.x + t.rect.w && y >= t.rect.y && y <= t.rect.y + t.rect.h);
  const t = targetAt(tiles, x, y, id);
  // (The very place: the layout it would make, drawn.)
  const after = t ? boxesOf(dropWin(l, id, t.to, t.room).tree, pageArea(), useMotionHeight.getState().h).tiles.find((b) => b.tabs.includes(id))?.rect : undefined;
  const step = GUIDE + 4;
  return (
    <div className="win-drag-layer" aria-hidden>
      {after && <div className="win-drop" style={{ left: after.x, top: after.y, width: after.w, height: after.h }} />}
      {over && GUIDES.map(([at, gx, gy, d]) => (
        <svg key={at} viewBox="0 0 20 20" className={`win-guide${t?.to.at === at && t.to.win !== null ? ' on' : ''}`}
          style={{ left: over.rect.x + over.rect.w / 2 + gx * step - GUIDE / 2, top: over.rect.y + over.rect.h / 2 + gy * step - GUIDE / 2, width: GUIDE, height: GUIDE }}>
          <path d={HALF[at]} className="half" /><path d={d} />
        </svg>
      ))}
    </div>
  );
}

// ── A window ────────────────────────────────────────────────────────────────────────────────────────────────

const Icon = ({ d }: { d: string }) => <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden><path d={d} fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>;
const ICON = {
  fill: 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10', unfill: 'M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5',
  float: 'M5.5 2.5h8v8M2.5 5.5h8v8h-8z', tile: 'M2.5 2.5h11v11h-11zM8 2.5v11M8 8h5.5', pop: 'M7 3H2.5v10.5H13V9M9.5 2.5h4v4M13.5 2.5L7.5 8.5', close: 'M3.5 3.5l9 9M12.5 3.5l-9 9',
};

/** The buttons on a window: fill the page, float or into the grid, a window of its own, close. */
function WinTools({ id, at }: { id: WinId; at: 'tile' | 'float' | 'full' | 'popout' }) {
  const btn = (label: string, d: string, title: string, run: () => void) => <button className="icon-btn" aria-label={label} onClick={run} title={title}><Icon d={d} /></button>;
  const float = () => {
    const l = layoutNow(), box = boxesNow().tiles.find((t) => t.tabs.includes(id))?.rect;
    updateLayout((x) => floatWin(x, id, clampRect(l.rects[id] ?? { x: (box?.x ?? 300) + 24, y: (box?.y ?? 80) + 24, w: Math.min(box?.w ?? 420, 640), h: Math.min(box?.h ?? 520, 560) }, page())));
  };
  return (
    <span className="win-tools" onPointerDown={(e) => e.stopPropagation()}>
      {at !== 'popout' && btn(at === 'full' ? 'Put back' : 'Fill the page', at === 'full' ? ICON.unfill : ICON.fill, at === 'full' ? 'Put it back in its place (or double-click its title)' : 'Fill the page with it for now (or double-click its title)', () => fillPage(id))}
      {at === 'tile' ? btn('Float', ICON.float, 'Float it over the page', float) : at !== 'full' && btn('Into the grid', ICON.tile, 'Into the grid, at its usual place', () => tileWindow(id))}
      {at !== 'popout' && at !== 'full' && btn('Own window', ICON.pop, 'In a window of its own, to drag to another screen (closing that window puts it back)', () => popOut(id))}
      {btn('Close', ICON.close, 'Close it (the Window menu opens it again)', () => closeWindow(id))}
    </span>
  );
}

/** A window's contents; the motion bar's own height is measured, for a tile as tall as it. */
function Body({ id, c }: { id: WinId; c: WinContent }) {
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = inner.current;
    if (id !== 'motion' || !el) return;
    const read = () => { const h = Math.ceil(el.getBoundingClientRect().height); if (h >= 20 && h !== useMotionHeight.getState().h) useMotionHeight.setState({ h: Math.max(MIN_TILE / 2, h) }); };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [id]);
  return <div className={`win-body win-${id}${c.scroll ? ' scroll' : ''}`}>{id === 'motion' ? <div ref={inner}>{c.body}</div> : c.body}</div>;
}

function Win({ id, contents, rect, tabs, at, z }: { id: WinId; contents: WinContents; rect: WinRect; tabs: WinId[]; at: 'tile' | 'float' | 'full' | 'hidden'; z: number }) {
  const c = contents[id];
  const bare = at === 'tile' && tabs.length === 1 && BARE.includes(id);
  const [sizing, setSizing] = useState<{ x: number; y: number; r: WinRect } | null>(null);
  const style = { left: rect.x, top: rect.y, width: rect.w, height: rect.h, ...(at === 'float' ? { zIndex: 30 + z } : {}) };
  const press = (e: RPointerEvent) => { if (!(e.target as HTMLElement).closest('.win-tools')) startDrag(id, e); };
  return (
    <section className={`win win-at-${at}${sizing ? ' sizing' : ''}`} style={style} data-win={id} aria-label={c.title} aria-hidden={at === 'hidden' || undefined}
      onPointerDownCapture={at === 'float' ? () => updateLayout((l) => raiseWin(l, id)) : undefined}>
      {bare ? (
        <div className="win-grip" onPointerDown={press} title={`${c.title}: drag to move it`}><i /><span className="win-grip-name">⠿ {c.title}</span><WinTools id={id} at="tile" /></div>
      ) : at !== 'hidden' && (
        <div className="win-head" onPointerDown={press} onDoubleClick={(e) => { if (!(e.target as HTMLElement).closest('.win-tools')) fillPage(id); }}
          title="Drag to move it: guides show where it can go · double-click to fill the page">
          <span className="win-tabs" role="tablist">
            {tabs.map((w) => (
              <button key={w} role="tab" aria-selected={w === id} className={`win-tab${w === id ? ' on' : ''}`}
                onPointerDown={(e) => { e.stopPropagation(); startDrag(w, e); }} onClick={() => updateLayout((l) => showTab(l, w))}>{contents[w].title}</button>
            ))}
          </span>
          <WinTools id={id} at={at} />
        </div>
      )}
      <Body id={id} c={c} />
      {at === 'float' && (
        <div className="float-size" title="Drag to size it"
          onPointerDown={(e) => { (e.currentTarget as Element).setPointerCapture(e.pointerId); beginArranging(); setSizing({ x: e.clientX, y: e.clientY, r: rect }); }}
          onPointerMove={(e) => { if (sizing) updateLayout((l) => moveFloat(l, id, { ...sizing.r, w: sizing.r.w + e.clientX - sizing.x, h: sizing.r.h + e.clientY - sizing.y }, page())); }}
          onLostPointerCapture={() => { if (sizing) endArranging(); setSizing(null); }} />
      )}
    </section>
  );
}

/** The handle between two tiles. */
function Handle({ b }: { b: SplitBox }) {
  const [drag, setDrag] = useState<{ at: number; from: Layout; b: SplitBox } | null>(null);
  const across = b.dir === 'col';
  const at = (e: RPointerEvent) => (across ? e.clientY : e.clientX);
  const key = (e: React.KeyboardEvent) => {
    const by = e.key === (across ? 'ArrowUp' : 'ArrowLeft') ? -16 : e.key === (across ? 'ArrowDown' : 'ArrowRight') ? 16 : 0;
    if (by) { e.preventDefault(); updateLayout((l) => resizeSplit(l, b.path, b.i, by, b.px, useMotionHeight.getState().h)); }
  };
  return (
    <div className={`splitter${across ? ' across' : ''}${drag ? ' active' : ''}`} style={{ left: b.rect.x, top: b.rect.y, width: b.rect.w, height: b.rect.h }}
      role="separator" tabIndex={0} aria-orientation={across ? 'horizontal' : 'vertical'} aria-label="Resize" title="Drag to resize · double-click to reset" onKeyDown={key}
      onPointerDown={(e) => { (e.target as Element).setPointerCapture(e.pointerId); beginArranging(); setDrag({ at: at(e), from: layoutNow(), b }); }}
      onPointerMove={(e) => { if (drag) updateLayout(() => resizeSplit(drag.from, drag.b.path, drag.b.i, at(e) - drag.at, drag.b.px, useMotionHeight.getState().h)); }}
      onLostPointerCapture={() => { if (drag) endArranging(); setDrag(null); }}
      onDoubleClick={() => updateLayout((l) => resetSplit(l, b.path, b.i))} />
  );
}

/** Windows of their own about to close (closed a moment later, so one put back at once is kept, not flashed shut). */
const closing = new Map<WinId, { win: Window; timer: ReturnType<typeof setTimeout> }>();

/**
 * A window popped out into one of its own (to drag to another screen): the page's styles copied into it and the
 * contents drawn there (the same app, so it stays live). Closing it puts the window back in its place; Ctrl+Z /
 * Ctrl+Y there undo and redo the design as in the page.
 */
function PopoutWin({ id, c }: { id: WinId; c: WinContent }) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const title = useRef(c.title);
  title.current = c.title;
  useEffect(() => {
    const r = useWindows.getState().popped[id] ?? { x: 80, y: 80, w: 480, h: 640 };
    const kept = closing.get(id);
    closing.delete(id);
    if (kept) clearTimeout(kept.timer);
    const win = kept && !kept.win.closed ? kept.win
      : window.open('', `susp-${id}`, `popup,width=${Math.round(r.w)},height=${Math.round(r.h)},left=${Math.round(window.screenX + r.x)},top=${Math.round(window.screenY + r.y)}`);
    if (!win) {
      useApp.getState().notify(`“${title.current}” couldn’t open in a window of its own: the browser blocked it. Allow pop-ups for this page.`, 'warn');
      popIn(id);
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
    // Its window closed by the user: back in its place.
    const gone = () => popIn(id);
    win.addEventListener('pagehide', gone);
    // The page reloaded or closed: its windows go with it (they are back in their places).
    const bye = () => win.close();
    window.addEventListener('pagehide', bye);
    const forget = addDoc(doc);
    setRoot(div);
    return () => {
      forget();
      window.removeEventListener('pagehide', bye);
      win.removeEventListener('pagehide', gone);
      win.removeEventListener('keydown', key);
      closing.set(id, { win, timer: setTimeout(() => { closing.delete(id); win.close(); }, 50) });
      setRoot(null);
    };
  }, [id]);
  useEffect(() => { if (root) root.ownerDocument.title = `${c.title} · Suspension Calculator`; }, [root, c.title]);
  return root ? createPortal(<><div className="win-head"><span className="win-title">{c.title}</span><WinTools id={id} at="popout" /></div><Body id={id} c={c} /></>, root) : null;
}

/** Every window at its place, the handles between them, and the guides while one is dragged. */
export function WindowArea({ contents }: { contents: WinContents }) {
  const s = useWindows();
  const pageSize = usePageSize();
  const auto = useMotionHeight((m) => m.h);
  const l = layoutNow(s);
  const off = (id: WinId) => !!contents[id].off;
  const { tiles, splits } = pageBoxes(s, pageSize, auto, WIN_IDS.filter(off));
  // Esc closes Optimize, Strength or View options floating over the page (the top one), as the menus they were.
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.modal, .menu')) return;
      const top = Object.entries(layoutNow().floats).filter(([id]) => id === 'optimize' || id === 'strength' || id === 'show').sort((a, b) => b[1]!.z - a[1]!.z)[0];
      if (top) closeWindow(top[0] as WinId);
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);
  const lastView = useRef<WinRect>({ x: 335, y: TOPBAR, w: 800, h: 600 });
  const order = (Object.entries(l.floats) as [WinId, { z: number }][]).sort((a, b) => a[1].z - b[1].z).map(([id]) => id);
  const full = l.full && !s.popped[l.full] ? l.full : null;
  const empty = !tiles.length && !order.length && !full;
  return (
    <>
      {WIN_IDS.map((id) => {
        if (s.popped[id]) return <PopoutWin key={id} id={id} c={contents[id]} />;
        const tile = tiles.find((t) => t.active === id), float = l.floats[id];
        const at = full ? (full === id ? 'full' as const : null) : float ? 'float' as const : tile ? 'tile' as const : null;
        const rect = at === 'full' ? { x: 0, y: TOPBAR, w: pageSize.w, h: pageSize.h - TOPBAR } : at === 'float' ? float!.rect : tile?.rect;
        if (off(id)) return null;
        if (id === 'view' && at && rect) lastView.current = rect;
        // (The 3D view is kept while it isn't shown, not drawn: building it again takes a second.)
        if (!at || !rect) return id === 'view' ? <Win key={id} id={id} contents={contents} rect={lastView.current} tabs={[id]} at="hidden" z={0} /> : null;
        return <Win key={id} id={id} contents={contents} rect={rect} tabs={at === 'tile' ? tile!.tabs : [id]} at={at} z={order.indexOf(id)} />;
      })}
      {!full && splits.map((b) => <Handle key={`${b.path.join('.')}/${b.i}`} b={b} />)}
      {empty && <div className="win-empty"><p>Every window is closed.</p><button onClick={() => applyPreset('default')}>Default layout</button></div>}
      <DragLayer />
    </>
  );
}

// ── The Window menu ─────────────────────────────────────────────────────────────────────────────────────────

/** A layout drawn small: its tiles, the view's filled. */
function Thumb({ layout }: { layout: Layout }) {
  const { tiles } = boxesOf(layout.tree, { x: 0, y: 0, w: 1440, h: 860 }, 130);
  return (
    <svg viewBox="0 0 1440 860" className="layout-thumb" aria-hidden>
      {tiles.map((t) => <rect key={t.active} x={t.rect.x + 14} y={t.rect.y + 14} width={Math.max(10, t.rect.w - 28)} height={Math.max(10, t.rect.h - 28)} rx="24" className={t.tabs.includes('view') ? 'view' : t.tabs.includes('nodes') ? 'nodes' : ''} />)}
    </svg>
  );
}
const PLACE_WORDS = { tile: 'in the grid', float: 'floating', popout: 'own window', closed: 'closed' };

/** Window menu (top bar): ready-made layouts and your own, then each window: open, close, where it is. */
export function WindowMenu({ contents }: { contents: WinContents }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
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
  const keep = () => { if (name.trim()) { saveLayout(name); setName(''); } };
  return (
    <div className="file-menu" ref={root}>
      <button className={`menu-btn${open ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}
        title="How the page is laid out: ready-made layouts, your own, and every window">Window</button>
      {open && (
        <div className="menu window-menu" role="menu">
          <div className="menu-head">Layouts for this tab</div>
          <div className="layout-grid">
            {PRESETS.map((p) => <button key={p.id} role="menuitem" title={p.hint} onClick={() => { applyPreset(p.id); setOpen(false); }}><Thumb layout={presetFor(p.id, s.tab)} />{p.label}</button>)}
            {s.saved.map((x) => (
              <span key={x.name} className="layout-own">
                <button role="menuitem" title="Your own layout" onClick={() => { applyLayout(x.layout); setOpen(false); }}><Thumb layout={x.layout} />{x.name}</button>
                <button className="icon-btn" aria-label={`Forget ${x.name}`} title="Forget this layout" onClick={() => forgetLayout(x.name)}>✕</button>
              </span>
            ))}
          </div>
          <div className="layout-save">
            <input aria-label="Name for this layout" id="layout-name" value={name} maxLength={40} placeholder="Save this layout as…" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') keep(); }} />
            <button disabled={!name.trim()} onClick={keep}>Save</button>
            <button onClick={() => layoutForAll()} title="Lay the other tabs out as this one">Use in every tab</button>
          </div>
          <div className="menu-sep" />
          <div className="menu-head">Windows</div>
          {WIN_IDS.filter((id) => !contents[id].off).map((id) => {
            const p = whereIs(s, id);
            return (
              <div key={id} className="window-row">
                <label className="window-name">
                  <input type="checkbox" checked={p !== 'closed'} onChange={(e) => (e.target.checked ? openWindow(id) : closeWindow(id))} />
                  <span>{contents[id].title}</span> <span className="muted small-text">{PLACE_WORDS[p]}</span>
                </label>
                {p !== 'closed' && <WinTools id={id} at={p === 'popout' ? 'popout' : p} />}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
export { HEAD };
