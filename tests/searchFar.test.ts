import { describe, expect, it, vi } from 'vitest';
import type { TestRun } from '../src/core/tests/run';
import type { VehicleProblem } from '../src/core/optimize/vehicle';
import { mixedCandidates, wideCount, SEARCH_WIDE_SIGMA } from '../src/core/optimize/driveSearch';
import { slow } from './slow';

// Round 14, P7: far moves in the driving search. GOALS P6 measured the user's Visceral 2: the lap time is flat on
// one ladder rung, with walls of 1–4 % around it and a faster rung several mm away. Here the same shape: no change
// within 2 mm of the start, 4 % slower from 2 to 12 mm, 1 % faster past 12 mm (on any coordinate): out of the
// near moves' reach (2.5 mm standard deviation), within the far ones' (7.5 mm).
const probe: { x0?: Map<string, number>; runs: number } = { runs: 0 };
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
        probe.x0 ??= values(p);
        const variables = p.variables.filter((v) => isPoint(v, p)).map((v) => { const b = variableValue(p.designs[v.root]!.geometry, v); return { ...v, before: b, after: b, atLimit: false }; });
        return { result: { geometries: {}, variables, goals: [], status: 'ok', iterations: 1, cost0: 1, cost: 1 }, stopped: false };
      }),
    }),
    runTestJob: (p: VehicleProblem) => ({
      cancel() {},
      done: Promise.resolve().then((): TestRun => {
        probe.runs++;
        const now = values(p);
        const d = Math.max(0, ...[...now].map(([k, v]) => Math.abs(v - (probe.x0?.get(k) ?? v))));
        const time = d < 2 ? 10 : d < 12 ? 10.4 : 9.9;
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

describe('round 14, P7: far moves in the driving search', () => {
  it('a batch: near moves, then about a quarter far (whole mirrored pairs, a couple of coordinates each, larger)', () => {
    expect([2, 3, 4, 8, 12, 16].map(wideCount)).toEqual([0, 0, 2, 2, 4, 4]);
    const n = 30, x = Array(n).fill(0), lo = Array(n).fill(-25), hi = Array(n).fill(25), scale = Array(n).fill(50);
    const { cands, far } = mixedCandidates(x, lo, hi, scale, 0.01, 12, { rand: seeded(3) });
    expect(cands.length).toBe(12);
    expect(far).toBe(4);
    const size = (c: number[]) => Math.max(...c.map(Math.abs));
    const moved = (c: number[]) => c.filter((v) => v !== 0).length;
    const near = cands.slice(0, 8), wide = cands.slice(8);
    // Near: sigma 1 % of 50 mm; far: 15 % (7.5 mm), on 1–3 coordinates.
    expect(Math.max(...near.map(size))).toBeLessThan(2.5);
    expect(Math.max(...wide.map(size))).toBeGreaterThan(SEARCH_WIDE_SIGMA * 50 * 0.3);
    for (const c of wide) expect(moved(c)).toBeLessThanOrEqual(4);
    // Mirrored pairs.
    expect(wide[0]!.map((v, i) => v + wide[1]![i]!).every((v) => Math.abs(v) < 1e-12)).toBe(true);
    // A small batch: near only.
    expect(mixedCandidates(x, lo, hi, scale, 0.01, 3, { rand: seeded(3) }).far).toBe(0);
  });

  it('the loop: a faster design behind a slower band is found by a far move (near moves stay on the flat)', async () => {
    (globalThis as unknown as { confirm: () => boolean }).confirm = () => true;
    (globalThis as unknown as { window: unknown }).window = Object.assign(globalThis, { location: { search: '' } });
    // (Round 41: the loop's tries come from its own seeded stream. With seed 2 a far move lands past 12 mm first; with
    // some others a one-characteristic move reaches the same faster band first, which this test isn't about.)
    const { searchSeed } = await import('../src/app/testOptimize');
    const seed0 = searchSeed.value;
    searchSeed.value = 2;
    const { useApp, defaultDesign } = await import('../src/app/store');
    const { withUseCase } = await import('../src/app/useCases');
    const { optimizeTests, useLoop, setMaxWiden, setRateSettings, setDriveTries, adjustmentRanges } = await import('../src/app/testOptimize');
    const { useRun } = await import('../src/app/panels/TestsPanels');
    const d0 = defaultDesign();
    useApp.getState().applyDesign({ ...d0, ...withUseCase(d0, 'track') } as never, null, null);
    setMaxWiden(1);
    setRateSettings({ withLoop: false });
    setDriveTries(96);
    // Round 18, S1: written when a run's first question freed the points and camber, toe, pressure and ride height too.
    const adj = Object.fromEntries(Object.entries(adjustmentRanges(useApp.getState())).filter(([k]) => !/\.scalar\.(springRate|barRate)$/.test(k)));
    useApp.getState().updateVehicleOptimizer((o) => ({ ...o, ranges: { ...o.ranges, ...adj } }));
    const active = useApp.getState().tests.find((t) => t.name === 'Autocross (simple)')!;
    await optimizeTests('test', active, 'improve');
    const log = useLoop.getState().log;
    expect(log.some((l) => /driving search kept \d+ of \d+ tries \(\d+ a far move\)/.test(l))).toBe(true);
    expect(useRun.getState().results[active.id]!.result.time).toBe(9.9);
    searchSeed.value = seed0;
    vi.restoreAllMocks();
  }, slow(120000));
});
