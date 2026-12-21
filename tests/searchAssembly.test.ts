import { describe, expect, it, vi } from 'vitest';
import type { TestRun } from '../src/core/tests/run';
import type { VehicleProblem } from '../src/core/optimize/vehicle';
import { assemblyMoves, assemblyCandidates } from '../src/core/optimize/assemblyMoves';
import { slow } from './slow';

// Round 14, P12: assembly moves in the driving search. Here the lap is faster only for more caster — the lower ball
// joint forward and the upper one back together (0.3 % per mm, up to 5 mm); either alone, or both the same way, or
// any other coordinate moved costs time.
const probe: { x0?: Map<string, number> } = {};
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
        const now = values(p), d = (k: string) => (now.get(k) ?? 0) - (probe.x0?.get(k) ?? now.get(k) ?? 0);
        const dl = d('FL.lcaOut.2'), du = d('FL.ucaOut.2');
        let time = 10 - 0.03 * Math.min(5, Math.max(0, Math.min(dl, -du))) + 0.02 * Math.abs(dl + du);
        for (const k of now.keys()) if (k !== 'FL.lcaOut.2' && k !== 'FL.ucaOut.2') time += 0.02 * Math.abs(d(k));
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

describe('round 14, P12: assembly moves', () => {
  const v = (root: string, point: string, axis: number) => ({ root, point, axis });
  const vars = [v('FL', 'ucaOut', 0), v('FL', 'ucaOut', 2), v('FL', 'lcaOut', 0), v('FL', 'lcaOut', 2), v('FL', 'trOuter', 2), v('FL', 'ucaFwd', 1), v('FL', 'ucaAft', 1), v('RL', 'lcaFwd', 1)];

  it('the moves the free coordinates allow: rigid ones (two points or more), twists (both points)', () => {
    const m = assemblyMoves(vars);
    const byName = Object.fromEntries(m.map((x) => [x.name, x.d]));
    expect(byName['front upright fore / aft']).toEqual([0, 1, 0, 1, 1, 0, 0, 0]);
    expect(byName['front upright in / out']).toEqual([1, 0, 1, 0, 0, 0, 0, 0]);
    expect(byName['front caster']).toEqual([0, -1, 0, 1, 0, 0, 0, 0]);
    expect(byName['front kingpin inclination']).toEqual([-1, 0, 1, 0, 0, 0, 0, 0]);
    expect(byName['front upper arm (inner pivots) up / down']).toEqual([0, 0, 0, 0, 0, 1, 1, 0]);
    expect(byName['front upper arm side-view angle']).toEqual([0, 0, 0, 0, 0, 1, -1, 0]);
    // The rear has only one of the lower arm's pivots free: nothing for it.
    expect(m.some((x) => x.name.startsWith('rear'))).toBe(false);
    // A coordinate not free (here the upper ball joint fore / aft): no caster.
    expect(assemblyMoves(vars, (i) => i !== 1).some((x) => x.name === 'front caster')).toBe(false);
  });

  it('tries along them: mirrored pairs, the points of a move together, within the limits', () => {
    const m = assemblyMoves(vars);
    const n = vars.length, x = Array(n).fill(0), lo = Array(n).fill(-25), hi = Array(n).fill(25), scale = Array(n).fill(50);
    const { cands, names } = assemblyCandidates(x, lo, hi, scale, m, 0.05, 6, { rand: seeded(2) });
    expect(cands.length).toBe(6);
    expect(cands[0]!.map((c, i) => c + cands[1]![i]!).every((c) => Math.abs(c) < 1e-12)).toBe(true);
    for (const [j, c] of cands.entries()) {
      // A caster-only try moves the two ball joints fore / aft by the same amount, opposite ways.
      if (names[j]!.length === 1 && names[j]![0] === 'front caster') expect(c[1]).toBeCloseTo(-c[3]!, 12);
      expect(c.every((v) => v >= -25 && v <= 25)).toBe(true);
    }
  });

  it('the loop: a gain only a twist reaches is found with assemblies, not with points alone', async () => {
    (globalThis as unknown as { confirm: () => boolean }).confirm = () => true;
    (globalThis as unknown as { window: unknown }).window = Object.assign(globalThis, { location: { search: '' } });
    const { useApp, defaultDesign } = await import('../src/app/store');
    const { withUseCase } = await import('../src/app/useCases');
    const { optimizeTests, useLoop, setMaxWiden, setRateSettings, setDriveTries, setSearchMoves } = await import('../src/app/testOptimize');
    const { useRun } = await import('../src/app/panels/TestsPanels');
    const run = async (moves: 'points' | 'assemblies' | 'both') => {
      vi.spyOn(Math, 'random').mockImplementation(seeded(4));
      probe.x0 = undefined;
      const d0 = defaultDesign();
      useApp.getState().applyDesign({ ...d0, ...withUseCase(d0, 'track') } as never, null, null);
      setMaxWiden(1);
      setRateSettings({ withLoop: false });
      setDriveTries(96);
      setSearchMoves(moves);
      const active = useApp.getState().tests.find((t) => t.name === 'Autocross (simple)')!;
      await optimizeTests('test', active, 'improve');
      vi.restoreAllMocks();
      return { time: useRun.getState().results[active.id]!.result.time!, log: useLoop.getState().log };
    };
    const pts = await run('points');
    const asm = await run('assemblies');
    expect(asm.log.some((l) => /driving search kept .*assembly: [^)]*caster/.test(l))).toBe(true);
    expect(asm.time).toBeLessThan(9.95);
    expect(asm.time).toBeLessThan(pts.time - 0.02);
  }, slow(120000));
});
