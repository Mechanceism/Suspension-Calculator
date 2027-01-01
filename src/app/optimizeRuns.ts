/**
 * The optimizers' runs (outside the components, so switching tabs doesn't lose one), and round 40's look at what is in a
 * goal's way after one (inTheWay.ts): started by the setting or by a click, behind the result, which can be used at once.
 * It never changes the design or a goal by itself: a better design is offered, and each answer comes with what can be done.
 */
import { create, type StoreApi, type UseBoundStore } from 'zustand';
import { cornerMisses, reportCorner, variableValue, type CornerProblem, type ProgressInfo, type Variable, type Want } from '../core/optimize/corner';
import { reportVehicle, vehicleBounds, vehicleMisses, type ActiveBound, type VehicleProblem } from '../core/optimize/vehicle';
import type { DropCheck } from '../core/tests/drop';
import type { CornerId } from '../core/vehicle/vehicle';
import { cornerKindOf, metaOf, pairOf, rowCorners, rowCovers, TEST_KINDS, wantOf, type GoalRow, type ListKind } from './goalList';
import { betterThan, findInTheWay, goalRefs, isCarProblem, linesOf, placeOf, type Finding, type GoalLine, type OptimizerProblem, type WayStep } from './inTheWay';
import { buildProblem, buildVehicleProblem, runOptimizer, runVehicleOnce, runVehicleOptimizer, type RunHandle, type RunResult } from './optimizer';
import { showAllGoals, showDrive, useGoalView } from './optimizeMenuStore';
import { usePlayback } from './panels/Playback';
import { useTestView } from './viewport/CourseView';
import { DEFAULT_WAY_CHECK, rootOf, useApp, type AppState, type WayCheckSettings } from './store';
import { driveAndJudge, loopProblemOf, testsInScope, useLoop, type DrivenJudged, type Scope } from './testOptimize';
import { vehUpdatesOf } from './optimizer';
import { vehicleOptimizedPatch } from './store';

export type Report = {
  goals: { kind: string; target: number; before: number | null; after: number | null; lo?: number; hi?: number; corners?: CornerId[]; want?: Want }[];
  /** R3: the Corner goals kept for each design (whole-car run). */
  designGoals?: { root: CornerId; kind: string; target: number; before: number | null; after: number | null; lo?: number; hi?: number; want?: Want }[];
  variables: (Variable & { root?: CornerId; before: number; after: number; atLimit: boolean })[];
  /** F28: the characteristic bounds the result is at (vehicle optimizer). */
  atBounds?: ActiveBound[];
  /** R4: the Survives-a-drop goal's real drop of the result, and how many times a failed one sent the run on. */
  dropCheck?: DropCheck;
  dropRecheck?: number;
};
/** Round 40: looking for what is in the goals' way, on the result beside it. */
/** X7: `part` (0–1) of the whole check done, `startedAt` (performance.now()): the bar, the time taken and left. */
/** `driven` (X8, the Tests): the design now and the better design found, driven on the tests and judged by the goal list. */
export interface WayState { running: boolean; step: WayStep | null; findings: Finding[]; better: RunResult<Report> | null; error?: string; part?: number; startedAt?: number; driven?: { now: DrivenJudged | null; better: DrivenJudged | null } }
export interface RunState {
  running: boolean;
  progress: ProgressInfo | null;
  result: RunResult<Report> | null;
  /** What it is run on (the goal's picture during a run). */
  problem?: OptimizerProblem;
  /** Design the run started from: the result is stale if the design has changed since. */
  from: unknown;
  error: string | null;
  handle: RunHandle<Report> | null;
  /** Round 9, K3: a run asked for from elsewhere (Key dimensions → Find the best design): the run area starts it. */
  startRequested?: boolean;
  way: WayState | null;
  /** The result this one took the place of (a better design, or a goal favored). */
  earlier?: RunResult<Report> | null;
}
export type RunStore = UseBoundStore<StoreApi<RunState>>;
const makeRunStore = (): RunStore => create<RunState>(() => ({ running: false, progress: null, result: null, from: null, error: null, handle: null, way: null }));
export const useCornerRun = makeRunStore();
export const useVehicleRun = makeRunStore();
/** The Tests optimizer's goals before and after (it applies its design itself; the "result" is that design). */
export const useTestsGoals = makeRunStore();
export type Which = 'corner' | 'vehicle' | 'tests';
export const runStoreOf = (w: Which): RunStore => (w === 'corner' ? useCornerRun : w === 'vehicle' ? useVehicleRun : useTestsGoals);

