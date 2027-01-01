/**
 * Round 44 (the user: "Begin mapping out the permutations of all the variables … Then using the map you can jump to
 * certain points easier and iterate from there … Perhaps a heatmap could be made"; "Having a full map would be good to
 * see the texture/boundaries form between characteristics"; viewed in the Results tab): the design map.
 *
 * A map is a test's lap over two of a design's point coordinates, drawn from the design library (designLibrary.ts): the
 * drives of one group (the same car, course, options and engine: everything but the geometry) placed by where their
 * points are. **Filling** a map drives a grid around the current design through the same path the optimizer drives its
 * tries (`runDesigns`), so each drive lands in the library; stopped and started again, the drives already kept are given
 * back at once, so it goes on where it was. Round 43 measured which tests are smooth enough to map: the map says its own
 * noise (each cell against its neighbours) and can smooth over it.
 */
import { create } from 'zustand';
import { useApp, mergedCorners, rootOf, vehicleOptimizedPatch, POINT_NAMES, type AppState, type PointKey } from './store';
import { CORNER_IDS, type CornerId } from '../core/vehicle/vehicle';
import { libraryBriefs, libraryRecord, pointsOf, MAP_POINTS, flushLibrary, libraryHas, ENGINE_VERSION, type DesignBrief } from './designLibrary';
import { buildVehicleProblem } from './optimizer';
import type { TestDesign } from './tests';
import { runDesigns, driveRestOf, driveKeyOf } from './panels/TestsPanels';
import { reportVehicle, vehicleBounds } from '../core/optimize/vehicle';
import { linesOf, type GoalLine, type Outcome } from './inTheWay';
import { metaOf, TEST_KINDS, type ListKind } from './goalList';
import { loopProblemOf, testsInScope, useLoop } from './testOptimize';

/** The app's names of the map's points, in MAP_POINTS' order. */
export const MAP_KEYS: readonly PointKey[] = ['ucaFwd', 'ucaAft', 'ucaOut', 'lcaFwd', 'lcaAft', 'lcaOut', 'trInner', 'trOuter'];
const XYZ = ['x', 'y', 'z'] as const;
/** A map's axis: one coordinate (mm) of one of a design's points; the design by its root corner. */
export interface MapAxis { root: CornerId; key: PointKey; axis: 0 | 1 | 2 }
export const axisId = (a: MapAxis) => `${a.root}.${a.key}.${XYZ[a.axis]}`;
export function parseAxis(id: string): MapAxis | null {
  const [root, key, ax] = id.split('.');
  const axis = XYZ.indexOf(ax as 'x');
  return (CORNER_IDS as readonly string[]).includes(root!) && MAP_KEYS.includes(key as PointKey) && axis >= 0 ? { root: root as CornerId, key: key as PointKey, axis: axis as 0 | 1 | 2 } : null;
}
/** The design's roots: one for each set of corners that share a design. */
export function designRoots(s: Pick<AppState, 'links'>): CornerId[] { return [...new Set(CORNER_IDS.map((c) => rootOf(c, s.links)))]; }
const rootName = (root: CornerId, roots: readonly CornerId[]) =>
  roots.length === 1 ? 'All corners' : roots.length === 2 ? (root.startsWith('F') ? 'Front' : 'Rear') : root;
/** An axis in words: "Front LCA_Fwd height (Y)". */
export function axisLabel(a: MapAxis, roots: readonly CornerId[]): string {
  return `${rootName(a.root, roots)} ${POINT_NAMES[a.key].replace(/^FL_/, '')} ${['X (out)', 'Y (up)', 'Z (fore)'][a.axis]}`;
}
/** Every axis a map can have, for this design. */
export function mapAxesOf(s: Pick<AppState, 'links'>): MapAxis[] {
  return designRoots(s).flatMap((root) => MAP_KEYS.flatMap((key) => [0, 1, 2].map((axis) => ({ root, key, axis: axis as 0 | 1 | 2 }))));
}
/** The design's value on an axis now (mm). */
export const axisValueOf = (s: AppState, a: MapAxis): number => mergedCorners(s)[a.root].geom.points[a.key][a.axis].value;
/** A drive's value on an axis (NaN: its design hasn't that point). */
export const briefValue = (b: Pick<DesignBrief, 'pts'>, a: MapAxis): number => b.pts[a.root]?.[MAP_KEYS.indexOf(a.key) * 3 + a.axis] ?? NaN;

