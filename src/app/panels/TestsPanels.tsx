import { ask, askText } from '../ask';
import { USE_CASES, applyUseCase, useCaseSpec, type UseCase } from '../useCases';
import { Topics, type Topic } from './Topics';
import { setTestTopic, useTestTopic, type TestTopic } from '../testTopic';
import { useResultsTopic, type TestResultTopic } from '../resultsTopic';
import { openWindow } from '../windows/windowStore';
import { Hint } from './info';
import { carWidthOf } from '../../core/tests/rideWorld';
import { COURSE_KINDS, COURSE_KIND_IDS, MIN_TRACK_WIDTH, courseSets, type CourseKind } from '../../core/tests/track';
/**
 * Tests workspace (Phase A, quasi-static): build a test from segments (speed change over a distance,
 * straight / left / right turn, grade, bank, bumps), run it on the whole car, and see per segment
 * whether it passes, passes with warnings or fails (pass rules per test, overridable per segment),
 * what limits the car, and the speed that would pass.
 * Shares the one design with the Corner and Vehicle views: the center view shows the car in the
 * selected state, and "Show in Vehicle view" carries that state over.
 */
import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { parseValue, type Quantity } from '../../core/units/units';
import { CORNER_IDS, isFront, type CornerId } from '../../core/vehicle/vehicle';
import { segmentLongG, segmentLatG, segmentDuration, type PathKind } from '../../core/tests/segments';
import { LINE_VARIANTS, LINE_SHARES, type TestRun, type StateResult, type PlaybackFrame, type PlanStart } from '../../core/tests/run';
import { CHECK_IDS, CHECK_META, PROFILES, cloneProfile, effectiveChecks, rulesSummary, slowsFor, type CheckProfile, type CheckId, type Severity, type BuiltinProfile, type Finding } from '../../core/tests/checks';
import { secondOf } from '../second';
import { useApp, BRAKE_MORE_META, mergedCorners, layoutOf, rootOf, type Field, type AppState } from '../store';
import { useShallow } from 'zustand/react/shallow';
import { goalOf, withGoal, newRow, metaOf, isScoped, rowCorners, scopeText, timeWeightOf } from '../goalList';
import { SEGMENT_PRESETS, TEST_PRESETS, newSegment, newTestId, planOption, plannedSpeeds, usesLine, driverSpeedOf, segmentSpec, SLOW_BACK_DEFAULT, SLOW_BACK_MAX, transitionGrades, isOff, OFF, styleOf, styleAsked, courseOf, STYLE_LABEL, ROUNDINGS, ROUNDING_LABEL, DEFAULT_ROUNDING, BROKEN_KINDS, BROKEN_LABEL, type Rounding, type TestDesign, type TestSegment } from '../tests';
import { testsSource } from '../tests';
import { buildVehicleProblem, runTestJob, isCancelled, JobCancelled, freeVehicleRanges, lineSlowText, type LineAsk } from '../optimizer';
import { POOL_SIZE, runLimited } from '../workerPool';
import { recallRun, rememberRun, runKey } from '../runMemo';
import { driveKeys, libraryAdd, libraryHas, libraryRun } from '../designLibrary';
import { useTireChoice, TIRE_CATALOG, rankTires, applyTire, currentTire, type TireAxleChoice } from '../tireChoice';
import { tireOf } from '../tireNodes';
import { useProfiles } from '../settings';
import { switchWorkspace } from '../viewport/SafeHtml';
import { carryPoseOver } from '../workspacePose';
import { ValueInput } from './ValueInput';
import { DEFAULT_STYLE_VALUES, DRIFT_ENTRIES, DRIFT_ENTRY_LABEL, type StyleValues, type BrokenKind, type DriftEntry } from '../../core/tests/segments';
import { RoadEditor } from './RoadEditor';
import { PlaybackBar, SegmentMap, liveFramesFor, endLive, usePlayback, seekToState } from './Playback';
import { ScoreGraph } from './ScoreGraph';
import { StartsBox } from './StartsBox';
import { TryTree } from './TryTree';
import { AllDamperSheets } from './DamperSheet';
import { MoveResponse } from './MoveResponse';
import { DriveUseCharts } from './PowertrainChart';
import { PartMargins } from './PartMargins';
import { driveEnvelope } from '../../core/tests/driveUse';
import { Section, fmt, FieldRows } from './FieldRows';
import { SteerFields } from './SteeringPanel';
import { fromDisplay, localNow, toDisplay, useDisplay } from '../units';
import { openOptimizeSettings, useOptimizeMenu } from '../optimizeMenuStore';
import { RunWith, named } from './RunWith';
import { OutsideUsual, outsideOfCar } from './OutsideUsual';
import { useLoop, estimateText, setGoalRate, setFlatStop, setLearnPool, setScreenFull, setWideFull, setGrowEnds, setStarts, optimizeTests, exploreRanges, acceptExploration, acceptSplit, setMaxWiden, isUnfixable, WIDEN_CHOICES, widenLabel, MIN_STEP_CHOICES, setMinStep, stepLabel, DRIVE_TRIES_CHOICES, setDriveTries, SEARCH_MOVES_CHOICES, setSearchMoves, resetHeldLearning, tuneSpringsDampers, setRateSettings, rateVars, RATE_SPREAD_CHOICES, RATE_BUDGET_CHOICES, rateTuningSummary, setSizeBrakes, sizeBrakesFrom, testsInScope, answerLimitAsk, pickedTests, type Scope } from '../testOptimize';
import type { RoundProgress, LimitAsk } from '../testOptimize';
import { CHECK_MIN } from '../../core/optimize/heldLearning';
import { SensitivityReport } from './SearchTools';
import { EstimatedNote } from './SetupWizard';
import { VEHICLE_GOAL_KINDS, VEHICLE_GOAL_META } from '../../core/optimize/vehicle';
import { Local, Val } from './UnitText';
import { SHAPE_LABEL } from '../../core/tests/plan';
import { setResultsSource } from '../fileActions';
import { saveResult, type SavedResult } from '../savedResults';
import { TireGripLink } from './TireGripPanel';
import { goToFreeValues } from './OptimizePanel';
import { WayInRun, WaySetting } from './WayCheck';
import { AERO_CONDITION_NAMES } from '../../core/vehicle/aeroTable';

const parse = (text: string, q: Quantity, prev: Field): Field => {
  const r = parseValue(text, q);
  return r.ok ? { text, value: r.value } : { ...prev, text, error: r.error };
};
const parseOptional = (text: string, prev: Field): Field => (text.trim() === '' ? OFF : parse(text, 'ratio', prev));

interface RunEntry {
  result: TestRun;
  /** Design the run used (stale if it changed). */
  from: DesignRef;
  /** The test as it was run (its playback frames are reused only for the same test). */
  test?: TestDesign;
  /** When it ran (ISO). */
  ranAt?: string;
}
interface RunStore {
  running: boolean;
  /** Test being run now. */
  testId: string | null;
  /** Last result of each test. */
  results: Record<string, RunEntry>;
  error: string | null;
  cancel: (() => void) | null;
  /** Several tests at once (Run all, the optimize loop): how many are done of how many. */
  batch: { index: number; total: number } | null;
  /** Tests running now (several at once, one per worker). */
  runningIds: string[];
  /** Round 22: what a single run is doing besides driving (O5's second line), for its Running line; null: nothing. */
  stage: string | null;
}
export const useRun = create<RunStore>(() => ({ running: false, testId: null, results: {}, error: null, cancel: null, batch: null, runningIds: [], stage: null }));

/** What a result depends on: when any of these change, the result is stale. */
type DesignRef = { geom: unknown; corners: unknown; settings: unknown; steer: unknown; vehicle: unknown };
const designRef = (s: ReturnType<typeof useApp.getState>): DesignRef => ({ geom: s.geom, corners: s.corners, settings: s.settings, steer: s.steer, vehicle: s.vehicle });
const sameDesign = (a: DesignRef, b: DesignRef) => a.geom === b.geom && a.corners === b.corners && a.settings === b.settings && a.steer === b.steer && a.vehicle === b.vehicle;
/** A test's last result if the design hasn't changed since (null: none, or stale) — for Results. */
export const currentResult = (testId: string): TestRun | null => {
  const e = useRun.getState().results[testId];
  return e && sameDesign(e.from, designRef(useApp.getState())) ? e.result : null;
};
// A model-and-tests file saves the results run on the design and the tests as they are now (scores only).
setResultsSource(() => {
  const s = useApp.getState(), now = designRef(s), results = useRun.getState().results;
  const out: Record<string, SavedResult> = {};
  for (const t of s.tests) {
    const e = results[t.id];
    if (!e || !sameDesign(e.from, now) || (e.test && e.test !== t)) continue;
    out[t.id] = saveResult(t.name, e.result, e.ranAt);
  }
  return out;
});
/** True when the design changed since `from`. */
export function useStale(from: DesignRef | undefined): boolean {
  const geom = useApp((s) => s.geom);
  const corners = useApp((s) => s.corners);
  const settings = useApp((s) => s.settings);
  const steer = useApp((s) => s.steer);
  const vehicle = useApp((s) => s.vehicle);
  return !!from && (from.geom !== geom || from.corners !== corners || from.settings !== settings || from.steer !== steer || from.vehicle !== vehicle);
}

export function useActiveTest(): TestDesign | null {
  const tests = useApp((s) => s.tests);
  const id = useApp((s) => s.activeTestId);
  return tests.find((t) => t.id === id) ?? tests[0] ?? null;
}

export const updateTest = (id: string, fn: (t: TestDesign) => TestDesign) =>
  useApp.getState().updateTests((ts) => ts.map((t) => (t.id === id ? fn(t) : t)));
const updateSegment = (testId: string, segId: string, fn: (s: TestSegment) => TestSegment) =>
  updateTest(testId, (t) => ({ ...t, segments: t.segments.map((s) => (s.id === segId ? fn(s) : s)) }));

/** Show a result state in the 3D view (the Vehicle view's sliders and road). */
export function showState(st: StateResult['state']) {
  const s = useApp.getState();
  s.set('lateralG', Number(st.ay.toFixed(3)));
  s.set('longitudinalG', Number(st.ax.toFixed(3)));
  s.set('roadGrade', Number((Math.tan(st.grade) * 100).toFixed(2)));
  s.set('roadBank', Number(((st.bank * 180) / Math.PI).toFixed(2)));
  s.set('wheelBumps', { FL: 0, FR: 0, RL: 0, RR: 0, ...st.groundOffset });
  s.set('rack', Number((st.rack ?? 0).toFixed(2)));
  s.set('rideView', null);
  s.set('gripView', null);
  s.set('loadView', null);
  s.set('spinView', null);
}

/**
 * Round 13, O2: the car's width (m) as the optimize run going on started (null: none): where a test sets no track width,
 * the Off the line lane is a share of it in the run's drives, so widening the car doesn't widen the track.
 */
let optimizeLaneCar: number | null = null;
/** Start (the starting car's problem) or end (null) an optimize run's frozen lane. */
export function setOptimizeLaneCar(problem: Parameters<typeof carWidthOf>[0] | null) {
  optimizeLaneCar = problem ? carWidthOf(problem) : null;
}
export const optimizeLaneCarWidth = () => optimizeLaneCar;

/** The run options for a test; `frames`: also the playback frames (Run = Play; not for the optimizers). */
/**
 * Round 46: the screening drives — a test's copy driven with one plan, no driver's search (`ladder: false`), the plan
 * given (the round's kept design's, segment by segment). Kept beside the copy, never in it: a test saved can't carry it.
 */
const screenPlans = new WeakMap<TestDesign, (PlanStart | null)[]>();
export function asScreen(test: TestDesign, start: (PlanStart | null)[] | undefined): TestDesign {
  const t = { ...test };
  screenPlans.set(t, start ?? []);
  return t;
}
const planOf = (test: TestDesign) => {
  const sp = screenPlans.get(test);
  if (!sp) return planOption(test);
  const po = planOption(test, false);
  return po.plan ? { plan: { ...po.plan, ...(sp.length ? { start: sp } : {}) } } : {};
};
const runOptionsOf = (test: TestDesign, frames: boolean, optimizing = false) =>
  ({ onFail: test.onFail, speedLimits: true, ride: test.ride !== false, handling: test.ride !== false && test.handling !== false, driverSpeed: driverSpeedOf(test), ...planOf(test), ...(frames ? { frames: true } : {}),
    ...(optimizing && optimizeLaneCar ? { laneCarWidth: optimizeLaneCar } : {}) });

/** Round 44: the library's group (everything but the geometry: the car, the course, the options, the engine) a test's drive of
 * this design falls in, as `runDesigns` drives it. */
export function driveRestOf(state: AppState, test: TestDesign): string {
  const problem = buildVehicleProblem(state).problem;
  return driveKeyOf(state, test, problem).rest;
}
/** Round 44: a test's drive of this design as `runDesigns` drives it: its library keys. */
export function driveKeyOf(state: AppState, test: TestDesign, problem = buildVehicleProblem(state).problem): ReturnType<typeof driveKeys> {
  return driveKeys(problem, test.segments.map((sg) => segmentSpec(sg, test)), runOptionsOf(test, false, true));
}

/**
 * A test run in a worker; with `memo` (the optimize loop's runs, round 14 P2) a run with the same inputs as one done
 * since the loop started is given back at once, without driving it again.
 */
function testJob(problem: Parameters<typeof runTestJob>[0], segments: Parameters<typeof runTestJob>[1], opts: Parameters<typeof runTestJob>[2], onFrames: Parameters<typeof runTestJob>[3], memo: boolean, lines?: LineAsk, name = ''): ReturnType<typeof runTestJob> & { hit?: true } {
  // G10 (round 42): every drive kept in the design library; a drive it has (the same inputs and engine) given back.
  let keys: ReturnType<typeof driveKeys> | null = null;
  try { keys = driveKeys(problem, segments, opts); } catch { /* (not kept) */ }
  const keep = (r: TestRun) => { if (keys && !r.error) libraryAdd(keys, name, r); return r; };
  if (!memo) { const job = runTestJob(problem, segments, opts, onFrames, lines); return { done: job.done.then(keep), cancel: job.cancel }; }
  const key = runKey(problem, segments, opts);
  const hit = recallRun(key);
  if (hit) return { done: Promise.resolve(hit), cancel: () => {}, hit: true };
  if (keys && libraryHas(keys.key)) {
    let job: ReturnType<typeof runTestJob> | null = null, stopped = false;
    const done = libraryRun(keys.key).then((r) => {
      if (r) { rememberRun(key, r); return r; }
      if (stopped) throw new JobCancelled();
      job = runTestJob(problem, segments, opts, onFrames, lines);
      return job.done.then((x) => { rememberRun(key, x); return keep(x); });
    });
    return { done, cancel: () => { stopped = true; (job as ReturnType<typeof runTestJob> | null)?.cancel(); }, hit: true };
  }
  const job = runTestJob(problem, segments, opts, onFrames, lines);
  return { done: job.done.then((r) => { rememberRun(key, r); return keep(r); }), cancel: job.cancel };
}

/**
 * Round 14, P4: each test's compute time when last driven (ms; a reused run doesn't count). Runs over the worker
 * pool start the longest tests first, so a long one doesn't start last and keep the others waiting at the end.
 */
const computeMs = new Map<string, number>();
export const lastComputeMs = (id: string) => computeMs.get(id);
/** The items, the longest tests first (by their last compute time; unknown last, else the order kept). */
export const longestFirst = <T,>(items: T[], id: (x: T) => string, ms: (id: string) => number | undefined = (k) => computeMs.get(k)): T[] =>
  items.map((x, i) => ({ x, i, w: ms(id(x)) ?? -1 })).sort((a, b) => b.w - a.w || a.i - b.i).map((e) => e.x);
/** Time a job (not when reused). */
function timed<R>(id: string, job: { done: Promise<R>; hit?: true }): Promise<R> {
  if (job.hit) return job.done;
  const t0 = performance.now();
  return job.done.then((r) => { if (r) computeMs.set(id, performance.now() - t0); return r; });
}

/** How a run is asked for: see startTestRun. */
export interface RunAsk {
  /** Also the playback frames (round 10, L3: Run = Play): the Run buttons and Play ask for them, the optimizers don't. */
  frames?: boolean;
  /**
   * The design to run (round 10, L4: the optimize loop tries a step without applying it, so the view keeps the best
   * design so far); default the app's. Its results are stored against that design.
   */
  state?: AppState;
  /**
   * How far the run has got, 0–1 (round 10, L4b: the optimize loop's round progress): the newest frame's time ÷ the
   * test's last driven time; with several tests, their mean. Not called when there's nothing to measure by.
   */
  onProgress?: (part: number) => void;
  /**
   * Round 10, L4e: a run of the optimize loop — it streams into the playback when *Live: Optimize* is on (the shown
   * test only; its frames are worked out for that), where Run / Play stream with *Live: Run*.
   */
  optimizing?: boolean;
}

/** Where a run of this test streams its frames into the playback (L4 / L4e), or undefined (not live). */
export function liveFor(test: TestDesign, frames: boolean, optimizing: boolean, state: AppState | undefined) {
  const p = usePlayback.getState();
  if (optimizing ? !p.liveOnOptimize : !frames || !p.liveOnRun || state) return undefined;
  return liveFramesFor(test, state, optimizing && !!state);
}

/** The test's last driven time (s): its lap time, else its last frame's; undefined before it has run. */
function lastDuration(test: TestDesign): number | undefined {
  const r = useRun.getState().results[test.id]?.result;
  const frames = r?.ride?.frames ?? r?.frames;
  const t = r?.time ?? frames?.[frames.length - 1]?.t;
  return t && t > 0 ? t : undefined;
}

/** The run's frame stream (playback and / or progress); undefined when neither wants it (no stream then). */
export function frameStream(live: ((from: number, frames: PlaybackFrame[]) => void) | undefined, test: TestDesign, report?: (part: number) => void) {
  const total = report ? lastDuration(test) : undefined;
  if (!live && !total) return undefined;
  // (A ladder rewind starts a segment again: the bar doesn't go back.)
  let part = 0;
  return (from: number, frames: PlaybackFrame[]) => {
    live?.(from, frames);
    const t = frames[frames.length - 1]?.t;
    if (!total || t === undefined) return;
    const next = Math.min(1, t / total);
    if (next > part) { part = next; report!(part); }
  };
}

/**
 * Run a test in the worker (also used by the optimize loop). With `frames`, the run also works out the playback
 * frames, so Play replays it; over time they stream into the playback as they're worked out (L4).
 */
export function startTestRun(test: TestDesign, { frames = false, state, onProgress, optimizing = false }: RunAsk = {}) {
  const run = useRun.getState();
  run.cancel?.();
  const s = state ?? useApp.getState();
  const { problem } = buildVehicleProblem(s);
  const live = liveFor(test, frames, optimizing, state);
  // Round 22: O5's two lines at once when the Device menu's workers allow (runTestJob), said as it goes.
  const lines: LineAsk = { onStage: (stage) => { if (useRun.getState().testId === test.id) useRun.setState({ stage }); } };
  const job = testJob(problem, test.segments.map((sg) => segmentSpec(sg, test)), runOptionsOf(test, frames || !!live, optimizing), frameStream(live, test, onProgress), optimizing, lines, test.name);
  const from = designRef(s);
  useRun.setState({ running: true, testId: test.id, runningIds: [test.id], error: null, cancel: job.cancel, stage: null });
  return timed(test.id, job)
    .then((result) => {
      useRun.setState((r) => ({ running: false, cancel: null, runningIds: [], stage: null, results: { ...r.results, [test.id]: { result, from, test, ranAt: new Date().toISOString() } } }));
      if (live) endLive(test, result.ride?.frames ?? result.frames);
      useApp.getState().set('testView', null);
      return result;
    })
    .catch((e: unknown) => {
      useRun.setState({ running: false, runningIds: [], stage: null, error: isCancelled(e) ? null : e instanceof Error ? e.message : String(e), cancel: null });
      if (live) endLive(test, null);
      return null;
    });
}

