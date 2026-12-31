/**
 * Round 38, U3: the page as a grid of windows (the user: "a grid layout so any window can be placed any size and
 * anywhere, clicked together … the viewer is also a window"). A layout is a tree: a split lays its children side by
 * side or one above the other; a stack is one tile holding one or more windows as tabs. Windows can also float over
 * the page. Everything here is a pure function of the layout; the store (windowStore.ts) keeps one per tab.
 *
 * Sizes are pixels. In a split the child holding the 3D view takes what the others leave (so the side panels keep
 * their widths when the page grows); with no view in it, the children share the room in proportion to their sizes.
 */
export type WinId = 'view' | 'inputs' | 'results' | 'curves' | 'motion' | 'nodes' | 'console' | 'optimize' | 'strength' | 'show';
export const WIN_IDS: WinId[] = ['view', 'inputs', 'results', 'curves', 'motion', 'nodes', 'console', 'optimize', 'strength', 'show'];
export interface WinRect { x: number; y: number; w: number; h: number }
export type Side = 'left' | 'right' | 'top' | 'bottom';

export interface Stack { kind: 'stack'; tabs: WinId[]; active: WinId }
/** `px`: each child's size along the split; null: as tall as its contents (the motion bar's, until it is sized). */
export interface Split { kind: 'split'; dir: 'row' | 'col'; kids: Tile[]; px: (number | null)[] }
export type Tile = Stack | Split;
export interface Floating { rect: WinRect; z: number }
export interface Layout {
  tree: Tile | null;
  floats: Partial<Record<WinId, Floating>>;
  /** Where each window last floated (it floats there again). */
  rects: Partial<Record<WinId, WinRect>>;
  /** The window filling the page for now. */
  full: WinId | null;
  /** How large each window was when it last left the grid: put back, it takes that again. */
  sizes?: Partial<Record<WinId, { w?: number; h?: number }>>;
}
/** Where a dragged window goes: into a tile as a tab, beside a tile (splitting it), or along a side of the page. */
export type DropTarget = { at: 'tab'; win: WinId } | { at: Side; win: WinId | null };

/** The gap between tiles (the splitter), the smallest tile, a tile's title bar. */
export const GAP = 5;
export const MIN_TILE = 90;
export const HEAD = 28;

/** A window's own size when it is first put in the grid (its width at a side, its height above or below). */
export const PREFERRED: Record<WinId, { w: number; h: number }> = {
  view: { w: 900, h: 600 }, inputs: { w: 350, h: 320 }, results: { w: 340, h: 320 }, curves: { w: 340, h: 320 }, motion: { w: 420, h: 150 },
  nodes: { w: 720, h: 420 }, console: { w: 420, h: 240 }, optimize: { w: 560, h: 420 }, strength: { w: 560, h: 420 }, show: { w: 270, h: 420 },
};

export const stack = (...tabs: WinId[]): Stack => ({ kind: 'stack', tabs, active: tabs[0]! });
export const split = (dir: 'row' | 'col', ...kids: [Tile, number | null][]): Split => ({ kind: 'split', dir, kids: kids.map((k) => k[0]), px: kids.map((k) => k[1]) });
export const layoutOf = (tree: Tile | null): Layout => ({ tree, floats: {}, rects: {}, full: null });

// ── Reading the tree ────────────────────────────────────────────────────────────────────────────────────────

export const stacksOf = (t: Tile | null): Stack[] => (!t ? [] : t.kind === 'stack' ? [t] : t.kids.flatMap(stacksOf));
export const tiled = (t: Tile | null): WinId[] => stacksOf(t).flatMap((s) => s.tabs);
export const stackWith = (t: Tile | null, id: WinId): Stack | null => stacksOf(t).find((s) => s.tabs.includes(id)) ?? null;
const holdsView = (t: Tile) => tiled(t).includes('view');