/** A group of drives that a map compares: one test on one car, course and engine. */
export interface MapGroup { rest: string; test: string; count: number; latest: string; current: boolean }
/** The library's groups, the newest first (those of this engine only: an older engine's times aren't this one's). */
export function mapGroups(): MapGroup[] {
  const by = new Map<string, MapGroup>();
  for (const b of libraryBriefs()) {
    if (b.engine !== ENGINE_VERSION || !b.rest) continue;
    const g = by.get(b.rest) ?? { rest: b.rest, test: b.test, count: 0, latest: '', current: false };
    g.count++;
    if (b.at > g.latest) g.latest = b.at;
    by.set(b.rest, g);
  }
  return [...by.values()].sort((a, b) => b.latest.localeCompare(a.latest));
}

// ---------------------------------------------------------------- the map's cells

export interface MapPoint { key: string; x: number; y: number; time: number | null; passed: boolean; slice: boolean }
export interface MapCells {
  points: MapPoint[];
  /** The grid's steps and its cells' centres, on each axis (from the drives on the slice). */
  xs: number[]; ys: number[];
  /** Each cell's lap (s) and whether it passed; null where there is no drive. [iy][ix]. */
  cell: ({ time: number | null; passed: boolean; key: string } | null)[][];
  /** The lap's range over the cells that passed (s). */
  lo: number; hi: number;
  /** The noise: each cell against the mean of its four neighbours, as a standard deviation (ms; null with too few). */
  noise: number | null;
}
const TOL = 0.01;
/** A sorted list of the distinct values (within 0.01 mm). */
function distinct(v: number[]): number[] {
  const s = [...v].sort((a, b) => a - b), o: number[] = [];
  for (const x of s) if (!o.length || x - o[o.length - 1]! > TOL) o.push(x);
  return o;
}
/**
 * A group's drives on the map: each by its two coordinates; `slice` when its other points are where `ref`'s are (the
 * design the map is around: only those make the grid's cells; the others are dots, the optimizer's tries among them).
 */