export const wayCheckOf = (s: Pick<AppState, 'vehicleOptimizer'>): WayCheckSettings => s.vehicleOptimizer.wayCheck ?? DEFAULT_WAY_CHECK;
/** How far off a goal is worth looking into by the setting, in tolerances (null: only when asked). */
const pastOf = (w: Which): number | null => { const c = wayCheckOf(useApp.getState()), when = w === 'tests' ? c.tests : c.runs; return when === 'click' ? null : when === 'always' ? 1 : c.past; };

/** Starts a run. `quiet`: what is in the way isn't looked for after it (a choice the user made just now has its price). */
export function launch(w: 'corner' | 'vehicle', problem: OptimizerProblem, from: unknown, o: { quiet?: boolean; earlier?: RunResult<Report> | null } = {}) {
  const store = runStoreOf(w);
  stopWay(w);
  const onProgress = (p: ProgressInfo) => store.setState({ progress: p });
  const h = (isCarProblem(problem) ? runVehicleOptimizer(problem, onProgress) : runOptimizer(problem, onProgress)) as RunHandle<Report>;
  store.setState({ running: true, progress: null, result: null, error: null, from, handle: h, problem, way: null, earlier: o.earlier ?? null });
  h.done
    .then(({ result, stopped }) => {
      store.setState({ running: false, result, handle: null });
      useGoalView.setState({ all: true });
      const past = pastOf(w);
      if (!stopped && !o.quiet && past !== null) lookInTheWay(w, null, past);
    })
    .catch((e: unknown) => store.setState({ running: false, error: e instanceof Error ? e.message : String(e), handle: null }));
}

const stops: Partial<Record<Which, () => void>> = {};
/** Stops looking (what was found stays). */
export function stopWay(w: Which) { stops[w]?.(); }

/** Looks for what is in the way of the goals at `lines` of the result (null: every one past `past` tolerances). */
export function lookInTheWay(w: Which, lines: number[] | null, past: number) {
  const store = runStoreOf(w), { result, problem } = store.getState();
  if (!result || !problem) return;
  stopWay(w);
  const { from: _, ...bare } = problem as OptimizerProblem & { from?: number[] };
  const p = { ...bare, ...('dropCalibration' in result && result.dropCalibration ? { dropCalibration: (result.dropCalibration as { k: number }).k } : {}) } as OptimizerProblem;
  const handles = new Set<RunHandle<Report>>();
  let over = false;
  // X7: how far the check is: its goal, the goal's phase, the runs' iterations (the longest of those together).
  let stepAt: WayStep | null = null, iter = 0;
  const part = () => { const a = stepAt; return a ? Math.min(1, (a.n - 1 + ((a.phase ?? 0) + Math.min(1, iter)) / (a.phases ?? 1)) / a.of) : 0; };
  const go = async (q: OptimizerProblem, final = false): Promise<RunResult<Report>> => {
    const of = Math.max(1, q.maxIterations ?? 40);
    const seen = (p: ProgressInfo) => { const f = p.iteration / of; if (f > iter) { iter = f; if (!over) put({ part: part() }); } };
    const h = (isCarProblem(q) ? (final ? runVehicleOptimizer : runVehicleOnce)(q, seen) : runOptimizer(q, seen)) as RunHandle<Report>;
    handles.add(h);
    try { return (await h.done).result; } finally { handles.delete(h); }
  };
  const misses = (x: number[]) => (isCarProblem(p) ? vehicleMisses(p, x) : cornerMisses(p, x));
  const put = (patch: Partial<WayState>) => store.setState((s) => ({ way: { ...(s.way ?? { running: false, step: null, findings: [], better: null }), ...patch } }));
  // (What was found for the other goals stays.)
  const kept = lines ? (store.getState().way?.findings ?? []).filter((f) => !lines.includes(f.line)) : [];
  const stop = () => { over = true; for (const h of handles) h.stop(); unsubscribe(); delete stops[w]; put({ running: false, step: null }); };
  // The result applied, discarded or replaced: there is nothing left to look into.
  const unsubscribe = store.subscribe((s) => { if (s.result !== result && !over) { over = true; for (const h of handles) h.stop(); unsubscribe(); delete stops[w]; } });
  stops[w] = stop;
  put({ running: true, step: null, findings: kept, better: store.getState().way?.better ?? null, error: undefined, part: 0, startedAt: performance.now(), driven: undefined });
  findInTheWay<OptimizerProblem, RunResult<Report>>({
    problem: p, result, lines, past, run: (q) => go(q), stopped: () => over,
    misses,
    onStep: (step) => { stepAt = step; iter = 0; if (!over) put({ step, part: part() }); },
    onFound: (f) => { if (!over) put({ findings: [...kept, ...f.findings] }); },
  }).then(async (f) => {
    // The design offered is run to its end (the check's runs are short), with what a run checks for real: the kick, the drop.
    const last = f.findings.at(-1);
    if (f.better && last && !over) { stepAt = { line: last.line, n: 1, of: 1, doing: 'finishing the better design found', phase: 0, phases: 1 }; iter = 0; put({ step: stepAt, part: 0 }); }
    const end = f.better && !over ? await go({ ...p, from: placeOf(f.better) } as OptimizerProblem, true) : null;
    const at = end && !over ? misses(placeOf(end)) : null, was = at && misses(placeOf(result));
    const better = at && was && betterThan(at, was, goalRefs(p)) ? end : f.better;
    if (!over) put({ findings: [...kept, ...f.findings], ...(better ? { better } : {}) });
    // X8: on the tests, the better design is driven (and the design now beside it) before it is offered as better.
    if (w === 'tests' && better && !over && isCarProblem(p)) {
      stepAt = { line: last?.line ?? 0, n: 1, of: 1, doing: 'driving the better design on the tests', phase: 0, phases: 1 }; iter = 0;
      put({ step: stepAt, part: 0 });
      const now = useApp.getState(), vs = better.variables as Variable[];
      const patch = vehicleOptimizedPatch(now, vehUpdatesOf(p as VehicleProblem, vs as never, vs.map((v) => (v as unknown as { after: number }).after)));
      const [a, b] = await driveAndJudge([now, { ...now, ...patch } as AppState], useLoop.getState().scope, p as VehicleProblem, [vehicleBounds(p as VehicleProblem).x0, placeOf(better)],
        (q) => { iter = q; if (!over) put({ part: part() }); });
      if (!over) put({ driven: { now: a ?? null, better: b ?? null } });
    }
  }).catch((e: unknown) => { if (!over) put({ error: e instanceof Error ? e.message : String(e) }); })
    .finally(() => { if (!over) stop(); });
}