export type Place = 'tile' | 'float' | 'closed';
export const placeOf = (l: Layout, id: WinId): Place => (l.floats[id] ? 'float' : stackWith(l.tree, id) ? 'tile' : 'closed');
/** On the screen: floating, or its tile's tab shown (and not behind a window filling the page). */
export const isShown = (l: Layout, id: WinId): boolean => (l.full ? l.full === id : !!l.floats[id] || stackWith(l.tree, id)?.active === id);

/** The tree without some windows (popped out into windows of their own): tidied. */
export const without = (t: Tile | null, ids: readonly WinId[]): Tile | null => ids.reduce<Tile | null>((x, id) => (x ? take(x, id) : null), t);

// ── Changing the tree ───────────────────────────────────────────────────────────────────────────────────────

/** Empty tiles gone, a split of one is its child, a split inside one of the same direction joined to it. */
function tidy(t: Tile | null): Tile | null {
  if (!t) return null;
  if (t.kind === 'stack') return t.tabs.length ? (t.tabs.includes(t.active) ? t : { ...t, active: t.tabs[0]! }) : null;
  const kids: Tile[] = [], px: (number | null)[] = [];
  t.kids.forEach((k, i) => {
    const c = tidy(k);
    if (!c) return;
    if (c.kind === 'split' && c.dir === t.dir) {
      // (Its children take its room, in proportion; one with the view keeps their sizes, the view takes what is left.)
      const own = holdsView(c) ? null : t.px[i] ?? null, sum = c.px.reduce<number>((a, b) => a + (b ?? 0), 0);
      c.kids.forEach((x, j) => { kids.push(x); px.push(c.px[j] === null ? null : own !== null && sum > 0 ? Math.round((c.px[j]! / sum) * own) : c.px[j]!); });
    } else { kids.push(c); px.push(t.px[i] ?? null); }
  });
  return !kids.length ? null : kids.length === 1 ? kids[0]! : { ...t, kids, px };
}

function take(t: Tile, id: WinId): Tile | null {
  const go = (x: Tile): Tile => {
    if (x.kind === 'split') return { ...x, kids: x.kids.map(go) };
    if (!x.tabs.includes(id)) return x;
    const i = x.tabs.indexOf(id), tabs = x.tabs.filter((w) => w !== id);
    // (The tab beside it comes forward.)
    return { ...x, tabs, active: x.active === id ? (tabs[Math.min(i, tabs.length - 1)] ?? id) : x.active };
  };
  return tidy(go(t));
}

/** A window alone in its tile: how wide or high its splits make it (what the view is in takes the room left: not a size of its own). */
function sizeIn(t: Tile, id: WinId): { w?: number; h?: number } {
  if (t.kind === 'stack') return {};
  const i = t.kids.findIndex((k) => stackWith(k, id)), k = t.kids[i]!, px = t.px[i];
  const here = px === null || px === undefined || holdsView(k) ? {} : t.dir === 'row' ? { w: px } : { h: px };
  return { ...here, ...sizeIn(k, id) };
}

/** Take a window off the page (its place floating, and its size in the grid, remembered). */
export function closeWin(l: Layout, id: WinId): Layout {
  const floats = { ...l.floats };
  const own = l.tree && id !== 'view' && stackWith(l.tree, id)?.tabs.length === 1 ? sizeIn(l.tree, id) : {};
  const was = floats[id];
  delete floats[id];
  return { ...l, tree: l.tree ? take(l.tree, id) : null, floats, rects: was ? { ...l.rects, [id]: was.rect } : l.rects, full: l.full === id ? null : l.full, ...(own.w || own.h ? { sizes: { ...l.sizes, [id]: { ...l.sizes?.[id], ...own } } } : {}) };
}

