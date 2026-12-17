/**
 * Compare (R9): the cars compared run in the current app on all their sets of tests — every car on every
 * test any of them has — so they are always comparable (a snapshot's saved scores are shown beside them as
 * its "last run"). A test several sets have (the same track: segments, speeds, options) is run once per car.
 * Round 10, L5e: as many cars as are ticked — the current design and any snapshots, or only snapshots.
 */
import { create } from 'zustand';
import { useApp, pickDesign, type AppState, type DesignState } from './store';
import { buildVehicleProblem, runTestJob } from './optimizer';
import { planOption, segmentSpec, driverSpeedOf, type TestDesign } from './tests';
import { POOL_SIZE, runLimited } from './workerPool';
import { withDesign } from './designOverride';
import { serializeProject, modelSnapshot } from './project';
import type { TestRun } from '../core/tests/run';
import { CURRENT, type ComparedCar } from './snapshots';

/**
 * One test row of the comparison: the track, and each car's own copy of it (by car id) — the cars whose tests have
 * it (`from`). Every car runs it as `test` (the first one's copy).
 */
export interface CompareTest { key: string; name: string; from: string[]; test: TestDesign; tests: Record<string, TestDesign> }

/** What makes two tests the same track (not their id, name, rank or whether they are ticked). */
const trackOf = (t: TestDesign) => {
  const { id: _i, name: _n, rank: _r, enabled: _e, segments, ...rest } = t;
  return canonical({ ...rest, segments: segments.map(({ id: _s, ...sg }) => sg) });
};
/** A short hash of a string (FNV-1a, 32 bits). */
const hashOf = (s: string) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(36); };
/** JSON with the keys sorted (a test read back from a file may list them in another order); undefined left out. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

/** The tests to compare on: the enabled tests of each car's design (by car id, in order), one row for a track several have. */
export function compareTests(sets: { id: string; tests: TestDesign[] }[]): CompareTest[] {
  const rows: CompareTest[] = [];
  const tracks = new Map<CompareTest, string>();
  for (const { id, tests } of sets) {
    for (const t of tests.filter((x) => x.enabled !== false)) {
      const track = trackOf(t);
      const same = rows.find((r) => !r.tests[id] && tracks.get(r) === track);
      if (same) { same.tests[id] = t; same.from.push(id); if (!same.name.split(' / ').includes(t.name)) same.name = `${same.name} / ${t.name}`; continue; }
      // Keyed by the track (and which copy of it, if a design has it twice), not the car whose it is first: the runs,
      // pins and the row picked stay with it as other cars are ticked or unticked.
      const h = hashOf(track);
      const key = `${h}#${rows.filter((r) => r.key.startsWith(`${h}#`)).length}`;
      const row: CompareTest = { key, name: t.name, from: [id], test: t, tests: { [id]: t } };
      rows.push(row);
      tracks.set(row, track);
    }
  }
  return rows;
}
/** The cars' sets of tests: the current design's are the app's, and so are a car profile's (it has none of its own). */
export const testSets = (cars: ComparedCar[], appTests: TestDesign[]) => cars.map((c) => ({ id: c.id, tests: c.snap && c.snap.source !== 'profile' ? c.snap.design.tests : appTests }));

/** A design value that differs: where it is (readable path) and its text in each design. */
export interface DesignDiff { path: string; a: string; b: string }
/** Not the car: file bookkeeping, the optimizer setups, locks, the wizard, held dimensions, the sweep settings. */
const NOT_THE_CAR = new Set(['format', 'formatVersion', 'appVersion', 'name', 'savedAt', 'units', 'activeCorner', 'optimizer', 'vehicleOptimizer', 'locks', 'wizardLocks', 'setupStatus', 'dimensions', 'motion', 'presetId', 'tests', 'results', 'base']);
/** Containers left out of the paths (they only group values). */
const SILENT = new Set(['fields']);

/** The model's values that differ between two designs (their files' model parts compared value by value). */
export function designDifferences(a: DesignState, b: DesignState): DesignDiff[] {
  const fa = serializeProject(a, '', { tests: false }) as unknown as Record<string, unknown>;
  const fb = serializeProject(b, '', { tests: false }) as unknown as Record<string, unknown>;
  const out: DesignDiff[] = [];
  const isField = (v: unknown): v is { text?: string; value?: number } => typeof v === 'object' && v !== null && !Array.isArray(v) && 'value' in v && ('text' in v || Object.keys(v).length <= 2);
  const show = (v: unknown): string => (v === undefined ? '—' : isField(v) ? (v.text?.trim() ? v.text : String(v.value)) : typeof v === 'object' && v !== null ? JSON.stringify(v).slice(0, 60) : String(v));
  // Object.is: a blank value (NaN, e.g. a rim width left to the tire size) is the same as another blank one.
  const same = (x: unknown, y: unknown) => (isField(x) && isField(y) ? Object.is(x.value, y.value) || x.value === y.value : JSON.stringify(x) === JSON.stringify(y));
  const walk = (x: unknown, y: unknown, path: string[]) => {
    if (same(x, y)) return;
    const objs = typeof x === 'object' && x !== null && typeof y === 'object' && y !== null && !isField(x) && !isField(y) && Array.isArray(x) === Array.isArray(y);
    if (objs) {
      const keys = [...new Set([...Object.keys(x as object), ...Object.keys(y as object)])];
      for (const k of keys) walk((x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k], SILENT.has(k) ? path : [...path, k]);
      return;
    }
    out.push({ path: path.join(' › '), a: show(x), b: show(y) });
  };
  for (const k of [...new Set([...Object.keys(fa), ...Object.keys(fb)])]) if (!NOT_THE_CAR.has(k)) walk(fa[k], fb[k], [k]);
  return out;
}

