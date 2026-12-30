import { describe, expect, it } from 'vitest';
import { searchCandidates, nextSigma, bestBelow, gaussian, SEARCH_SIGMA0, SEARCH_SIGMA_MIN, SEARCH_SIGMA_MAX } from '../src/core/optimize/driveSearch';
import { boundsGuard, boundValues, evaluateVehicle, reportVehicle, vehicleBounds, type VehicleProblem } from '../src/core/optimize/vehicle';
import { defaultDesign, type AppState } from '../src/app/store';
import { usualLimits } from './usualLimits';
import { buildVehicleProblem as buildVehicleProblem0 } from '../src/app/optimizer';
import { onlyPicked } from './onlyPicked';
import { setDriveTries, useLoop, DRIVE_TRIES_CHOICES, searchBatch } from '../src/app/testOptimize';
import { POOL_SIZE, setPoolSize } from '../src/app/workerPool';
// Round 18, S1: written when only the picked coordinates were free.
const buildVehicleProblem = (s: Parameters<typeof buildVehicleProblem0>[0], o?: Parameters<typeof buildVehicleProblem0>[1]) => buildVehicleProblem0(onlyPicked(s), o);

// Round 10, L4i: the optimize loop's driving search.
/** A seeded uniform generator (mulberry32): the same draws every run. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe('driving search candidates', () => {
  const x = [0, 10, 5, 100];
  const lo = [-20, -10, 5, 90];
  const hi = [20, 30, 5, 110];
  const scale = [40, 40, 0, 20];

  it('mirrored pairs around the design, within the ranges; coordinates without a range stay', () => {
    const c = searchCandidates(x, lo, hi, scale, 0.05, 8, { rand: seeded(1) });
    expect(c.length).toBe(8);
    for (const d of c) {
      d.forEach((v, i) => { expect(v).toBeGreaterThanOrEqual(lo[i]!); expect(v).toBeLessThanOrEqual(hi[i]!); });
      expect(d[2]).toBe(5);
      expect(d.some((v, i) => v !== x[i])).toBe(true);
    }
    // Unclamped pairs mirror each other about x.
    for (let k = 0; k < c.length; k += 2) c[k]!.forEach((v, i) => expect(v + c[k + 1]![i]!).toBeCloseTo(2 * x[i]!, 9));
  });

  it('the move is sigma × the range, a few coordinates at a time', () => {
    const n = 40;
    const xs = Array(n).fill(0), l = Array(n).fill(-1000), h = Array(n).fill(1000), s = Array(n).fill(10);
    const c = searchCandidates(xs, l, h, s, 0.1, 400, { rand: seeded(7) });
    const moved = c.map((d) => d.filter((v) => v !== 0).length);
    // About 30 % of the 40 coordinates (at least 3/n), never all.
    const meanMoved = moved.reduce((a, b) => a + b, 0) / moved.length;
    expect(meanMoved).toBeGreaterThan(9);
    expect(meanMoved).toBeLessThan(15);
    // Each move: normal with sd 0.1 × 10 = 1.
    const all = c.flatMap((d) => d.filter((v) => v !== 0));
    const sd = Math.sqrt(all.reduce((a, b) => a + b * b, 0) / all.length);
    expect(sd).toBeGreaterThan(0.85);
    expect(sd).toBeLessThan(1.15);
    // With a single coordinate, it is always the one moved.
    expect(searchCandidates([0], [-1], [1], [1], 0.1, 6, { rand: seeded(3) }).every((d) => d[0] !== 0)).toBe(true);
  });

  it('designs the guard turns down are drawn again; none when it turns all down', () => {
    const c = searchCandidates(x, lo, hi, scale, 0.05, 6, { rand: seeded(2), ok: (d) => d[0]! > 0 });
    expect(c.length).toBe(6);
    expect(c.every((d) => d[0]! > 0)).toBe(true);
    expect(searchCandidates(x, lo, hi, scale, 0.05, 6, { rand: seeded(2), ok: () => false })).toEqual([]);
    // Nothing free: nothing to try.
    expect(searchCandidates(x, lo, hi, [0, 0, 0, 0], 0.05, 6)).toEqual([]);
  });

  it('the step size grows after a success, shrinks after a miss, within its limits', () => {
    expect(nextSigma(SEARCH_SIGMA0, true)).toBeCloseTo(SEARCH_SIGMA0 * 1.5, 12);
    expect(nextSigma(SEARCH_SIGMA0, false)).toBeCloseTo(SEARCH_SIGMA0 * 0.6, 12);
    expect(nextSigma(SEARCH_SIGMA_MAX, true)).toBe(SEARCH_SIGMA_MAX);
    expect(nextSigma(SEARCH_SIGMA_MIN, false)).toBe(SEARCH_SIGMA_MIN);
  });

  it('the best try is kept only when really lower', () => {
    expect(bestBelow([5, 3, null, 4], 10)).toBe(1);
    expect(bestBelow([10, 10.5], 10)).toBe(-1);
    // Inside the noise allowance (1e-4 of the score): not kept.
    expect(bestBelow([9.9995], 10)).toBe(-1);
    expect(bestBelow([null, NaN], 10)).toBe(-1);
  });

  it('normal draws', () => {
    const r = seeded(11);
    const v = Array.from({ length: 4000 }, () => gaussian(r));
    const m = v.reduce((a, b) => a + b, 0) / v.length;
    const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
    expect(Math.abs(m)).toBeLessThan(0.06);
    expect(sd).toBeGreaterThan(0.95);
    expect(sd).toBeLessThan(1.05);
  });
});

describe('driving search guard: the characteristic limits', () => {
  const geoms = (p: VehicleProblem) => Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry]));
  const problem = (limits = usualLimits()) => {
    const d = defaultDesign();
    const f = (x: number) => ({ text: String(x), value: x });
    return buildVehicleProblem({ ...d, vehicleOptimizer: { ...d.vehicleOptimizer, limits, ranges: { 'FL.lcaOut.y': { lo: f(-25), hi: f(25) } } } } as unknown as AppState).problem;
  };

  it('turns down a design past a limit, allows one within', () => {
    const p0 = problem();
    const kpi0 = boundValues(p0, evaluateVehicle(p0, geoms(p0))!).find((v) => v.kind === 'kpi')!.value!;
    const tight = usualLimits({ kpi: { max: { text: String(kpi0 + 0.2), value: kpi0 + 0.2 } } });
    const p = problem(tight);
    const start = vehicleBounds(p).x0;
    const ok = boundsGuard(p, start);
    expect(ok(start)).toBe(true);
    const kpiAt = (x: number[]) => boundValues(p, evaluateVehicle(p, reportVehicle(p, x).geometries)!).find((b) => b.kind === 'kpi')!.value!;
    const moves = [-10, 10].map((d) => [start[0]! + d]);
    const up = kpiAt(moves[0]!) > kpiAt(moves[1]!) ? 0 : 1;
    expect(kpiAt(moves[up]!)).toBeGreaterThan(kpi0 + 0.2);
    expect(ok(moves[up]!)).toBe(false);
    expect(ok(moves[1 - up]!)).toBe(true);
    // Limits off: anything goes.
    expect(boundsGuard({ ...p, bounds: [] }, start)(moves[up]!)).toBe(true);
  });
});

describe('driving search settings', () => {
  it('tries a round: a choice, kept; a batch: the search plan\'s runs shared by the tests, whatever the workers', () => {
    expect(DRIVE_TRIES_CHOICES).toContain(0);
    setDriveTries(32);
    expect(useLoop.getState().driveTries).toBe(32);
    setDriveTries(0);
    expect(useLoop.getState().driveTries).toBe(0);
    // Round 19: from the project's search plan (12 by default), not the pool.
    const was = POOL_SIZE;
    try {
      for (const n of [1, 2, 3, 12, 24]) {
        setPoolSize(n);
        expect(searchBatch(1)).toBe(12);
        expect(searchBatch(3)).toBe(4);
        expect(searchBatch(100)).toBe(2);
      }
    } finally { setPoolSize(was); }
    expect(searchBatch(2, 24)).toBe(12);
  });
});
