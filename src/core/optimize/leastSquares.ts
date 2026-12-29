/**
 * Bounded nonlinear least squares (L7): minimize ½·Σ rᵢ(x)² subject to lo ≤ x ≤ hi, in the engine
 * (sim/src/optimize/least_squares.rs).
 *
 * Levenberg–Marquardt with a forward-difference Jacobian and a projected step: variables sitting
 * on a bound whose gradient pushes them further out are held for that step (a simple active set),
 * the rest take the damped Gauss–Newton step, and the result is clipped to the box. The residual
 * function may return null (e.g. the linkage can't be assembled); that point counts as infinitely
 * bad, so the step is rejected and the damping raised.
 */
import { engineAsking } from '../../sim/engine';

export type ResidualFn = (x: number[]) => number[] | null;

export interface LsqOptions {
  maxIterations?: number;
  /** Finite-difference step per variable (same units as x). Default 0.01. */
  step?: number;
  /** Stop when an accepted step lowers the cost by less than this fraction. Default 1e-6. */
  relTol?: number;
  /** Stop when every variable moves less than this in a step. Default 1e-5. */
  xTol?: number;
  /**
   * Damping trials evaluated together (default 1). More use more evaluations but fewer rounds when the
   * points are evaluated in parallel; the result is the same as with one at a time.
   */
  parallel?: number;
  /**
   * Central differences (x ± step) for the Jacobian instead of forward ones: twice the evaluations, but no false
   * slope where the true one is zero (a forward step picks up the curvature, step/2·f''). Default false.
   */
  central?: boolean;
  /**
   * Damping floor, as a share of the largest diagonal of JᵀJ: λ·(Aᵢᵢ + floor·max A) instead of λ·Aᵢᵢ, so a
   * variable with almost no slope can still be held back by the damping. Default 0 (pure Marquardt scaling).
   */
  dampFloor?: number;
}

export interface LsqResult {
  x: number[];
  /** ½·Σr² at the start and at the end. */
  cost0: number;
  cost: number;
  iterations: number;
  evaluations: number;
  status: 'converged' | 'max-iterations' | 'stalled' | 'cancelled' | 'infeasible-start';
  /** Variables that ended on a bound (−1 = at lo, +1 = at hi, 0 = inside). */
  atBound: number[];
  history: number[];
}

export const boundedLeastSquares: (f: ResidualFn, x0: number[], lo: number[], hi: number[], opts?: LsqOptions) => LsqResult = engineAsking('boundedLeastSquares');