export function mapCells(briefs: readonly DesignBrief[], x: MapAxis, y: MapAxis, ref: Record<string, number[]> | null, smooth = false): MapCells {
  const ix = MAP_KEYS.indexOf(x.key) * 3 + x.axis, iy = MAP_KEYS.indexOf(y.key) * 3 + y.axis;
  const onSlice = (b: DesignBrief) => !ref || Object.entries(ref).every(([root, r]) => {
    const p = b.pts[root];
    return !!p && r.every((v, i) => ((root === x.root && i === ix) || (root === y.root && i === iy) || !Number.isFinite(v) ? true : Math.abs(p[i]! - v) <= TOL));
  });
  const points: MapPoint[] = briefs.map((b) => ({ key: b.key, x: briefValue(b, x), y: briefValue(b, y), time: b.time, passed: b.passed, slice: onSlice(b) }))
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  const on = points.filter((p) => p.slice);
  const xs = distinct(on.map((p) => p.x)), ys = distinct(on.map((p) => p.y));
  const at = (v: number, list: number[]) => list.findIndex((u) => Math.abs(u - v) <= TOL);
  const cell: MapCells['cell'] = ys.map(() => xs.map(() => null));
  for (const p of on) { const i = at(p.x, xs), j = at(p.y, ys); if (i >= 0 && j >= 0) cell[j]![i] = { time: p.time, passed: p.passed, key: p.key }; }
  const t = (i: number, j: number) => { const c = cell[j]?.[i]; return c && c.passed && c.time !== null ? c.time : null; };
  // The noise: t − the mean of its four neighbours (a smooth lap's curvature is small next to it), over 1.118 (for
  // independent noise of σ that difference has √(1 + 1/4)·σ).
  const res: number[] = [];
  for (let j = 0; j < ys.length; j++) for (let i = 0; i < xs.length; i++) {
    const c = t(i, j), n = [t(i - 1, j), t(i + 1, j), t(i, j - 1), t(i, j + 1)];
    if (c !== null && n.every((v) => v !== null)) res.push(Math.abs(c - (n as number[]).reduce((a, b) => a + b, 0) / 4));
  }
  res.sort((a, b) => a - b);
  const noise = res.length >= 5 ? (res[Math.floor(res.length / 2)]! * 1.4826 / 1.118) * 1000 : null;
  if (smooth) {
    // Each cell the median of it and its neighbours (3 × 3), those that passed.
    const src = cell.map((row) => row.map((c) => c && { ...c }));
    for (let j = 0; j < ys.length; j++) for (let i = 0; i < xs.length; i++) {
      const c = src[j]![i];
      if (!c || !c.passed || c.time === null) continue;
      const v: number[] = [];
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const u = t(i + di, j + dj); if (u !== null) v.push(u); }
      v.sort((a, b) => a - b);
      cell[j]![i] = { ...c, time: v[Math.floor(v.length / 2)]! };
    }
  }
  const passed = cell.flat().filter((c): c is { time: number; passed: true; key: string } => !!c && c.passed && c.time !== null).map((c) => c.time);
  return { points, xs, ys, cell, lo: passed.length ? Math.min(...passed) : NaN, hi: passed.length ? Math.max(...passed) : NaN, noise };
}
/** The design's own points now (the slice a map is around). */
export function pointsNow(s: AppState): Record<string, number[]> {
  const p = buildVehicleProblem(s).problem as unknown as { designs: Record<string, { geometry?: unknown } | undefined> };
  return pointsOf(Object.fromEntries(Object.entries(p.designs).map(([k, d]) => [k, d?.geometry ?? null])));
}

// ---------------------------------------------------------------- filling a map

export interface MapSpec { testId: string; x: MapAxis; y: MapAxis; span: number; step: number }
/** The grid's values on an axis around `c`: c − span … c + span in steps (at most 41 a side). */
export function gridOf(c: number, span: number, step: number): number[] {
  const n = Math.min(20, Math.max(0, Math.round(span / Math.max(step, 0.01))));
  return Array.from({ length: 2 * n + 1 }, (_, i) => Math.round((c + (i - n) * step) * 1000) / 1000);
}
/** The grid's designs, the nearest the centre first (a map stopped early is filled around the design). */
export function fillOrder(xs: number[], ys: number[]): { x: number; y: number }[] {
  const cx = (xs.length - 1) / 2, cy = (ys.length - 1) / 2;
  return xs.flatMap((x, i) => ys.map((y, j) => ({ x, y, d: (i - cx) ** 2 + (j - cy) ** 2, i, j })))
    .sort((a, b) => a.d - b.d || a.j - b.j || a.i - b.i).map(({ x, y }) => ({ x, y }));
}
export interface FillState {
  running: boolean;
  spec: MapSpec | null;
  /** The group the fill's drives fall in (the map then shows it), the design it is around. */
  rest: string | null;
  around: Record<string, number[]> | null;
  done: number; total: number;
  /** Drives given back from the library (driven before) this fill. */
  reused: number;
  startedAt: number; error: string | null;
  stop: (() => void) | null;
}
export const useMapFill = create<FillState>(() => ({ running: false, spec: null, rest: null, around: null, done: 0, total: 0, reused: 0, startedAt: 0, error: null, stop: null }));
/** Drives at once, a batch: a stop waits for no more than this. */
const BATCH = 24;

