import { describe, expect, it, vi } from 'vitest';
import type { TestRun } from '../src/core/tests/run';
import type { VehicleProblem } from '../src/core/optimize/vehicle';
import { nextTrend, trendTries, lineVertex } from '../src/core/optimize/driveSearch';
import { slow } from './slow';

// Round 14, P11: the trend of the accepted changes. Here the points' optimizer moves one coordinate 1 mm in round 1
// (the lap 0.2 % faster per mm along it, up to 10 mm, then slower again); any other coordinate moved costs time.
const probe: { key?: string; x0?: Map<string, number>; rounds: number } = { rounds: 0 };
vi.mock('../src/app/optimizer', async (orig) => {
  const m = await orig<typeof import('../src/app/optimizer')>();
  const { variableValue } = await import('../src/core/optimize/corner');
  const isPoint = (v: { point: string; root: string }, p: VehicleProblem) => !['staticCamber', 'staticToe', 'tirePressure', 'rideHeight'].includes(v.point) && !!p.designs[v.root as 'FL'];
  const values = (p: VehicleProblem) => new Map(p.variables.filter((v) => isPoint(v, p)).map((v) => [`${v.root}.${v.point}.${v.axis}`, variableValue(p.designs[v.root]!.geometry, v)]));
  return {
    ...m,
    runVehicleOptimizer: (p: VehicleProblem) => ({
      stop() {},
      done: Promise.resolve().then(() => {
        probe.rounds++;
        probe.x0 ??= values(p);
        const variables = p.variables.filter((v) => isPoint(v, p)).map((v) => {
          const b = variableValue(p.designs[v.root]!.geometry, v), key = `${v.root}.${v.point}.${v.axis}`;
          probe.key ??= key;
          return { ...v, before: b, after: key === probe.key && probe.rounds === 1 ? b + 1 : b, atLimit: false };
        });
        return { result: { geometries: {}, variables, goals: [], status: 'ok', iterations: 1, cost0: 1, cost: 1 }, stopped: false };
      }),
    }),
    runTestJob: (p: VehicleProblem) => ({
      cancel() {},
      done: Promise.resolve().then((): TestRun => {
        const now = values(p);
        let time = 10;
        for (const [k, v] of now) {
          const d = v - (probe.x0?.get(k) ?? v);
          time += k === probe.key ? (d <= 10 ? -0.02 * d : -0.2 + 0.05 * (d - 10)) : 0.02 * Math.abs(d);
        }
        return { severity: 'pass', passed: true, states: [], time, distance: 100, segments: [{ index: 0, severity: 'pass', passed: true, maxUtilization: 0.9, impossible: false, steer: null, findings: [] }] };
      }),
    }),
  };
});

const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe('round 14, P11: trend moves', () => {
  it('the trend: the last change plus half the one before when they agree', () => {
    expect(nextTrend(null, [1, 0])).toEqual([1, 0]);
    expect(nextTrend([2, 0], [1, 1])).toEqual([2, 1]);
    expect(nextTrend([2, 0], [-1, 1])).toEqual([-1, 1]);
    expect(nextTrend([2, 0], [0, 0])).toEqual([2, 0]);
  });

  it('tries along it: clamped, no repeats, none that don\'t move', () => {
    const r = trendTries([0, 0], [-5, -5], [5, 5], [3, 0], [1, 2, 3]);
    expect(r.cands).toEqual([[3, 0], [5, 0]]);
    expect(r.t).toEqual([1, 2]);
    expect(trendTries([5, 0], [-5, -5], [5, 5], [3, 0], [1]).cands).toEqual([]);
  });

  it('the parabola\'s lowest point along the line, when it curves up and lies ahead', () => {
    // score = (t − 1.6)²: at 0, 1, 2.
    expect(lineVertex([{ t: 0, score: 2.56 }, { t: 1, score: 0.36 }, { t: 2, score: 0.16 }])).toBeCloseTo(1.6, 9);
    // Still falling, straight: no minimum.
    expect(lineVertex([{ t: 0, score: 3 }, { t: 1, score: 2 }, { t: 2, score: 1 }])).toBeNull();
    // Behind (t < 0.25) or far ahead (> 4): not tried.
    expect(lineVertex([{ t: 0, score: 0.01 }, { t: 1, score: 0.81 }, { t: 2, score: 3.61 }])).toBeNull();
    expect(lineVertex([{ t: 0, score: 25 }, { t: 1, score: 16 }, { t: 2, score: 9 }, { t: 3, score: 4.0001 }])).toBeNull();
    // Too few points.
    expect(lineVertex([{ t: 0, score: 1 }, { t: 1, score: 0 }])).toBeNull();
  });

  it('the loop follows the round\'s step further along the trend', async () => {
    (globalThis as unknown as { confirm: () => boolean }).confirm = () => true;
    (globalThis as unknown as { window: unknown }).window = Object.assign(globalThis, { location: { search: '' } });
    vi.spyOn(Math, 'random').mockImplementation(seeded(11));
    const { useApp, defaultDesign } = await import('../src/app/store');
    const { withUseCase } = await import('../src/app/useCases');
    const { optimizeTests, useLoop, setMaxWiden, setRateSettings, setDriveTries } = await import('../src/app/testOptimize');
    const { useRun } = await import('../src/app/panels/TestsPanels');
    const d0 = defaultDesign();
    useApp.getState().applyDesign({ ...d0, ...withUseCase(d0, 'track') } as never, null, null);
    setMaxWiden(1);
    setRateSettings({ withLoop: false });
    setDriveTries(24);
    const active = useApp.getState().tests.find((t) => t.name === 'Autocross (simple)')!;
    await optimizeTests('test', active, 'improve');
    const log = useLoop.getState().log;
    expect(log.some((l) => /driving search kept \d+ of \d+ tries \(.*along the trend/.test(l))).toBe(true);
    // The round's step gave 1 mm (−0.02 s); the trend went on to near the best, 10 mm (9.80 s).
    expect(useRun.getState().results[active.id]!.result.time).toBeLessThan(9.85);
    vi.restoreAllMocks();
  }, slow(120000));
});