const across = (side: Side) => side === 'left' || side === 'right';
/** The room a window takes when put beside something `room` px long: its own size, at most about half. */
const share = (id: WinId, side: Side, room: number, own?: { w?: number; h?: number }) =>
  Math.round(Math.max(MIN_TILE, Math.min((across(side) ? own?.w : own?.h) ?? (across(side) ? PREFERRED[id].w : PREFERRED[id].h), room * 0.55)));

/** The motion bar left alone in a column by the view: at its own width, not the view's. */
const narrowMotion = (t: Tile): Tile => (t.kind !== 'split' ? t : {
  ...t, kids: t.kids.map(narrowMotion),
  px: t.px.map((v, i) => { const k = t.kids[i]!; return t.dir === 'row' && k.kind === 'stack' && k.tabs.every((w) => w === 'motion') ? PREFERRED.motion.w : v; }),
});

/**
 * Put a window in the grid. `room`: the target tile's (or the page's) size now, px, so the new one takes no more than
 * about half of it.
 */
export function dropWin(l: Layout, id: WinId, to: DropTarget, room: { w: number; h: number } = { w: 1200, h: 800 }): Layout {
  if (to.at === 'tab' && (to.win === id || !stackWith(l.tree, to.win))) return l;
  if (to.at !== 'tab' && to.win === id && (stackWith(l.tree, id)?.tabs.length ?? 0) < 2) return l;
  // (Beside its own tile: next to the tabs it leaves.)
  const beside = to.at !== 'tab' && to.win === id ? stackWith(l.tree, id)!.tabs.find((w) => w !== id)! : to.win;
  const left = closeWin(l, id), me = stack(id);
  const base = id === 'view' && left.tree ? { ...left, tree: narrowMotion(left.tree) } : left;
  if (!base.tree) return { ...base, tree: me, full: null };
  if (to.at === 'tab') {
    const go = (t: Tile): Tile => (t.kind === 'split' ? { ...t, kids: t.kids.map(go) } : t.tabs.includes(to.win) ? { ...t, tabs: [...t.tabs, id], active: id } : t);
    return { ...base, tree: go(base.tree), full: null };
  }
  const side = to.at, dir = across(side) ? 'row' : 'col', first = side === 'left' || side === 'top';
  const size = share(id, side, across(side) ? room.w : room.h, base.sizes?.[id]);
  // (The motion bar above or below something: as tall as its contents.)
  const mine = id === 'motion' && dir === 'col' ? null : size;
  const pair = (t: Tile, whole: number | null, byView = false): Split => {
    // (The view takes the room the others leave: what it goes beside keeps its size. Nor does a panel beside the view give
    // up any of its own: the view does, and has it back when the window leaves. Panels had shrunk at every try.)
    const all = whole ?? (dir === 'row' ? room.w : room.h);
    const rest = id === 'view' || byView ? all : Math.max(MIN_TILE, all - size);
    return first ? split(dir, [me, mine], [t, rest]) : split(dir, [t, rest], [me, mine]);
  };
  if (beside === null) return { ...base, tree: tidy(pair(base.tree, null)), full: null };
  const go = (t: Tile, whole: number | null): Tile => {
    if (t.kind === 'stack') return t.tabs.includes(beside) ? pair(t, whole) : t;
    const i = t.dir === dir && holdsView(t) ? t.kids.findIndex((k) => k.kind === 'stack' && !holdsView(k) && k.tabs.includes(beside)) : -1, was = t.px[i];
    if (was) return { ...t, kids: t.kids.map((k, j) => (j === i ? pair(k, was, true) : k)), px: t.px.map((v, j) => (j === i ? was + (mine ?? 0) : v)) };
    return { ...t, kids: t.kids.map((k, j) => go(k, t.dir === dir ? t.px[j] ?? null : null)) };
  };
  // (A tile split along its parent's direction: tidy joins the pair to the parent, sharing the tile's old room.)
  return { ...base, tree: tidy(go(base.tree, null)), full: null };
}

