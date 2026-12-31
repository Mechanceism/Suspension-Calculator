/**
 * Round 24 (docks), round 38 (a grid): the page's windows — the 3D view, the motion bar under it, the inputs, the
 * results, the nodes, the console, Optimize and Strength. Each tab of the app keeps its own layout (layout.ts); a
 * window popped out into one of its own (another screen) stays out in every tab, and comes back to its place when
 * that window is closed. Saved on this computer, not in the project, with the layouts you save by name.
 */
import { create } from 'zustand';
import type { Workspace } from '../store';
import {
  WIN_IDS, PRESETS, boxesOf, closeWin, defaultLayout, presetFor, dropWin, fromDocks, homeOf, isShown, openWin as openIn, placeOf, readLayout, stackWith, withCurves, without,
  type Layout, type PresetId, type TileBox, type SplitBox, type WinId, type WinRect,
} from './layout';

export type TabId = Workspace;
export const TAB_IDS: TabId[] = ['corner', 'vehicle', 'tests', 'optimize', 'aero', 'compare'];
export interface SavedLayout { name: string; layout: Layout }
export interface WindowsState {
  tab: TabId;
  tabs: Record<TabId, Layout>;
  /** The windows in windows of their own, and where those are on the screen (from the page's corner). */
  popped: Partial<Record<WinId, WinRect>>;
  saved: SavedLayout[];
}

export const TOPBAR = 40, STATUSBAR = 24;
/** The room the windows have, with the top bar and without the status bar. */
export const page = () => (typeof window === 'undefined' ? { w: 1440, h: 900 } : { w: window.innerWidth, h: window.innerHeight - STATUSBAR });

export const defaultWindows = (): WindowsState => ({
  tab: 'corner', tabs: Object.fromEntries(TAB_IDS.map((t) => [t, defaultLayout(t)])) as Record<TabId, Layout>, popped: {}, saved: [],
});

const KEY = 'susp.windows.v2', OLD_KEY = 'susp.windows.v1';
export function readWindows(raw: unknown, old: unknown = null): WindowsState {
  const d = defaultWindows();
  const docks = fromDocks(old);
  if (docks) for (const t of ['corner', 'vehicle', 'tests', 'compare'] as const) d.tabs[t] = structuredClone(docks);
  if (docks) d.tabs.corner = withCurves(d.tabs.corner);
  const r = raw as (Partial<WindowsState> & { curves?: true }) | null;
  if (!r || typeof r !== 'object') return d;
  for (const t of TAB_IDS) d.tabs[t] = readLayout(r.tabs?.[t]) ?? d.tabs[t];
  // (Saved before the curves had a window: a tab behind the results, once.)
  if (!r.curves) d.tabs.corner = withCurves(d.tabs.corner);
  // (Popped-out windows don't survive a reload — the browser closes them —: they are back in their places.)
  for (const s of Array.isArray(r.saved) ? r.saved : []) {
    const layout = readLayout(s?.layout);
    if (layout && typeof s.name === 'string' && s.name.trim()) d.saved.push({ name: s.name.slice(0, 40), layout });
  }
  return d;
}
const stored = (k: string): unknown => { try { return JSON.parse(globalThis.localStorage?.getItem(k) ?? 'null'); } catch { return null; } };

export const useWindows = create<WindowsState>(() => readWindows(stored(KEY), stored(OLD_KEY)));
useWindows.subscribe((s) => { try { globalThis.localStorage?.setItem(KEY, JSON.stringify({ tabs: s.tabs, saved: s.saved, curves: true })); } catch { /* private mode: not saved */ } });

/** The layout of the tab shown. */
export const layoutNow = (s: WindowsState = useWindows.getState()): Layout => s.tabs[s.tab];
/** Change the shown tab's layout (with one of layout.ts's functions). */
export const updateLayout = (fn: (l: Layout) => Layout) => useWindows.setState((s) => {
  const next = fn(s.tabs[s.tab]);
  return next === s.tabs[s.tab] ? s : { tabs: { ...s.tabs, [s.tab]: next } };
});
export const setTab = (tab: TabId) => { if (useWindows.getState().tab !== tab) useWindows.setState({ tab }); };

// ── One step to undo (history.ts) ───────────────────────────────────────────────────────────────────────────

/** While windows are being arranged (a drag, a handle, a ready-made layout): one step to undo, made at its end. */
export const useArranging = create<{ n: number }>(() => ({ n: 0 }));
export const beginArranging = () => useArranging.setState((s) => ({ n: s.n + 1 }));
export const endArranging = () => useArranging.setState((s) => ({ n: Math.max(0, s.n - 1) }));
export function arrange(fn: () => void) { beginArranging(); try { fn(); } finally { endArranging(); } }