/** The better design found in place of the result (the result stays at hand). */
export function takeBetter(w: Which) {
  const store = runStoreOf(w), { result, way } = store.getState();
  if (!result || !way?.better) return;
  store.setState({ result: { ...way.better, cost0: result.cost0 }, earlier: result, way: { ...way, better: null, findings: way.findings.filter((f) => f.what !== 'free') } });
}
export function backToEarlier(w: Which) {
  const store = runStoreOf(w), { earlier } = store.getState();
  if (earlier) { stopWay(w); store.setState({ result: earlier, earlier: null, way: null }); }
}

/** The goal list's row behind a line of the report. */
export function rowOfLine(line: GoalLine, own: boolean, rows: readonly GoalRow[], links: AppState['links']): GoalRow | undefined {
  return rows.find((g) => (own ? cornerKindOf(g.kind) === line.kind : g.kind === line.kind) && g.on && (!line.root || rowCorners(g).some((id) => rootOf(id, links) === line.root))
    && (!line.corners?.length || line.corners.every((id) => rowCovers(g, id))));
}
/** The row asking for no more than `v`: what was reached, rounded the way that still meets it. */
export function relaxed(g: GoalRow, v: number): Partial<GoalRow> {
  const m = metaOf(g.kind), field = (n: number) => { const r = Number(n.toPrecision(12)); return { value: r, text: String(r) }; };
  // G8 (round 42): rounded to a tenth of its tolerance (a whole one had 0.39 N·m asked as 0.2, far from what was reached).
  const step = Math.max(m.tolerance / 10, 1e-7), up = Math.ceil(v / step - 1e-6) * step, down = Math.floor(v / step + 1e-6) * step;
  // G1 (round 42): by what the row wants.
  const [lo, hi] = pairOf(g);
  switch (wantOf(g.kind, g)) {
    case 'below': return { target: field(up) };
    case 'above': return { target: field(down) };
    case 'between': return v < lo ? { lo: field(down), hi: field(hi) } : { lo: field(lo), hi: field(up) };
    case 'outside': return v <= lo || v >= hi ? {} : v - lo < hi - v ? { lo: field(up) } : { hi: field(down) };
    case 'lowest': case 'highest': return {};
    default: return { target: field(Math.round(v / step) * step) };
  }
}
/**
 * G8 (round 42): the value to ask for instead. Where no other goal is in its way, what it reached when put first (the user's
 * run offered 0.15 lbf·ft, rounded from the 0.18 it had, while put first it reached 0.29); else what the run reached.
 */