const topZ = (l: Layout) => Math.max(0, ...Object.values(l.floats).map((f) => f.z));
/** Float a window over the page, in front. */
export function floatWin(l: Layout, id: WinId, rect: WinRect): Layout {
  const base = closeWin(l, id);
  return { ...base, floats: { ...base.floats, [id]: { rect, z: topZ(base) + 1 } }, rects: { ...base.rects, [id]: rect }, full: null };
}
export function raiseWin(l: Layout, id: WinId): Layout {
  const f = l.floats[id];
  return !f || f.z === topZ(l) ? l : { ...l, floats: { ...l.floats, [id]: { ...f, z: topZ(l) + 1 } } };
}
/** A floating window's place and size, kept on the page (at least its title bar reachable). `top`: the bar over it. */
export function clampRect(r: WinRect, page: { w: number; h: number }, top = 40): WinRect {
  const w = Math.max(240, Math.min(r.w, page.w)), h = Math.max(140, Math.min(r.h, page.h - top));
  const x = Math.max(-w + 120, Math.min(r.x, page.w - 120)), y = Math.max(top, Math.min(r.y, page.h - 32));
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}
export const moveFloat = (l: Layout, id: WinId, r: WinRect, page: { w: number; h: number }): Layout =>
  (l.floats[id] ? { ...l, floats: { ...l.floats, [id]: { ...l.floats[id]!, rect: clampRect(r, page) } } } : l);

/** Show a tile's tab. */
export function showTab(l: Layout, id: WinId): Layout {
  const go = (t: Tile): Tile => (t.kind === 'split' ? { ...t, kids: t.kids.map(go) } : t.tabs.includes(id) && t.active !== id ? { ...t, active: id } : t);
  return l.tree ? { ...l, tree: go(l.tree) } : l;
}

/** Where a window goes in the grid when no place is given. */
export function homeOf(l: Layout, id: WinId): DropTarget {
  const has = (w: WinId) => !!stackWith(l.tree, w);
  if (id === 'inputs') return { at: 'left', win: null };
  if (id === 'curves' && has('results')) return { at: 'tab', win: 'results' };
  if (id === 'results' && has('curves')) return { at: 'tab', win: 'curves' };
  if (id === 'motion') return { at: 'bottom', win: has('view') ? 'view' : null };
  if (id === 'console') return { at: 'bottom', win: has('motion') ? 'motion' : has('view') ? 'view' : null };
  if (id === 'nodes') return has('view') ? { at: 'right', win: 'view' } : { at: 'right', win: null };
  if (id === 'view') return has('motion') ? { at: 'top', win: 'motion' } : has('inputs') ? { at: 'right', win: 'inputs' } : { at: 'left', win: null };
  return { at: 'right', win: null };
}
/** Windows that open floating (over the view), as the menus they were. */
export const OPENS_FLOATING: WinId[] = ['nodes', 'optimize', 'strength', 'show'];

/** Open a window (where it floated last, or at its place in the grid), or bring one already open forward. */
export function openWin(l: Layout, id: WinId, page: { w: number; h: number }, over?: WinRect): Layout {
  const p = placeOf(l, id);
  if (p === 'float') return { ...raiseWin(l, id), full: l.full === id ? id : null };
  if (p === 'tile') return { ...showTab(l, id), full: l.full === id ? id : null };
  if (!OPENS_FLOATING.includes(id)) return dropWin(l, id, homeOf(l, id), page);
  const v = over ?? { x: 338, y: 46, w: page.w - 660, h: page.h - 54 };
  const first: WinRect = { x: v.x + 8, y: v.y + 6, w: Math.min(PREFERRED[id].w + 80, Math.max(320, v.w - 16)), h: Math.max(240, page.h - v.y - 14) };
  let r = clampRect(l.rects[id] ?? first, page);
  // (Not exactly over another one: both title bars in reach.)
  while (Object.values(l.floats).some((f) => Math.abs(f.rect.x - r.x) < 12 && Math.abs(f.rect.y - r.y) < 12)) r = clampRect({ ...r, x: r.x + 30, y: r.y + 30, h: r.h - 30 }, page);
  return floatWin(l, id, r);
}