/**
 * Run several tests at once, each in its own worker (up to one per spare core); the results land in the
 * Tests panel as they finish. Answers in the tests' order (null = failed or stopped).
 */
export async function runTestsTogether(tests: TestDesign[], { frames = false, state, onProgress, optimizing = false }: RunAsk = {}): Promise<(TestRun | null)[]> {
  if (tests.length === 1) return [await startTestRun(tests[0]!, { frames, optimizing, ...(state ? { state } : {}), ...(onProgress ? { onProgress } : {}) })];
  const parts = tests.map(() => 0);
  const partOf = (i: number) => onProgress && ((p: number) => { parts[i] = p; onProgress(parts.reduce((a, b) => a + b, 0) / parts.length); });
  useRun.getState().cancel?.();
  const s = state ?? useApp.getState();
  const { problem } = buildVehicleProblem(s);
  const from = designRef(s);
  const stops = new Set<() => void>();
  let stopped = false, done = 0;
  useRun.setState({ running: true, testId: tests[0]?.id ?? null, runningIds: [], error: null, batch: { index: 0, total: tests.length }, cancel: () => { stopped = true; for (const f of [...stops]) f(); } });
  const order = longestFirst(tests, (t) => t.id);
  const ran = await runLimited(order, POOL_SIZE, async (test) => {
    // (Only the test the playback shows streams into it.)
    const live = liveFor(test, frames, optimizing, state);
    // (Round 22: O5's second line alongside when workers are free — fewer tests than workers, or the round's last.)
    const job = testJob(problem, test.segments.map((sg) => segmentSpec(sg, test)), runOptionsOf(test, frames || !!live, optimizing), frameStream(live, test, partOf(tests.indexOf(test))), optimizing, {}, test.name);
    useRun.setState((r) => ({ runningIds: [...r.runningIds, test.id] }));
    // Stopping ends the wait too (a terminated worker never answers).
    let stop = () => {};
    const cancelled = new Promise<null>((res) => { stop = () => { job.cancel(); res(null); }; });
    stops.add(stop);
    try {
      const result = await Promise.race([timed(test.id, job), cancelled]);
      if (result) useRun.setState((r) => ({ results: { ...r.results, [test.id]: { result, from, test, ranAt: new Date().toISOString() } } }));
      if (live) endLive(test, result ? result.ride?.frames ?? result.frames : null);
      if (result) partOf(tests.indexOf(test))?.(1);
      return result;
    } catch (e) {
      if (!isCancelled(e)) useRun.setState({ error: e instanceof Error ? e.message : String(e) });
      if (live) endLive(test, null);
      return null;
    } finally {
      stops.delete(stop);
      done++;
      useRun.setState((r) => ({ runningIds: r.runningIds.filter((id) => id !== test.id), batch: r.batch ? { ...r.batch, index: done } : null }));
    }
  }, () => stopped);
  const out = tests.map((t) => ran[order.indexOf(t)]);
  useRun.setState({ running: false, cancel: null, batch: null, runningIds: [] });
  useApp.getState().set('testView', null);
  return out.map((r) => r ?? null);
}

/**
 * Round 10, L4i: drive several designs on the tests at once (the optimize loop's driving search): each design ×
 * test is a job over the worker pool. Nothing is stored (the results shown stay the kept design's). The first
 * design's run of the shown test streams into the playback when *Live: Optimize* is on. The runs per design, per
 * test (null: failed or stopped); `setCancel` gets the stop.
 */
export async function runDesigns(states: AppState[], tests: TestDesign[], { onProgress, setCancel }: { onProgress?: (part: number) => void; setCancel?: (fn: (() => void) | null) => void } = {}): Promise<(TestRun | null)[][]> {
  const out = states.map(() => tests.map((): TestRun | null => null));
  // (Round 14, P4: the longest tests first, each test's designs together.)
  const jobs = longestFirst(tests, (t) => t.id).flatMap((test) => { const t = tests.indexOf(test); return states.map((state, d) => ({ d, t, test, state })); });
  if (!jobs.length) return out;
  const problems = states.map((s) => buildVehicleProblem(s).problem);
  const stops = new Set<() => void>();
  let stopped = false, done = 0;
  setCancel?.(() => { stopped = true; for (const f of [...stops]) f(); });
  try {
    await runLimited(jobs, POOL_SIZE, async ({ d, t, test, state }) => {
      const live = d === 0 ? liveFor(test, false, true, state) : undefined;
      const job = testJob(problems[d]!, test.segments.map((sg) => segmentSpec(sg, test)), runOptionsOf(test, !!live, true), frameStream(live, test), true, {}, test.name);
      let stop = () => {};
      const cancelled = new Promise<null>((res) => { stop = () => { job.cancel(); res(null); }; });
      stops.add(stop);
      try {
        const result = await Promise.race([timed(test.id, job), cancelled]);
        out[d]![t] = result;
        if (live) endLive(test, result ? result.ride?.frames ?? result.frames : null);
      } catch (e) {
        if (live) endLive(test, null);
        if (!isCancelled(e)) out[d]![t] = null;
      } finally {
        stops.delete(stop);
        done++;
        onProgress?.(done / jobs.length);
      }
    }, () => stopped);
  } finally {
    setCancel?.(null);
  }
  return out;
}

/** The latest results of these tests, as stored (to put back later with `restoreResults`). */
export const resultsOf = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, useRun.getState().results[id]]).filter(([, e]) => e)) as Record<string, NonNullable<ReturnType<typeof useRun.getState>['results'][string]>>;
/**
 * Put back results run earlier on the design as it is again now (the optimizer's step trials, round 4 F24: the
 * step kept was driven already, so it isn't driven again; runs are deterministic for a design).
 */
export function restoreResults(saved: ReturnType<typeof resultsOf>) {
  const from = designRef(useApp.getState());
  useRun.setState((r) => ({ results: { ...r.results, ...Object.fromEntries(Object.entries(saved).map(([id, e]) => [id, { ...e, from }])) } }));
}

/** Round 10, L4i: store runs as the tests' results on the design as it is now (a driving-search try, once applied). */
export function storeRuns(tests: TestDesign[], runs: TestRun[]) {
  const from = designRef(useApp.getState()), ranAt = new Date().toISOString();
  useRun.setState((r) => ({ results: { ...r.results, ...Object.fromEntries(tests.map((test, i) => [test.id, { result: runs[i]!, from, test, ranAt }])) } }));
}

/**
 * Tests run by the user (not the optimizer). Round 39 (the user: "after running a test the optimize page is defaulted to
 * fixed cases instead of the tests run"): the Optimize tab then opens on them. Tests run one by one add up, as long as
 * the design hasn't changed since.
 */
export function runForUser(tests: TestDesign[]) {
  const ids = tests.map((t) => t.id);
  const picked = tests.length === 1 ? useApp.getState().tests.map((t) => t.id).filter((id) => ids.includes(id) || currentResult(id)) : ids;
  if (!useLoop.getState().running && ids.length) {
    useLoop.setState({ picked });
    // (Round 40: at its goals.)
    useOptimizeMenu.setState((s) => ({ tab: 'tests', topic: { ...s.topic, tests: 'goals' } }));
  }
  return runTestsTogether(tests, { frames: true });
}
/** Run every enabled test (several at once). */
export async function runAllTests() {
  await runForUser(useApp.getState().tests.filter((t) => t.enabled !== false));
}
/** Stop the running test (and Run all). */
export function stopRuns() {
  useRun.getState().cancel?.();
  useRun.setState({ running: false, cancel: null, batch: null, error: null, runningIds: [] });
}

const SEV_LABEL: Record<Severity, string> = { pass: 'Pass', warn: 'Warning', fail: 'Fail' };
const SEV_ICON: Record<Severity, string> = { pass: '✓', warn: '⚠', fail: '✗' };

// ---------------------------------------------------------------- pass rules editor

function ProfilePicker({ value, onPick, allowInherit }: { value: string | null; onPick: (name: string | null, checks: CheckProfile | null) => void; allowInherit?: boolean }) {
  const custom = useProfiles((s) => s.profiles);
  return (
    <select value={value ?? ''} onChange={(e) => {
      const v = e.target.value;
      if (v === '') { onPick(null, null); return; }
      if (v in PROFILES) { onPick(v, cloneProfile(PROFILES[v as BuiltinProfile].checks)); return; }
      const c = custom.find((p) => `user:${p.name}` === v);
      if (c) onPick(v, cloneProfile(c.checks));
    }}>
      {allowInherit && <option value="">Same as the test</option>}
      {(Object.keys(PROFILES) as BuiltinProfile[]).map((k) => <option key={k} value={k}>{PROFILES[k].label}</option>)}
      {custom.map((p) => <option key={p.name} value={`user:${p.name}`}>{p.name} (yours)</option>)}
      {value === 'custom' && <option value="custom">Custom (edited)</option>}
    </select>
  );
}

/** A pass-rule threshold typed and shown in the display units (stored in base units: m, N·m; %, ° as they are). */
function ThresholdInput({ value, unit, onChange }: { value: number | undefined; unit: string; onChange: (v: number | undefined) => void }) {
  const conv = useDisplay().conv(unit);
  const shown = (v: number | undefined) => { const d = toDisplay(v ?? 0, conv); return String(Number(d.toFixed(conv.identity ? 3 : 2))); };
  const [text, setText] = useState<string | null>(null); // while typing
  return (
    <>
      <input className="value-input small" value={text ?? shown(value)}
        onChange={(e) => { setText(e.target.value); const n = Number(e.target.value); if (e.target.value.trim() !== '' && Number.isFinite(n)) onChange(fromDisplay(n, conv)); }}
        onBlur={() => setText(null)} /> {conv.unit}
    </>
  );
}

/** Round 11 (the user, 2026-12-13): the *Slows* column. */
const SLOWS_HINT = 'Driver slows: with speeds as maximums, the driver may slow down (or take the segment another way) to cure this rule\'s Fail. Unticked, the driver drives on at the speed and the Fail is reported. A break (Part overloaded) or the driver hurt (Driver injury) keeps the speed even when the segment fails something the driver slows for, unless that rule is ticked here; a run that ends (off course, spun, rolled over) still slows down.';