function relaxFrom(w: Which, line: number): number | null {
  const { result, way } = runStoreOf(w).getState();
  if (!result) return null;
  const f = way?.findings.find((x) => x.line === line), first = f && f.what === 'else' ? f.first[line] ?? null : null;
  return first ?? linesOf(way?.better ?? result)[line]?.after ?? null;
}
/** What asking for no more than can be reached would ask of the goal at `line`: the value of its target or range that moves. */
export function relaxedTo(w: Which, line: number): number | null {
  const { result, problem } = runStoreOf(w).getState();
  if (!result || !problem) return null;
  const l = linesOf(result)[line]!, s = useApp.getState(), row = rowOfLine(l, !isCarProblem(problem) || !!l.root, s.vehicleOptimizer.goals, s.links);
  const v = relaxFrom(w, line);
  if (!row || v === null) return null;
  const r = relaxed(row, v), [lo, hi] = pairOf(row);
  return r.target?.value ?? (r.lo && r.lo.value !== lo ? r.lo.value : r.hi && r.hi.value !== hi ? r.hi.value : null);
}
export type WayChoice = { do: 'favor'; line: number; over: number[] } | { do: 'relax'; line: number };
/** A choice about a goal: its row changed, and (Corner, Whole car) the run gone on from the design found so far. */
export function choose(w: Which, c: WayChoice) {
  const store = runStoreOf(w), { result, problem, way, from } = store.getState();
  if (!result || !problem) return;
  const { links } = useApp.getState(), lines = linesOf(result), car = isCarProblem(problem);
  const row = (line: number) => rowOfLine(lines[line]!, !car || !!lines[line]!.root, useApp.getState().vehicleOptimizer.goals, links);
  const target = row(c.line), others = c.do === 'favor' ? new Set(c.over.map((l) => row(l)?.id)) : new Set<string>();
  if (!target) return;
  const best = way?.better ?? result, v = c.do === 'relax' ? relaxFrom(w, c.line) : null;
  if (c.do === 'relax' && v === null) return;
  useApp.getState().updateVehicleOptimizer((o) => ({
    ...o, goals: o.goals.map((g) => (g.id === target.id ? (c.do === 'favor' ? { ...g, level: 'must' as const } : { ...g, ...relaxed(g, v!) })
      : others.has(g.id) && g.level === 'must' ? { ...g, level: undefined } : g)),
  }));
  if (w === 'tests') { store.setState({ way: way && { ...way, findings: way.findings.filter((f) => f.line !== c.line) } }); return; }
  const next = w === 'corner' ? buildProblem(useApp.getState()).problem : buildVehicleProblem(useApp.getState()).problem;
  const x = placeOf(best);
  launch(w, { ...next, ...(next.variables.length === x.length ? { from: x } : {}) } as OptimizerProblem, from, { quiet: true, earlier: result });
}
/** What a Tests run's goals are about: once it changes, they're of an earlier design. */
export const designOf = (s: AppState) => JSON.stringify([s.geom, s.corners, s.links]);
/** The compromise kept: nothing changes, and the line goes. */
export function keepAsIs(w: Which, line: number) {
  runStoreOf(w).setState((s) => ({ way: s.way && { ...s.way, findings: s.way.findings.filter((f) => f.line !== line) } }));
}

// ---------------------------------------------------------------- after a Tests run

/** The Tests' own marks aren't goals with a number to reach here: their results say how they went. */
export const TESTS_OWN: readonly string[] = TEST_KINDS;
let before: AppState | null = null;
/**
 * A run on the tests started: the Optimize tab shows the car driving them (unless *Live: Optimize* is off), one of the
 * tests it runs on. The Tests tab's view shows the course too, not the car in place.
 */
function watchDrives(scope: Scope) {
  const s = useApp.getState(), active = s.tests.find((t) => t.id === s.activeTestId) ?? s.tests[0] ?? null, on = testsInScope(scope, active);
  if (on.length && (!active || !on.includes(active))) s.set('activeTestId', on[0]!.id);
  usePlayback.setState({ rest: false });
  if (!usePlayback.getState().liveOnOptimize) return;
  showDrive();
  useTestView.setState({ mode: 'dynamic' });
}
/** The key of a report's line: the same goal in two reports of one list. */
const lineKey = (l: GoalLine) => `${l.kind}.${l.root ?? ''}.${l.corners ?? ''}`;
/**
 * Round 40, X9: each goal of the tests' last run as the design is now (it changed since: a better design applied, an edit):
 * by the line's key, null where it has no number now. Null: the car can't be solved, or nothing to compare.
 */
