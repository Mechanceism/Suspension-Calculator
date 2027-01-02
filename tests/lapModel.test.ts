import { describe, it, expect } from 'vitest';
import { fitQuadratic, fitKernel, fitLapModel, rankTries, rankCorrelation } from '../src/core/optimize/lapModel';
import { learnedPicks, learnReady, LEARN_MIN, type Tried } from '../src/app/learnedPicks';
import { rng } from '../src/core/optimize/search';

/** Designs around 0 (3 coordinates, ±0.1) and a bowl over them with a little fixed noise. */
function data(n: number, seed = 1, offset = (_g: number) => 0, groups = 1) {
  const r = rng(seed), Z: number[][] = [], y: number[] = [], g: number[] = [];
  for (let i = 0; i < n; i++) {
    const z = [0, 1, 2].map(() => (r() - 0.5) * 0.2), k = i % groups;
    Z.push(z); g.push(k);
    y.push(10 + 2 * z[0]! - z[1]! + 30 * z[0]! ** 2 + 5 * z[2]! ** 2 + offset(k) + (r() - 0.5) * 0.002);
  }
  return { Z, y, g };
}
const bowl = (z: number[]) => 10 + 2 * z[0]! - z[1]! + 30 * z[0]! ** 2 + 5 * z[2]! ** 2;

describe('round 45: the learned lap model', () => {
  it('the quadratic model learns a bowl from the drives and says its error', () => {
    const { Z, y } = data(60);
    const m = fitQuadratic(Z, y)!;
    expect(m.kind).toBe('quadratic');
    expect(m.looRmse).toBeLessThan(0.01);
    for (const z of [[0.05, -0.02, 0.03], [-0.08, 0.04, 0], [0, 0, 0]]) expect(m.predict(z)).toBeCloseTo(bowl(z), 2);
  });

  it('each group its own level, the shape shared (the rounds\' roads and weather)', () => {
    const { Z, y, g } = data(80, 2, (k) => (k ? 0.5 : 0), 2);
    const m = fitQuadratic(Z, y, g)!;
    const z = [0.03, 0.01, -0.02];
    expect(m.predict(z, 0)).toBeCloseTo(bowl(z), 2);
    expect(m.predict(z, 1)).toBeCloseTo(bowl(z) + 0.5, 2);
    // (A group it hasn't seen: the mean level.)
    expect(m.predict(z, 9)).toBeCloseTo(bowl(z) + 0.25, 2);
  });

  it('the kernel model learns it too; the better of the two is picked by its leave-one-out error', () => {
    const { Z, y } = data(60, 3);
    const k = fitKernel(Z, y)!;
    expect(k.kind).toBe('kernel');
    expect(Math.abs(k.predict([0.02, 0, 0]) - bowl([0.02, 0, 0]))).toBeLessThan(0.05);
    const best = fitLapModel(Z, y)!;
    expect(best.looRmse).toBeLessThanOrEqual(Math.min(k.looRmse, fitQuadratic(Z, y)!.looRmse));
  });

  it('too few drives: no model', () => {
    const { Z, y } = data(7);
    expect(fitQuadratic(Z, y)).toBeNull();
    expect(fitKernel(Z, y)).toBeNull();
  });

  it('the same drives give the same model and the same picks', () => {
    const { Z, y } = data(50, 4), pool = data(30, 5).Z;
    const a = fitQuadratic(Z, y)!, b = fitQuadratic(Z, y)!;
    expect(rankTries(pool, a)).toEqual(rankTries(pool, b));
    expect(pool.map((z) => a.predict(z))).toEqual(pool.map((z) => b.predict(z)));
  });

  it('tries ranked: those thought to pass first, by the prediction plus what is known (the goals)', () => {
    const Z = [[0], [1], [2], [3]], model = { predict: (z: number[]) => z[0]! }, pass = { predict: (z: number[]) => (z[0] === 0 ? 0.2 : 0.9) };
    expect(rankTries(Z, model)).toEqual([0, 1, 2, 3]);
    expect(rankTries(Z, model, pass)).toEqual([1, 2, 3, 0]);
    expect(rankTries(Z, model, null, undefined, [5, 0, 0, 0])).toEqual([1, 2, 3, 0]);
  });

  it('rank correlation', () => {
    expect(rankCorrelation([1, 2, 3, 4], [10, 20, 30, 40])).toBeCloseTo(1);
    expect(rankCorrelation([1, 2, 3, 4], [4, 3, 2, 1])).toBeCloseTo(-1);
    expect(rankCorrelation([1, 1, 2], [5, 5, 9])).toBeCloseTo(1);
  });
});

describe('round 45: the driving search\'s learned picks', () => {
  const keys = ['a', 'b', 'c'];
  const tried = (n: number, seed = 6): Tried[] => data(n, seed).Z.map((z, i) => ({
    x: new Map(keys.map((k, j) => [k, z[j]!])), chars: { caster: 3 + z[0]! }, score: bowl(z), pass: true, round: 1 + (i % 2),
  }));
  const vec = (t: Tried) => keys.map((k) => t.x.get(k)!);

  it('not until enough drives have passed', () => {
    expect(learnReady(tried(LEARN_MIN - 1))).toBe(false);
    expect(learnReady(tried(LEARN_MIN))).toBe(true);
    expect(learnedPicks(tried(LEARN_MIN - 1), vec, [0, 0, 0], [1, 1, 1], [[0, 0, 0]], [{ caster: 3 }], 3)).toBeNull();
  });

  it('the pool ordered by the model: the best first; a try\'s goals count with it', () => {
    const pool = [[0.08, 0, 0], [-0.02, 0.05, 0], [0, 0, 0.09], [0.01, 0.02, 0]];
    const chars = pool.map((z) => ({ caster: 3 + z[0]! }));
    const pk = learnedPicks(tried(60), vec, [0, 0, 0], [1, 1, 1], pool, chars, 3)!;
    const truth = pool.map(bowl), best = truth.indexOf(Math.min(...truth));
    expect(pk.order[0]).toBe(best);
    expect(pk.drives).toBe(60);
    // The same pool with the best one's goals far off: it goes last.
    const withGoals = learnedPicks(tried(60), vec, [0, 0, 0], [1, 1, 1], pool, chars, 3, pool.map((_, i) => (i === best ? 10 : 0)))!;
    expect(withGoals.order[withGoals.order.length - 1]).toBe(best);
  });
});

describe('round 46: the screening drives', () => {
  it('a screening copy is driven with the plan given and no driver\'s search; the test itself is untouched and carries nothing', async () => {
    const { asScreen, driveKeyOf } = await import('../src/app/panels/TestsPanels');
    const { useApp } = await import('../src/app/store');
    const { TEST_PRESETS } = await import('../src/app/tests');
    const t = { ...TEST_PRESETS.find((p) => /Autocross \(simple\)/.test(p.make().name))!.make(), id: 'q' };
    const start = t.segments.map(() => ({ shape: 'plan' as const, target: 0.9 }));
    const sc = asScreen(t, start);
    expect(JSON.stringify(sc)).toBe(JSON.stringify(t));
    const s = useApp.getState();
    const full = driveKeyOf(s, t), screen = driveKeyOf(s, sc);
    expect(screen.rest).not.toBe(full.rest);
    expect(screen.design).toBe(full.design);
    expect(driveKeyOf(s, t).rest).toBe(full.rest);
    // (The same screening plan: the same drive.)
    expect(driveKeyOf(s, asScreen(t, start)).rest).toBe(screen.rest);
  });
});