// ── The tiles on the page ───────────────────────────────────────────────────────────────────────────────────

export interface TileBox { rect: WinRect; tabs: WinId[]; active: WinId }
/** A handle between two children of a split: `path` finds the split, `i` the child before it; `px`: every child's size now. */
export interface SplitBox { path: number[]; i: number; dir: 'row' | 'col'; rect: WinRect; px: number[] }

/** The motion bar alone in its tile: never taller than its contents (the rest would be blank). */
const isBar = (k: Tile) => k.kind === 'stack' && k.tabs.length === 1 && k.active === 'motion';
/** …and, until it is sized by hand, not more than this much of its column (in a narrow window its rows stack up: it scrolls). */
const BAR_SHARE = 0.42;

/** Each child's size along a split `room` px long. `auto`: the height the motion bar's contents want. */
export function sizesIn(s: Split, room: number, auto = 110): number[] {
  const n = s.kids.length, free = Math.max(0, room - GAP * (n - 1));
  // (Only the motion bar alone in its tile is as tall as its contents.)
  const want = s.kids.map((k, i) => { const p = s.px[i] ?? null, bar = s.dir === 'col' && isBar(k); return p === null ? (isBar(k) ? (s.dir === 'col' && n > 1 ? Math.min(auto, Math.max(MIN_TILE, free * BAR_SHARE)) : auto) : 240) : bar ? Math.min(p, auto) : p; });
  const flex = s.kids.findIndex(holdsView);
  if (flex < 0) {
    // (With no view to take the room left, the others do: not the bar.)
    const bar = s.dir === 'col' && n > 1 ? s.kids.findIndex(isBar) : -1, held = bar < 0 ? 0 : Math.min(want[bar]!, free * 0.6);
    const sum = want.reduce((a, b, i) => a + (i === bar ? 0 : b), 0) || 1;
    return want.map((w, i) => (i === bar ? held : (w / sum) * (free - held)));
  }
  const others = want.reduce((a, b, i) => a + (i === flex ? 0 : b), 0);
  const max = Math.max(0, free - Math.min(260, free * 0.35)), k = others > max ? max / others : 1;
  return want.map((w, i) => (i === flex ? free - others * k : w * k));
}

export function boxesOf(t: Tile | null, r: WinRect, auto?: number): { tiles: TileBox[]; splits: SplitBox[] } {
  const tiles: TileBox[] = [], splits: SplitBox[] = [];
  const go = (x: Tile, b: WinRect, path: number[]) => {
    if (x.kind === 'stack') { tiles.push({ rect: b, tabs: x.tabs, active: x.active }); return; }
    const row = x.dir === 'row', px = sizesIn(x, row ? b.w : b.h, auto);
    let at = row ? b.x : b.y;
    x.kids.forEach((k, i) => {
      go(k, row ? { ...b, x: at, w: px[i]! } : { ...b, y: at, h: px[i]! }, [...path, i]);
      at += px[i]!;
      if (i < x.kids.length - 1) splits.push({ path, i, dir: x.dir, px, rect: row ? { x: at, y: b.y, w: GAP, h: b.h } : { x: b.x, y: at, w: b.w, h: GAP } });
      at += GAP;
    });
  };
  if (t) go(t, r, []);
  return { tiles, splits };
}

/**
 * Drag a handle: the child before it gets `by` px more, the one after that much less (from the sizes shown, `px`). `auto`:
 * the height the motion bar's contents want; dragged to it or past it, the bar is as tall as its contents again.
 */
