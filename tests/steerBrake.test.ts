// Round 24, W10: the steering brake in the tests (the user: "it should be used proportionally to the amount of turning
// after a certain angle of turning by defualt … Note that a steering brake on a locked diff miht require a warning since
// it would act like a handbrake instead"). A master cylinder of the Steering brake type brakes the corner wired to it on
// the inside of the turn, once the steering is past its *Starts at* share of the travel to the lock (70 % by default),
// in proportion up to the wheel's grip at the lock.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign } from '../src/app/store';
import { nodeGraph, wireFor, type WireOp } from '../src/app/nodes/graph';
import { applyWire, applyEdit, applyChoice, applyMode, addBrakePart } from '../src/app/nodes/edits';
import { serializeProject, importProject } from '../src/app/project';
import { buildVehicleProblem } from '../src/app/optimizer';
import { STEER_BRAKE_FROM } from '../src/app/brakeLines';
import { tiedToPartner, steerBrakeTied } from '../src/core/tests/steerBrake';
import { runTest } from '../src/core';
import { newSegment, segmentSpec, defaultChecks, type TestDesign } from '../src/app/tests';
import type { VehicleProblem } from '../src/core/optimize/vehicle';
import { slow } from './slow';

beforeEach(() => {
  useApp.getState().applyDesign(defaultDesign(), null, null);
  const s = useApp.getState();
  s.setLink('frontPair', false);
  s.setLink('rearPair', false);
  s.setLink('rearFromFront', false);
  s.setActiveCorner('FL');
});

const st = () => useApp.getState();
const graph = () => nodeGraph(pickDesign(st()), 'car');
const wire = (from: string, row: string, to: string, toRow: string) => {
  const r = wireFor({ node: from, row }, { node: to, row: toRow }, st());
  expect(r).not.toHaveProperty('refused');
  applyWire(r as WireOp);
};
/** A master cylinder added, made a steering brake, wired to the rears. */
const steerBrake = () => {
  const id = addBrakePart('mc');
  applyChoice({ op: 'mcType', id }, 'steer');
  wire(id, 'steerBrake', 'corner-RL', 'steerBrake');
  wire(id, 'steerBrake', 'corner-RR', 'steerBrake');
  return id;
};

describe('what the tests are told', () => {
  it('none until one is wired; then its corners and where it starts (70 % by default), as set; Off: none', () => {
    expect(buildVehicleProblem(st()).problem.steerBrakes).toBeUndefined();
    const id = steerBrake();
    expect(STEER_BRAKE_FROM).toBe(70);
    expect(buildVehicleProblem(st()).problem.steerBrakes).toEqual([{ corners: ['RL', 'RR'], from: 0.7 }]);
    const node = graph().nodes.find((n) => n.id === id)!;
    expect(node.rows.map((r) => r.id)).toEqual(['type', 'from', 'use', 'pull', 'steerBrake']); // (W11: its Pull)
    applyEdit({ op: 'steerBrakeFrom', id }, '50');
    expect(buildVehicleProblem(st()).problem.steerBrakes).toEqual([{ corners: ['RL', 'RR'], from: 0.5 }]);
    applyEdit({ op: 'steerBrakeFrom', id }, '150'); // (held below the lock)
    expect(buildVehicleProblem(st()).problem.steerBrakes![0]!.from).toBeCloseTo(0.99, 9);
    applyMode({ mc: id }, 'off');
    expect(buildVehicleProblem(st()).problem.steerBrakes).toBeUndefined();
  });

  it('saved and opened with where it starts', () => {
    const id = steerBrake();
    applyEdit({ op: 'steerBrakeFrom', id }, '55');
    const back = importProject(JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'w10')))).design;
    expect(back.brakeLines).toEqual(st().brakeLines);
    useApp.getState().applyDesign(back, null, null);
    expect(buildVehicleProblem(st()).problem.steerBrakes).toEqual([{ corners: ['RL', 'RR'], from: 0.55 }]);
  });
});

describe('a wheel tied to the other on its axle (the warning)', () => {
  const p = (diff: 'open' | 'locked', drive: 'chassis' | 'hub' | 'none', brake: 'outboard' | 'driveline' = 'outboard') => ({
    settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake, drive }, RR: { brake, drive } },
    diff: { rear: diff }, steerBrakes: [{ corners: ['RL', 'RR'], from: 0.7 }],
  }) as unknown as Pick<VehicleProblem, 'settings' | 'diff' | 'steerBrakes'>;
  it('a locked differential driving both, or a brake before the differential; not open, hub motors or undriven', () => {
    expect(tiedToPartner(p('locked', 'chassis'), 'RL')).toBe(true);
    expect(tiedToPartner(p('open', 'chassis', 'driveline'), 'RL')).toBe(true);
    expect(tiedToPartner(p('open', 'chassis'), 'RL')).toBe(false);
    expect(tiedToPartner(p('locked', 'hub'), 'RL')).toBe(false);
    expect(tiedToPartner(p('locked', 'none'), 'RL')).toBe(false);
    expect(steerBrakeTied(p('locked', 'chassis'))).toEqual(['RL', 'RR']);
  });
  it('on its node, with the rears driven through a locked differential', () => {
    const id = steerBrake();
    expect(graph().nodes.find((n) => n.id === id)!.rows.some((r) => r.id === 'tied')).toBe(false);
    for (const c of ['RL', 'RR'] as const) st().setCornerSetting(c, 'diff', 'locked');
    const rows = graph().nodes.find((n) => n.id === id)!.rows;
    expect(rows.find((r) => r.id === 'tied')?.text).toMatch(/^RL, RR: .*as a handbrake/);
  });
});

describe('over time', () => {
  const v = (x: number) => ({ text: String(x), value: x });
  const MPH = 0.44704;
  // A tight turn, slowly: near the steering's lock.
  const t = { id: 't', name: 't', checks: defaultChecks(), segments: [
    newSegment({ name: 'Lead', distance: v(10), speedStart: v(5 * MPH), speedEnd: v(5 * MPH) }),
    newSegment({ name: 'Turn', path: 'left', radius: v(6), distance: v(12), speedStart: v(5 * MPH), speedEnd: v(5 * MPH) }),
  ] } as unknown as TestDesign;
  const run = () => {
    const { problem } = buildVehicleProblem(st());
    const geoms = Object.fromEntries(Object.entries(problem.designs).map(([r, x]) => [r, x!.geometry]));
    return runTest(problem, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', ride: true, handling: true, driverSpeed: true });
  };
  it('a tight turn: the inside rear braked past where it starts, said in what the driver did; none without one', () => {
    const before = run();
    expect(before.segments[1]!.technique ?? '').not.toMatch(/steering brake/);
    const id = steerBrake();
    applyEdit({ op: 'steerBrakeFrom', id }, '20');
    const out = run();
    expect(out.ended).toBeUndefined();
    expect(out.segments[1]!.technique).toMatch(/the steering brake on the inside wheel \([\d.]+ s, at most \d+ % of its grip\)/);
    expect(out.segments[1]!.technique).not.toMatch(/as a handbrake/);
  }, slow(300000));
});
