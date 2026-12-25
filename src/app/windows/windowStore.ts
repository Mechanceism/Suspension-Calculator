/**
 * Round 24, windows (the user: "windows and side tabs that can be can be open, closed, changed size, move to another
 * screen, the current ones by default"; then "a way to click and drag them around on the page and to have a bottom of
 * the screen option too"): the side panels and the node view are windows. Each is docked at the left, right or
 * bottom (a dock holding more than one shows them as tabs), floating over the page (moved by its title bar or by
 * dragging a docked one's tab out, sized from its corner), popped out into a browser window of its own (to drag to
 * another screen), or closed (the Window menu opens it again). The default is the layout as it was: the inputs on the
 * left, the results on the right, the node view closed. Saved in this browser, not in the project (as the Units and
 * Device menus).
 */
import { create } from 'zustand';

export type WinId = 'inputs' | 'results' | 'nodes' | 'console';
export type Dock = 'left' | 'right' | 'bottom';
export type Place = Dock | 'float' | 'popout' | 'closed';
export interface WinRect { x: number; y: number; w: number; h: number }
export interface WinState {
  place: Place;
  /** Where it floats (page pixels). */
  rect: WinRect;
  /** Its stacking order while floating (higher = in front). */
  z: number;
  /** The dock it goes back to when docked again (its last one). */
  last: Dock;
}
export interface WindowsState {
  wins: Record<WinId, WinState>;
  /** The tab shown at each dock (null: none docked there). */
  active: Record<Dock, WinId | null>;
  /** Each dock's size, px: the sides' widths, the bottom's height. */
  size: Record<Dock, number>;
}

export const WIN_IDS: WinId[] = ['inputs', 'results', 'nodes', 'console'];
export const DOCKS: Dock[] = ['left', 'right', 'bottom'];
export const isDock = (p: unknown): p is Dock => p === 'left' || p === 'right' || p === 'bottom';
export const DEFAULT_SIZE: Record<Dock, number> = { left: 330, right: 320, bottom: 280 };
const SIZE_LIMIT: Record<Dock, [number, number]> = { left: [200, 900], right: [200, 900], bottom: [120, 800] };

export function defaultWindows(): WindowsState {
  return {
    wins: {
      inputs: { place: 'left', rect: { x: 80, y: 80, w: 360, h: 600 }, z: 1, last: 'left' },
      results: { place: 'right', rect: { x: 900, y: 80, w: 360, h: 600 }, z: 2, last: 'right' },
      nodes: { place: 'closed', rect: { x: 260, y: 90, w: 900, h: 560 }, z: 3, last: 'bottom' },
      // (Round 29, K1: the console, opened at the bottom.)
      console: { place: 'closed', rect: { x: 300, y: 420, w: 760, h: 320 }, z: 4, last: 'bottom' },
    },
    active: { left: 'inputs', right: 'results', bottom: null },
    size: { ...DEFAULT_SIZE },
  };
}

/** The windows docked at a dock, in tab order. */
export const docked = (s: WindowsState, dock: Dock): WinId[] => WIN_IDS.filter((id) => s.wins[id].place === dock);
/** The tab shown at a dock: the active one if it's still there, else the first. */
export const shownAt = (s: WindowsState, dock: Dock): WinId | null => {
  const ids = docked(s, dock);
  return s.active[dock] && ids.includes(s.active[dock]!) ? s.active[dock] : ids[0] ?? null;
};
const topZ = (s: WindowsState) => Math.max(...WIN_IDS.map((id) => s.wins[id].z));

/** Put a window somewhere (docking makes it that dock's tab; floating brings it to the front). */
export function placeWin(s: WindowsState, id: WinId, place: Place): WindowsState {
  const w = s.wins[id];
  const next: WinState = { ...w, place, ...(isDock(place) ? { last: place } : {}), ...(place === 'float' ? { z: topZ(s) + 1 } : {}) };
  const out: WindowsState = { ...s, wins: { ...s.wins, [id]: next }, active: { ...s.active } };
  if (isDock(place)) out.active[place] = id;
  for (const d of DOCKS) if (out.active[d] && out.wins[out.active[d]!].place !== d) out.active[d] = docked(out, d)[0] ?? null;
  return out;
}

/** Open a closed window where it was last docked (the node view floats); an open one comes to the front. */
export function openWin(s: WindowsState, id: WinId): WindowsState {
  const w = s.wins[id];
  if (w.place === 'closed') return placeWin(s, id, id === 'nodes' ? 'float' : w.last);
  if (w.place === 'float') return raiseWin(s, id);
  if (isDock(w.place)) return { ...s, active: { ...s.active, [w.place]: id } };
  return s;
}

