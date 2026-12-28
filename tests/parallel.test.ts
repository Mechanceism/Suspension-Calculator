import { describe, it, expect } from 'vitest';
import { boundedLeastSquares, multiStartLeastSquares, BayesOpt, type ResidualFn } from '../src/core';
import { runLimited } from '../src/app/workerPool';

// Rosenbrock as residuals, with a bound active at the answer.
const rosen: ResidualFn = (x) => [10 * (x[1]! - x[0]! * x[0]!), 1 - x[0]!];
const lo = [-2, -1], hi = [0.8, 2];

// (That a batch's answers come in its order, whatever finishes first and however many cores: the engine's own tests, jobs.rs.)
describe('parallel evaluation: the same search in batches', () => {
  it('least squares: with parallel damping trials the same answer, by more evaluations', () => {
    const seq = boundedLeastSquares(rosen, [-1.2, 1], lo, hi, { maxIterations: 200 });
    // Several damping trials per batch: same path (the first acceptable trial in order wins), more evaluations.
    const par = boundedLeastSquares(rosen, [-1.2, 1], lo, hi, { maxIterations: 200, parallel: 4 });
    expect(par.x).toEqual(seq.x);
    expect(par.iterations).toBe(seq.iterations);
    expect(par.evaluations).toBeGreaterThanOrEqual(seq.evaluations);
    expect(seq.x[0]).toBeCloseTo(0.8, 6);
    const [a, b] = [1, 4].map((parallel) => multiStartLeastSquares(rosen, [-1.2, 1], lo, hi, { maxIterations: 100, parallel }, 3));
    expect(b!.x).toEqual(a!.x);
    expect(b!.start).toBe(a!.start);
  });

  it('Bayesian batches: distinct points that spread out', () => {
    const bo = new BayesOpt(2, { seed: 3 });
    const f = (u: number[]) => (u[0]! - 0.3) ** 2 + (u[1]! - 0.7) ** 2;
    for (const u of bo.suggestBatch(12)) bo.observe(u, f(u)); // the Latin hypercube first
    const b = bo.suggestBatch(4);
    expect(b).toHaveLength(4);
    for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) expect(Math.hypot(b[i]![0]! - b[j]![0]!, b[i]![1]! - b[j]![1]!)).toBeGreaterThan(1e-3);
  });

  it('several jobs at once: never more than the limit, results in order, stoppable', async () => {
    let running = 0, peak = 0;
    const out = await runLimited([5, 1, 4, 2, 3, 6], 3, async (v) => {
      running++; peak = Math.max(peak, running);
      await new Promise((res) => setTimeout(res, v * 3));
      running--;
      return v * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30, 60]);
    expect(peak).toBe(3);
    let n = 0;
    const part = await runLimited([1, 2, 3, 4, 5], 1, async (v) => { n++; return v; }, () => n >= 2);
    expect(part.filter((x) => x !== undefined)).toEqual([1, 2]);
  });
});