export function resizeSplit(l: Layout, path: number[], i: number, by: number, px: number[], auto = Infinity): Layout {
  const go = (t: Tile, p: number[]): Tile => {
    if (t.kind !== 'split') return t;
    if (p.length) return { ...t, kids: t.kids.map((k, j) => (j === p[0] ? go(k, p.slice(1)) : k)) };
    const bar = (j: number) => t.dir === 'col' && isBar(t.kids[j]!), most = (j: number) => (bar(j) ? Math.max(px[j]!, auto) : Infinity);
    const least = (j: number) => Math.min(MIN_TILE, px[j]!);
    const d = Math.max(least(i) - px[i]!, px[i + 1]! - most(i + 1), Math.min(px[i + 1]! - least(i + 1), most(i) - px[i]!, by));
    // (One left as tall as its contents stays so, unless it is one of the two.)
    const follows = auto <= px.reduce((a, b) => a + b, 0) * BAR_SHARE;
    const set = (j: number, v: number) => (bar(j) && follows && v >= auto - 0.5 ? null : Math.round(v));
    return { ...t, px: px.map((v, j) => (j === i ? set(j, v + d) : j === i + 1 ? set(j, v - d) : t.px[j] === null ? null : Math.round(v))) };
  };
  return l.tree ? { ...l, tree: go(l.tree, path) } : l;
}
/** Double-click on a handle: the panels beside it at their own sizes again. */
export function resetSplit(l: Layout, path: number[], i: number): Layout {
  const go = (t: Tile, p: number[]): Tile => {
    if (t.kind !== 'split') return t;
    if (p.length) return { ...t, kids: t.kids.map((k, j) => (j === p[0] ? go(k, p.slice(1)) : k)) };
    return { ...t, px: t.px.map((v, j) => {
      const k = t.kids[j]!;
      if ((j !== i && j !== i + 1) || k.kind !== 'stack') return v;
      return t.dir === 'row' ? PREFERRED[k.active].w : k.active === 'motion' ? null : PREFERRED[k.active].h;
    }) };
  };
  return l.tree ? { ...l, tree: go(l.tree, path) } : l;
}

/**
 * Where a window dragged to (x, y) would go. Near a side of the page: along it. Over a tile: near one of its sides, or
 * on one of the guides drawn at its middle, beside it; on its title bar or the middle guide, into it as a tab.
 * Anywhere else: null, it floats.
 */
export const GUIDE = 34;
export function dropAt(tiles: TileBox[], page: WinRect, x: number, y: number, id: WinId): DropTarget | null {
  if (x < page.x || y < page.y || x > page.x + page.w || y > page.y + page.h) return null;
  const pageSide: [Side, number][] = [['left', x - page.x], ['right', page.x + page.w - x], ['bottom', page.y + page.h - y]];
  for (const [at, d] of pageSide) if (d < 12) return { at, win: null };
  const t = tiles.find((b) => x >= b.rect.x && x <= b.rect.x + b.rect.w && y >= b.rect.y && y <= b.rect.y + b.rect.h);
  if (!t) return null;
  const win = t.tabs.find((w) => w !== id);
  if (!win) return null;
  if (y < t.rect.y + HEAD) return { at: 'tab', win };
  const dx = x - (t.rect.x + t.rect.w / 2), dy = y - (t.rect.y + t.rect.h / 2), g = GUIDE;
  const inBox = (cx: number, cy: number) => Math.abs(dx - cx) <= g / 2 && Math.abs(dy - cy) <= g / 2;
  if (inBox(0, 0)) return { at: 'tab', win };
  if (inBox(-g - 4, 0)) return { at: 'left', win };
  if (inBox(g + 4, 0)) return { at: 'right', win };
  if (inBox(0, -g - 4)) return { at: 'top', win };
  if (inBox(0, g + 4)) return { at: 'bottom', win };
  const side: [Side, number][] = [['left', x - t.rect.x], ['right', t.rect.x + t.rect.w - x], ['bottom', t.rect.y + t.rect.h - y]];
  side.sort((a, b) => a[1] - b[1]);
  return side[0]![1] < 30 ? { at: side[0]![0], win } : null;
}

