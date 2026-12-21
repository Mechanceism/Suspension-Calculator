import { describe, expect, it, vi } from 'vitest';
import type { TestRun } from '../src/core/tests/run';
import type { VehicleProblem } from '../src/core/optimize/vehicle';
import { slow } from './slow';

// Round 12, N1: the optimize loop keeps a design only when it is better. Here the points' optimizer proposes moving
// one coordinate 10 mm, and every step of that move drives 0.03 % slower — within the 0.05 % that used to be kept
// (the user's run crept from 100.75 to ~100.8 that way). Now it is undone and the run ends where it began.
const probe: { root?: string; point?: string; axis?: number; x0?: number } = {};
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
        const variables = p.variables.filter((v) => isPoint(v, p)).map((v) => {
          const b = variableValue(p.designs[v.root]!.geometry, v);
          // The probe coordinate: 10 mm further (within its range: the default ±25 mm).
          const moved = v.root === probe.root && v.point === probe.point && v.axis === probe.axis;
          return { ...v, before: b, after: moved ? b + 10 : b, atLimit: false };
        });
        return { result: { geometries: {}, variables, goals: [], status: 'ok', iterations: 1, cost0: 1, cost: 1 }, stopped: false };
      }),
    }),
    runTestJob: (p: VehicleProblem) => ({
      cancel() {},
      done: Promise.resolve().then((): TestRun => {
        // 0.03 % slower at the full 10 mm step (0.0003 s per mm on a 10 s lap).
        const time = 10 + 0.0003 * Math.abs(valueOf(p) - (probe.x0 ?? valueOf(p)));
        return { severity: 'pass', passed: true, states: [], time, distance: 100, segments: [{ index: 0, severity: 'pass', passed: true, maxUtilization: 0.9, impossible: false, steer: null, findings: [] }] };
      }),
    }),
  };
});

describe('optimize loop: never ends worse (N1)', () => {
  it('keeps a design only when it is better', async () => {
    const { isBetter } = await import('../src/app/testOptimize');
    expect(isBetter(100.7, 100.75)).toBe(true);
    // Worse by less than the old 0.05 % margin: not kept (it used to be).
    expect(isBetter(100.79, 100.75)).toBe(false);
    // The same (float noise): not kept.
    expect(isBetter(100.75 * (1 - 1e-9), 100.75)).toBe(false);
    expect(isBetter(0, 1e-12)).toBe(false);
  });

  it('a move that drives 0.03 % slower is undone; the kept score never rises', async () => {
    (globalThis as unknown as { confirm: () => boolean }).confirm = () => true;
    (globalThis as unknown as { window: unknown }).window = Object.assign(globalThis, { location: { search: '' } });
    const { useApp, defaultDesign, mergedCorners, rootOf } = await import('../src/app/store');
    const { withUseCase } = await import('../src/app/useCases');
    const { optimizeTests, useLoop, setMaxWiden, setRateSettings, setDriveTries } = await import('../src/app/testOptimize');
    const { useRun } = await import('../src/app/panels/TestsPanels');
    const { pointKeyOf } = await import('../src/app/optimizer');
    const d0 = defaultDesign();
    useApp.getState().applyDesign({ ...d0, ...withUseCase(d0, 'track') } as never, null, null);
    setMaxWiden(1);
    setRateSettings({ withLoop: false });
    setDriveTries(0);
    const active = useApp.getState().tests.find((t) => t.name === 'Autocross (simple)')!;
    await optimizeTests('test', active, 'improve');
    const s = useApp.getState();
    const g = rootOf(s.activeCorner, s.links) === probe.root ? s.geom : mergedCorners(s)[probe.root as 'FL'].geom;
    const log = useLoop.getState().log;
    expect(log.some((l) => /no step better/.test(l))).toBe(true);
    // Not moved, and the run shown is the starting one.
    expect(g.points[pointKeyOf(probe.point as never)][probe.axis as 0].value).toBeCloseTo(probe.x0!, 9);
    expect(useRun.getState().results[active.id]!.result.time).toBeCloseTo(10, 9);
    // The kept line never rises; the steps tried (worse) are dots only.
    const kept = useLoop.getState().trace.filter((p) => p.kept).map((p) => p.score);
    for (let i = 1; i < kept.length; i++) expect(kept[i]!).toBeLessThanOrEqual(kept[i - 1]!);
    expect(useLoop.getState().trace.some((p) => !p.kept && p.score > kept[0]!)).toBe(true);
  }, slow(120000));
});