export function testsGoalsNow(): Map<string, number | null> | null {
  try {
    const now = useApp.getState(), l = useLoop.getState();
    const tests = testsInScope(l.scope, now.tests.find((t) => t.id === now.activeTestId) ?? now.tests[0] ?? null);
    const { problem, blockers } = loopProblemOf(now, l.scope, tests);
    if (blockers.length) return null;
    const r = reportVehicle(problem, vehicleBounds(problem).x0) as unknown as Report;
    return new Map(linesOf(r).map((x) => [lineKey(x), x.after]));
  } catch { return null; }
}
export { lineKey };
/**
 * G7 (round 42; the user: "Can the goals met screen also appear in the optimize tab even when an optimize run hasn't been
 * conducted? I think this would give the user an idea of what needs improving"): every goal on, as the design is now — a
 * report of the problem where it starts, no start of its own. Null: it can't be worked out (the setup has a blocker).
 */
export function goalsPreview(which: Which): { result: Report; problem: OptimizerProblem } | null {
  try {
    const s = useApp.getState();
    let problem: OptimizerProblem, r: Report;
    if (which === 'corner') {
      const b = buildProblem(s);
      if (b.blockers.length) return null;
      problem = b.problem;
      r = reportCorner(b.problem, b.problem.variables.map((v) => variableValue(b.problem.geometry, v))) as unknown as Report;
    } else {
      let p: VehicleProblem;
      if (which === 'tests') {
        const l = useLoop.getState(), tests = testsInScope(l.scope, s.tests.find((t) => t.id === s.activeTestId) ?? s.tests[0] ?? null);
        const b = loopProblemOf(s, l.scope, tests);
        if (b.blockers.length) return null;
        p = b.problem;
      } else {
        const b = buildVehicleProblem(s);
        if (b.blockers.length) return null;
        p = b.problem;
      }
      problem = p;
      r = reportVehicle(p, vehicleBounds(p).x0) as unknown as Report;
    }
    const now = <T extends { before: number | null; after: number | null }>(x: T): T => ({ ...x, before: null });
    return { problem, result: { ...r, goals: r.goals.map(now), ...(r.designGoals ? { designGoals: r.designGoals.map(now) } : {}) } };
  } catch { return null; }
}
/**
 * The goals kept alongside the tests, before and after the loop (it has applied its design). Started by the app once
 * everything is loaded: the loop's store and this one's import each other. Returns how to stop it.
 */
export const watchTestsLoop = (): (() => void) => useLoop.subscribe((s, was) => {
  if (s.running === was.running) return;
  try {
    if (s.running) {
      if (s.mode !== 'rates') watchDrives(s.scope);
      // (Trying separate front and rear designs, after a run: its design and its result stay.)
      if (s.outcome) return;
      stopWay('tests');
      useTestsGoals.setState({ result: null, way: null, earlier: null });
      before = s.mode === 'pass' || s.mode === 'improve' ? useApp.getState() : null;
      return;
    }
    const was0 = before, now = useApp.getState();
    before = null;
    if (!was0) { if (useTestsGoals.getState().result && s.mode !== 'rates') showAllGoals(); return; }
    const tests = testsInScope(s.scope, now.tests.find((t) => t.id === now.activeTestId) ?? now.tests[0] ?? null);
    const of = (x: AppState) => loopProblemOf(x, s.scope, tests);
    const a = of({ ...was0, vehicleOptimizer: { ...was0.vehicleOptimizer, goals: now.vehicleOptimizer.goals } }).problem, { problem: b, blockers } = of(now);
    if (blockers.length || !goalRefs(b).some((r) => !TESTS_OWN.includes(r.kind))) return;
    const r0 = reportVehicle(a, vehicleBounds(a).x0), r1 = reportVehicle(b, vehicleBounds(b).x0);
    const old = new Map(linesOf(r0 as unknown as Report).map((l) => [lineKey(l), l.after]));
    const then = <T extends GoalLine>(l: T): T => ({ ...l, before: old.get(lineKey(l)) ?? l.before });
    const result = { ...(r1 as unknown as Report), goals: r1.goals.map((l) => then(l as GoalLine)), ...(r1.designGoals ? { designGoals: r1.designGoals.map((l) => then(l as GoalLine)) } : {}), status: 'done', iterations: 0, cost0: NaN, cost: NaN } as RunResult<Report>;
    useTestsGoals.setState({ problem: b, result, way: null, earlier: null, from: designOf(now) });
    showAllGoals();
    const past = pastOf('tests');
    if (s.outcome !== 'stopped' && s.outcome !== 'error' && past !== null) lookInTheWay('tests', null, past);
  } catch { /* the car can't be solved: nothing to show */ }
});