export function ChecksTable({ checks, onChange }: { checks: CheckProfile; onChange: (c: CheckProfile) => void }) {
  const set = (id: keyof CheckProfile, patch: Partial<CheckProfile[keyof CheckProfile]>) => onChange({ ...checks, [id]: { ...checks[id], ...patch } });
  const nIgnored = CHECK_IDS.filter((id) => checks[id]?.ignore).length;
  return (
    <>
    {nIgnored > 0 && (
      <div className="jm-row">
        <span className="muted small-text">{nIgnored} ignored</span>
        <button className="chip" onClick={() => onChange(withoutIgnore(checks))}>Ignore none</button>
      </div>
    )}
    <table className="opt-table checks-table">
      <thead>
        <tr><th title="Ignore for now: counts as Pass; the severity is kept for when it's ticked back on">Ignore</th><th>Rule</th><th title={SLOWS_HINT}>Slows</th><th>Severity</th><th>Limit</th></tr>
      </thead>
      <tbody>
        {CHECK_IDS.map((id) => {
          const m = CHECK_META[id];
          const c = checks[id];
          return (
            <tr key={id} title={localNow(m.hint)} className={`sev-${c.severity}${c.ignore ? ' ignored' : ''}`}>
              <td className="ignore-cell">
                <input type="checkbox" aria-label={`Ignore ${m.label}`} checked={!!c.ignore} disabled={m.fixed}
                  title={m.fixed ? 'Always checked' : 'Ignore for now (counts as Pass; the severity is kept)'}
                  onChange={(e) => set(id, { ignore: e.target.checked ? true : undefined })} />
              </td>
              <td>
                {m.label}
                {m.breaks && (
                  <label className="small-text nowrap" style={{ display: 'block' }} title="Ticked: a part past its own rating breaks (a Fail); it's mended and the run goes on, so one run finds every break. Unticked: it's noted as overloaded with this rule's severity.">
                    <input type="checkbox" checked={!c.noBreak} onChange={(e) => set(id, { noBreak: e.target.checked ? undefined : true })} /> breaks
                  </label>
                )}
              </td>
              <td className="ignore-cell">
                {!m.noSlow && (
                  <input type="checkbox" aria-label={`The driver slows down for ${m.label}`} checked={slowsFor(checks, id)}
                    title={m.holds ? `${SLOWS_HINT} Unticked (the default here), its Fail keeps the driver's speed in that segment: it's found, not avoided.` : SLOWS_HINT}
                    onChange={(e) => set(id, { slows: e.target.checked === !!m.slows ? undefined : e.target.checked })} />
                )}
              </td>
              <td>
                <select value={c.severity} disabled={m.fixed} onChange={(e) => set(id, { severity: e.target.value as Severity })}>
                  {(['pass', 'warn', 'fail'] as Severity[]).map((s) => <option key={s} value={s}>{SEV_LABEL[s]}</option>)}
                </select>
              </td>
              <td className="nowrap">
                {m.threshold && (
                  <label title={m.threshold.label}>
                    <ThresholdInput value={c.threshold} unit={m.threshold.unit} onChange={(v) => set(id, { threshold: v })} />
                  </label>
                )}
                {m.threshold2 && (
                  <label title={m.threshold2.label}>
                    {' '}<ThresholdInput value={c.threshold2} unit={m.threshold2.unit} onChange={(v) => set(id, { threshold2: v })} />
                  </label>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
    </>
  );
}

/** The rules without the Ignore ticks (a saved profile is the rules; the ticks are the test's view for now). */
export const withoutIgnore = (c: CheckProfile): CheckProfile =>
  Object.fromEntries(CHECK_IDS.map((id) => { const { ignore: _i, ...rest } = c[id]; void _i; return [id, rest]; })) as CheckProfile;
/** Only Ignore ticks changed: the profile keeps its name. */
export const onlyIgnoreChanged = (a: CheckProfile, b: CheckProfile) => JSON.stringify(withoutIgnore(a)) === JSON.stringify(withoutIgnore(b));
/** Another profile picked: the ticks carry over. */
export const keepIgnored = (from: CheckProfile, to: CheckProfile): CheckProfile =>
  Object.fromEntries(CHECK_IDS.map((id) => [id, from[id]?.ignore && !CHECK_META[id].fixed ? { ...to[id], ignore: true } : to[id]])) as CheckProfile;

/** Show the pass rules. */
export function goToPassRules() {
  switchWorkspace('tests');
  openWindow('inputs');
  setTestTopic('rules');
}

/** What the rules compare on: the rules as a run uses them (the test's and each segment's own). */
export const rulesKey = (t: TestDesign) => JSON.stringify([effectiveChecks(t.checks), t.segments.map((s) => (s.checks ? effectiveChecks(s.checks) : null))]);

/** The checks a segment's rules ignore now (its own rules, else the test's). */
export const ignoredChecks = (test: TestDesign, segment: number) => {
  const c = test.segments[segment]?.checks ?? test.checks;
  return new Set(CHECK_IDS.filter((id) => c[id]?.ignore));
};

const profileName = (test: TestDesign) => (test.profile === 'custom' ? 'custom' : PROFILES[test.profile as BuiltinProfile]?.label ?? test.profile.replace('user:', ''));

// Round 8, J5: at the top of the test editor, its summary always in view, each rule with an Ignore tick.
export function PassRules({ test }: { test: TestDesign }) {
  const saveProfile = useProfiles((s) => s.saveProfile);
  return (
    <>
      <div className="jm-row">
        <span className="muted">Profile</span>
        <ProfilePicker value={test.profile} onPick={(name, checks) => { if (name && checks) updateTest(test.id, (t) => ({ ...t, profile: name, checks: keepIgnored(t.checks, checks) })); }} />
        <button className="chip" onClick={() => {
          void askText('Save these pass rules as', '', { text: 'A profile of this name, for any test.', yes: 'Save' }).then((name) => {
            if (name) { saveProfile({ name, checks: withoutIgnore(test.checks) }); updateTest(test.id, (t) => ({ ...t, profile: `user:${name}` })); }
          });
        }} title="Keep these rules for other tests (saved on this computer; Settings export includes them)">Save as profile…</button>
      </div>
      <ChecksTable checks={test.checks} onChange={(checks) => updateTest(test.id, (t) => ({ ...t, checks, profile: onlyIgnoreChanged(t.checks, checks) ? t.profile : 'custom' }))} />
      <Hint>Pass = never checked · Warning = reported, the test still passes · Fail. The optimizer must meet Fail rules and tries to reduce Warnings. <b>Ignore</b> turns a rule off for now (it counts as Pass) and keeps its severity for when you tick it back on — to see what you're looking for. A segment with its own rules has its own ticks.</Hint>
    </>
  );
}

// ---------------------------------------------------------------- left: builder

function segmentSummary(seg: TestSegment, disp: ReturnType<typeof useDisplay>) {
  const sp = `${disp.format(seg.speedStart.value, 'm/s', 0)} → ${disp.format(seg.speedEnd.value, 'm/s', 0)}`;
  const path = seg.path === 'straight' ? 'straight' : `${seg.path === 'left' ? '↰' : '↱'} R ${disp.format(seg.radius.value, 'm', 0)}`;
  const road = [
    seg.transition ? 'transition (grade rounds)' : seg.grade.value ? `${seg.grade.value > 0 ? '+' : ''}${seg.grade.value}%` : '',
    seg.bank.value ? `bank ${seg.bank.value}°` : '',
    CORNER_IDS.some((id) => seg.bumps[id].value) ? 'held bumps' : '',
    seg.features.length ? `${seg.features.length} bump/pothole` : '',
    seg.rough.on ? 'rough' : '',
  ].filter(Boolean).join(' · ');
  return `${sp} · ${path}${road ? ` · ${road}` : ''}`;
}

/** The segments as a plain ordered list: select, drag or ↑/↓ to reorder, duplicate, remove. */
function SegmentList({ test, selected, onSelect }: { test: TestDesign; selected: string | null; onSelect: (id: string) => void }) {
  const disp = useDisplay();
  const [drag, setDrag] = useState<number | null>(null);
  const move = (from: number, to: number) => updateTest(test.id, (t) => {
    if (to < 0 || to >= t.segments.length || from === to) return t;
    const a = [...t.segments];
    const [x] = a.splice(from, 1);
    a.splice(to, 0, x!);
    return { ...t, segments: a };
  });
  return (
    <ol className="seg-list">
      {test.segments.map((seg, i) => (
        <li
          key={seg.id}
          className={`${seg.id === selected ? 'sel' : ''}${drag === i ? ' dragging' : ''}`}
          draggable
          onDragStart={() => setDrag(i)}
          onDragOver={(e) => { e.preventDefault(); }}
          onDrop={() => { if (drag !== null) move(drag, i); setDrag(null); }}
          onDragEnd={() => setDrag(null)}
          onClick={() => onSelect(seg.id)}
        >
          <span className="drag-handle" title="Drag to reorder">⋮⋮</span>
          <span className="seg-num">{i + 1}</span>
          <span className="seg-text">
            <b>{seg.name}</b>
            <span className="muted small-text">{segmentSummary(seg, disp)}{seg.checks ? ' · own rules' : ''}</span>
          </span>
          <span className="seg-tools" onClick={(e) => e.stopPropagation()}>
            <RankSelect rank={seg.rank} n={test.segments.length} onChange={(r) => updateSegment(test.id, seg.id, (x) => ({ ...x, rank: r }))} />
            <button className="icon-btn" disabled={i === 0} onClick={() => move(i, i - 1)} title="Move up">↑</button>
            <button className="icon-btn" disabled={i === test.segments.length - 1} onClick={() => move(i, i + 1)} title="Move down">↓</button>
            <button className="icon-btn" title="Duplicate" onClick={() => updateTest(test.id, (t) => ({ ...t, segments: [...t.segments.slice(0, i + 1), { ...structuredClone(seg), id: newTestId('seg'), name: `${seg.name} (copy)` }, ...t.segments.slice(i + 1)] }))}>⧉</button>
            <button className="icon-btn" title="Remove" disabled={test.segments.length <= 1} onClick={() => updateTest(test.id, (t) => ({ ...t, segments: t.segments.filter((x) => x.id !== seg.id) }))}>✕</button>
          </span>
        </li>
      ))}
    </ol>
  );
}

function SegmentEditor({ test, seg, index, wheelbase }: { test: TestDesign; seg: TestSegment; index: number; wheelbase: number }) {
  const disp = useDisplay();
  const spec = segmentSpec(seg, test);
  const ax = segmentLongG(spec);
  const ay0 = segmentLatG(spec, spec.v0), ay1 = segmentLatG(spec, spec.v1);
  const dur = segmentDuration(spec);
  const upd = (fn: (s: TestSegment) => TestSegment) => updateSegment(test.id, seg.id, fn);
  return (
    <div className="seg-editor">
      <div className="locks-head">Segment {index + 1}</div>
      <table className="opt-table seg-table">
        <tbody>
          <tr><td>Name</td><td colSpan={3}><input className="value-input wide-text" value={seg.name} onChange={(e) => upd((s) => ({ ...s, name: e.target.value }))} /></td></tr>
          <tr className="seg-layer"><td colSpan={4}>Speed</td></tr>
          <tr>
            <td>Start → end</td>
            <td><ValueInput field={seg.speedStart} unit="m/s" width={56} onCommit={(t) => upd((s) => ({ ...s, speedStart: parse(t, 'speed', s.speedStart) }))} /></td>
            <td><ValueInput field={seg.speedEnd} unit="m/s" width={56} onCommit={(t) => upd((s) => ({ ...s, speedEnd: parse(t, 'speed', s.speedEnd) }))} /></td>
            <td className="unit">{disp.conv('m/s').unit}</td>
          </tr>
          <tr title="No throttle, no brakes: with the test's driver working the pedals (Handling options), the car's speed follows the forces only: drag, grade, rolling resistance and the bumps' push. The end speed is then only shown, not aimed for.">
            <td>Coast</td>
            <td colSpan={3}><label className="check-label"><input type="checkbox" checked={!!seg.coast} onChange={(e) => upd((s) => ({ ...s, coast: e.target.checked || undefined }))} /> no throttle or brakes (with the driver working the pedals)</label></td>
          </tr>
          <tr title={styleAsked(test, seg) === 'drift' ? 'No drift here: this segment is driven by grip, one pedal at a time, though the test drifts (a fast sweeper, a hairpin the car shouldn’t slide through, a straight before a drift turn).' : 'Only with the Drift driving style (Driving style, or Auto with the Drift pass rules): this segment isn’t drifted.'}>
            <td>Drift</td>
            <td colSpan={3}><label className="check-label"><input type="checkbox" disabled={styleAsked(test, seg) !== 'drift'} checked={!!seg.noDrift} onChange={(e) => upd((s) => ({ ...s, noDrift: e.target.checked || undefined }))} /> no drift in this segment (driven by grip){styleAsked(test, seg) === 'drift' && test.noDrifts ? ' — the test allows none' : ''}</label></td>
          </tr>
          <tr>
            <td>Distance</td>
            <td><ValueInput field={seg.distance} unit="m" width={56} onCommit={(t) => upd((s) => ({ ...s, distance: parse(t, 'distance', s.distance) }))} /></td>
            <td className="unit">{disp.conv('m').unit}</td><td />
          </tr>
          <tr title="Blank = from the speed change over the distance">
            <td>Accel g override</td>
            <td><ValueInput field={seg.longG} unit="g" width={56} onCommit={(t) => upd((s) => ({ ...s, longG: parseOptional(t, s.longG) }))} /></td>
            <td className="unit">g</td><td className="muted small-text">{isOff(seg.longG) ? 'auto' : 'override'}</td>
          </tr>
          <tr className="seg-layer"><td colSpan={4}>Path</td></tr>
          <tr>
            <td colSpan={4}>
              {(['straight', 'left', 'right'] as PathKind[]).map((p) => (
                <button key={p} className={`chip${seg.path === p ? ' on' : ''}`} onClick={() => upd((s) => ({ ...s, path: p }))}>
                  {p === 'straight' ? 'Straight' : p === 'left' ? '↰ Left turn' : '↱ Right turn'}
                </button>
              ))}
            </td>
          </tr>
          {seg.path !== 'straight' && (
            <>
              <tr>
                <td>Radius</td>
                <td><ValueInput field={seg.radius} unit="m" width={56} onCommit={(t) => upd((s) => ({ ...s, radius: parse(t, 'distance', s.radius) }))} /></td>
                <td className="unit">{disp.conv('m').unit}</td><td />
              </tr>
              <tr title="Blank = speed² ÷ radius">
                <td>Lateral g override</td>
                <td><ValueInput field={seg.latG} unit="g" width={56} onCommit={(t) => upd((s) => ({ ...s, latG: parseOptional(t, s.latG) }))} /></td>
                <td className="unit">g</td><td className="muted small-text">{isOff(seg.latG) ? 'auto' : 'override'}</td>
              </tr>
            </>
          )}
          <tr title="The track's width here, edge to edge: the car's edges are to stay inside it (the Off the line pass rule; the run ends Off course once the whole car is past its edge). Blank = not set: the test's Off the line lane (a share of the car's width) is the track. The test's course type, when on, sets it instead. The planned line keeps within it, less the car's width.">
            <td>Track width</td>
            <td><ValueInput field={seg.width ?? { text: '', value: 0 }} unit="m" width={56} onCommit={(t) => upd((s) => ({ ...s, width: t.trim() === '' ? undefined : parse(t, 'distance', s.width ?? { text: '', value: 0 }) }))} /></td>
            <td className="unit">{disp.conv('m').unit}</td>
            <td className="muted small-text">{courseSets(courseOf(test))
              ? `course type: ${disp.format(spec.trackWidth ?? NaN, 'm', 1)}`
              : spec.trackWidth === undefined ? 'Off the line lane' : ''}</td>
          </tr>
          <tr className="seg-layer"><td colSpan={4}>Road</td></tr>
          <RoadEditor seg={seg} upd={upd} testRounding={test.rounding} {...(seg.transition ? { grades: transitionGrades(test, seg) } : {})} />
          <tr className="seg-layer"><td colSpan={4}>Importance</td></tr>
          <tr title="Priority within the test when optimizing (P1 = most important; equal = same priority). Separate from the run order.">
            <td>Priority</td>
            <td colSpan={3}><RankSelect rank={seg.rank} n={test.segments.length} onChange={(r) => upd((s) => ({ ...s, rank: r }))} /></td>
          </tr>
          <tr>
            <td>Pass rules</td>
            <td colSpan={3}>
              <ProfilePicker value={seg.profile} allowInherit onPick={(name, checks) => upd((s) => ({ ...s, profile: name, checks: checks && s.checks ? keepIgnored(s.checks, checks) : checks }))} />
            </td>
          </tr>
        </tbody>
      </table>
      {seg.checks && <ChecksTable checks={seg.checks} onChange={(checks) => upd((s) => ({ ...s, checks, profile: s.checks && onlyIgnoreChanged(s.checks, checks) ? s.profile : 'custom' }))} />}
      <p className="small-text seg-info">
        Accel {fmt(ax, 2)} g{ax < -0.01 ? ' (braking)' : ''} · lateral {fmt(Math.abs(ay0), 2)}{Math.abs(ay1 - ay0) > 0.005 ? `–${fmt(Math.abs(ay1), 2)}` : ''} g
        {Number.isFinite(dur) ? ` · ${fmt(dur, 1)} s` : ''}
        {!isOff(seg.latG) && seg.path !== 'straight' && spec.v0 > 0 && ` · implied radius ${disp.format((spec.v0 * spec.v0) / (9.80665 * Math.abs(seg.latG.value)), 'm', 0)}`}
        {seg.path !== 'straight' && ` · road wheels ≈ ${fmt((Math.atan(wheelbase / 1000 / spec.radius) * 180) / Math.PI, 1)}°`}
      </p>
    </div>
  );
}

/** Round 13, O1: the test's course type (when on, it sets the track's width for every segment). */
function CourseTypeRow({ test }: { test: TestDesign }) {
  const disp = useDisplay();
  const c = test.course ?? { on: false, kind: 'custom' as CourseKind, width: OFF };
  const set = (patch: Partial<NonNullable<TestDesign['course']>>) => updateTest(test.id, (t) => ({ ...t, course: { ...(t.course ?? c), ...patch } }));
  const info = c.kind === 'custom' ? null : COURSE_KINDS[c.kind];
  const m = (x: number) => disp.format(x, 'm', 1);
  return (
    <tr title="The kind of course the test is driven on. When ticked it sets the track's width for every segment (over each segment's own width): Custom = one width for the whole course; a kind of course = its real-world width (and its wider start or corners where its rules say so). Not ticked: each segment's own width, else the Off the line lane (a share of the car's width).">
      <td>Course type</td>
      <td>
        <label className="check-label"><input type="checkbox" checked={c.on} onChange={(e) => set({ on: e.target.checked })} /> sets the track's width</label>
        <select value={c.kind} onChange={(e) => set({ kind: e.target.value as CourseKind })}>
          <option value="custom">Custom width</option>
          {COURSE_KIND_IDS.map((k) => <option key={k} value={k}>{COURSE_KINDS[k].label} · {m(COURSE_KINDS[k].width)}</option>)}
        </select>
        {c.kind === 'custom' && <> <ValueInput field={c.width} unit="m" width={56} onCommit={(t) => set({ width: t.trim() === '' ? OFF : parse(t, 'distance', c.width) })} /> {disp.conv('m').unit}</>}
        {info && <p className="muted small-text" title={info.source}>
          {m(info.width)} wide{info.start !== undefined ? `, the start ${m(info.start)}` : ''}{info.turns !== undefined ? `, the corners ${m(info.turns)}` : ''}. {info.source}
        </p>}
        {c.on && !courseSets(courseOf(test)) && <p className="small-text warn-text">Enter a width (at least {m(MIN_TRACK_WIDTH)}): until then each segment's own width counts.</p>}
      </td>
    </tr>
  );
}

/** Test priorities are letters (A = most important), segment priorities P1, P2… so the two don't mix up. */
const rankLabel = (rank: number, kind: 'test' | 'segment') =>
  (kind === 'segment' ? `P${rank}` : rank <= 26 ? String.fromCharCode(64 + rank) : `Z${rank - 25}`);

/** Priority rank picker (shared ranks = equal priority). */
function RankSelect({ rank, n, onChange, kind = 'segment' }: { rank: number; n: number; onChange: (r: number) => void; kind?: 'test' | 'segment' }) {
  const max = Math.max(n, rank);
  return (
    <select className={`rank-select ${kind}-rank`} value={rank} onChange={(e) => onChange(Number(e.target.value))} onClick={(e) => e.stopPropagation()}
      title={kind === 'test'
        ? 'Test priority when optimizing several tests: A = most important; equal letters = equal priority. Not the list order.'
        : 'Segment priority within its test: P1 = most important; equal = equal priority. Not the run order.'}>
      {Array.from({ length: max }, (_, i) => <option key={i + 1} value={i + 1}>{rankLabel(i + 1, kind)}</option>)}
    </select>
  );
}

/** Pass / warning / fail icon of a test's last run (faded when the design changed since). */
function TestStatus({ test }: { test: TestDesign }) {
  const entry = useRun((s) => s.results[test.id]);
  const running = useRun((s) => s.running && (s.runningIds.includes(test.id) || (!s.batch && s.testId === test.id)));
  const stale = useStale(entry?.from);
  if (running) return <span className="spinner" title="Running…" />;
  if (!entry) return <span className="test-status muted" title="Not run yet">·</span>;
  const sev = entry.result.error ? 'fail' : entry.result.severity;
  return (
    <span className={`test-status sev-text-${sev}${stale ? ' stale' : ''}`} title={`${SEV_LABEL[sev]}${stale ? ' (the design changed since: run again)' : ''}`}>
      {SEV_ICON[sev]}
    </span>
  );
}

/** The tests as a plain list (like the segments): select, drag or up/down to reorder, priority, duplicate, delete. */
function TestList({ tests, activeId }: { tests: TestDesign[]; activeId: string | null }) {
  const set = useApp((s) => s.set);
  const runRunning = useRun((s) => s.running);
  const loopRunning = useLoop((s) => s.running);
  const running = runRunning || loopRunning;
  const [drag, setDrag] = useState<number | null>(null);
  const move = (from: number, to: number) => useApp.getState().updateTests((ts) => {
    if (to < 0 || to >= ts.length || from === to) return ts;
    const a = [...ts];
    const [x] = a.splice(from, 1);
    a.splice(to, 0, x!);
    return a;
  });
  if (!tests.length) return <p className="muted small-text">No tests yet.</p>;
  return (
    <ol className="seg-list test-list">
      {tests.map((t, i) => (
        <li
          key={t.id}
          className={`${t.id === activeId ? 'sel' : ''}${drag === i ? ' dragging' : ''}`}
          draggable
          onDragStart={() => setDrag(i)}
          onDragOver={(e) => { e.preventDefault(); }}
          onDrop={() => { if (drag !== null) move(drag, i); setDrag(null); }}
          onDragEnd={() => setDrag(null)}
          onClick={() => set('activeTestId', t.id)}
        >
          <span className="drag-handle" title="Drag to reorder">⋮⋮</span>
          <input
            type="checkbox" className="test-enable" checked={t.enabled !== false} onClick={(e) => e.stopPropagation()}
            onChange={(e) => updateTest(t.id, (x) => ({ ...x, enabled: e.target.checked }))}
            title="Include in Run all and Optimize all (untick to skip this test)"
          />
          <span className="seg-num">{i + 1}</span>
          <span className={`seg-text${t.enabled === false ? ' disabled-text' : ''}`}>
            <b>{t.name} <TestStatus test={t} /></b>
            <span className="muted small-text">{t.segments.length} segment{t.segments.length === 1 ? '' : 's'} · {t.profile === 'custom' ? 'custom rules' : PROFILES[t.profile as BuiltinProfile]?.label ?? t.profile.replace('user:', '')}{t.enabled === false ? ' · skipped' : ''}</span>
          </span>
          <span className="seg-tools" onClick={(e) => e.stopPropagation()}>
            <button className="icon-btn" title="Run this test" disabled={running} onClick={() => { set('activeTestId', t.id); void runForUser([t]); }}>▶</button>
            <RankSelect kind="test" rank={t.rank} n={tests.length} onChange={(r) => updateTest(t.id, (x) => ({ ...x, rank: r }))} />
            <button className="icon-btn" disabled={i === 0} onClick={() => move(i, i - 1)} title="Move up">↑</button>
            <button className="icon-btn" disabled={i === tests.length - 1} onClick={() => move(i, i + 1)} title="Move down">↓</button>
            <button className="icon-btn" title="Duplicate" onClick={() => {
              const copy = { ...structuredClone(t), id: newTestId('test'), name: `${t.name} (copy)` };
              useApp.getState().updateTests((ts) => [...ts.slice(0, i + 1), copy, ...ts.slice(i + 1)]);
              set('activeTestId', copy.id);
            }}>⧉</button>
            <button className="icon-btn" title="Delete this test" onClick={() => { void ask(`Delete the test “${t.name}”?`, { yes: 'Delete', danger: true }).then((yes) => { if (yes) useApp.getState().updateTests((ts) => ts.filter((x) => x.id !== t.id)); }); }}>✕</button>
          </span>
        </li>
      ))}
    </ol>
  );
}

export function TestsSidebar() {
  const tests = useApp((s) => s.tests);
  const disp = useDisplay();
  const ptKind = useApp((s) => s.powertrain.kind);
  const test = useActiveTest();
  const set = useApp((s) => s.set);
  const run = useRun();
  const loopRunning = useLoop((s) => s.running);
  const entry = useRun((s) => (test ? s.results[test.id] : undefined));
  const stale = useStale(entry?.from);
  const wheelbase = useApp((s) => s.vehicle.wheelbase.value);
  const [segPreset, setSegPreset] = useState(0);
  const [selSeg, setSelSeg] = useState<string | null>(null);

  const addTest = (make: () => Omit<TestDesign, 'id'>) => {
    const t = { ...make(), id: newTestId('test') };
    useApp.getState().updateTests((ts) => [...ts, t]);
    set('activeTestId', t.id);
  };
  const empty = TEST_PRESETS.find((p) => p.label === 'Empty test')!;
  const enabledCount = tests.filter((t) => t.enabled !== false).length;
  const severities = entry && !stale ? entry.result.segments.map((x) => x.severity) : undefined;
  const presets = TEST_PRESETS.filter((p) => p !== empty);
  const selIndex = test ? test.segments.findIndex((s) => s.id === selSeg) : -1;
  const sel = test ? (selIndex >= 0 ? test.segments[selIndex] : test.segments[0]) : undefined;

  const topic = useTestTopic((s) => s.topic);
  const topics: Topic<TestTopic>[] = [
    { id: 'list', short: 'Tests', title: 'Tests (in order)', icon: 'tests', note: `${enabledCount} of ${tests.length} on`, body: () => (
      <>
        <TestList tests={tests} activeId={test?.id ?? null} />
      <div className="jm-row">
        <button className="chip on" onClick={() => addTest(empty.make)}>+ New test</button>
        {!run.running && !run.batch
          ? <button className="chip" disabled={!enabledCount || loopRunning} onClick={() => void runAllTests()} title="Run every ticked test, in list order">▶▶ Run all ({enabledCount})</button>
          : <button className="chip" onClick={stopRuns}>■ Stop</button>}
      </div>
      <details className="presets" open={!tests.length}>
        <summary>Presets</summary>
        {presets.map((p) => <button key={p.label} className="wide-btn" onClick={() => addTest(p.make)}>{p.label}</button>)}
      </details>
        {!test && (
        <p className="hint">
          A test is a chain of segments. Each segment combines a <b>speed</b> change over a distance, a <b>path</b> (straight or a
          left / right turn) and the <b>road</b> (grade, bank, rough surface, bumps, potholes).
        </p>
        )}
      </>
    ) },
    ...(!test ? [] : [
      { id: 'setup', short: 'Setup', title: 'Test setup', icon: 'inspector', apart: true, note: test.name, body: () => <table className="opt-table"><tbody>
              <tr><td>Name</td><td><input className="value-input wide-text" value={test.name} onChange={(e) => updateTest(test.id, (t) => ({ ...t, name: e.target.value }))} /></td></tr>
              <tr title="Priority among the tests when optimizing them together (A = most important). Not the list order.">
                <td>Test priority</td>
                <td><RankSelect kind="test" rank={test.rank} n={tests.length} onChange={(r) => updateTest(test.id, (t) => ({ ...t, rank: r }))} /></td>
              </tr>
              <CourseTypeRow test={test} />
              <BrokenPartRow test={test} />
        </tbody></table> },
      { id: 'segments', short: 'Course', title: 'Segments (in order)', icon: 'segments', note: `${test.segments.length}`, body: () => (
        <>
          <SegmentMap test={test} selected={sel?.id ?? null} onSelect={setSelSeg} severities={severities} />
          <SegmentList test={test} selected={sel?.id ?? null} onSelect={setSelSeg} />
          <div className="jm-row add-seg-row">
            <label className="muted" htmlFor="seg-preset">Preset:</label>
            <select id="seg-preset" value={segPreset} onChange={(e) => setSegPreset(Number(e.target.value))} title="The kind of segment + Add segment adds">
              {SEGMENT_PRESETS.map((p, i) => <option key={p.label} value={i}>{p.label}</option>)}
            </select>
            <button className="chip on" onClick={() => {
              const seg = newSegment(SEGMENT_PRESETS[segPreset]!.make());
              updateTest(test.id, (t) => ({ ...t, segments: [...t.segments, seg] }));
              setSelSeg(seg.id);
            }}>+ Add segment</button>
          </div>
          {sel && <SegmentEditor test={test} seg={sel} index={Math.max(0, selIndex)} wheelbase={wheelbase} />}
          <Hint>
            Order = the sequence the car drives; priority (tests A, B…; segments P1, P2…) = how much it counts when optimizing. Combine in one segment
            (e.g. braking in a left turn on a decline with a pothole), chain segments for a sequence. Steady states (Phase A).
          </Hint>
        </>
      ) },
      { id: 'driver', short: 'Driver', title: 'Driver and speeds', icon: 'driver', body: () => <><table className="opt-table"><tbody>
              <tr title="Also drive the test over time (Phase B): the body and wheels move with springs, dampers and tires, bumps hit at speed, segment changes cause transients. Every moment is checked by the pass rules.">
                <td>Ride over time</td>
                <td>
                  <label className="check-label"><input type="checkbox" checked={test.ride !== false} onChange={(e) => updateTest(test.id, (t) => ({ ...t, ride: e.target.checked }))} /> dynamics (Phase B)</label>
                </td>
              </tr>
              <tr title="Over time, a driver steers the car along the path (Phase C): each tire's side force from its slip angle, the car yaws and can slide. Checks how far it runs off the line and its sideslip (spin). Off: the car follows the path exactly.">
                <td>Handling</td>
                <td><div className="stacked">
                  <label className="check-label"><input type="checkbox" disabled={test.ride === false} checked={test.ride !== false && test.handling !== false} onChange={(e) => updateTest(test.id, (t) => ({ ...t, handling: e.target.checked }))} /> steered by a driver</label>
                  <label className="check-label" title="With planned speeds the car is planned and driven on the planned line (violet in the Dynamic view): the least curvature within the track less the car's width — outside, apex, outside — keeping its edges at least 0.45 m (or 35 % of the room) inside the track's. Unticked: on the road's center (as before round 13). Set speeds always keep to the center.">
                    <input type="checkbox" disabled={!plannedSpeeds(test)} checked={usesLine(test)} onChange={(e) => updateTest(test.id, (t) => ({ ...t, centerLine: !e.target.checked || undefined }))} /> drive the planned line
                  </label>
                  <label className="check-label" title="Round 47: with planned speeds the driver drives every way — each of the planned line's four variants, and without O11 too when the best went wider at the push — and the best drive is kept (it finishes, the fewest Fails, the quickest): about 2.5 times the driving, the lap a driver would find. Unticked: only the way the plan thinks quickest, and the smoothest line when that one drives well past its plan.">
                    <input type="checkbox" disabled={!usesLine(test)} checked={usesLine(test) && !test.oneWay} onChange={(e) => updateTest(test.id, (t) => ({ ...t, oneWay: !e.target.checked || undefined }))} /> drive every way, keep the best
                  </label>
                  <label className="check-label" title="The driver also works the throttle and brakes: the segments' speeds become targets; the driver brakes ahead of bends the tires can't take at the set speed, lifts when the car runs wide, and accelerates within the grip left. Ending a segment well short of its speed is reported (Speed not reached).">
                    <input type="checkbox" disabled={test.ride === false || test.handling === false || plannedSpeeds(test)} checked={driverSpeedOf(test)} onChange={(e) => updateTest(test.id, (t) => ({ ...t, driverSpeed: e.target.checked }))} /> driver works the pedals{plannedSpeeds(test) && test.ride !== false && test.handling !== false ? ' (always with planned speeds: the time is how long it took)' : ''}
                  </label>
                  <label className="check-label" title="Allow drifts: with the Drift driving style (set, or Auto by the Drift pass rules) the driver drifts through the turns. Unticked: no drifts in this test — those segments are driven by grip, one pedal at a time, whatever the style says. A segment can turn its own drift off too (Segment → Drift). Not every car or track can or should drift.">
                    <input type="checkbox" checked={!test.noDrifts} onChange={(e) => updateTest(test.id, (t) => ({ ...t, noDrifts: !e.target.checked || undefined }))} /> allow drifts{test.noDrifts && test.segments.some((s) => styleAsked(test, s) === 'drift') ? ' (off: the Drift style’s turns driven by grip)' : ''}
                  </label>
                </div></td>
              </tr>
              <tr title="Driving and braking at once (with the driver working the pedals). Auto: by the pass rules — Drift: the handbrake into each turn (0.5 s by default: Style values below, the rear wheels braked to their grip, clutch in) to start the slide; Off-road: rally left-foot braking into turns and crests (the throttle kept on, 30 % of the braking by default); Drag: the line-lock burnout before the launch (1.5 s by default; not timed). Others: one pedal at a time.">
                <td>Driving style</td>
                <td>
                  <select value={test.style ?? 'auto'} onChange={(e) => updateTest(test.id, (t) => { const v = e.target.value; const { style: _s, ...rest } = t; void _s; return v === 'auto' ? rest : { ...rest, style: v as NonNullable<TestDesign['style']> }; })}>
                    <option value="auto">Auto ({STYLE_LABEL[styleOf({ ...test, style: undefined }) ?? 'none'].split(' (')[0]})</option>
                    {(['none', 'drift', 'rally', 'drag'] as const).map((k) => <option key={k} value={k}>{STYLE_LABEL[k]}{k === 'drift' && test.noDrifts ? ' — drifts not allowed (Handling)' : ''}</option>)}
                  </select>
                </td>
              </tr>
              <StyleValuesRow test={test} />
              <tr title="Maximums: the set speeds are the most the driver may go; the driver plans the speed to its push — how much of the tires' grip it uses — (braking earlier before turns, accelerating out), tries other ways of taking a failing segment (brake in, coast in, hold the speed, speed up in) and then pushes less there (with a finding saying so); the test is scored on time. Hold exactly: the set speeds are driven as they are (to check a car can do a given speed).">
                <td>Speeds</td>
                <td>
                  <button className={`chip${test.speedMode === 'grip' ? ' on' : ''}`} title="No speed caps: the turns, braking and accelerating are limited by the grip alone, the straights by the top speed (until a powertrain limits them); the test starts at its first speed and ends at most at its last" onClick={() => updateTest(test.id, (t) => ({ ...t, speedMode: 'grip', gripTarget: t.gripTarget ?? 0.95 }))}>Grip only</button>
                  <button className={`chip${test.speedMode === 'max' ? ' on' : ''}`} onClick={() => updateTest(test.id, (t) => ({ ...t, speedMode: 'max', gripTarget: t.gripTarget ?? 0.95 }))}>Maximums</button>
                  <button className={`chip${!plannedSpeeds(test) ? ' on' : ''}`} onClick={() => updateTest(test.id, (t) => ({ ...t, speedMode: 'hold' }))}>Hold exactly</button>
                </td>
              </tr>
              {test.speedMode === 'grip' && ptKind !== 'none' && (
                <tr title="With a powertrain, Grip only has no top-speed cap">
                  <td>Top speed</td>
                  <td className="small-text muted">No cap: the powertrain ({ptKind}), its most rpm, aero drag and rolling resistance limit the straights (Whole car → Powertrain).</td>
                </tr>
              )}
              {test.speedMode === 'grip' && ptKind === 'none' && (
                <tr title="Without a powertrain, Grip only has no top-speed cap: the car's power is as if unlimited">
                  <td>Top speed</td>
                  <td className="small-text muted">No cap: without a powertrain the tires' grip alone (and the aero drag) limit the straights, as if its power were unlimited. Set one in Whole car → Powertrain for real straight-line speeds.</td>
                </tr>
              )}
              {plannedSpeeds(test) ? (
                <tr title="The share of the tires' grip the driver plans to (in turns, braking and accelerating). Lower is steadier; 100 % is at the limit, where transients often tip it over.">
                  <td title="How much of the tires' grip the driver plans to use (not the grip itself): lower leaves a reserve for what the plan doesn't see — the weight shifting, the car taking time to turn in, corrections, bumps">Driver push</td>
                  <td>
                    <input className="value-input small" type="number" min={30} max={100} step={1} value={Math.round((test.gripTarget ?? 0.95) * 100)}
                      onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v >= 30 && v <= 100) updateTest(test.id, (t) => ({ ...t, gripTarget: v / 100 })); }} /> % of the grip
                  </td>
                </tr>
              ) : null}
              {plannedSpeeds(test) && (
                <tr title="A segment that still fails when the driver slows down in it (the car going into it already out of shape, e.g. a spin begun in the hairpin before it): the driver also slows down in the segment just before it, as far as that helps, then the one before that — up to this many segments back. 0: only the segment itself.">
                  <td>Slow down before</td>
                  <td>
                    <select className="value-input small" value={test.slowBack ?? SLOW_BACK_DEFAULT}
                      onChange={(e) => { const v = Number(e.target.value); updateTest(test.id, (t) => ({ ...t, slowBack: v })); }}>
                      {Array.from({ length: SLOW_BACK_MAX + 1 }, (_, k) => <option key={k} value={k}>{k === 0 ? 'off' : k}</option>)}
                    </select>{' '}{(test.slowBack ?? SLOW_BACK_DEFAULT) === 0 ? 'only the failing segment' : `segment${(test.slowBack ?? SLOW_BACK_DEFAULT) === 1 ? '' : 's'} back, at most`}
                  </td>
                </tr>
              )}
              {plannedSpeeds(test) ? null : (
                <tr title="Report: show the failure. Driver lifts: also re-run the failing segment at the fastest speed that passes.">
                  <td>When a segment fails</td>
                  <td>
                    <button className={`chip${test.onFail === 'report' ? ' on' : ''}`} onClick={() => updateTest(test.id, (t) => ({ ...t, onFail: 'report' }))}>Report</button>
                    <button className={`chip${test.onFail === 'lift' ? ' on' : ''}`} onClick={() => updateTest(test.id, (t) => ({ ...t, onFail: 'lift' }))}>Driver lifts</button>
                  </td>
                </tr>
              )}
        </tbody></table>
              <div className="tree-head" title="How hard and how fast the driver can turn the steering wheel (Design → Whole car → Steering has them too)">The driver&rsquo;s hands, in every test</div>
              <SteerFields keys={['driverTorque', 'handSpeed']} /></> },
      { id: 'road', short: 'Road', title: 'Road and weather', icon: 'road', body: () => <table className="opt-table"><tbody>
              <WeatherRow test={test} />
              <VaryRow test={test} />
              <tr title="Round 16: each change of grade between two segments rounded over a length each side (the grade changing evenly across it: a rounded crest or dip, as real roads are). None: sharp, as before — a sharp crest can launch the car. Up to the segment's end: as far as the segments go (half of one rounded at both ends). A segment can set its own (Road → Crests, dips), None included; a change takes the smaller of its two segments'. A transition segment rounds a change by itself.">
                <td>Crests and dips</td>
                <td>
                  <select value={test.rounding ?? DEFAULT_ROUNDING} onChange={(e) => updateTest(test.id, (t) => ({ ...t, rounding: e.target.value as Rounding }))}>
                    {ROUNDINGS.map((k) => <option key={k} value={k}>{ROUNDING_LABEL[k]}</option>)}
                  </select>
                </td>
              </tr>
        </tbody></table> },
      { id: 'rules', short: 'Rules', title: 'Pass rules', icon: 'rules', note: `${profileName(test)} · ${rulesSummary(test.checks)}`, body: () => <PassRules test={test} /> },
    ] satisfies Topic<TestTopic>[]),
  ];
  return (
    <>
      <div className="test-pick">
        {/* The test worked on, whatever the topic; Run beside it (round 10, L3: not under the segments). */}
        <select aria-label="Test" value={test?.id ?? ''} disabled={!test} onChange={(e) => set('activeTestId', e.target.value)}>
          {!test && <option value="">No tests yet</option>}
          {tests.map((t, i) => <option key={t.id} value={t.id}>{i + 1}. {t.name}</option>)}
        </select>
        {test && (!run.running
              ? <button className="wide-btn primary" disabled={loopRunning} onClick={() => void runForUser([test])}
                  title="Work out the results and the playback (▶ Play under the view replays this run)">▶ Run test</button>
              : <button className="wide-btn" onClick={stopRuns}>■ Stop</button>)}
        {test && run.running && !run.batch && <p className="muted small-text run-line"><span className="spinner" /> Running {tests.find((t) => t.id === run.testId)?.name ?? 'the test'}{run.stage ? <>: {run.stage}</> : '…'}</p>}
        {test && run.error && <p className="hint warn-text">Test failed to run: <Local text={run.error} /></p>}
        {run.batch && <p className="muted small-text run-line"><span className="spinner" /> Running {run.batch.total} tests, {Math.min(POOL_SIZE, run.batch.total)} at a time · {run.batch.index} done…</p>}
      </div>
      <Topics label="Tests" topics={topics} active={topic} onPick={setTestTopic} />
    </>
  );
}

// ---------------------------------------------------------------- right: results

const STATE_TEXT: Record<string, string> = { grip: 'grip', sliding: 'sliding', 'abs-limit': 'ABS limit', locked: 'locked', wheelspin: 'wheelspin' };

/** The findings, their values in the display units (the core writes them in mm, m, km/h, N, …). */
function Findings({ list, ignored }: { list: Finding[]; ignored?: Set<CheckId> }) {
  const disp = useDisplay();
  const shown = ignored?.size ? list.filter((f) => !ignored.has(f.check as CheckId)) : list;
  const hidden = list.length - shown.length;
  return (
    <>
      {shown.map((f) => <div key={`${f.check}${f.text}`} className={`small-text finding sev-${f.severity}`}>{SEV_ICON[f.severity]} {disp.local(f.text)}</div>)}
      {hidden > 0 && <div className="small-text muted">{hidden} from ignored rules hidden</div>}
    </>
  );
}

/** The rules under the results: their summary, a link to them, and a note when they changed since the run. */
function RulesLine({ test, ran }: { test: TestDesign; ran?: TestDesign }) {
  const changed = !!ran && rulesKey(ran) !== rulesKey(test);
  const running = useRun((s) => s.running);
  return (
    <>
      <p className="small-text rules-line">
        Pass rules: {profileName(test)} · {rulesSummary(test.checks)} · <button className="link-btn" onClick={goToPassRules}>edit / ignore…</button>
      </p>
      {changed && (
        <p className="hint warn-text">
          The pass rules changed since this run (findings from ignored rules are hidden): run again for the result with them.{' '}
          <button className="chip" disabled={running} onClick={() => void runForUser([test])}>▶ Run again</button>
        </p>
      )}
    </>
  );
}

/** Every test's last result (after Run all), click to open one. */
function AllTests() {
  const tests = useApp((s) => s.tests);
  const results = useRun((s) => s.results);
  const active = useActiveTest();
  const set = useApp((s) => s.set);
  if (tests.length < 2 || !tests.some((t) => results[t.id])) return null;
  return (
    <table className="corner-table test-table all-tests">
      <thead><tr><th>#</th><th>Test</th><th title="Test priority">Pri.</th><th /></tr></thead>
      <tbody>
        {tests.map((t, i) => (
          <tr key={t.id} className={`${t.id === active?.id ? 'sel' : ''}${t.enabled === false ? ' disabled-text' : ''}`} onClick={() => set('activeTestId', t.id)} title="Show this test">
            <td>{i + 1}</td><td>{t.name}{t.enabled === false ? ' (skipped)' : ''}</td><td>{rankLabel(t.rank, 'test')}</td><td><TestStatus test={t} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function TestResults() {
  const topic = useResultsTopic((s) => s.test);
  const run = useRun();
  const test = useActiveTest();
  const view = useApp((s) => s.testView);
  const set = useApp((s) => s.set);
  const disp = useDisplay();
  const entry = test ? run.results[test.id] : undefined;
  const r = entry?.result;
  const stale = useStale(entry?.from);

  if (!test) return <section className="panel"><h2>Test results</h2><p className="muted">Create a test on the left.</p></section>;
  if (!r) {
    return (
      <section className="panel">
        <h2>Test results</h2>
        <AllTests />
        <OptimizeLink />
        <p className="muted">{run.running && (run.runningIds.includes(test.id) || run.testId === test.id) ? <><span className="spinner" /> Running…</> : 'Run the test (or Run all) to see whether it passes in every segment.'}</p>
      </section>
    );
  }
  if (r.error) return <section className="panel"><h2>Test results</h2><AllTests /><OptimizeLink /><p className="hint warn-text">{r.error}</p></section>;

  const pick = (seg: number, sample: number) => {
    const inSeg = r.states.filter((s) => s.state.segment === seg);
    const st = inSeg[sample];
    if (!st) return;
    // The car goes to that place on the course (the playback's clock places it there), posed in the state.
    seekToState(test.id, seg, inSeg.length > 1 ? sample / (inSeg.length - 1) : 0, st.state);
    set('testView', { segment: seg, sample });
    showState(st.state);
  };
  const segStates = view ? r.states.filter((s) => s.state.segment === view.segment) : [];
  const sel = view ? segStates[view.sample] : undefined;
  const segRes = view ? r.segments[view.segment] : undefined;
  const segDef = view ? test.segments[view.segment] : undefined;

  const applyLimit = () => {
    if (!segRes?.speedLimit || !segDef) return;
    const k = segRes.speedLimit;
    updateSegment(test.id, segDef.id, (s) => ({
      ...s,
      speedStart: { text: String(Number((s.speedStart.value * k).toFixed(3))), value: s.speedStart.value * k },
      speedEnd: { text: String(Number((s.speedEnd.value * k).toFixed(3))), value: s.speedEnd.value * k },
    }));
  };
  const status = r.severity === 'fail' ? 'Failed' : r.severity === 'warn' ? 'Passed with warnings' : 'Passed';

  const result = (
    <>
      <EstimatedNote />
      <RulesLine test={test} ran={entry?.test} />
      {(() => {
        const b = (entry?.test ?? test).broken;
        return b ? <p className="small-text warn-text" title="Round 17: the failure test (the test’s Broken part setting). Over time only.">Failure test: driven with the <b>{b.corner} {b.part === 'antiRollBar' ? (isFront(b.corner) ? 'front anti-roll bar' : 'rear anti-roll bar') : BROKEN_LABEL[b.part].split(' (')[0]}</b> broken.</p> : null;
      })()}
      {stale && <p className="hint warn-text">The design changed since this run: run again.</p>}
      <TireKindNote test={test} />
      {r.ended && (
        <p className="small-text warn-text" title="Over time the car went more than twice its width off the line, turned more than 90° from the path, or rolled over (its CG passed over its outside contact patches): the run ends there (the model and the driver mean nothing past it). Slower, or a car that holds the line better.">
          <b>Did not finish</b>: {r.ended.text} in segment {r.ended.segment + 1} ({test.segments[r.ended.segment]?.name ?? ''}); the run ended at {fmt(r.ended.t, 1)} s. The segments after it weren't driven.
        </p>
      )}
      {!r.ended && r.time !== undefined && r.time > 0 && (
        <p className="small-text" title="How long the car took down the track as driven (the driver working the pedals within the tires and the powertrain each moment), and its average speed (faster is better, within the pass rules); the plan's time beside it">
          Time <b>{fmt(r.time, 2)} s</b>{r.driven && r.plannedTime ? <span className="muted"> as driven (planned {fmt(r.plannedTime, 2)} s)</span> : null} · average <b>{disp.format((r.distance ?? 0) / r.time, 'm/s', 0)}</b> over {disp.format(r.distance ?? 0, 'm', 0)} · driver pushing to {fmt((test.gripTarget ?? 0.95) * 100, 0)} % of the grip
        </p>
      )}
      {r.aeroOutside && (
        <p className="small-text warn-text" title="Round 30: the aero file (version 2) gives its forces at the conditions its CFD or wind tunnel ran. Past the last sample in a condition the forces are held at that edge, not guessed beyond it, so they may be off there. Add samples that cover it (the Aero panel's sweep plan) to be sure.">
          Aero: the car went past the aero file&rsquo;s samples in <b>{r.aeroOutside.map((k) => AERO_CONDITION_NAMES[k] ?? k).join(', ')}</b>; the forces were held at the edge there.
        </p>
      )}
      {r.lineCheck && (() => {
        const c = r.lineCheck;
        return (
          <p className="small-text muted" title="Round 22: the driver picks the racing line by planned time; a line that drives more than 4 % slower than its plan gets the test driven again on the smoothest line (the least curvature), and the better drive is kept — finished first, then the fewest failures, then the time.">
            Line: {lineSlowText(c)} ({fmt(c.planned, 2)} s planned, {fmt(c.driven, 2)} s driven), so it was also driven on the smoothest line{c.other !== undefined ? <> ({fmt(c.other, 2)} s)</> : <> (that drive didn&rsquo;t finish)</>}; kept: <b>{c.kept === 'smoothest' ? 'the smoothest line' : 'the chosen line'}</b>.
          </p>
        );
      })()}
      {r.ride?.metrics?.rollMargin && (() => {
        const m = r.ride!.metrics!.rollMargin!;
        return (
          <p className={`small-text${m.margin < 0.25 ? ' warn-text' : ''}`} title="How close the car came to tipping over: where its CG (body and wheels) was between the lines through its left and right contact patches — 100 % centered, 0 % over one of them (it tips). The Vehicle results give the lateral g its inside wheels lift at and its trip speed.">
            Closest to tipping over: <b>{fmt(Math.max(0, m.margin) * 100, 0)} %</b> margin at {fmt(m.t, 1)} s ({disp.format(m.speed, 'm/s', 0)}, {fmt(Math.abs(m.ay), 2)} g lateral)
          </p>
        );
      })()}
      {r.ride?.metrics?.steerEffort && (() => {
        const e = r.ride!.metrics!.steerEffort!;
        return (
          <p className={`small-text${e.share >= 0.8 ? ' warn-text' : ''}`} title="Round 21: the driver's most torque on the steering wheel over the run — to turn it against the tires' forces and the friction, less any power steering — as a share of their strength (Steering → Power steering and the driver), and how long the steering held them back (the wheel turning slower than they wanted, or pushed back).">
            Steering: most <b>{fmt(e.torque, e.torque < 10 ? 1 : 0)} N·m</b> at the wheel ({fmt(e.share * 100, 0)} % of the driver&rsquo;s strength){e.limited > 0.05 ? <> · held the driver back for <b>{fmt(e.limited, 1)} s</b></> : null}
          </p>
        );
      })()}
      <table className="corner-table test-table">
        <thead><tr><th>#</th><th>Segment</th>{r.time !== undefined && <th title="Planned speed through the segment (lowest – highest) and its time">Speed</th>}<th title="Worst tire grip use">Grip</th>{r.segments.some((s) => s.brakeTemp) && <th title="Brake fade: rotor temperature at the end of the segment, front / rear">Brakes</th>}{r.segments.some((s) => s.tireTemp) && <th title="Tire tread temperature at the end of the segment, front / rear (the axle's mean; hover for each tire's tread, air and pressure)">Tires</th>}<th /></tr></thead>
        <tbody>
          {r.segments.map((s) => {
            const def = test.segments[s.index];
            return (
              <tr key={s.index} className={`sev-${s.severity}${view?.segment === s.index ? ' sel' : ''}`} onClick={() => pick(s.index, 0)} title="Show this segment">
                <td>{s.index + 1}</td>
                <td>{def?.name ?? ''}</td>
                {r.time !== undefined && (
                  <td className="small-text" title={s.approach && s.approach !== 'plan' ? `Taken: ${SHAPE_LABEL[s.approach]}` : undefined}>
                    {/* (Round 13, O11: the notes after it may wrap; the speeds and the time stay on one line.) */}
                    <span className="nowrap">
                      {s.plan ? <Local text={`${Math.round(Math.min(...s.plan.v) * 3.6)}–${Math.round(Math.max(...s.plan.v) * 3.6)} km/h`} /> : '—'}
                      {s.notReached ? <span className="muted"> · not reached</span> : s.time !== undefined ? ` · ${fmt(s.time, 1)} s` : ''}
                    </span>
                    {s.capped && <span className="muted" title="Grip only: at its grip this segment failed every way; its own set speeds passed at the full push, so it was driven at them"> (set speeds)</span>}
                    {s.drivenQuicker && <span className="muted" title={`Pushed to ${fmt((s.gripTarget ?? 0.95) * 100, 0)} % of the grip${s.pushFrom && def ? ` over its last ${disp.format(def.distance.value - s.pushFrom, 'm', 0)}` : ''}: the full push passed here but lost time as driven (slowing to stay on the line, or catching a slide), and the run was quicker this way`}> (eased: quicker as driven)</span>}
                    {s.wider && <span className="muted" title="Grip only: it failed at the full push, so its line uses more of the room (the car's edges as near the track's as the margin allows) at the speed its turn had: the bigger radius asks less grip"> (wider line)</span>}
                    {s.crestKeep !== undefined && <span className="muted" title={`It failed over a crest (a wheel topping out or bottoming, or too few wheels down), so the crest is taken slower: the tires keep ${fmt(s.crestKeep * 100, 0)} % of their load over it instead of 30 % — the rest of the segment as it was`}> (crest {fmt(s.crestKeep * 100, 0)} %)</span>}
                    {s.cornerSpeed !== undefined && <span className="muted" title={`Grip only: it failed at the full push, so its turn is taken at ${fmt(s.cornerSpeed * 100, 0)} % of the speed the push corners at — braking into it and accelerating out still at the full push`}> (turn {fmt(s.cornerSpeed * 100, 0)} %)</span>}
                    {s.lineLevel ? <span className="muted" title={`The car couldn't hold the test's line here (off its path, off course, a spin or under- / oversteer), so its line was kept nearer the road's middle: ${fmt((1 - (LINE_SHARES[s.lineLevel] ?? 1)) * 100, 0)} % of the room used instead of ${fmt((1 - LINE_SHARES[0]!) * 100, 0)} %`}> (line nearer the middle)</span> : null}
                  </td>
                )}
                <td>{Number.isFinite(s.maxUtilization) ? `${fmt(s.maxUtilization * 100, 0)} %` : '—'}</td>
                {s.brakeTemp && <td className="small-text">{disp.format(s.brakeTemp.end.front, '°C', 0)} / {disp.format(s.brakeTemp.end.rear, '°C', 0)}</td>}
                {r.segments.some((x) => x.tireTemp) && <td className="small-text" title={s.tireTemp ? (['FL', 'FR', 'RL', 'RR'] as const).map((id) => `${id}: tread ${disp.format(s.tireTemp![id].tread, '°C', 0)}, air ${disp.format(s.tireTemp![id].air, '°C', 0)}${s.tireTemp![id].pressure !== undefined ? `, ${disp.format(s.tireTemp![id].pressure!, 'kPa', 0)}` : ''}`).join(String.fromCharCode(10)) : undefined}>{s.tireTemp ? `${disp.format((s.tireTemp.FL.tread + s.tireTemp.FR.tread) / 2, '°C', 0)} / ${disp.format((s.tireTemp.RL.tread + s.tireTemp.RR.tread) / 2, '°C', 0)}` : ''}</td>}
                <td>{s.notReached ? <span className="muted small-text nowrap" title="The car went off course or spun before it got here: not driven over time (only its steady states were checked)">not reached</span> : SEV_ICON[s.severity]}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {r.segments[0]?.lineVariant !== undefined && LINE_VARIANTS[r.segments[0].lineVariant] && (
        <p className="small-text" title="The planned line is solved a few ways (least curvature, a later or earlier apex, a shorter way); the one with the quickest planned time is driven">
          Line: {LINE_VARIANTS[r.segments[0].lineVariant]!.label} (the quickest of its variants by planned time).
        </p>
      )}
      {r.segments.filter((s) => s.severity !== 'pass').map((s) => {
        const def = test.segments[s.index];
        const vmax = def ? Math.max(def.speedStart.value, def.speedEnd.value) : 0;
        return (
          <div key={s.index} className={`seg-fail sev-${s.severity}`}>
            <b>{s.index + 1}. {def?.name}</b>
            <Findings list={s.findings} ignored={ignoredChecks(test, s.index)} />
            {s.approach && (s.approach !== 'plan' || (s.gripTarget ?? 1) < (test.gripTarget ?? 0.95) - 1e-9) && (
              <div className="small-text">Taken: {SHAPE_LABEL[s.approach]} with the driver pushing to {fmt((s.gripTarget ?? 0.95) * 100, 0)} % of the grip{s.pushFrom && def ? <> over its last {disp.format(def.distance.value - s.pushFrom, 'm', 0)} (before that {fmt((test.gripTarget ?? 0.95) * 100, 0)} %)</> : ''}{s.drivenQuicker ? <span title="Round 13, O7: the full push passed here but lost time as driven (the driver slowing to stay on the line, or catching a slide); a little less push made the run quicker"> — quicker as driven</span> : ''}.</div>
            )}
            {s.impossible && <div className="small-text warn-text">No suspension change can make this pass: the tires can't give that much force. Lower the speed, enlarge the radius, or improve the tires.</div>}
            {s.findings.some((f) => f.check === 'steerLimit' && f.severity === 'fail') && <div className="small-text warn-text">Slowing down doesn't help: enlarge the radius, or allow more rack travel / a longer-reach steering arm (Corner view → Steering rack).</div>}
            {s.lineTried ? <div className="small-text" title="After a lower push and slowing down before it didn't cure it">A line nearer the road's middle was tried here too ({s.lineTried === 1 ? 'one' : s.lineTried} step{s.lineTried === 1 ? '' : 's'}, up to {fmt((1 - (LINE_SHARES[s.lineTried] ?? 1)) * 100, 0)} % of the room): it didn't cure it either, so it's driven on the test's line.</div> : null}
            {s.rideFail && <div className="small-text warn-text">Passes as steady states but fails over time (bumps at speed, transients): softer / firmer damping, more travel or a lower speed can help. Play it back to watch.</div>}
            {s.drift && <div className="small-text drift-plan" title="The turn's steady drift worked out ahead at the drift angle asked: the speed it holds at, the countersteer and the rears' push (the planner takes the turn at that speed; the driver begins the countersteer with the entry and holds around it), or why this car can't hold it there.">Drift: {s.drift}.</div>}
            {s.technique && <div className="small-text" title="Driving and braking at once, by the test's driving style">Driver: {s.technique}.</div>}
            {s.drivenScale !== undefined && (
              <div className="small-text">Driver lifts: driven at {fmt(s.drivenScale * 100, 0)}% of its speed (≈ {disp.format(vmax * s.drivenScale, 'm/s', 0)}) and judged there.</div>
            )}
            {s.drivenScale === undefined && s.speedLimit !== undefined && !s.rideFail && !s.findings.some((f) => f.check === 'steerLimit' && f.severity === 'fail') && (
              <div className="small-text">
                {s.speedLimit > 0
                  ? <>Passes at {fmt(s.speedLimit * 100, 0)}% of its speed (max ≈ {disp.format(vmax * s.speedLimit, 'm/s', 0)}){s.lifted ? ' — driver lifts: judged at that speed.' : '.'}</>
                  : 'Fails even at a crawl: check the pass rules, bumps, travel limits or powered / braked wheels.'}
              </div>
            )}
          </div>
        );
      })}
      {view && segRes && (
        <Section title={`Segment ${view.segment + 1}: ${segDef?.name ?? ''}`}>
          <div className="jm-row">
            {segStates.map((st, i) => (
              <button key={st.state.name} className={`chip${view.sample === i ? ' on' : ''}${st.severity === 'fail' ? ' bad-chip' : ''}`} onClick={() => pick(view.segment, i)}>
                {disp.format(st.state.speed, 'm/s', 0)}
              </button>
            ))}
          </div>
          {sel && (
            <>
              <p className="small-text">
                Lateral {fmt(sel.state.ay, 2)} g · longitudinal {fmt(sel.state.ax, 2)} g
                {sel.state.gravityScale < 0.9999 ? ' · on a grade / bank' : ''}{Object.keys(sel.state.groundOffset).length ? ' · bumps' : ''}
              </p>
              {segRes.steer && (
                <p className={`small-text${segRes.steer.over ? ' warn-text' : ''}`} title="Steering for the radius: atan(wheelbase ÷ radius) plus the front − rear tire slip angle (more front slip = understeer = more steering). Steady state. Over time with a driver (Handling), the HUD shows the steering actually used.">
                  {segRes.steer.none ? 'Steering: no steered wheels.' : <>
                    Steering: road wheels {fmt(Math.abs(segRes.steer.wheelAngle), 1)}° {segRes.steer.wheelAngle > 0 ? 'left' : 'right'}
                    {Math.abs(segRes.steer.slip) > 0.05 ? ` (${segRes.steer.slip > 0 ? '+' : '−'}${fmt(Math.abs(segRes.steer.slip), 1)}° for the tires' slip: ${segRes.steer.slip > 0 ? 'understeer' : 'oversteer'})` : ''}
                    {' '}· rack {disp.format(Math.abs(segRes.steer.rack), 'mm', 1)} of ±{disp.format(segRes.steer.limit, 'mm', 0)}
                    {Number.isFinite(segRes.steer.steeringWheel) ? ` · steering wheel ${fmt(Math.abs(segRes.steer.steeringWheel), 0)}°` : ''}
                    {segRes.steer.over ? ` · full lock gives only ${fmt(segRes.steer.maxAngle, 1)}°` : ''}
                  </>}
                </p>
              )}
              {sel.grip ? (
                <table className="corner-table grip-table">
                  <thead><tr><th /><th>Load</th><th>Grip use</th><th title="Slip angle the tire needs (— = past its peak)">Slip</th><th>State</th><th>Travel</th></tr></thead>
                  <tbody>
                    {CORNER_IDS.map((id: CornerId) => {
                      const g = sel.grip!.corners[id];
                      const c = sel.corners![id];
                      return (
                        <tr key={id} className={g.utilization > 1 ? 'bad' : g.utilization > 0.9 ? 'warn' : ''}>
                          <td><b>{id}</b></td>
                          <td>{disp.format(c.tireLoad, 'N', 0)}</td>
                          <td>{fmt(g.utilization * 100, 0)} %</td>
                          <td>{Number.isFinite(g.slipAngle) ? `${fmt(Math.abs(g.slipAngle), 1)}°` : '—'}</td>
                          <td>{STATE_TEXT[g.state]}{c.status !== 'ok' ? ` · ${c.status}` : ''}{c.onBumpStop ? ' · bump stop' : ''}</td>
                          <td>{disp.format(c.travel, 'mm', 1)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : <p className="hint warn-text">This state did not settle.</p>}
              <Findings list={sel.findings} ignored={view ? ignoredChecks(test, view.segment) : undefined} />
            </>
          )}
          <div className="jm-row">
            <button className="chip" onClick={() => { if (sel) showState(sel.state); carryPoseOver(); switchWorkspace('vehicle'); }} title="Open the Vehicle view with this state (accelerations and bumps)">Show in Vehicle view</button>
            {segRes.speedLimit !== undefined && segRes.speedLimit > 0 && (
              <button className="chip" onClick={applyLimit} title="Set this segment's speeds to the fastest that passes">Apply speed limit</button>
            )}
          </div>
        </Section>
      )}
      <Hint>
        Grip uses the Magic Formula tire model (generic coefficients or a .tir file: <TireGripLink>Whole car → Tire grip model</TireGripLink>). Steady states check each moment
        on the path; over time with a driver (Handling) the car can run wide or spin, and the playback shows the line it actually drove (grey: the path).
      </Hint>
    </>
  );
  const topics: Topic<TestResultTopic>[] = [
    { id: 'result', short: 'Result', icon: 'tests', note: test.name, body: () => result },
    ...(r.power || r.ride?.metrics?.driveUse ? [{ id: 'power' as const, short: 'Power', title: 'Power and torque used', icon: 'powertrain', body: () => <>{r.power && <PowerSummary r={r} test={test} />}{r.ride?.metrics?.driveUse && <DriveUse r={r} test={test} />}</> }] : []),
    ...(r.ride?.metrics?.partUse ? [{ id: 'parts' as const, short: 'Parts', title: 'Part loads', icon: 'strength', body: () => <PartMargins r={r} open /> }] : []),
  ];
  return (
    <>
      <div className="results-top">
        <span className={`status ${r.severity === 'fail' ? 'status-not-converged' : r.severity === 'warn' ? 'status-singular' : 'status-converged'}`}>{status}</span>{run.running && (run.runningIds.includes(test.id) || run.testId === test.id) && <span className="spinner" title="Running…" />}
        <AllTests />
      </div>
      <OptimizeLink />
      <Topics label="Test results" side="right" topics={topics} active={topic} onPick={(t) => useResultsTopic.setState({ test: t })} />
    </>
  );
}

/** Under the 3D view in the Tests workspace: playback, or which state is shown. */
/** Round 40: the Optimize tab's course (Tests): the playback of the test shown, which the optimizer's drives stream into. */
export function DriveBar() {
  const test = useActiveTest(), on = useOptimizeTests(), loop = useLoop();
  const replay = usePlayback((s) => s.replay && s.playing), live = usePlayback((s) => s.live), liveOn = usePlayback((s) => s.liveOnOptimize);
  const list = test && !on.includes(test) ? [test, ...on] : on;
  return (
    <>
      <div className="motion-bar drive-bar small-text">
        {list.length > 1 ? (
          <label>Test shown{' '}
            <select value={test?.id ?? ''} onChange={(e) => useApp.getState().set('activeTestId', e.target.value)} title="The test shown on the course. During a run, the next drive of it is shown.">
              {list.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
        ) : <span>{test?.name ?? 'No test yet'}</span>}
        {loop.running && !live && <span className="muted">{liveOn ? <><span className="spinner" /> Working out the next design{replay ? '; meanwhile the last one driven, again' : ''}</> : 'Turn on Live: Optimize to see each drive as it is worked out.'}</span>}
      </div>
      <PlaybackBar test={test} />
    </>
  );
}

export function TestViewBar() {
  const test = useActiveTest();
  return (
    <>
      <PlaybackBar test={test} />
      <SelectedStateBar />
    </>
  );
}

function SelectedStateBar() {
  const lat = useApp((s) => s.lateralG);
  const lon = useApp((s) => s.longitudinalG);
  const bumps = useApp((s) => s.wheelBumps);
  const view = useApp((s) => s.testView);
  const test = useActiveTest();
  const disp = useDisplay();
  const seg = view && test ? test.segments[view.segment] : undefined;
  const anyBump = CORNER_IDS.filter((id) => bumps[id]);
  return (
    <div className="motion-bar test-view-bar">
      <span className="muted">
        {seg ? <>Showing <b>{view!.segment + 1}. {seg.name}</b> · </> : 'Pick a segment in the results to see the car in that state · '}
        lateral {fmt(lat, 2)} g · longitudinal {fmt(lon, 2)} g{anyBump.length ? ` · bumps ${anyBump.map((id) => `${id} ${disp.format(bumps[id], 'mm', 0)}`).join(', ')}` : ''}
      </span>
    </div>
  );
}

/**
 * Round 6 (H3): the Tests optimizer's own options, in the Optimize tab: what the car is for, how far it
 * may widen the ranges, how much a lap test's time counts.
 */
export function TestsOptimizerSettings() {
  const loop = useLoop();
  const vo = useApp((s) => s.vehicleOptimizer);
  const useCase = useApp((s) => s.useCase);
  const timeGoal = goalOf(vo.goals, 'testTime') ?? newRow('testTime', undefined, false);
  const setTimeGoal = (patch: Partial<typeof timeGoal>) => useApp.getState().updateVehicleOptimizer((o) => ({ ...o, goals: withGoal(o.goals, 'testTime', patch) }));
  return (
    <div className="inspector optimize-panel tests-optimizer">
      <Hint>The run on the right (until it passes, Improve, Preview wider ranges) moves the free coordinates and adjustments (Whole car → Locks), within the limits, for the tests' pass rules; the goals ticked above are kept too.</Hint>
      <div className="jm-row" title="What the car is for: sets the tests (adds missing ones, turns the others off), their pass rules and what the optimizer counts. Also the setup wizard's first step.">
        <span className="muted">Use case</span>
        <select value={useCase ?? ''} disabled={loop.running} onChange={(e) => {
          const id = e.target.value as UseCase;
          if (id) void ask(`Set up for ${useCaseSpec(id)!.label}?`, { text: `${useCaseSpec(id)!.hint}\n\nIts tests are added (if missing) and turned on, the other tests turned off (not deleted), and the optimizer's goals set.`, yes: 'Set up' }).then((yes) => { if (yes) applyUseCase(id); });
        }}>
          <option value="" disabled>Choose…</option>
          {USE_CASES.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
        </select>
      </div>
      <div className="jm-row" title="When the optimizer stops making progress inside your ranges, it widens them step by step (×2, ×3, ×4, ×5, ×10…) up to this, and keeps trying. Points it moves outside your ranges widen those ranges.">
        <span className="muted">Max widening</span>
        <select value={loop.maxWiden} onChange={(e) => setMaxWiden(Number(e.target.value))} disabled={loop.running}>
          {WIDEN_CHOICES.map((v) => <option key={v} value={v}>{widenLabel(v)}</option>)}
        </select>
      </div>
      <div className="jm-row" title="Each round's move is driven through the tests at full size, then half, a quarter… down to this; the best is kept (when better than not moving). Smaller steps take a drive each but can find a gain where the bigger ones make it worse.">
        <span className="muted">Smallest step</span>
        <select value={loop.minStep} onChange={(e) => setMinStep(Number(e.target.value))} disabled={loop.running}>
          {MIN_STEP_CHOICES.map((v) => <option key={v} value={v}>{stepLabel(v)} of the move ({Math.round(Math.log2(1 / v)) + 1} drives a round)</option>)}
        </select>
      </div>
      <div className="jm-row" title="After each round's steps, the optimizer also tries small changes around the kept design and drives them through the tests (several at once), keeping one when it really lowers the score. The changes get larger after a success and smaller after a miss. They stay within your ranges (as widened) and the characteristic limits. More tries find more but make each round longer.">
        <span className="muted">Driving search</span>
        <select value={loop.driveTries} onChange={(e) => setDriveTries(Number(e.target.value))} disabled={loop.running}>
          {DRIVE_TRIES_CHOICES.map((v) => <option key={v} value={v}>{v ? `${v} tries a round` : 'Off'}</option>)}
        </select>
      </div>
      <div className="jm-row" title="What the driving search moves. Points: one coordinate at a time (a few at once). Assemblies: several points together — the upright, an arm's inner pivots, the tie rod or the damper moved as a whole, or a twist that turns one angle (caster, kingpin inclination, an arm's side-view angle). Characteristics: one characteristic changed (camber gain, roll center, caster…) and the others held, with a step and a direction learned per characteristic (kept with the project). Both: some tries of each (the default).">
        <span className="muted">Search moves</span>
        <select value={loop.searchMoves} onChange={(e) => setSearchMoves(e.target.value as typeof loop.searchMoves)} disabled={loop.running || !loop.driveTries}>
          {SEARCH_MOVES_CHOICES.map((v) => <option key={v} value={v}>{v === 'both' ? 'Both (points, assemblies, characteristics)' : v === 'points' ? 'Points' : v === 'characteristics' ? 'Characteristics (one changed, the rest held)' : 'Assemblies'}</option>)}
        </select>
      </div>
      {(loop.searchMoves === 'both' || loop.searchMoves === 'characteristics') && loop.driveTries > 0 && <HeldLearningRow busy={loop.running} />}
      <div className="jm-row" title="Lap tests (planned speeds) are scored on how long the car took as driven. The weight is how much time counts against the grip reserve — 0: time ignored; 1: 1 % faster ≈ 1 point; higher: time counts more. A Fail still rules a setup out (100 points); warnings cost nothing; of the ride only bump-stop time counts a little (bouncing and sliding show in the time).">
        <span className="muted">Time weight</span>
        <input className="value-input small" type="number" min={0} step={0.5} value={timeWeightOf(vo.goals)} disabled={loop.running}
          onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v >= 0) setTimeGoal({ on: true, weight: { ...timeGoal.weight, text: String(v), value: v } }); }} />
        <span className="muted small-text">lap tests · 0 = time ignored · 1: 1 % faster = 1 point</span>
      </div>
      <div className="jm-row" title="G5: when a move is judged, what a goal off by one step (its tolerance: how near counts as met) counts as, in percent of the tests' time. 1: a step = 1 % (the default). More: the goals count more against the time; less: the time counts more. Saved with the project.">
        <span className="muted">Goals against time</span>
        <input className="value-input small" type="number" min={0} step={0.25} value={loop.goalRate} disabled={loop.running} aria-label="Goals against time"
          onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v >= 0) setGoalRate(v); }} />
        <span className="muted small-text">% of the time a goal step counts as (1 = the default)</span>
      </div>
      <div className="jm-row" title="G5: the points step stops once three of its passes together took less than this share off the cost (it had gone on for 25 passes, the last 20 taking 0.1 % off at 17 s each). 0: every pass. Saved with the project.">
        <span className="muted">Points step stops at</span>
        <input className="value-input small" type="number" min={0} step={0.1} value={loop.flatStop} disabled={loop.running} aria-label="Points step stops at"
          onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v >= 0) setFlatStop(v); }} />
        <span className="muted small-text">% gained over 3 passes (0.5 = the default; 0 = every pass)</span>
      </div>
      <div className="jm-row" title="Round 45: the driving search draws this many times its near tries and drives those a model learned from this run's drives thinks best (each still driven, and kept only when its drive is better). It starts once 24 of the run's tries have passed. 0 or 1: off, every try drawn is driven. Saved with the project.">
        <span className="muted">Learned picks</span>
        <input className="value-input small" type="number" min={0} max={8} step={1} value={loop.learnPool} disabled={loop.running} aria-label="Learned picks"
          onChange={(e) => { const v = Math.round(Number(e.target.value)); if (Number.isFinite(v) && v >= 0 && v <= 8) setLearnPool(v); }} />
        <span className="muted small-text">× the near tries drawn, the best by the model driven (3 = the default; 0 = off)</span>
      </div>
      <div className="jm-row" title="Round 46: the driving search drives its tries first with this round's plan and no driver's search (about 3× quicker a drive; for small moves most give the very lap a full drive would), then drives this many of the best in full: only those can be kept. It saves time when the tries outnumber the workers (4 workers: 15 % in the trial; 12: none, a batch is one wave either way). 0: off. Saved with the project.">
        <span className="muted">Screen first</span>
        <input className="value-input small" type="number" min={0} max={12} step={1} value={loop.screenFull} disabled={loop.running} aria-label="Screen first"
          onChange={(e) => { const v = Math.round(Number(e.target.value)); if (Number.isFinite(v) && v >= 0 && v <= 12) setScreenFull(v); }} />
        <span className="muted small-text">best screened tries driven in full a batch (0 = off, the default; helps with few workers)</span>
      </div>
      <div className="jm-row" title="Round 47: each round, before its batches, the driving search screens many designs around the kept one with the round's plan and no driver's search: each point coordinate alone, both ways, at three sizes; then mixed moves of those that changed the score, spread evenly; then a model learned from those screened picks more. The best this many are driven in full: only those can be kept. 0: off. Saved with the project.">
        <span className="muted">Wide screen</span>
        <input className="value-input small" type="number" min={0} max={48} step={1} value={loop.wideFull} disabled={loop.running} aria-label="Wide screen"
          onChange={(e) => { const v = Math.round(Number(e.target.value)); if (Number.isFinite(v) && v >= 0 && v <= 48) setWideFull(v); }} />
        <span className="muted small-text">best of a round's wide screen driven in full (0 = off)</span>
      </div>
      <div className="jm-row" title="Round 48: after a round, a point coordinate left at an end of its range has that end moved out by this share of its first span, so the next round has room past it — up to Max widening (×5 = ±125 mm on a ±25 mm range; My ranges only: none). The stored ranges grow, and the log says which. The widening of every range when progress stalls stays. 0: off. Saved with the project.">
        <span className="muted">Grow a range at its end</span>
        <input className="value-input small" type="number" min={0} max={200} step={10} value={loop.growEnds} disabled={loop.running} aria-label="Grow a range at its end"
          onChange={(e) => { const v = Math.round(Number(e.target.value)); if (Number.isFinite(v) && v >= 0 && v <= 200) setGrowEnds(v); }} />
        <span className="muted small-text">% of its span a round (0 = off, the default; 50 = half its span)</span>
      </div>
      <div className="jm-row" title="Round 48: Improve runs this many starts from the same design side by side, each with its own search seed (each a copy of the app of its own, using the computer's idle cores), and keeps the best; the others that differ most are offered after. More starts take more memory and, once the cores are busy, more time. 1: one start. Saved with the project.">
        <span className="muted">Starts at once</span>
        <input className="value-input small" type="number" min={1} max={8} step={1} value={loop.starts} disabled={loop.running} aria-label="Starts at once"
          onChange={(e) => { const v = Math.round(Number(e.target.value)); if (Number.isFinite(v) && v >= 1 && v <= 8) setStarts(v); }} />
        <span className="muted small-text">from the same design, each its own search seed; the best kept (1 = one start)</span>
      </div>
    </div>
  );
}

/** Round 39: the tests ticked to optimize on (while it runs, those it runs on). */
function useOptimizeTests(): TestDesign[] {
  const running = useLoop((s) => s.running);
  const scope = useLoop((s) => s.scope);
  const picked = useLoop((s) => s.picked);
  const tests = useApp((s) => s.tests);
  const active = useActiveTest();
  return useMemo(() => (running
    ? tests.filter((t) => (scope === 'test' ? t === active : scope === 'all' ? t.enabled !== false : scope.includes(t.id)))
    : pickedTests(tests, picked)), [running, scope, picked, tests, active]);
}
const idsOf = (tests: readonly TestDesign[]) => tests.map((t) => t.id);
/** Tests in a few words, for a button. */
const testsText = (tests: readonly TestDesign[]) => (tests.length === 1 ? tests[0]!.name : `${tests.length} tests`);

/** Round 39: which tests to optimize on, each ticked or not. */
function TestTicks({ on, disabled }: { on: TestDesign[]; disabled: boolean }) {
  const tests = useApp((s) => s.tests);
  const pick = (picked: string[]) => useLoop.setState({ picked });
  return (
    <fieldset className="test-ticks" disabled={disabled}>
      <legend>Optimize on</legend>
      {tests.map((t) => (
        <label key={t.id} className="check-label">
          <input type="checkbox" checked={on.includes(t)} onChange={(e) => pick(idsOf(tests.filter((x) => (x === t ? e.target.checked : on.includes(x)))))} />
          <span>{t.name}</span><TestStatus test={t} />
        </label>
      ))}
      {tests.length > 1 && (
        <div className="jm-row">
          <button className="chip" disabled={on.length === tests.length} onClick={() => pick(idsOf(tests))}>All</button>
          <button className="chip" disabled={!on.length} onClick={() => pick([])}>None</button>
          <button className="chip" title="Those run on the design as it is now" onClick={() => pick(idsOf(tests.filter((t) => currentResult(t.id))))}>The ones run</button>
        </div>
      )}
    </fieldset>
  );
}

/** On the Tests tab: the way to the tests' optimizer, and what it is doing. */
function OptimizeLink() {
  const loop = useLoop();
  const on = useOptimizeTests();
  const liveOn = usePlayback((s) => s.liveOnOptimize);
  return (
    <div className="jm-row optimize-link">
      {loop.running && <span className="muted small-text">{liveOn ? 'The car drives in the view as each design is tried.' : 'Live: Optimize is off, so the drives aren’t shown.'}</span>}
      {loop.running && <button className="chip" onClick={() => loop.cancel?.()} title="Stop the optimizer (it keeps the best design so far)">■ Stop</button>}
      <button className="wide-btn" onClick={() => openOptimizeSettings('tests')} title={`The tests’ optimizer (Optimize tab)${on.length ? `, on ${named(idsOf(on).map((id) => on.find((t) => t.id === id)!.name))}` : ''}: until they pass, then quicker. Any test can be ticked or unticked there.`}>
        {loop.running ? <><span className="spinner" /> Optimizing{loop.round ? `, round ${loop.round}` : ''}: show it</> : on.length ? `Optimize the car on ${testsText(on)}…` : 'Optimize the car on the tests…'}
      </button>
    </div>
  );
}

/** Round 38: the Optimize tab's Tests side: which test, then its run. */
export function TestsOptimizeRun() {
  const tests = useApp((s) => s.tests);
  const test = useActiveTest() ?? tests[0];
  if (!test) return <section className="panel"><p className="muted">No tests yet: add one in the <button className="link-btn" onClick={() => switchWorkspace('tests')}>Tests</button> tab.</p></section>;
  return (
    <div className="inspector optimize-panel">
      <OptimizeSection test={test} />
    </div>
  );
}

/** The design as it is now (the loop has applied its rounds): what of it is outside its usual range. */
const outsideNow = () => { const { problem } = buildVehicleProblem(useApp.getState()); return outsideOfCar(problem, Object.fromEntries(Object.entries(problem.designs).map(([r, d]) => [r, d!.geometry]))); };
/** On the ticked tests: until they pass, improve, explore wider ranges. `test`: the active one. */
function OptimizeSection({ test }: { test: TestDesign }) {
  const loop = useLoop();
  const inScope = useOptimizeTests();
  const scope: Scope = idsOf(inScope);
  const vo = useApp((s) => s.vehicleOptimizer);
  const results = useRun((s) => s.results);
  // Round 18, S1: every unlocked coordinate is free (and the adjustments freed).
  const free = Object.keys(freeVehicleRanges(useApp.getState()).ranges).length;
  const useCase = useApp((s) => s.useCase);
  // Speeds as maximums: score on time too (the Test time goal; its weight: how much time counts).
  const timeGoal = goalOf(vo.goals, 'testTime') ?? newRow('testTime', undefined, false);
  const runs = inScope.map((t) => results[t.id]?.result).filter((x): x is TestRun => !!x);
  const known = runs.length === inScope.length && inScope.length > 0;
  const failing = !known || runs.some((r) => !r.passed);
  // Fails that geometry can't change (no drive / brakes, beyond the tires, steering lock, rollover) aren't worth optimizing.
  const fixable = !known || runs.some((r) => r.segments.some((s) => !s.impossible && s.findings.some((f) => f.severity === 'fail' && !isUnfixable(f))));
  const testRunning = useRun((s) => s.running);
  const busy = loop.running || testRunning;
  const many = inScope.length > 1;
  // The score graph's time so far, while the loop runs (once a second).
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!loop.running) return;
    const tick = () => setElapsed((performance.now() - useLoop.getState().startedAt) / 1000);
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [loop.running]);
  return (
    <Section title="Optimize">
      <TestTicks on={inScope} disabled={loop.running} />
      {loop.splitOffer && !loop.running && (
        <div className="hint" style={{ borderLeft: '3px solid var(--accent)', paddingLeft: 8 }}>
          <b>Separate the front and rear designs?</b> One round with the rear free{loop.splitOffer.from === 'snapshot' ? `, starting from the snapshot “${loop.splitOffer.snapshotName}”'s rear,` : ', starting from the current design,'} made {many ? 'the tests' : 'the test'} faster: {fmt(loop.splitOffer.before, 2)} → <b>{fmt(loop.splitOffer.after, 2)} s</b>. The rear then has its own points (and optimizer ranges); undo puts it back.
          <div className="jm-row">
            <button className="chip on" onClick={() => acceptSplit()}>Separate them</button>
            <button className="chip" onClick={() => useLoop.setState({ splitOffer: null })}>Keep as is</button>
          </div>
        </div>
      )}
      <p className="small-text opt-summary">
        Free coordinates and adjustments (<button className="link-btn" onClick={() => goToFreeValues('vehicle')} title="Picked under the locks in Whole car → Locks">Whole car → Locks</button>): <b>{free || 'none: everything is locked'}</b>
        {' · '}use case: <b>{useCase ? useCaseSpec(useCase)?.label ?? useCase : 'none'}</b> · widening up to <b>{widenLabel(loop.maxWiden)}</b> · steps down to <b>{stepLabel(loop.minStep)}</b> · driving search <b>{loop.driveTries ? `${loop.driveTries} tries a round${loop.searchMoves === 'both' ? '' : `, ${loop.searchMoves} only`}` : 'off'}</b>
        {inScope.some(plannedSpeeds) && <> · time weight <b>{timeWeightOf(vo.goals)}</b></>}
      </p>
      {!loop.running && !inScope.length && <p className="hint">Tick a test above to optimize on it.</p>}
      {!loop.running && inScope.length > 0 && (
        <div className="jm-row">
          {failing && fixable && <button className="wide-btn primary" disabled={busy || !inScope.length} onClick={() => void optimizeTests(scope, test, 'pass')} title="Optimize, apply, re-run, until it passes; widens the ranges when it stops making progress">▶ Optimize the car on {testsText(inScope)} until {many ? 'they pass' : 'it passes'}</button>}
          {(!failing || !known) && <button className="wide-btn primary" disabled={busy || !inScope.length} onClick={() => void optimizeTests(scope, test, 'improve')} title={timeGoal.on ? 'Faster (the test time) and lower grip use everywhere (priority-weighted; failing segments get extra weight)' : 'Lower grip use everywhere (priority-weighted; failing segments get extra weight)'}>▶ Improve the car on {testsText(inScope)} ({timeGoal.on ? 'faster, more grip reserve' : 'more grip reserve'})</button>}
          <button className="wide-btn" disabled={busy || !inScope.length} onClick={() => void exploreRanges(scope, test)} title="One run with the ranges widened to the maximum; shows the result before using it">Preview wider ranges</button>
        </div>
      )}
      <RunWith tab="tests" rules="the tests’ pass rules" />
      <WaySetting tests />
      {!loop.running && <WayInRun which="tests" />}
      {failing && !fixable && (
        <p className="hint warn-text">These failures can't be fixed by moving suspension points (no powered / braked wheels, more than the tires can give, or too tight for the steering): change the corner or steering settings, the test, or the tires.</p>
      )}
      <RateTuning test={test} busy={busy} />
      <BrakeLadderBox busy={busy} />
      <TireChoiceBox test={test} busy={busy} />
      {loop.running && (
        <div className="jm-row">
          <span className="run-line"><span className="spinner" /> {loop.rateProgress
            ? `Springs & dampers: try ${loop.rateProgress.evaluation} of ${loop.rateProgress.budget} · best score ${fmt(loop.rateProgress.best, 2)}`
            : loop.mode === 'explore' ? `Exploring (ranges ×${loop.widen})…` : `Round ${loop.round}${loop.widen > 1 ? ` · ranges ×${loop.widen}` : ''}…`}</span>
          <button className="chip" onClick={() => loop.cancel?.()} title="Stop (rate tuning keeps the best found so far)">■ Stop</button>
        </div>
      )}
      {loop.running && loop.roundProgress && <RoundBar progress={loop.roundProgress} />}
      {loop.running && loop.roundProgress && (() => { const e = estimateText(loop.roundTimes, loop.round, loop.roundProgress.part); return e ? <p className="small-text muted round-estimate">{e}</p> : null; })()}
      {loop.running && loop.limitAsk && <LimitAskBox ask={loop.limitAsk} />}
      {(loop.mode === 'pass' || loop.mode === 'improve') && loop.trace.length > 0 && <ScoreGraph points={loop.trace} {...(loop.running ? { now: elapsed } : {})} />}
      {loop.mode === 'improve' && <StartsBox />}
      {(loop.mode === 'pass' || loop.mode === 'improve') && <TryTree />}
      {(loop.mode === 'pass' || loop.mode === 'improve') && loop.moves.length > 0 && <MoveResponse moves={loop.moves} />}
      {loop.log.length > 0 && <ol className="loop-log">{loop.log.map((l, i) => <li key={i} className="small-text"><Local text={l} /></li>)}</ol>}
      {loop.outcome === 'passed' && <p className="small-text ok-text">✓ Passes now. Each applied round can be undone (Ctrl+Z).</p>}
      {loop.outcome === 'improved' && <p className="small-text ok-text">Done improving. Each applied round can be undone (Ctrl+Z).</p>}
      {loop.outcome === 'stopped' && <p className="small-text muted">Stopped.</p>}
      {(loop.outcome === 'stuck' || loop.outcome === 'error' || loop.outcome === 'improved') && loop.explanation.map((x) => <p key={x} className={`small-text ${loop.outcome === 'improved' ? 'muted' : 'warn-text'}`}>{x}</p>)}
      {!loop.running && loop.outcome && loop.outcome !== 'error' && loop.mode !== 'explore' && <OutsideUsual of={loop.log} find={outsideNow} />}
      {loop.exploration && (
        <div className="opt-result">
          <div className="locks-head">Wider ranges (preview)</div>
          <p className="small-text">
            Candidate {loop.exploration.candidate.passed ? (loop.exploration.candidate.severity === 'warn' ? 'passes with warnings' : 'passes') : 'still fails'}
            {' '}· score {fmt(loop.exploration.before, 2)} → <b>{fmt(loop.exploration.after, 2)}</b> (lower is better)
          </p>
          <table className="opt-table">
            <thead><tr><th>Coordinate</th><th>Now</th><th>Candidate</th><th /></tr></thead>
            <tbody>
              {loop.exploration.moves.map((m) => (
                <tr key={m.key} className={m.outside ? 'warn' : ''}>
                  <td>{m.label}</td><td className="mono">{fmt(m.before, 1)}</td><td className="mono">{fmt(m.after, 1)}</td>
                  <td className="small-text">{m.outside ? '⚠ outside your range' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="jm-row">
            <button className="wide-btn primary" disabled={loop.exploration.after >= loop.exploration.before} onClick={() => void acceptExploration()}>Use it (and widen those ranges)</button>
            <button className="wide-btn" onClick={() => useLoop.setState({ exploration: null })}>Keep my ranges</button>
          </div>
        </div>
      )}
      <details className="tire-advanced">
        <summary>What matters most for {many ? 'these tests' : 'this test'}</summary>
        <SensitivityReport
          build={() => buildVehicleProblem(useApp.getState(), { caseSource: testsSource(scope) })}
          current={useApp.getState().geom} what="the goals' total miss (the tests' pass rules and the goals that are on)"
        />
      </details>
    </Section>
  );
}

/** Tire choice: rank candidate tire sizes on the tests in scope (a .tir approximated at each size). */
function TireChoiceBox({ test, busy }: { test: TestDesign; busy: boolean }) {
  const tc = useTireChoice();
  const scope: Scope = idsOf(useOptimizeTests());
  const [own, setOwn] = useState('');
  const set = (patch: Partial<typeof tc.settings>) => useTireChoice.setState({ settings: { ...tc.settings, ...patch } });
  const toggle = (z: string) => useTireChoice.setState({ picked: tc.picked.includes(z) ? tc.picked.filter((x) => x !== z) : [...tc.picked, z] });
  const texts = [...tc.picked, ...own.split(/[\n,;]+/)];
  const n = texts.filter((t) => t.trim()).length;
  const cur = currentTire(useApp.getState() as never, tc.settings.axle === 'rear' ? 'rear' : 'front');
  return (
    <details className="tire-advanced rate-tuning">
      <summary>Tires (choose a size)</summary>
      <Hint>Tries other tire sizes on the ticked tests and ranks them. A loaded .tir is approximated at each size (its nominal load, radius and width scaled; the further from the measured size, the rougher); the generic model only changes when both axles do. The tire + wheel's estimated weight counts (unsprung). Now: {cur.text}.</Hint>
      <div className="jm-row">
        <span className="muted">Axle</span>
        <select value={tc.settings.axle} onChange={(e) => set({ axle: e.target.value as TireAxleChoice })}>
          <option value="both">both</option><option value="front">front</option><option value="rear">rear</option>
        </select>
        <label className="check-label"><input type="checkbox" checked={tc.settings.rimsMayChange} onChange={(e) => set({ rimsMayChange: e.target.checked })} /> other rim sizes</label>
        <label className="check-label" title="Run the vehicle optimizer (its goals and free coordinates) for each tire before testing it: slower"><input type="checkbox" checked={tc.settings.reoptimize} onChange={(e) => set({ reoptimize: e.target.checked })} /> re-optimize geometry for each</label>
      </div>
      <div className="jm-row" title="Room around the tire: how much taller and wider than the current one it may be">
        <span className="muted">Room: taller by</span>
        <input className="value-input" style={{ width: 48 }} type="number" value={tc.settings.maxGrowDiameter} onChange={(e) => set({ maxGrowDiameter: Number(e.target.value) || 0 })} />
        <span className="muted">mm, wider by</span>
        <input className="value-input" style={{ width: 48 }} type="number" value={tc.settings.maxGrowWidth} onChange={(e) => set({ maxGrowWidth: Number(e.target.value) || 0 })} />
        <span className="muted">mm</span>
      </div>
      {TIRE_CATALOG.map((g) => (
        <div key={g.group} className="jm-row small-text">
          <span className="muted">{g.group}</span>
          {g.sizes.map((z) => <button key={z} className={`chip${tc.picked.includes(z) ? ' on' : ''}`} onClick={() => toggle(z)}>{z}</button>)}
        </div>
      ))}
      <textarea className="value-input wide-text" rows={2} placeholder="Your own sizes, one per line (e.g. 215/45R17)" value={own} onChange={(e) => setOwn(e.target.value)} />
      <div className="jm-row">
        {!tc.running
          ? <button className="wide-btn" disabled={busy || !n} onClick={() => void rankTires(testsInScope(scope, test), texts)}>▶ Rank {n} tire{n === 1 ? '' : 's'} (and the current one)</button>
          : <button className="wide-btn" onClick={() => tc.cancel?.()}><span className="spinner" /> Testing {tc.progress} · Stop</button>}
      </div>
      {tc.results.length > 0 && (
        <table className="opt-table small-text">
          <thead><tr><th>Tire</th><th>Tests</th><th title="Priority-weighted score: lower is better">Score</th><th title="Unsprung mass change per corner">kg</th><th /></tr></thead>
          <tbody>
            {tc.results.map((r) => (
              <tr key={r.text} title={localNow(r.skipped ?? r.error ?? r.model ?? '')} className={r.skipped || r.error ? 'off' : ''}>
                <td>{r.text}{r.change !== undefined && r.change > 0.2 && <span className="warn-text" title="Far from the measured tire: a rough guess"> ⚠</span>}</td>
                <td>{r.skipped ? <span className="muted"><Local text={r.skipped} /></span> : r.error ? <span className="bad-text"><Local text={r.error} /></span> : r.passed === undefined ? '—' : r.passed ? <span className="ok-text">pass</span> : <span className="bad-text">fail</span>}</td>
                <td className="mono">{r.score !== undefined ? fmt(r.score, 2) : ''}</td>
                <td className="mono">{r.massChange !== undefined ? fmt(r.massChange, 1) : ''}</td>
                <td>{!r.skipped && !r.error && !r.text.endsWith('(now)') && <button className="chip" onClick={() => applyTire(r.text)} title="Put this tire on the car (Ctrl+Z undoes)">Use</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </details>
  );
}

/** The brake ladder: size the brakes to the tests' hardest stop, keeping a reserve. */
function BrakeLadderBox({ busy }: { busy: boolean }) {
  const loop = useLoop();
  const b = useApp((s) => s.brakes);
  const setB = useApp((s) => s.setBrakes);
  const setMore = useApp((s) => s.setBrakeMoreField);
  const [last, setLast] = useState<{ changes: string[]; blocked: string[] } | null>(null);
  if (!b.on) return null;
  const axleName = (a: 'front' | 'rear') => (a === 'front' ? 'front' : 'rear');
  return (
    <details className="tire-advanced rate-tuning" open>
      <summary>Brakes (step ladder)</summary>
      <Hint>Picks the smallest brakes that still have the reserve in the hardest stop of the tests (fade included): more pistons first, larger rotors last, only rotors that fit the wheel; steps down when there is a lot to spare.</Hint>
      <FieldRows rows={[{ label: BRAKE_MORE_META.ladderReserve.label, field: b.ladderReserve, unit: '%', hint: BRAKE_MORE_META.ladderReserve.hint, onCommit: (t: string) => setMore('ladderReserve', t) }]} />
      {(b.drumF || b.drumR) && (
        <div className="jm-row" title="A drum axle stays on drums unless you allow discs here (it depends on your project).">
          {b.drumF && <label className="check-label"><input type="checkbox" checked={b.allowDiscF} onChange={(e) => setB({ allowDiscF: e.target.checked })} /> front may switch to discs</label>}
          {b.drumR && <label className="check-label"><input type="checkbox" checked={b.allowDiscR} onChange={(e) => setB({ allowDiscR: e.target.checked })} /> rear may switch to discs</label>}
        </div>
      )}
      <label className="check-label small-text"><input type="checkbox" checked={loop.sizeBrakes} onChange={(e) => setSizeBrakes(e.target.checked)} /> also inside Optimize until it passes / Improve</label>
      {!loop.running && (
        <div className="jm-row">
          <button className="wide-btn" disabled={busy} title="From the last run of every test (run them first)"
            onClick={() => { const z = sizeBrakesFrom(); setLast(z ? { changes: z.changes, blocked: z.blocked } : { changes: [], blocked: ['Run the tests first (with the brake hydraulics on).'] }); }}>
            ▶ Size the brakes from the last test runs
          </button>
        </div>
      )}
      {last && (
        <div className="small-text">
          {last.changes.length ? last.changes.map((c) => <p key={c} className="ok-text">{c}</p>) : !last.blocked.length && <p className="muted">The brakes already fit the tests with the reserve: nothing changed.</p>}
          {last.blocked.map((c) => <p key={c} className="warn-text">{c}</p>)}
          {last.changes.length > 0 && <p className="muted">Run the tests again to see the new brakes (Ctrl+Z undoes).</p>}
        </div>
      )}
      {loop.askDisc.length > 0 && (
        <div className="jm-row">
          {loop.askDisc.map((a) => (
            <button key={a} className="chip" onClick={() => { setB(a === 'front' ? { allowDiscF: true } : { allowDiscR: true }); const z = sizeBrakesFrom(); setLast(z ? { changes: z.changes, blocked: z.blocked } : null); }}>
              Allow discs on the {axleName(a)} and size again
            </button>
          ))}
        </div>
      )}
    </details>
  );
}

/**
 * Round 10, L4k: the springs, dampers and anti-roll bars tuning's settings, in the Optimize tab next to
 * the Tests optimizer's: what to tune, how far, how many tries, and whether Optimize / Improve tunes them too.
 */
export function RateTuningSettings() {
  const loop = useLoop();
  const r = loop.rates;
  const n = rateVars(useApp.getState(), r).length;
  return (
      <div className="inspector optimize-panel rate-tuning">
        <Hint>Tune rates (and Optimize / Improve when ticked below) searches these on the ride over time, each try driving every test in scope; locked values (Whole car → Locks) stay as they are. {n} rate{n === 1 ? '' : 's'} to tune now.</Hint>
        <div className="jm-row" title="What to tune. Locked values (Locks tab) stay as they are.">
          <label className="check-label"><input type="checkbox" checked={r.springs} disabled={loop.running} onChange={(e) => setRateSettings({ springs: e.target.checked })} /> springs</label>
          <label className="check-label"><input type="checkbox" checked={r.dampers} disabled={loop.running} onChange={(e) => setRateSettings({ dampers: e.target.checked })} /> dampers</label>
          <label className="check-label" title="With dampers: the knee speeds of two-stage dampers; a linear damper is tried two-stage from its own curve (high-speed rates = its rates, generic 0.1 m/s knees) and kept only if the tests score better. Dyno-curve dampers stay as they are.">
            <input type="checkbox" checked={r.knees !== false} disabled={loop.running || !r.dampers} onChange={(e) => setRateSettings({ knees: e.target.checked })} /> damper knees</label>
          <label className="check-label"><input type="checkbox" checked={r.bars} disabled={loop.running} onChange={(e) => setRateSettings({ bars: e.target.checked })} /> anti-roll bars</label>
        </div>
        <div className="jm-row">
          <span className="muted" title="Each rate is searched from its value ÷ this to × this">Range ÷/×</span>
          <select value={r.spread} disabled={loop.running} onChange={(e) => setRateSettings({ spread: Number(e.target.value) })}>
            {RATE_SPREAD_CHOICES.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          <span className="muted" title="Each try runs every test in scope, steady and over time">Tries</span>
          <select value={r.budget} disabled={loop.running} onChange={(e) => setRateSettings({ budget: Number(e.target.value) })}>
            {RATE_BUDGET_CHOICES.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </div>
        <label className="check-label small-text" title="When the geometry rounds stop helping, or the remaining failures only show over time, tune the rates too">
          <input type="checkbox" checked={r.withLoop} disabled={loop.running} onChange={(e) => setRateSettings({ withLoop: e.target.checked })} /> also inside Optimize until it passes / Improve
        </label>
      </div>
  );
}

/**
 * Round 17, R10b: the failure test: a part broken through the whole test (over time). Only the parts this car has: a
 * pushrod with a rocker layout, a bar on an axle that has one, a drive shaft on a powered corner driven through one.
 */
function BrokenPartRow({ test }: { test: TestDesign }) {
  const settings = useApp((s) => s.settings);
  const rocker = useApp(useShallow((s) => { const c = mergedCorners(s); return Object.fromEntries(CORNER_IDS.map((id) => [id, layoutOf(c[rootOf(id, s.links)].geom) === 'rocker'])) as Record<CornerId, boolean>; }));
  const seconds = useApp(useShallow((s) => { const c = mergedCorners(s); return Object.fromEntries(CORNER_IDS.map((id) => [id, !!secondOf(c[rootOf(id, s.links)].geom)])) as Record<CornerId, boolean>; }));
  const bars = useApp(useShallow((s) => ({ front: s.shared.front.antiRollBar !== 'none', rear: s.shared.rear.antiRollBar !== 'none' })));
  const has = (id: CornerId, k: BrokenKind) => k === 'pushrod' ? rocker[id] : k === 'second' ? seconds[id] : k === 'antiRollBar' ? (isFront(id) ? bars.front : bars.rear) && id.endsWith('L')
    : k === 'driveShaft' ? settings[id].powered && settings[id].drive === 'chassis' : k === 'brake' ? settings[id].brake !== 'none' : true;
  const value = test.broken ? `${test.broken.corner}:${test.broken.part}` : '';
  return (
    <tr title="Round 17: the failure test — drive the test with a part broken from its start (Ride over time only: the steady checks don’t see it). Damper: no damping on that corner. Spring: no spring, the corner sits on its bump stop. Pushrod: neither spring nor damper (the rocker carries both), the wheel goes up to its travel limit. Anti-roll bar: none on that axle. Brake: no braking on that wheel (the driver brakes the others). Drive shaft: no drive to that wheel, and with an open differential none to the other wheel of the axle either. Arms, ball joints and tie rods can’t be broken yet: the corner’s linkage would have to come apart in the model.">
      <td>Broken part</td>
      <td>
        <select value={value} onChange={(e) => updateTest(test.id, (t) => {
          const { broken: _b, ...rest } = t; void _b;
          const [corner, part] = e.target.value.split(':');
          return corner && part ? { ...rest, broken: { corner: corner as CornerId, part: part as BrokenKind } } : rest;
        })}>
          <option value="">None</option>
          {CORNER_IDS.map((id) => (
            <optgroup key={id} label={id}>
              {BROKEN_KINDS.filter((k) => has(id, k) || value === `${id}:${k}`).map((k) => <option key={k} value={`${id}:${k}`}>{id} {k === 'antiRollBar' ? (isFront(id) ? 'front anti-roll bar' : 'rear anti-roll bar') : BROKEN_LABEL[k]}</option>)}
            </optgroup>
          ))}
        </select>
        {test.broken && !test.ride && <span className="warn-text small-text"> Ride over time is off: the steady checks don’t see a broken part.</span>}
      </td>
    </tr>
  );
}

/**
 * Round 18, S6: slight randomness while optimizing — the road varied between rounds (rough patches reseeded, placed
 * bumps moved a little), never within one; a seed makes the roads repeatable.
 */
function VaryRow({ test }: { test: TestDesign }) {
  const on = !!test.vary?.on;
  const aeroOn = useApp((s) => s.aero.on);
  const rough = test.segments.some((sg) => sg.rough.on), placed = test.segments.some((sg) => sg.features.length);
  return (
    <tr title="Round 18: while optimizing (Optimize until it passes / Improve), each round from the second drives a slightly different road — every rough patch gets a new seed and every placed bump or pothole moves by up to ±2 m (at most a tenth of its segment) — so the design isn't tuned to one exact road. Never within a round: every try of a round drives the same road, and the design kept is driven again on the new road before the round compares with it. At the end the result is driven on the road as designed (the results shown) and on the last roads seen, and the log gives both scores. A seed makes the roads the same each run; blank: a new seed each run (in the log). Off by default; a plain Run always drives the road as designed.">
      <td>Vary the road</td>
      <td>
        <label className="check-label"><input type="checkbox" checked={on} onChange={(e) => updateTest(test.id, (t) => ({ ...t, vary: { ...(t.vary ?? {}), on: e.target.checked } }))} /> between optimize rounds</label>
        {on && (
          <>
            {' '}<span className="muted small-text">seed</span>{' '}
            <input className="value-input small" style={{ width: 70 }} type="number" min={0} step={1} placeholder="new each run" value={test.vary?.seed ?? ''}
              onChange={(e) => updateTest(test.id, (t) => {
                const v = e.target.value.trim() === '' ? NaN : Math.floor(Math.abs(Number(e.target.value)));
                const { seed: _s, ...rest } = t.vary ?? { on: true }; void _s;
                return { ...t, vary: Number.isFinite(v) ? { ...rest, on: true, seed: v } : { ...rest, on: true } };
              })} />
            {!rough && !placed && <span className="warn-text small-text"> No rough patches or placed bumps: no road to vary.</span>}
            <br />
            <label className="check-label" title="Round 18: each varied road also has slightly different grip — every tire's friction × 1 ± up to 3 % (the same for the whole car that round)."><input type="checkbox" checked={!!test.vary?.grip} onChange={(e) => updateTest(test.id, (t) => ({ ...t, vary: { ...(t.vary ?? { on: true }), grip: e.target.checked } }))} /> grip ± 3 %</label>
            {' '}<label className="check-label" title="Round 18: each varied road also has an overall wind — up to 4 m/s from any direction, the same over the whole test, on the car's motion through the air. Only with aero on (Aero); off by default."><input type="checkbox" checked={!!test.vary?.wind} onChange={(e) => updateTest(test.id, (t) => ({ ...t, vary: { ...(t.vary ?? { on: true }), wind: e.target.checked } }))} /> wind up to 4 m/s</label>
            {test.vary?.wind && !aeroOn && <span className="warn-text small-text"> Aero is off (Aero): no wind.</span>}
          </>
        )}
      </td>
    </tr>
  );
}

/** Round 18, S8: the test's air and track temperatures (the tires start soaked at the air's). */
function WeatherRow({ test }: { test: TestDesign }) {
  const opT = useApp((s) => s.tire.opTemperature.value);
  const disp = useDisplay();
  const w = test.weather ?? {};
  const air = w.air ?? opT, track = w.track ?? air;
  const set = (key: 'air' | 'track', text: string) => {
    const r = parseValue(text, 'temperature');
    if (!r.ok || !(r.value > -80 && r.value < 120)) return;
    updateTest(test.id, (t) => ({ ...t, weather: { ...(t.weather ?? {}), [key]: r.value } }));
  };
  const fld = (x: number) => ({ text: String(Math.round(x * 10) / 10), value: x });
  return (
    <tr title="Round 18: over time each tire's tread and inflation air warm with the friction in its patch and its rolling resistance, and cool in the air (more with speed) and on the road (over its contact patch). The tires start soaked at the air's temperature; the pressure follows the air inside by the ideal gas law (from the pressure set at its set temperature, Tire inputs), and the grip the tire's kind (Tire grip model → Grip vs temperature). Not set: the air at the tires' operating temperature (Tire inputs), the track at the air's.">
      <td>Temperatures</td>
      <td className="style-values">
        <span className="nowrap">air <ValueInput field={fld(air)} unit="°C" width={44} onCommit={(t) => set('air', t)} /> {disp.conv('°C').unit} </span>
        {' '}<span className="nowrap">track <ValueInput field={fld(track)} unit="°C" width={44} onCommit={(t) => set('track', t)} /> {disp.conv('°C').unit} </span>
        {' '}{test.weather && <button className="link-btn" onClick={() => updateTest(test.id, (t) => { const { weather: _w, ...rest } = t; void _w; return rest; })} title="Back to the tires' operating temperature for the air, the air's for the track">defaults</button>}
      </td>
    </tr>
  );
}

/** Round 16, R8: the driving styles' values (only those of the styles the test's segments use). */
function StyleValuesRow({ test }: { test: TestDesign }) {
  const used = new Set(test.segments.map((s) => styleOf(test, s)).filter(Boolean));
  if (!used.size) return null;
  const v = test.styleValues ?? DEFAULT_STYLE_VALUES;
  const setEntry = (e: DriftEntry) => updateTest(test.id, (t) => {
    const { driftEntry: _e, ...rest } = t.styleValues ?? DEFAULT_STYLE_VALUES; void _e;
    return { ...t, styleValues: { ...rest, ...(e !== 'handbrake' ? { driftEntry: e } : {}) } };
  });
  const set = (key: Exclude<keyof StyleValues, 'driftEntry'>, text: string, scale = 1) => {
    const n = Number(text.replace(',', '.'));
    if (!(n >= 0) || !Number.isFinite(n)) return;
    updateTest(test.id, (t) => ({ ...t, styleValues: { ...(t.styleValues ?? DEFAULT_STYLE_VALUES), [key]: n / scale } }));
  };
  const fld = (x: number) => ({ text: String(Math.round(x * 1000) / 1000), value: x });
  return (
    <tr title="The driving styles' values: how long the handbrake is pulled into each turn and the drift angle the driver holds through it (Drift), how much throttle is kept on while left-foot braking, as a share of the braking (Rally), how long the line-lock holds the front brakes for the burnout (Drag).">
      <td>Style values</td>
      <td className="style-values">
        {used.has('drift') && <span className="nowrap" title="How the driver starts each drift: the handbrake (the rears locked a moment), a clutch kick (a jolt of drive spins the rears) or powering over (the throttle past the rears' grip). Where the turn's steady drift can be held, the countersteer is begun with it.">into it <select className="drift-entry" value={v.driftEntry ?? 'handbrake'} onChange={(e) => setEntry(e.target.value as DriftEntry)}>{DRIFT_ENTRIES.map((k) => <option key={k} value={k}>{DRIFT_ENTRY_LABEL[k]}</option>)}</select> </span>}
        {used.has('drift') && (v.driftEntry ?? 'handbrake') === 'handbrake' && <span className="nowrap">handbrake <ValueInput field={fld(v.handbrake)} unit="s" width={44} onCommit={(t) => set('handbrake', t)} /> s </span>}
        {used.has('drift') && ' '}{used.has('drift') && <span className="nowrap" title="The drift angle the driver holds through each turn (the car's sideslip): countersteering, with the throttle setting the angle. A car without driven rears can't hold one.">drift angle <ValueInput field={fld(v.driftAngle ?? DEFAULT_STYLE_VALUES.driftAngle)} unit="°" width={44} onCommit={(t) => set('driftAngle', t)} /> ° </span>}
        {used.has('rally') && <span className="nowrap">left-foot throttle <ValueInput field={fld(v.leftFoot * 100)} unit="%" width={44} onCommit={(t) => set('leftFoot', t, 100)} /> % of the braking </span>}
        {used.has('drag') && <span className="nowrap">line-lock <ValueInput field={fld(v.lineLock)} unit="s" width={44} onCommit={(t) => set('lineLock', t)} /> s </span>}
        {' '}{test.styleValues && <button className="link-btn" onClick={() => updateTest(test.id, (t) => { const { styleValues: _v, ...rest } = t; void _v; return rest; })} title={`Back to ${DEFAULT_STYLE_VALUES.handbrake} s, ${DEFAULT_STYLE_VALUES.driftAngle}°, ${DEFAULT_STYLE_VALUES.leftFoot * 100} %, ${DEFAULT_STYLE_VALUES.lineLock} s`}>defaults</button>}
      </td>
    </tr>
  );
}

/** Springs, dampers and anti-roll bars tuned on the ride over time (Bayesian optimization): its run; settings in the Optimize tab. */
function RateTuning({ test, busy }: { test: TestDesign; busy: boolean }) {
  const loop = useLoop();
  const inScope = useOptimizeTests();
  const scope: Scope = idsOf(inScope);
  const r = loop.rates;
  const n = rateVars(useApp.getState(), r).length;
  const rideOff = !inScope.some((t) => t.ride !== false);
  return (
    <details className="tire-advanced rate-tuning" open>
      <summary>Springs &amp; dampers (ride over time)</summary>
      <p className="small-text opt-summary">Tunes <b>{rateTuningSummary(r)}</b>{' '}
        <button className="link-btn" onClick={() => openOptimizeSettings('tests', 'rates')} title="What to tune, the range, the tries, and whether Optimize / Improve tunes them too: the Optimize tab">⚙ settings…</button>
      </p>
      {!loop.running && (
        <div className="jm-row">
          <button className="wide-btn" disabled={busy || !n || rideOff} onClick={() => void tuneSpringsDampers(scope, test)}
            title="Bayesian optimization: each try runs the tests with candidate rates; a model of the results picks the next try. Your current rates are the first try, so it never ends worse.">
            ▶ Tune {n} rate{n === 1 ? '' : 's'}
          </button>
        </div>
      )}
      {rideOff && <p className="hint">Turn on Ride over time for this test to tune on it.</p>}
      <AllDamperSheets />
    </details>
  );
}

/**
 * Round 10, L4d: the optimize loop reached limits — each one allowed (ticked, widened by a fifth of its span) or
 * kept (unticked: the run stays within it from then on). The loop waits here.
 */
export function LimitAskBox({ ask, onLater }: { ask: LimitAsk; onLater?: () => void }) {
  const [on, setOn] = useState(() => new Set(ask.items.map((i) => i.key)));
  useEffect(() => { setOn(new Set(ask.items.map((i) => i.key))); }, [ask]);
  const n = ask.items.length;
  const flip = (k: string) => setOn((s) => { const t = new Set(s); if (t.has(k)) t.delete(k); else t.add(k); return t; });
  return (
    <div className="limit-ask" role="group" aria-label="Go past a limit?">
      <b>The optimizer reached {n === 1 ? 'a limit' : `${n} limits`}.</b> Tick the ones it may go past (each by a fifth of its span); the unticked ones stay as they are for the rest of this run.
      <ul>
        {ask.items.map((i) => (
          <li key={i.key}>
            <label className="check-label small-text"><input type="checkbox" checked={on.has(i.key)} onChange={() => flip(i.key)} /> {i.text}</label>
          </li>
        ))}
      </ul>
      <div className="jm-row">
        <button className="chip on" disabled={!on.size} onClick={() => answerLimitAsk(on)}>
          {on.size === n ? (n === 1 ? 'Go past it' : 'Go past all') : `Go past the ${on.size} ticked`}
        </button>
        <button className="chip" onClick={() => answerLimitAsk(new Set())}>Keep {n === 1 ? 'it' : 'all'} within</button>
        {n > 1 && <button className="link-btn small-text" onClick={() => setOn(on.size ? new Set() : new Set(ask.items.map((i) => i.key)))}>{on.size ? 'Untick all' : 'Tick all'}</button>}
        {onLater && <button className="link-btn small-text limit-later" onClick={onLater} title="Close this to look at the design; the question stays in Optimize → Tests and the status bar (click it to come back)">Look at the design first</button>}
      </div>
    </div>
  );
}

/**
 * (L4 review: the question was easy to miss) The optimize loop's limit question as a dialog over any workspace, until
 * answered or put aside (*Look at the design first*: the box in Optimize → Tests and the status bar's pill stay). While
 * it waits, the browser tab's title says so too.
 */
export function LimitAskDialog() {
  const ask = useLoop((l) => (l.running ? l.limitAsk : null));
  const later = useLoop((l) => l.limitAskLater);
  useEffect(() => {
    if (!ask) return;
    const before = document.title;
    document.title = `⏸ Waiting for you · ${before}`;
    return () => { document.title = before; };
  }, [ask]);
  if (!ask || later) return null;
  return (
    <div className="modal-backdrop">
      <div className="modal limit-ask-dialog" role="dialog" aria-label="The optimizer is waiting for you">
        <h3><span className="pulse-dot" /> The optimizer is waiting for you</h3>
        <LimitAskBox ask={ask} onLater={() => useLoop.setState({ limitAskLater: true })} />
      </div>
    </div>
  );
}

/** Round 10, L4b: how far the optimize loop's round has got (the points' optimizer, then each step driven). */
/**
 * Round 18, S4: what the driving search has learned about the characteristic-held moves (kept with the project), and
 * ↺ to forget it.
 */
function HeldLearningRow({ busy }: { busy: boolean }) {
  const l = useApp((s) => s.vehicleOptimizer.heldLearning);
  const stats = l ? Object.entries(l.stats) : [];
  const tries = stats.reduce((a, [, st]) => a + st.tries, 0);
  const leaning = stats.filter(([, st]) => st.tries >= 4 && Math.abs(st.path) >= 0.15).sort((a, b) => Math.abs(b[1].path) - Math.abs(a[1].path)).slice(0, 3);
  const text = l && l.batches
    ? [
      `${tries} held tr${tries === 1 ? 'y' : 'ies'}, ${stats.length} characteristic${stats.length === 1 ? '' : 's'}`,
      leaning.length ? `leaning ${leaning.map(([k, st]) => `${k} ${st.path > 0 ? '+' : '−'} (step ×${st.step.toFixed(1)})`).join(', ')}` : '',
      l.checked >= CHECK_MIN ? `predictions ${Math.round((l.agree / l.checked) * 100)} % right` : '',
      l.restarts && l.note ? `started anew ${l.restarts}× (last: ${l.note})` : '',
    ].filter(Boolean).join(' · ')
    : 'nothing yet: it learns from the held moves as the search runs';
  return (
    <div className="jm-row" title="The driving search learns, per characteristic, how big its held moves should be and which way has been helping (a cheap form of CMA-ES), and keeps that with the project for the next run. It starts anew by itself for other tests or designs, or when its predictions of the score keep coming out wrong.">
      <span className="muted">Learned</span>
      <span className="small-text held-learning">{text}</span>
      <button type="button" className="chip" disabled={busy || !l} onClick={() => resetHeldLearning()} title="Forget what it learned: the next run starts anew">↺ Reset</button>
    </div>
  );
}

export function RoundBar({ progress }: { progress: RoundProgress }) {
  const pct = Math.round(Math.min(1, Math.max(0, progress.part)) * 100);
  return (
    <div className="round-bar" title="This round: the points' optimizer, then each step driven through the tests">
      <div className="round-bar-track" role="progressbar" aria-label="Round progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <i style={{ width: `${pct}%` }} />
      </div>
      <span className="small-text muted">{progress.label}</span>
    </div>
  );
}

/** What the planned test asks of the powertrain (round 4, F7): a summary line and, per segment, a table. */
function PowerSummary({ r, test }: { r: TestRun; test: TestDesign }) {
  const disp = useDisplay();
  const have = useApp((s) => s.powertrain);
  const P = r.power!;
  const flat = P.powerLimited + P.gripLimited;
  const pct = (x: number) => `${fmt(P.time > 0 ? (100 * x) / P.time : 0, 0)} %`;
  const havePower = have.kind !== 'none' ? have.peakPower.value : null;
  return (
    <>
      <p className="small-text" title="Where the car accelerates flat out, what limits it: the powertrain or the tires (share of the whole test's time). Peaks: all driven wheels together.">
        {havePower !== null
          ? <>Flat out <b>{pct(flat)}</b> of the time: the powertrain limits it {pct(P.powerLimited)}, the tires {pct(P.gripLimited)}. </>
          : <>Flat out <b>{pct(flat)}</b> of the time, the tires the limit (no powertrain set: Whole car → Powertrain). </>}
        Peak at the wheels {disp.format(P.wheelPower, 'kW', 1)}, {disp.format(P.wheelTorque, 'N·m', 0)}
        {P.rpm !== undefined ? <> · engine / motor up to {fmt(P.rpm, 0)} rpm, {disp.format(P.motorTorque ?? 0, 'N·m', 0)}</> : null}.
        {' '}<span title="The power at the motor for the tires to be the limit everywhere the car accelerated flat out, at the speeds it drove (more would let it go faster on the straights, so this is a least)">
          For the tires to be the limit everywhere: <b>{disp.format(P.powerNeeded, 'kW', 0)}</b>{havePower !== null ? <> (it has {disp.format(havePower, 'kW', 0)})</> : null}.
        </span>
      </p>
      <Section title="Powertrain use by segment" open={false}>
        <table className="corner-table test-table small-text">
          <thead><tr><th>#</th><th>Segment</th><th title="Most rpm">rpm</th><th title="Most power at the wheels">Wheel power</th><th title="Most wheel torque (driven wheels together)">Wheel torque</th><th title="Share of the segment's time accelerating flat out with the powertrain the limit / the tires the limit">Power / tires</th><th title="Power at the motor for the tires to be the limit here">Needed</th></tr></thead>
          <tbody>
            {r.segments.map((s) => {
              const u = s.power;
              if (!u) return null;
              const sp = (x: number) => (u.time > 0 ? `${fmt((100 * x) / u.time, 0)} %` : '—');
              return (
                <tr key={s.index}>
                  <td>{s.index + 1}</td>
                  <td>{test.segments[s.index]?.name ?? ''}</td>
                  <td className="num">{u.rpm !== undefined ? fmt(u.rpm, 0) : '—'}</td>
                  <td className="num">{u.wheelPower > 0 ? disp.format(u.wheelPower, 'kW', 1) : '—'}</td>
                  <td className="num">{u.wheelTorque > 0 ? disp.format(u.wheelTorque, 'N·m', 0) : '—'}</td>
                  <td className="num">{u.powerLimited + u.gripLimited > 0 ? `${sp(u.powerLimited)} / ${sp(u.gripLimited)}` : '—'}</td>
                  <td className="num">{u.powerNeeded > 0 ? disp.format(u.powerNeeded, 'kW', 0) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Section>
    </>
  );
}

/**
 * Round 21, V9 (the user: "use the real value maximums that were used in the test from the real wheel's rpm at that
 * moment"): the torque and power the driveline delivered as driven — all the driven wheels together, after every gear
 * — against the driven wheels' real rpm; this test, every other test's last run (on this design), and the overall (the
 * most of all). Only what the tests used: a real car at or above the overall can drive them all as they were driven.
 */
function DriveUse({ r, test }: { r: TestRun; test: TestDesign }) {
  const disp = useDisplay();
  const tests = useApp((s) => s.tests);
  useRun((s) => s.results);
  const current = r.ride!.metrics!.driveUse!;
  const others = tests.filter((t) => t.id !== test.id).map((t) => ({ name: t.name, points: currentResult(t.id)?.ride?.metrics?.driveUse ?? [] })).filter((o) => o.points.length > 0);
  const overall = driveEnvelope([current, ...others.map((o) => o.points)]);
  const peak = (c: typeof current, k: 'torque' | 'power') => c.reduce((a, p) => (p[k] > a[k] ? p : a), c[0]!);
  const tT = peak(current, 'torque'), tP = peak(current, 'power'), oT = peak(overall, 'torque'), oP = peak(overall, 'power');
  // The table: the overall in about 20 rpm ranges, the most in each (a peak never hidden between rows).
  const per = Math.max(1, Math.ceil(overall.length / 20));
  const rows: { lo: number; hi: number; torque: number; power: number; tT: number; tP: number }[] = [];
  const mine = new Map(current.map((p) => [p.rpm, p]));
  for (let i = 0; i < overall.length; i += per) {
    const g = overall.slice(i, i + per);
    const m = g.map((p) => mine.get(p.rpm)).filter((p): p is NonNullable<typeof p> => !!p);
    rows.push({ lo: g[0]!.rpm, hi: g[g.length - 1]!.rpm, torque: Math.max(...g.map((p) => p.torque)), power: Math.max(...g.map((p) => p.power)), tT: m.length ? Math.max(...m.map((p) => p.torque)) : NaN, tP: m.length ? Math.max(...m.map((p) => p.power)) : NaN });
  }
  const at = (p: { rpm: number }) => `${fmt(p.rpm, 0)} rpm`;
  return (
    <Section title="Torque and power used, against wheel rpm" open={false}>
      <p className="small-text" title="The torque and power the driveline delivered to the road as the test was driven (the drive force each driven tire passed on, held at its grip — past it the wheel spins up — times its loaded radius, and times its tread's real speed), all the driven wheels together, against the driven wheels' rpm at that moment (their mean, as a differential's output turns). After every gear and the final drive, so the gears don't matter: a real driveline that gives at least this torque at each wheel rpm drives the tests as they were driven. Only what the tests used — no top speed asked for. Other tests: their last runs on this design (run them to add them).">
        This test: most <b>{disp.format(tT.torque, 'N·m', 0)}</b> at {at(tT)}, <b>{disp.format(tP.power / 1000, 'kW', 1)}</b> at {at(tP)}
        {others.length > 0
          ? <> · overall ({others.length + 1} tests): <b>{disp.format(oT.torque, 'N·m', 0)}</b> at {at(oT)}, <b>{disp.format(oP.power / 1000, 'kW', 1)}</b> at {at(oP)}</>
          : <span className="muted"> · run the other tests to see the overall</span>}
        . At the driven wheels, all together.
      </p>
      <DriveUseCharts overall={overall} current={current} others={others} />
      <Section title="As numbers" open={false}>
        <table className="corner-table test-table small-text">
          <thead><tr><th>Wheel rpm</th><th title="The most torque used over these rpm, of all the tests">Overall torque</th><th title="The most power used over these rpm, of all the tests">Overall power</th><th>This test</th></tr></thead>
          <tbody>
            {rows.map((x) => (
              <tr key={x.lo}>
                <td>{x.lo === x.hi ? fmt(x.lo, 0) : `${fmt(x.lo, 0)}–${fmt(x.hi, 0)}`}</td>
                <td className="num">{disp.format(x.torque, 'N·m', 0)}</td>
                <td className="num">{disp.format(x.power / 1000, 'kW', 1)}</td>
                <td className="num">{Number.isFinite(x.tT) ? `${disp.format(x.tT, 'N·m', 0)}, ${disp.format(x.tP / 1000, 'kW', 1)}` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    </Section>
  );
}

/**
 * Round 18, S12: a test whose times hang on the tires' temperature (its own weather, a line-lock, or Vary the road),
 * driven over time with no kind of tire set on an axle: the tires grip the same at any temperature, so the results say
 * so and link to where the kind is chosen.
 */
function TireKindNote({ test }: { test: TestDesign }) {
  // (Round 24, W13: each corner's Tire model node's.)
  const tires = useApp((s) => s.tires);
  const unset = CORNER_IDS.filter((id) => tireOf(tires, id).compound === 'none');
  if (!test.ride || !unset.length) return null;
  const warm = !!test.weather && (test.weather.air !== undefined || test.weather.track !== undefined);
  const lineLock = test.segments.some((s) => styleOf(test, s) === 'drag');
  if (!warm && !lineLock && !test.vary?.on) return null;
  const why = [warm && 'its weather', lineLock && 'the line-lock', test.vary?.on && 'Vary the road'].filter(Boolean) as string[];
  const whyText = why.length > 1 ? `${why.slice(0, -1).join(', ')} and ${why[why.length - 1]}` : why[0];
  return (
    <p className="small-text muted" title="Round 18: the tires' grip follows their tread temperature only for a kind of tire (slick, street, …). With None the grip is the model's at any temperature: cold tires don't grip less, and a burnout doesn't help.">
      The tires grip the same at any temperature here ({whyText} would change that): the kind of tire isn&rsquo;t set{unset.length === 4 ? '' : ` on ${unset.join(', ')}`}. Choose one under <TireGripLink>Tire grip model → Grip vs temperature</TireGripLink>.
    </p>
  );
}