/** Fill the map: every design of the grid around the current one, on the test; stopped any time, started again where it was. */
export async function fillMap(spec: MapSpec): Promise<void> {
  if (useMapFill.getState().running) return;
  const s0 = useApp.getState();
  const test = s0.tests.find((t) => t.id === spec.testId) as TestDesign | undefined;
  if (!test) { useMapFill.setState({ error: 'Pick a test for the map.' }); return; }
  const xs = gridOf(axisValueOf(s0, spec.x), spec.span, spec.step), ys = gridOf(axisValueOf(s0, spec.y), spec.span, spec.step);
  const order = fillOrder(xs, ys);
  let stopped = false, cancel: (() => void) | null = null;
  let had = 0;
  useMapFill.setState({
    running: true, spec, rest: driveRestOf(s0, test), around: pointsNow(s0), done: 0, total: order.length, reused: 0, startedAt: Date.now(), error: null,
    stop: () => { stopped = true; cancel?.(); },
  });
  try {
    for (let i = 0; i < order.length && !stopped; i += BATCH) {
      const all = order.slice(i, i + BATCH).map(({ x, y }) => ({ ...s0, ...vehicleOptimizedPatch(s0, [
        { root: spec.x.root, key: spec.x.key, axis: spec.x.axis, value: x }, { root: spec.y.root, key: spec.y.key, axis: spec.y.axis, value: y },
      ]) }) as AppState);
      // The drives the library has already (a fill stopped and started again, or drives of the optimizer) aren't driven again.
      const states = all.filter((st) => !libraryHas(driveKeyOf(st, test).key));
      had += all.length - states.length;
      if (states.length) await runDesigns(states, [test], { setCancel: (f) => { cancel = f; } });
      if (stopped) break;
      await flushLibrary();
      useMapFill.setState({ done: Math.min(order.length, i + BATCH), reused: had });
    }
  } catch (e) {
    useMapFill.setState({ error: e instanceof Error ? e.message : String(e) });
  } finally {
    await flushLibrary();
    useMapFill.setState({ running: false, stop: null, reused: had });
  }
}

/** Go to a drive's design: its designs' main points set as they were (one step to undo). */
export async function goToDrive(key: string): Promise<string | null> {
  const r = await libraryRecord(key);
  if (!r) return 'That drive isn’t in the library any more.';
  const pts = pointsOf(r.geometry), s = useApp.getState(), roots = designRoots(s);
  const updates = Object.entries(pts).filter(([root]) => roots.includes(root as CornerId)).flatMap(([root, v]) =>
    MAP_KEYS.flatMap((key, k) => [0, 1, 2].map((axis) => ({ root: root as CornerId, key, axis: axis as 0 | 1 | 2, value: v[k * 3 + axis]! })))
      .filter((u) => Number.isFinite(u.value) && Math.abs(axisValueOf(s, u) - u.value) > 1e-9));
  if (!updates.length) return 'The design is already there.';
  s.applyVehicleOptimized(updates);
  return null;
}

// ---------------------------------------------------------------- a goal over the map

/**
 * A goal on the map (round 44: "heatmaps of the lap or a goal"): the goals are worked out from the geometry, no drive, so
 * a goal's map is worked out over the grid around the design as it is now (the library isn't needed): each cell the
 * design with the two coordinates there, the goals as the Tests optimizer reads them (its goal list, its tests' cases).
 */
export interface MapGoal { key: string; name: string; unit: string; target: number | null }
const goalKey = (l: GoalLine) => `${l.kind}.${l.root ?? ''}.${l.corners ?? ''}`;
/** The goals' lines of a design (null: it can't be worked out). */
export function goalLinesOf(s: AppState): GoalLine[] | null {
  try {
    const tests = testsInScope(useLoop.getState().scope, s.tests.find((t) => t.id === s.activeTestId) ?? s.tests[0] ?? null);
    const { problem, blockers } = loopProblemOf(s, useLoop.getState().scope, tests);
    if (blockers.length) return null;
    return linesOf(reportVehicle(problem, vehicleBounds(problem).x0) as unknown as Outcome);
  } catch { return null; }
}
/** The goals a map can show: those with a number now, worked out from the geometry (not the tests' own: they come from drives). */
export function mapGoalsOf(s: AppState): MapGoal[] {
  return (goalLinesOf(s) ?? []).filter((l) => l.after !== null && Number.isFinite(l.after) && !TEST_KINDS.includes(l.kind as ListKind)).map((l) => {
    const m = metaOf(l.kind as ListKind);
    return { key: goalKey(l), name: `${m?.short ?? l.kind}${l.root ? ` (${l.root})` : ''}`, unit: m?.unit ?? '', target: Number.isFinite(l.target) ? l.target : null };
  });
}
export interface GoalGrid {
  /** What it was worked out for: the axes, the grid, the goal, the design. */
  id: string; goal: string;
  xs: number[]; ys: number[];
  value: (number | null)[][];
  done: number; running: boolean;
}
export const useGoalGrid = create<{ grid: GoalGrid | null }>(() => ({ grid: null }));
let goalRun = 0;
/** What a goal grid is for: a new one is worked out when any of it changes. */
export const goalGridId = (s: AppState, spec: Omit<MapSpec, 'testId'>, goal: string) =>
  JSON.stringify([axisId(spec.x), axisId(spec.y), spec.span, spec.step, goal, pointsNow(s)]);