// ── Ready-made layouts ──────────────────────────────────────────────────────────────────────────────────────

export type PresetId = 'default' | 'large' | 'nodes' | 'charts' | 'two';
const center = () => split('col', [stack('view'), 600], [stack('motion'), null]);
/** The side windows' own widths in a tab: Optimize and Aero have more in them (tables, and the run's log). */
const sidesOf = (tab?: string): [number, number] => (tab === 'optimize' ? [480, 420] : tab === 'aero' ? [400, 400] : [350, 340]);
export const PRESETS: { id: PresetId; label: string; hint: string; make: (tab?: string) => Layout; pop?: WinId[] }[] = [
  { id: 'default', label: 'Default', hint: 'The inputs on the left, the results on the right, the view between them',
    make: (tab) => layoutOf(split('row', [stack('inputs'), sidesOf(tab)[0]], [center(), 900], [stack('results'), sidesOf(tab)[1]])) },
  { id: 'large', label: 'Large view', hint: 'The view as large as it goes; the inputs and the results share one side, as tabs',
    make: (tab) => layoutOf(split('row', [center(), 1200], [stack('inputs', 'results'), Math.max(360, sidesOf(tab)[0])])) },
  { id: 'nodes', label: 'Nodes + 3D', hint: 'The node view beside the 3D view; the inputs and the results share one side, as tabs',
    make: (tab) => layoutOf(split('row', [center(), 700], [stack('nodes'), 760], [stack('inputs', 'results'), Math.max(360, sidesOf(tab)[0])])) },
  { id: 'charts', label: 'Wide results', hint: 'Room for the charts and tables: the results take about half the page',
    make: (tab) => layoutOf(split('row', [stack('inputs'), Math.max(300, sidesOf(tab)[0] - 50)], [center(), 600], [stack('results'), 820])) },
  { id: 'two', label: 'Two screens', hint: 'The view fills this window; the inputs and the results open in windows of their own, to drag to another screen',
    make: (tab) => layoutOf(split('row', [stack('inputs'), sidesOf(tab)[0]], [center(), 900], [stack('results'), sidesOf(tab)[1]])), pop: ['inputs', 'results'] },
];
/** A ready-made layout for a tab: its side windows' widths, and One corner's curves behind its results. */
export const presetFor = (id: PresetId, tab?: string): Layout => { const l = PRESETS.find((p) => p.id === id)!.make(tab); return tab === 'corner' ? withCurves(l) : l; };
/** *Default* for a tab. */
export const defaultLayout = (tab?: string): Layout => presetFor('default', tab);
/** The curves (round 38, step 3: a window of their own) as a tab behind the results, where they had been under them. */
export function withCurves(l: Layout): Layout {
  if (placeOf(l, 'curves') !== 'closed' || !stackWith(l.tree, 'results')) return l;
  const go = (t: Tile): Tile => (t.kind === 'split' ? { ...t, kids: t.kids.map(go) }
    : t.tabs.includes('results') ? { ...t, tabs: t.tabs.flatMap((w): WinId[] => (w === 'results' ? ['results', 'curves'] : [w])) } : t);
  return { ...l, tree: go(l.tree!) };
}

// ── Reading a saved one ─────────────────────────────────────────────────────────────────────────────────────

