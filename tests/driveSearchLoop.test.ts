import { describe, expect, it, vi } from 'vitest';
import type { TestRun } from '../src/core/tests/run';
import type { VehicleProblem } from '../src/core/optimize/vehicle';
import { slow } from './slow';

// Round 10, L4i: the driving search in the optimize loop. Here the points' optimizer proposes no move at all, and
// the lap is fastest 2.5 mm from where one coordinate started: only the driving search can find it.
const probe: { root?: string; point?: string; axis?: number; x0?: number; runs: number } = { runs: 0 };
vi.mock('../src/app/optimizer', async (orig) => {
  const m = await orig<typeof import('../src/app/optimizer')>();
  const { variableValue } = await import('../src/core/optimize/corner');
  const isPoint = (v: { point: string; root: string }, p: VehicleProblem) => !['staticCamber', 'staticToe', 'tirePressure', 'rideHeight'].includes(v.point) && !!p.designs[v.root as 'FL'];
  const valueOf = (p: VehicleProblem) => {
    const v = p.variables.find((x) => x.root === probe.root && x.point === probe.point && x.axis === probe.axis);
    return v ? variableValue(p.designs[v.root]!.geometry, v) : probe.x0 ?? 0;
  };
  return {
    ...m,
    runVehicleOptimizer: (p: VehicleProblem) => ({
      stop() {},
      done: Promise.resolve().then(() => {
        const v0 = p.variables.find((v) => isPoint(v, p))!;
        if (probe.root === undefined) { probe.root = v0.root; probe.point = v0.point; probe.axis = v0.axis; probe.x0 = variableValue(p.designs[v0.root]!.geometry, v0); }
        const variables = p.variables.filter((v) => isPoint(v, p)).map((v) => { const b = variableValue(p.designs[v.root]!.geometry, v); return { ...v, before: b, after: b, atLimit: false }; });
        return { result: { geometries: {}, variables, goals: [], status: 'ok', iterations: 1, cost0: 1, cost: 1 }, stopped: false };
      }),
    }),
    runTestJob: (p: VehicleProblem) => ({
      cancel() {},
      done: Promise.resolve().then((): TestRun => {
        probe.runs++;
        const x = valueOf(p);
        const time = 10 + 0.01 * (x - (probe.x0 ?? x) - 2.5) ** 2;
        return { severity: 'pass', passed: true, states: [], time, distance: 100, segments: [{ index: 0, severity: 'pass', passed: true, maxUtilization: 0.9, impossible: false, steer: null, findings: [] }] };
      }),
    }),
  };
});

/** A seeded uniform generator (mulberry32): the same draws every run. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe('optimize loop: the driving search (L4i)', () => {
  it('finds a faster design the points\' optimizer doesn\'t propose, keeps it with its runs, and is off when set off', async () => {
    (globalThis as unknown as { confirm: () => boolean }).confirm = () => true;
    (globalThis as unknown as { window: unknown }).window = Object.assign(globalThis, { location: { search: '' } });
    vi.spyOn(Math, 'random').mockImplementation(seeded(5));
    const { useApp, defaultDesign, mergedCorners, rootOf } = await import('../src/app/store');
    const { withUseCase } = await import('../src/app/useCases');
    const { optimizeTests, useLoop, setMaxWiden, setRateSettings, setDriveTries, setSearchMoves, searchBatch } = await import('../src/app/testOptimize');
    const { useRun } = await import('../src/app/panels/TestsPanels');
    const { pointKeyOf } = await import('../src/app/optimizer');
    const d0 = defaultDesign();
    useApp.getState().applyDesign({ ...d0, ...withUseCase(d0, 'track') } as never, null, null);
    setMaxWiden(1);
    setRateSettings({ withLoop: false });
    // (The single-coordinate search, as L4i made it: round 14's assembly moves share the batch by default.)
    setSearchMoves('points');
    const active = useApp.getState().tests.find((t) => t.name === 'Autocross (simple)')!;
    const now = () => {
      const s = useApp.getState();
      const g = rootOf(s.activeCorner, s.links) === probe.root ? s.geom : mergedCorners(s)[probe.root as 'FL'].geom;
      return g.points[pointKeyOf(probe.point as never)][probe.axis as 0].value;
    };

    // Off: nothing moves (nothing proposed, nothing searched); one round, then it stops.
    setDriveTries(0);
    await optimizeTests('test', active, 'improve');
    expect(useLoop.getState().log.some((l) => l.includes('driving search'))).toBe(false);
    expect(now()).toBeCloseTo(probe.x0!, 6);

    // On: tries in batches of the pool's size; the best is kept, applied, and its runs shown.
    setDriveTries(16);
    probe.runs = 0;
    await optimizeTests('test', active, 'improve');
    const log = useLoop.getState().log;
    // (Round 14, P4: whole batches, the 16 asked for rounded up to fill the workers.)
    const total = Math.ceil(16 / searchBatch(1)) * searchBatch(1);
    const kept = log.filter((l) => /driving search kept \d+ of \d+ tries/.test(l) && l.includes(`of ${total} tries`));
    expect(kept.length).toBeGreaterThan(0);
    const t = useRun.getState().results[active.id]!.result.time!;
    expect(t).toBeLessThan(10.0625 - 1e-4);
    // The design applied is the one whose run is shown (closer to the fastest place than the start).
    expect(Math.abs(now() - probe.x0! - 2.5)).toBeLessThan(2.5);
    expect(t).toBeCloseTo(10 + 0.01 * (now() - probe.x0! - 2.5) ** 2, 6);
    // The score graph has each try, and the kept ones.
    const trace = useLoop.getState().trace;
    expect(trace.filter((p) => !p.kept).length).toBeGreaterThanOrEqual(16);
    expect(searchBatch(1)).toBeGreaterThanOrEqual(2);
    vi.restoreAllMocks();
  }, slow(120000));
});
