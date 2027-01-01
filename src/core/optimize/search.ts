/**
 * Search strategies matched to how expensive one evaluation is (docs/MATH.md § Optimizer strategies):
 *
 *  - DOE: Latin-hypercube samples spread over the free ranges (each variable's range cut into n equal
 *    strata, one sample per stratum, strata shuffled per variable). Used to seed multi-start and for the
 *    sensitivity report.
 *  - Multi-start gradient search (geometry on steady states: many variables, cheap): the bounded
 *    Levenberg–Marquardt run from the current design and from the best DOE samples; the lowest cost wins.
 *  - Sensitivity ("what matters most"): a linear fit of the cost (and each goal) to the DOE samples, plus
 *    pairwise interactions of the strongest variables (a small response surface).
 *  - Bayesian optimization (springs / dampers on the ride over time: few variables, ~1 s per test): a
 *    Gaussian process models the cost from every test so far; the next test is where the expected
 *    improvement is largest.
 *
 * All of it runs in the engine (sim/src/optimize/search.rs).
 */
import { call, engine, engineAsking, keepIn } from '../../sim/engine';
import type { LsqOptions, LsqResult, ResidualFn } from './leastSquares';

/** Small, fast seeded random numbers (mulberry32). */
export function rng(seed = 1): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** n Latin-hypercube samples in [0, 1]^d. */
export const latinHypercube: (n: number, d: number, seed: number) => number[][] = engine('latinHypercube');

/** Bounded least squares from several starts: the current design first, then the best DOE samples. `start`: the run that won. */
export const multiStartLeastSquares: (f: ResidualFn, x0: number[], lo: number[], hi: number[], opts: LsqOptions, starts: number) => LsqResult & { start: number; starts: number } = engineAsking('multiStartLeastSquares');

export interface Sensitivity {
  /** Per variable: change of the output from the low to the high end of its range (linear fit). */
  effects: { index: number; effect: number }[];
  /** Strongest pairwise interactions among the top variables (coefficient of the product, range to range). */
  interactions: { a: number; b: number; effect: number }[];
  /** Share of the output's variation the fit explains (0–1). */
  r2: number;
  /** Round 40, X10: samples far outside the rest, held at the edge before the fit. */
  held?: number;
  samples: number;
}

/** Least-squares fit y ≈ X·β (ridge-stabilized normal equations). */
export const sensitivity: (us: number[][], ys: number[], topForInteractions?: number) => Sensitivity | null = engine('sensitivity');

/**
 * Bayesian optimization (minimizing) over [0, 1]^d. Call suggest() for the next point to test and
 * observe() with its cost. The first points are a Latin hypercube (plus any points observed up front,
 * such as the current design); then a Gaussian process (Matérn 5/2, length scale by maximum likelihood)
 * picks the point with the largest expected improvement.
 */
export class BayesOpt {
  private readonly kept;
  private readonly seen: { x: number[]; y: number }[] = [];
  constructor(dim: number, opts: { seed?: number } = {}) { this.kept = keepIn('bayesOpt', dim, opts.seed ?? 11); }

  observe(x: number[], y: number) { this.seen.push({ x, y }); call('bayesObserve', [this.kept, x, y]); }
  best(): { x: number[]; y: number } | null { return this.seen.reduce<{ x: number[]; y: number } | null>((a, b) => (a && a.y <= b.y ? a : b), null); }
  suggest(): number[] { return call<number[][]>('bayesSuggest', [this.kept])[0]!; }
  /**
   * q points to test together (in parallel): each one is suggested as if the ones before it had come
   * back at the best cost so far ("constant liar"), so they spread out instead of piling up.
   */
  suggestBatch(q: number): number[][] { return call('bayesSuggest', [this.kept, q]); }
}