const num = (v: unknown, f: number) => (typeof v === 'number' && Number.isFinite(v) ? v : f);
const isWin = (v: unknown): v is WinId => typeof v === 'string' && (WIN_IDS as string[]).includes(v);
const readRect = (v: unknown): WinRect | null => {
  const r = v as Partial<WinRect> | null;
  return r && typeof r === 'object' && [r.x, r.y, r.w, r.h].every((n) => typeof n === 'number' && Number.isFinite(n)) ? { x: r.x!, y: r.y!, w: r.w!, h: r.h! } : null;
};
/** A saved layout, checked piece by piece: a window appears once, unknown ones are left out; null: not a layout. */
export function readLayout(raw: unknown): Layout | null {
  const r = raw as Partial<Layout> | null;
  if (!r || typeof r !== 'object' || !('tree' in r)) return null;
  const seen = new Set<WinId>();
  const go = (v: unknown, depth: number): Tile | null => {
    const t = v as (Partial<Stack> & Partial<Split>) | null;
    if (!t || typeof t !== 'object' || depth > 12) return null;
    if (t.kind === 'stack') {
      const tabs = (Array.isArray(t.tabs) ? t.tabs : []).filter((w): w is WinId => isWin(w) && !seen.has(w) && !!seen.add(w));
      return tabs.length ? { kind: 'stack', tabs, active: isWin(t.active) && tabs.includes(t.active) ? t.active : tabs[0]! } : null;
    }
    if (t.kind !== 'split' || !Array.isArray(t.kids)) return null;
    const kids: Tile[] = [], px: (number | null)[] = [];
    t.kids.forEach((k, i) => { const c = go(k, depth + 1); if (c) { kids.push(c); const p = t.px?.[i]; px.push(p === null ? null : Math.max(MIN_TILE, num(p, 300))); } });
    return kids.length ? { kind: 'split', dir: t.dir === 'col' ? 'col' : 'row', kids, px } : null;
  };
  const tree = tidy(go(r.tree, 0)), floats: Layout['floats'] = {}, rects: Layout['rects'] = {};
  for (const id of WIN_IDS) {
    const f = r.floats?.[id], rect = readRect(f?.rect), last = readRect(r.rects?.[id]);
    if (rect && !seen.has(id)) floats[id] = { rect, z: num(f?.z, 1) };
    if (last) rects[id] = last;
  }
  const sizes: NonNullable<Layout['sizes']> = {};
  for (const id of WIN_IDS) {
    const s = r.sizes?.[id], [w, h] = [num(s?.w, 0), num(s?.h, 0)];
    if (w > 0 || h > 0) sizes[id] = { ...(w > 0 ? { w } : {}), ...(h > 0 ? { h } : {}) };
  }
  return { tree, floats, rects, full: null, ...(Object.keys(sizes).length ? { sizes } : {}) };
}

/** A layout saved before round 38 (docks at the left, right and bottom): the same arrangement as tiles. */
export function fromDocks(raw: unknown): Layout | null {
  const r = raw as { wins?: Record<string, { place?: string; rect?: unknown }>; size?: Record<string, number>; active?: Record<string, string> } | null;
  if (!r || typeof r !== 'object' || !r.wins || typeof r.wins !== 'object') return null;
  const ids: WinId[] = ['inputs', 'results', 'nodes', 'console'];
  const at = (dock: string): Stack | null => {
    const tabs = ids.filter((id) => { const p = r.wins![id]?.place; return p === dock || (p === 'popout' && dock === (id === 'inputs' ? 'left' : id === 'results' ? 'right' : 'none')); });
    const a = r.active?.[dock];
    return tabs.length ? { kind: 'stack', tabs, active: isWin(a) && tabs.includes(a) ? a : tabs[0]! } : null;
  };
  const left = at('left'), right = at('right'), bottom = at('bottom');
  const middle = split('col', [stack('view'), 600], [stack('motion'), null], ...(bottom ? [[bottom, num(r.size?.bottom, 280)] as [Tile, number]] : []));
  const l = layoutOf(tidy(split('row', ...(left ? [[left, num(r.size?.left, 330)] as [Tile, number]] : []), [middle, 900], ...(right ? [[right, num(r.size?.right, 320)] as [Tile, number]] : []))));
  for (const id of ids) { const w = r.wins[id], rect = readRect(w?.rect); if (rect && w?.place === 'float') l.floats[id] = { rect, z: 1 }; }
  return l;
}