export type Arrangement = Pick<WindowsState, 'tabs' | 'popped'>;
export const arrangementNow = (): Arrangement => { const { tabs, popped } = useWindows.getState(); return { tabs, popped }; };
/** What makes a step: where the windows are and how large; not which of a tile's tabs is in front, nor which floats on top. */
export const arrangementKey = (a: Arrangement): string => {
  const tree = (t: Layout['tree']): unknown => (!t ? null : t.kind === 'stack' ? t.tabs : [t.dir, t.kids.map(tree), t.px]);
  return JSON.stringify([TAB_IDS.map((t) => { const l = a.tabs[t]; return [tree(l.tree), Object.entries(l.floats).map(([id, f]) => [id, f!.rect]).sort(), l.full]; }), Object.keys(a.popped).sort()]);
};
/** The tab whose layout differs (the one shown first), or null. */
export const changedTab = (a: Arrangement, b: Arrangement): TabId | null => {
  const now = useWindows.getState().tab, one = (x: Arrangement, t: TabId) => arrangementKey({ tabs: Object.fromEntries(TAB_IDS.map((k) => [k, x.tabs[t]])) as Record<TabId, Layout>, popped: {} });
  return [now, ...TAB_IDS].find((t) => one(a, t) !== one(b, t)) ?? null;
};
export const restoreArrangement = (a: Arrangement) => useWindows.setState({ tabs: a.tabs, popped: a.popped });

/** Where a window is: popped out, in the grid, floating or closed. */
export const whereIs = (s: WindowsState, id: WinId) => (s.popped[id] ? 'popout' as const : placeOf(layoutNow(s), id));
/** Whether a window can be seen (its tab shown, or in a window of its own). */
export const winShown = (s: WindowsState, id: WinId) => !!s.popped[id] || isShown(layoutNow(s), id);

/** The tiles and handles on the page now (the popped-out windows' room given to the others; `off`: not in this tab). */
export function pageBoxes(s: WindowsState, size: { w: number; h: number }, auto?: number, off: readonly WinId[] = []): { tiles: TileBox[]; splits: SplitBox[] } {
  const l = layoutNow(s);
  return boxesOf(without(l.tree, [...Object.keys(s.popped) as WinId[], ...off]), { x: 0, y: TOPBAR, w: size.w, h: size.h - TOPBAR }, auto);
}
/** The room the 3D view has (a window that opens floating is put over it). */
const viewRect = () => { const s = useWindows.getState(); return pageBoxes(s, page()).tiles.find((t) => t.tabs.includes('view'))?.rect; };

/** Open a window, or bring it forward. */
export function openWindow(id: WinId) {
  if (useWindows.getState().popped[id]) return;
  updateLayout((l) => openIn(l, id, page(), viewRect()));
}
export const closeWindow = (id: WinId) => arrange(() => {
  popIn(id);
  updateLayout((l) => closeWin(l, id));
});
export const toggleWindow = (id: WinId) => (winShown(useWindows.getState(), id) ? closeWindow(id) : openWindow(id));
/** Into the grid, at its usual place (or back to it from a window of its own). */
export const tileWindow = (id: WinId) => arrange(() => {
  popIn(id);
  updateLayout((l) => (stackWith(l.tree, id) ? l : dropWin(l, id, homeOf(l, id), { w: page().w, h: page().h - TOPBAR })));
});
export function popOut(id: WinId) {
  const s = useWindows.getState(), l = layoutNow(s);
  const box = l.floats[id]?.rect ?? pageBoxes(s, page()).tiles.find((t) => t.tabs.includes(id))?.rect;
  useWindows.setState({ popped: { ...s.popped, [id]: box ? { ...box, w: Math.max(360, box.w), h: Math.max(300, box.h) } : { x: 80, y: 80, w: 480, h: 640 } } });
}
export function popIn(id: WinId) {
  const { [id]: was, ...popped } = useWindows.getState().popped;
  if (was) useWindows.setState({ popped });
}
/** Fill the page with a window, or put it back. */
export const fillPage = (id: WinId) => updateLayout((l) => ({ ...l, full: l.full === id ? null : id }));

// ── Whole layouts ───────────────────────────────────────────────────────────────────────────────────────────

export const applyPreset = (id: PresetId) => arrange(() => {
  const p = PRESETS.find((x) => x.id === id)!;
  useWindows.setState({ popped: {} });
  // (The windows' own sizes start again too: a ready-made layout is the same whatever was tried before it.)
  updateLayout((l) => ({ ...presetFor(id, useWindows.getState().tab), rects: l.rects }));
  for (const w of p.pop ?? []) popOut(w);
});
export const applyLayout = (layout: Layout) => arrange(() => { useWindows.setState({ popped: {} }); updateLayout(() => structuredClone(layout)); });
/** The shown tab's layout for the other tabs too. */
export const layoutForAll = () => useWindows.setState((s) => ({ tabs: Object.fromEntries(TAB_IDS.map((t) => [t, t === s.tab ? s.tabs[t] : structuredClone(layoutNow(s))])) as Record<TabId, Layout> }));
export const saveLayout = (name: string) => useWindows.setState((s) => {
  const n = name.trim().slice(0, 40);
  return n ? { saved: [...s.saved.filter((x) => x.name !== n), { name: n, layout: { ...structuredClone(layoutNow(s)), full: null } }] } : s;
});
export const forgetLayout = (name: string) => useWindows.setState((s) => ({ saved: s.saved.filter((x) => x.name !== name) }));

/** A window being dragged: where it would go if dropped now (null: it floats). */
export const useWinDrag = create<{ id: WinId | null; x: number; y: number }>(() => ({ id: null, x: 0, y: 0 }));
/** The height the motion bar's contents want (measured where it is drawn). */
export const useMotionHeight = create<{ h: number }>(() => ({ h: 110 }));
export { WIN_IDS };