/** Work a goal out over the grid around the design now, the centre first, a piece at a time (the page keeps answering). */
export async function fillGoalGrid(spec: Omit<MapSpec, 'testId'>, goal: string): Promise<void> {
  const run = ++goalRun, s0 = useApp.getState();
  const xs = gridOf(axisValueOf(s0, spec.x), spec.span, spec.step), ys = gridOf(axisValueOf(s0, spec.y), spec.span, spec.step);
  const value: (number | null)[][] = ys.map(() => xs.map(() => null));
  const id = goalGridId(s0, spec, goal);
  useGoalGrid.setState({ grid: { id, goal, xs, ys, value, done: 0, running: true } });
  let done = 0, t = performance.now();
  for (const { x, y } of fillOrder(xs, ys)) {
    if (run !== goalRun) return;
    const st = { ...s0, ...vehicleOptimizedPatch(s0, [
      { root: spec.x.root, key: spec.x.key, axis: spec.x.axis, value: x }, { root: spec.y.root, key: spec.y.key, axis: spec.y.axis, value: y },
    ]) } as AppState;
    const l = goalLinesOf(st)?.find((g) => goalKey(g) === goal);
    value[ys.indexOf(y)]![xs.indexOf(x)] = l && l.after !== null && Number.isFinite(l.after) ? l.after : null;
    done++;
    if (performance.now() - t > 50) {
      useGoalGrid.setState({ grid: { id, goal, xs, ys, value: value.map((row) => [...row]), done, running: true } });
      await new Promise((res) => setTimeout(res, 0));
      t = performance.now();
    }
  }
  if (run === goalRun) useGoalGrid.setState({ grid: { id, goal, xs, ys, value, done, running: false } });
}
/** Stop working a goal grid out. */
export const stopGoalGrid = () => { goalRun++; const g = useGoalGrid.getState().grid; if (g?.running) useGoalGrid.setState({ grid: { ...g, running: false } }); };
/** A goal grid as the map's cells (each cell its key `@x,y`; no value: shown as not worked out). */
export function goalCells(g: GoalGrid): MapCells {
  const points: MapPoint[] = [];
  const cell: MapCells['cell'] = g.ys.map((y, j) => g.xs.map((x, i) => {
    const v = g.value[j]![i]!;
    points.push({ key: `@${x},${y}`, x, y, time: v, passed: v !== null, slice: true });
    return { time: v, passed: v !== null, key: `@${x},${y}` };
  }));
  const vs = g.value.flat().filter((v): v is number => v !== null);
  return { points, xs: g.xs, ys: g.ys, cell, lo: vs.length ? Math.min(...vs) : NaN, hi: vs.length ? Math.max(...vs) : NaN, noise: null };
}
/** Go to a goal cell: the two coordinates set there. */
export function goToCell(x: MapAxis, y: MapAxis, at: { x: number; y: number }): string | null {
  const s = useApp.getState();
  const updates = [{ ...x, value: at.x }, { ...y, value: at.y }].filter((u) => Math.abs(axisValueOf(s, u) - u.value) > 1e-9);
  if (!updates.length) return 'The design is already there.';
  s.applyVehicleOptimized(updates);
  return null;
}
