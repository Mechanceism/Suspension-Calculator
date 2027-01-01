import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { TestRun } from '../src/core/tests/run';
import type { VehicleProblem } from '../src/core/optimize/vehicle';
import { slow } from './slow';

// Round 14, P2 / P3: the user's Improve on Visceral 2 drove the same round six times (rounds 4–9): nothing was kept,
// so each round started from the same design, the points' optimizer found the same move (no coordinate at its range
// end: wider ranges change nothing) and its steps drove to the same scores. Here the points' optimizer always
// proposes moving one coordinate 10 mm, and every step of that move drives slower.
const probe: { root?: string; point?: string; axis?: number; x0?: number; atLimit: boolean; drives: number; inFlight: number; maxInFlight: number; others?: string; rest: boolean } = { atLimit: false, drives: 0, inFlight: 0, maxInFlight: 0, rest: false };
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
          const moved = v.root === probe.root && v.point === probe.point && v.axis === probe.axis;
          return { ...v, before: b, after: moved ? b + 10 : b, atLimit: moved && probe.atLimit };
        });
        return { result: { geometries: {}, variables, goals: [], status: 'ok', iterations: 1, cost0: 1, cost: 1 }, stopped: false };
      }),
    }),
    runTestJob: (p: VehicleProblem) => (probe.inFlight++, probe.maxInFlight = Math.max(probe.maxInFlight, probe.inFlight), {
      cancel() {},
      done: Promise.resolve().then((): TestRun => {
        probe.drives++;
        probe.inFlight--;
        // 1 % slower per mm moved: every step is worse than not moving.
        // (T2: with `rest`, any change but the probe's coordinate is 0.01 s faster, so the driving search keeps a try.)
        const others = JSON.stringify(Object.fromEntries(Object.entries(p.designs).map(([k, d]) => [k, { ...d!.geometry, [probe.point!]: null }])));
        probe.others ??= others;
        const time = 10 + 0.1 * Math.abs(valueOf(p) - (probe.x0 ?? valueOf(p))) - (probe.rest && others !== probe.others ? 0.01 : 0);
        return { severity: 'pass', passed: true, states: [], time, distance: 100, segments: [{ index: 0, severity: 'pass', passed: true, maxUtilization: 0.9, impossible: false, steer: null, findings: [] }] };
      }),
    }),
  };
});

async function improve(atLimit: boolean, tries = 0) {
  probe.atLimit = atLimit; probe.drives = 0; probe.root = undefined; probe.maxInFlight = 0; probe.others = undefined; probe.rest = tries > 0;
  (globalThis as unknown as { confirm: () => boolean }).confirm = () => true;
  (globalThis as unknown as { window: unknown }).window = Object.assign(globalThis, { location: { search: '' } });
  const { useApp, defaultDesign } = await import('../src/app/store');
  const { withUseCase } = await import('../src/app/useCases');
  const { optimizeTests, useLoop, setMaxWiden, setRateSettings, setDriveTries, setMinStep } = await import('../src/app/testOptimize');
  const d0 = defaultDesign();
  useApp.getState().applyDesign({ ...d0, ...withUseCase(d0, 'track') } as never, null, null);
  setMaxWiden(10);
  setMinStep(0.25);
  setRateSettings({ withLoop: false });
  setDriveTries(tries);
  const active = useApp.getState().tests.find((t) => t.name === 'Autocross (simple)')!;
  await optimizeTests('test', active, 'improve');
  return useLoop.getState().log;
}

describe('round 14: the loop doesn\'t repeat itself', () => {
  beforeEach(() => { probe.drives = 0; });

  it('P3: nothing kept and no coordinate at its range end: not widened (it would repeat the round), it stops', async () => {
    const log = await improve(false);
    expect(log.some((l) => /no step better/.test(l))).toBe(true);
    expect(log.some((l) => /widening the ranges/.test(l))).toBe(false);
    expect(log.some((l) => /wider ranges would repeat this round/.test(l))).toBe(true);
    expect(log.filter((l) => /^Round \d+: optimizing/.test(l)).length).toBe(1);
    expect(log.at(-1)).toMatch(/Stopped improving|reused/);
  }, slow(120000));

  it('P3: a coordinate at its range end: widened as before; P2: the same step designs not driven again', async () => {
    const log = await improve(true);
    // ×2, ×3, ×4, ×5, ×10: six rounds, the same move each time (the mock ignores the ranges).
    expect(log.filter((l) => /widening the ranges/.test(l)).length).toBe(5);
    expect(log.filter((l) => /^Round \d+: optimizing/.test(l)).length).toBe(6);
    // The start and the three steps (full, ½, ¼) of the first round are driven; the later rounds' steps are the same designs
    // (15 reused). The separate front / rear try at the end drives one new design and reuses one more.
    expect(probe.drives).toBe(5);
    expect(log.some((l) => /16 test runs of designs driven before reused/.test(l))).toBe(true);
    // P4: the round's three steps driven together (one after another before: one run at a time with one test).
    expect(log.some((l) => /steps tried: full .*, ½ .*, ¼ /.test(l))).toBe(true);
    expect(probe.maxInFlight).toBe(Math.min(3, (await import('../src/app/workerPool')).POOL_SIZE));
  }, slow(120000));

  it('round 41, T2: a points step undone and the search moved on: the next round is the search only, then the points again', async () => {
    const log = await improve(false, 8);
    const at = (re: RegExp) => log.findIndex((l) => re.test(l));
    expect(at(/^Round 1: no step better/)).toBeGreaterThan(0);
    expect(at(/^Round 1: driving search kept/)).toBeGreaterThan(0);
    expect(at(/^Round 2: the points step left out/)).toBeGreaterThan(0);
    expect(at(/^Round 2: optimizing/)).toBe(-1);
    // The search only found nothing more: the points step once more (the design changed since the undone one), not stopped.
    expect(at(/^Round 3: optimizing/)).toBeGreaterThan(0);
  }, slow(120000));

  it('round 41: the same run twice, the same tries and the same log (the driving search seeded)', async () => {
    const { useApp } = await import('../src/app/store');
    const design = () => { const s = useApp.getState(); return JSON.stringify([s.geom, s.corners]); };
    const a = await improve(false, 8), da = design();
    const b = await improve(false, 8), db = design();
    expect(a.some((l) => /driving search kept/.test(l))).toBe(true);
    // (The rounds' times differ from run to run: not compared.)
    const same = (l: string[]) => l.filter((x) => !/^Round \d+ took /.test(x));
    expect(a.some((l) => /^Round 1 took /.test(l))).toBe(true);
    expect(same(b)).toEqual(same(a));
    expect(db).toBe(da);
  }, slow(120000));

  it('P4: the longest tests start first (by their last compute time; unknown last, else the order kept)', async () => {
    const { longestFirst } = await import('../src/app/panels/TestsPanels');
    const ms: Record<string, number> = { a: 5, b: 50, d: 20 };
    expect(longestFirst(['a', 'b', 'c', 'd'], (x) => x, (k) => ms[k])).toEqual(['b', 'd', 'a', 'c']);
    expect(longestFirst(['x', 'y', 'z'], (x) => x, () => undefined)).toEqual(['x', 'y', 'z']);
  });
});