export const raiseWin = (s: WindowsState, id: WinId): WindowsState =>
  (s.wins[id].z === topZ(s) ? s : { ...s, wins: { ...s.wins, [id]: { ...s.wins[id], z: topZ(s) + 1 } } });

/** A floating window's place and size, kept on the page (at least its title bar reachable). */
export function setRect(s: WindowsState, id: WinId, r: WinRect, page: { w: number; h: number }): WindowsState {
  const w = Math.max(240, Math.min(r.w, page.w)), h = Math.max(140, Math.min(r.h, page.h - 40));
  const x = Math.max(-w + 120, Math.min(r.x, page.w - 120)), y = Math.max(40, Math.min(r.y, page.h - 32));
  return { ...s, wins: { ...s.wins, [id]: { ...s.wins[id], rect: { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) } } } };
}

export const setDockSize = (s: WindowsState, dock: Dock, px: number): WindowsState =>
  ({ ...s, size: { ...s.size, [dock]: Math.round(Math.max(SIZE_LIMIT[dock][0], Math.min(SIZE_LIMIT[dock][1], px))) } });

/** Where a window dragged to this point on the page would dock (near an edge), if anywhere. */
export function edgeAt(x: number, y: number, page: { w: number; h: number }, margin = 28): Dock | null {
  if (y < 40) return null;
  if (x < margin) return 'left';
  if (x > page.w - margin) return 'right';
  if (y > page.h - margin) return 'bottom';
  return null;
}

// ── Saved in this browser ───────────────────────────────────────────────────────────────────────────────────

const KEY = 'susp.windows.v1';
/** A saved layout, checked field by field (anything odd: the default's). */
export function readWindows(raw: unknown): WindowsState {
  const d = defaultWindows();
  if (!raw || typeof raw !== 'object') return d;
  // (`width` before the bottom dock: the sides' widths.)
  const r = raw as Partial<WindowsState> & { width?: Partial<Record<Dock, number>> };
  const places: Place[] = ['left', 'right', 'bottom', 'float', 'popout', 'closed'];
  const num = (v: unknown, f: number) => (typeof v === 'number' && Number.isFinite(v) ? v : f);
  for (const id of WIN_IDS) {
    const w = (r.wins as Record<string, Partial<WinState>> | undefined)?.[id];
    if (!w) continue;
    const last = isDock(w.last) ? w.last : d.wins[id].last;
    // A popped-out window doesn't survive a reload (the browser closes it): it comes back where it was docked.
    const place = places.includes(w.place as Place) ? (w.place === 'popout' ? last : w.place as Place) : d.wins[id].place;
    d.wins[id] = {
      place, z: num(w.z, d.wins[id].z), last,
      rect: { x: num(w.rect?.x, d.wins[id].rect.x), y: num(w.rect?.y, d.wins[id].rect.y), w: num(w.rect?.w, d.wins[id].rect.w), h: num(w.rect?.h, d.wins[id].rect.h) },
    };
  }
  const sizes = r.size ?? r.width;
  for (const dock of DOCKS) {
    const a = r.active?.[dock];
    d.active[dock] = a && WIN_IDS.includes(a) && d.wins[a].place === dock ? a : docked(d, dock)[0] ?? null;
    d.size[dock] = Math.max(SIZE_LIMIT[dock][0], Math.min(SIZE_LIMIT[dock][1], num(sizes?.[dock], d.size[dock])));
  }
  return d;
}
const load = (): WindowsState => { try { return readWindows(JSON.parse(globalThis.localStorage?.getItem(KEY) ?? 'null')); } catch { return defaultWindows(); } };

export const useWindows = create<WindowsState>(() => load());
useWindows.subscribe((s) => { try { globalThis.localStorage?.setItem(KEY, JSON.stringify(s)); } catch { /* private mode: not saved */ } });

/** Change the layout (one of the pure functions above). */
export const updateWindows = (fn: (s: WindowsState) => WindowsState) => useWindows.setState(fn(useWindows.getState()), true);
export const resetWindows = () => useWindows.setState(defaultWindows(), true);

/** The dock a window being dragged would go to if dropped now (drawn as a hint). */
export const useDropHint = create<{ dock: Dock | null }>(() => ({ dock: null }));
