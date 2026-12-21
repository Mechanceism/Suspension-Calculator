/**
 * Tune springs, dampers and anti-roll bars on the tests driven over time (Phase B), by Bayesian
 * optimization (search.ts): each evaluation runs every test with the candidate rates (steady states and
 * the ride), scores it (tests/score.ts, priority-weighted) and the Gaussian process picks the next
 * candidate. Rates are searched on a log scale (a spring twice as stiff is as far as one half as stiff).
 * The current design is the first candidate, so the result is never worse than where it started.
 */
import type { CornerId } from '../vehicle/vehicle';
import type { VehicleProblem } from './vehicle';
import { runTest, type TestRun, type TestSegmentSpec, type PlanStart } from '../tests/run';
import { testScore } from '../tests/score';
import { BayesOpt } from './search';
import { runStepsSync, type Steps } from './leastSquares';

/** R5d: the knees too (shaft speed, m/s, where a two-stage damper changes rate). */
export type RateKind = 'spring' | 'bump' | 'rebound' | 'bumpHigh' | 'reboundHigh' | 'bumpKnee' | 'reboundKnee' | 'arb';

export interface RateVar {
  kind: RateKind;
  /** Design (root corner) for springs and dampers; axle for anti-roll bars. */
  root?: CornerId;
  axle?: 'front' | 'rear';
  /** Range and current value, in the problem's units (N/mm, N·s/m, knees m/s; bars: N/mm at the wheel or N·mm/rad). */
  lo: number;
  hi: number;
  value: number;
  label: string;
}

export interface RateTest { segments: TestSegmentSpec[]; weight: number; onFail: 'report' | 'lift'; /** Driver steering over time (Phase C). */ handling?: boolean; /** The driver also works the pedals. */ driverSpeed?: boolean; /** Speeds as maximums (planned once at the grip target; `start`: from the last run's ladder choices). */ plan?: { gripTarget: number; gripOnly?: boolean; start?: (PlanStart | null)[] };
  /** Lap tests: scored on their driven time too (F9) — its weight and the reference (its last run's time). */ time?: { weight: number; ref: number } }

/** The problem with these rates. */
export function withRates(p: VehicleProblem, vars: RateVar[], x: number[]): VehicleProblem {
  const designs = Object.fromEntries(Object.entries(p.designs).map(([k, d]) => [k, { ...d!, damping: d!.damping ? { ...d!.damping } : undefined }])) as VehicleProblem['designs'];
  const shared = { front: { ...p.shared.front }, rear: { ...p.shared.rear } };
  vars.forEach((v, i) => {
    const val = x[i]!;
    if (v.kind === 'arb' && v.axle) {
      const a = shared[v.axle].antiRollBar;
      shared[v.axle] = { ...shared[v.axle], antiRollBar: a.kind === 'wheelRate' ? { ...a, rate: val } : a.kind === 'torsionBar' ? { ...a, barRate: val } : a };
      return;
    }
    const d = v.root ? designs[v.root] : undefined;
    if (!d) return;
    if (v.kind === 'spring') d.springRate = val;
    else {
      const dm = d.damping ?? { bump: 0, rebound: 0 };
      d.damping = { ...dm, [v.kind]: val };
    }
  });
  return { ...p, designs, shared };
}

const geometriesOf = (p: VehicleProblem) => Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry]));

/** Score of a set of tests (priority-weighted mean of each test's score) with its runs. */
export function scoreTests(p: VehicleProblem, tests: RateTest[], mode: 'pass' | 'improve' = 'pass'): { score: number; runs: TestRun[] } {
  const geoms = geometriesOf(p);
  const runs = tests.map((t) => runTest(p, geoms, t.segments, { onFail: t.onFail, speedLimits: false, ride: true, handling: t.handling, driverSpeed: t.driverSpeed, ...(t.plan ? { plan: { ...t.plan, ladder: false } } : {}) }));
  const tw = tests.reduce((a, t) => a + t.weight, 0) || 1;
  const score = runs.reduce((a, r, i) => a + tests[i]!.weight * (r.error ? 1e4 : testScore(r, mode, tests[i]!.time)), 0) / tw;
  return { score, runs };
}

export interface RateProgress { evaluation: number; budget: number; current: number; best: number; bestX: number[] }

export interface RateResult {
  /** Best rates found (the starting values when nothing better turned up). */
  x: number[];
  before: number;
  after: number;
  evaluations: number;
  history: number[];
  stopped: boolean;
}

/** Map u ∈ [0, 1] to a rate on a log scale (linear when the range touches 0). */
const toRate = (v: RateVar, u: number) => (v.lo > 0 && v.hi > v.lo ? v.lo * (v.hi / v.lo) ** u : v.lo + (v.hi - v.lo) * u);
const toUnit = (v: RateVar, x: number) => {
  const c = Math.min(Math.max(x, Math.min(v.lo, v.hi)), Math.max(v.lo, v.hi));
  return v.lo > 0 && v.hi > v.lo ? Math.log(c / v.lo) / Math.log(v.hi / v.lo) : (c - v.lo) / ((v.hi - v.lo) || 1);
};

export function tuneRates(
  p: VehicleProblem, tests: RateTest[], vars: RateVar[], opts: { budget: number; seed?: number; mode?: 'pass' | 'improve'; batch?: number },
  onProgress?: (i: RateProgress) => boolean | void,
): RateResult {
  const mode = opts.mode ?? 'pass';
  return runStepsSync(rateSteps(vars, opts, onProgress), (x) => [scoreTests(withRates(p, vars, x), tests, mode).score]);
}

/**
 * The rate search as batches of rate sets to score (each answered with [score]): `batch` sets at a time
 * (Bayesian "constant liar" batches, for workers in parallel); batch 1 = one after another.
 */
export function* rateSteps(
  vars: RateVar[], opts: { budget: number; seed?: number; batch?: number },
  onProgress?: (i: RateProgress) => boolean | void,
): Steps<RateResult> {
  const budget = Math.max(2, Math.round(opts.budget));
  const q = Math.max(1, Math.round(opts.batch ?? 1));
  const bo = new BayesOpt(vars.length, { seed: opts.seed ?? 17 });
  const x0 = vars.map((v) => v.value);
  const before = ((yield [x0])[0] ?? [NaN])[0]!;
  bo.observe(vars.map((v, i) => toUnit(v, x0[i]!)), before);
  const history = [before];
  let best = { x: x0, y: before };
  let stopped = false;
  for (let k = 1; k < budget && !stopped;) {
    const us = q === 1 ? [bo.suggest()] : bo.suggestBatch(Math.min(q, budget - k));
    const xs = us.map((u) => vars.map((v, i) => toRate(v, u[i]!)));
    const ys = yield xs;
    for (let j = 0; j < xs.length; j++) {
      const y = ys[j]?.[0] ?? NaN;
      bo.observe(us[j]!, y);
      history.push(y);
      if (y < best.y) best = { x: xs[j]!, y };
      k++;
      if (onProgress?.({ evaluation: k, budget, current: y, best: best.y, bestX: best.x }) === false) { stopped = true; break; }
    }
  }
  return { x: best.x, before, after: best.y, evaluations: history.length, history, stopped };
}
