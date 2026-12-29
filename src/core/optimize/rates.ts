/**
 * Tune springs, dampers and anti-roll bars on the tests driven over time (Phase B), by Bayesian
 * optimization (search.ts): each evaluation runs every test with the candidate rates (steady states and
 * the ride), scores it (tests/score.ts, priority-weighted) and the Gaussian process picks the next
 * candidate. Rates are searched on a log scale (a spring twice as stiff is as far as one half as stiff).
 * The current design is the first candidate, so the result is never worse than where it started.
 */
import type { CornerId } from '../vehicle/vehicle';
import type { VehicleProblem } from './vehicle';
import type { TestSegmentSpec, PlanStart } from '../tests/run';
import { call, engine, engineAsking } from '../../sim/engine';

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
export const withRates = (p: VehicleProblem, vars: RateVar[], x: number[]): VehicleProblem => ({ ...p, ...call<Partial<VehicleProblem>>('withRates', [p, vars, x]) });

/** Score of a set of tests (priority-weighted mean of each test's score). */
export const scoreTests: (p: VehicleProblem, tests: RateTest[], mode?: 'pass' | 'improve') => number = engine('scoreTests');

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

const tune: (p: VehicleProblem, tests: RateTest[], vars: RateVar[], budget: number, batch?: number, mode?: 'pass' | 'improve', on?: (i: RateProgress) => boolean | void) => RateResult = engineAsking('tuneRates');
/** `batch` rate sets at a time (Bayesian "constant liar" batches, for several cores); 1 = one after another. */
export const tuneRates = (p: VehicleProblem, tests: RateTest[], vars: RateVar[], opts: { budget: number; mode?: 'pass' | 'improve'; batch?: number }, onProgress?: (i: RateProgress) => boolean | void): RateResult =>
  tune(p, tests, vars, opts.budget, opts.batch, opts.mode, onProgress);