interface CompareState {
  /** The cars these runs are for (carsKey), or null before any run. */
  carsKey: string | null;
  running: boolean;
  done: number;
  total: number;
  /** Runs by `${row key}|${car id}`. */
  runs: Record<string, TestRun>;
  /** Round 15, Q7: the design each run was of, by the same key (`carPrint`): a run counts while its car is unchanged. */
  ranWith: Record<string, string>;
  rows: CompareTest[];
  error: string | null;
  /** The current design they ran on (stale once it changes). */
  from: DesignState | null;
  cancel: (() => void) | null;
}
export const useCompare = create<CompareState>(() => ({ carsKey: null, running: false, done: 0, total: 0, runs: {}, ranWith: {}, rows: [], error: null, from: null, cancel: null }));
export const runKey = (row: CompareTest, car: string) => `${row.key}|${car}`;

/** The app state with a car's design in place of the current one (the sliders and settings as they are). */
const stateFor = (s: AppState, car: ComparedCar): AppState => (car.snap ? withDesign(s, car.snap.design) : s);

/** The current design's model as it is (a short hash of it), worked out again only when a part of the design changed. */
let printMemo: { parts: unknown[]; print: string } | null = null;
export function currentPrint(s: AppState = useApp.getState()): string {
  const d = pickDesign(s);
  const parts = Object.values(d);
  if (printMemo && printMemo.parts.length === parts.length && printMemo.parts.every((x, i) => x === parts[i])) return printMemo.print;
  printMemo = { parts, print: hashOf(modelSnapshot(d)) };
  return printMemo.print;
}
/**
 * Round 15, Q7: which design a car's run is of — another design's never changes (its id), the current one's is its
 * model now. (The test is in the row's key: its track.)
 */
export const carPrint = (car: ComparedCar, s: AppState = useApp.getState()) => (car.snap ? `snap:${car.snap.id}` : `current:${currentPrint(s)}`);
/** A run kept for a row and car that is still of that car as it is. */
export function keptRun(row: CompareTest, car: ComparedCar, st: Pick<CompareState, 'runs' | 'ranWith'> = useCompare.getState()): TestRun | undefined {
  const k = runKey(row, car.id);
  const r = st.runs[k];
  return r && st.ranWith[k] === carPrint(car) ? r : undefined;
}

/**
 * Run the cars compared on every row's test (the row's first copy). The current design alone: its own enabled tests.
 * Round 15, Q7: only the runs missing — a row and car with no run of the car as it is (`have` says which it has, the
 * Tests tab's up-to-date results counted) — unless `all`; the runs kept stay.
 */
export async function runCompare(cars: ComparedCar[], opts: { all?: boolean; have?: (row: CompareTest, car: ComparedCar) => boolean } = {}): Promise<void> {
  useCompare.getState().cancel?.();
  const s = useApp.getState();
  const rows = compareTests(testSets(cars, s.tests));
  const have = opts.have ?? ((row: CompareTest, car: ComparedCar) => !!keptRun(row, car));
  const jobs = rows.flatMap((row) => cars.filter((car) => opts.all || !have(row, car)).map((car) => ({ row, car, test: row.test, print: carPrint(car, s) })));
  let stopped = false;
  const cancels = new Set<() => void>();
  useCompare.setState({ carsKey: cars.map((c) => c.id).join('|'), running: jobs.length > 0, done: 0, total: jobs.length, rows, error: null, from: pickDesign(s), cancel: () => { stopped = true; for (const c of cancels) c(); } });
  if (!jobs.length) return;
  const problems = Object.fromEntries(cars.map((car) => [car.id, buildVehicleProblem(stateFor(s, car)).problem]));
  try {
    await runLimited(jobs, POOL_SIZE, async ({ row, car, test, print }) => {
      const job = runTestJob(problems[car.id]!, test.segments.map((sg) => segmentSpec(sg, test)), {
        onFail: test.onFail, speedLimits: true, ride: test.ride !== false, handling: test.ride !== false && test.handling !== false, driverSpeed: driverSpeedOf(test), ...planOption(test),
      });
      cancels.add(job.cancel);
      try {
        const r = await job.done;
        if (!stopped) useCompare.setState((st) => ({ runs: { ...st.runs, [runKey(row, car.id)]: r }, ranWith: { ...st.ranWith, [runKey(row, car.id)]: print }, done: st.done + 1 }));
      } catch (e) {
        if (!stopped) useCompare.setState((st) => ({ error: `${test.name} (${car.id === CURRENT ? 'current' : car.label}): ${e instanceof Error ? e.message : String(e)}`, done: st.done + 1 }));
      } finally { cancels.delete(job.cancel); }
    }, () => stopped);
  } finally {
    useCompare.setState({ running: false, cancel: null });
  }
}
