// Round 24, W6: several motors (the user: "I want the ability to have miltiple motors and such. Like hub motors are a
// seperate motor per wheel. Or, Maybe the rear wheels are a gas motor and the front are electric"): motors added in the
// node view, each with its own engine, gear and wires, and the simulation driving each one's corners with its own push.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign } from '../src/app/store';
import { drivelineOf, driveUnits, centerDiffOf, MAIN_MOTOR } from '../src/app/driveline';
import { nodeGraph, wireFor, ADDABLE, ONE_ONLY } from '../src/app/nodes/graph';
import { applyWire, applyChoice, applyEdit, addDiff, addMotor, removeDiffNode } from '../src/app/nodes/edits';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';
import { undo, initHistory, resetHistory } from '../src/app/history';
import { buildVehicleProblem, motorsOf } from '../src/app/optimizer';
import { assembleVehicle, type VehicleProblem } from '../src/core/optimize/vehicle';
import { planCarOf, driveUnitsOf, powertrainForce } from '../src/core/tests/run';
import { axlesDriveLimit, combinedLimit, planSpeeds } from '../src/core/tests/plan';
import type { SegmentSpec } from '../src/core/tests/segments';
import { runTest } from '../src/core';
import { carProfileDesign } from '../src/app/carProfiles';
import { segmentSpec, planOption, driverSpeedOf, TEST_PRESETS, type TestDesign } from '../src/app/tests';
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
const powered = () => (['FL', 'FR', 'RL', 'RR'] as const).map((id) => { const c = st().settings[id]; return c.powered ? `${id}:${c.drive}` : `${id}:-`; });
const graph = () => nodeGraph(pickDesign(st()), 'car');
const geoms = (p: VehicleProblem) => Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));

/** An electric motor through its own differential to the front, beside the (gas) Powertrain on the rear. */
function electricFront(): string {
  st().setPowertrain({ kind: 'gas' });
  const m = addMotor();
  applyChoice({ op: 'ptKind', motor: m }, 'electric');
  const d = addDiff();
  applyWire({ op: 'drive', from: { motor: m }, to: d });
  applyWire({ op: 'drive', from: { diff: d, out: 0 }, to: 'FL' });
  applyWire({ op: 'drive', from: { diff: d, out: 1 }, to: 'FR' });
  return m;
}

describe('motors in the node view', () => {
  it('a motor can be added (no longer one per car), each its own node, removable, named as the first', () => {
    expect(ADDABLE.map((a) => a.kind)).toContain('motor');
    expect(ONE_ONLY.some((a) => /Motor/.test(a.label))).toBe(false);
    const id = addMotor([40, 60]);
    expect(id).toBe('motor-2');
    expect(addMotor()).toBe('motor-3');
    expect(st().nodeLayout?.['car/motor-2']).toEqual([40, 60]);
    const n = graph().nodes.find((x) => x.id === 'motor-2')!;
    expect([n.title, n.removable, n.off]).toEqual(['Powertrain', true, true]);
    // (Its engine starts as the first one's: a second motor is often the same.)
    expect(drivelineOf(st()).motors![0]!.pt).toEqual(st().powertrain);
    expect(graph().nodes.find((x) => x.id === MAIN_MOTOR)!.removable).toBeUndefined();
  });

  it('a hub motor at each wheel: four motors, each wired to its own corner', () => {
    const ids = [MAIN_MOTOR, addMotor(), addMotor(), addMotor()];
    (['FL', 'FR', 'RL', 'RR'] as const).forEach((c, k) => {
      const r = wireFor({ node: ids[k]!, row: 'drive' }, { node: `corner-${c}`, row: 'drive' }, st());
      expect(r).toEqual({ op: 'drive', from: k === 0 ? 'motor' : { motor: ids[k] }, to: c });
      applyWire(r as never);
    });
    expect(powered()).toEqual(['FL:hub', 'FR:hub', 'RL:hub', 'RR:hub']);
    expect(driveUnits(drivelineOf(st()), st().settings).map((u) => [u.motor, u.corners])).toEqual([[MAIN_MOTOR, ['FL']], ['motor-2', ['FR']], ['motor-3', ['RL']], ['motor-4', ['RR']]]);
    const g = graph();
    // (The rear differential the settings made is still there, fed by the first motor, its outputs now unwired.)
    expect(g.edges.filter((e) => e.kind === 'drive').map((e) => `${e.from}>${e.to}`).sort()).toEqual(['motor-2>corner-FR', 'motor-3>corner-RL', 'motor-4>corner-RR', 'powertrain>corner-FL', 'powertrain>diff-rear']);
    expect(g.nodes.find((x) => x.id === 'motor-3')!.rows.find((r) => r.id === 'drive')!.text).toBe('RL');
    const { problem } = buildVehicleProblem(st());
    expect(problem.motors!.map((m) => m.corners)).toEqual([['FR'], ['RL'], ['RR']]);
  });

  it('an electric front and a gas rear: each its own engine and gear; taken out, the front isn’t driven', () => {
    const m = electricFront();
    expect(powered()).toEqual(['FL:chassis', 'FR:chassis', 'RL:chassis', 'RR:chassis']);
    const pt = () => drivelineOf(st()).motors!.find((x) => x.id === m)!.pt;
    expect([pt().kind, st().powertrain.kind]).toEqual(['electric', 'gas']);
    applyEdit({ op: 'powertrain', key: 'ratio', motor: m }, '9.5');
    expect(pt().ratio.value).toBe(9.5);
    expect(st().powertrain.ratio.value).not.toBe(9.5);
    // (Each its own: no center differential between them, so no drive split on either.)
    expect(centerDiffOf(st())).toBeUndefined();
    expect(graph().nodes.find((x) => x.id === m)!.rows.some((r) => r.id === 'split')).toBe(false);
    const p = motorsOf(st())!;
    expect(p).toHaveLength(1);
    expect([p[0]!.corners, p[0]!.powertrain!.kind, p[0]!.powertrain!.ratio, p[0]!.centerDiff]).toEqual([['FL', 'FR'], 'electric', 9.5, undefined]);
    removeDiffNode(m);
    expect(powered()).toEqual(['FL:-', 'FR:-', 'RL:chassis', 'RR:chassis']);
    expect(drivelineOf(st()).motors).toBeUndefined();
    expect(motorsOf(st())).toBeUndefined();
  });

  it('one motor driving both ends through hub motors shows the drive split', () => {
    const m = addMotor();
    applyWire({ op: 'drive', from: { motor: m }, to: 'FL' });
    applyWire({ op: 'drive', from: { motor: m }, to: 'RL' });
    expect(graph().nodes.find((x) => x.id === m)!.rows.some((r) => r.id === 'split')).toBe(true);
  });

  it('the Vehicle panel changing a corner keeps the motors added; one Undo a wire; saved (format 83) and read back', () => {
    const m = electricFront();
    st().setCornerSetting('RR', 'powered', false);
    expect(drivelineOf(st()).motors!.map((x) => [x.id, x.to])).toEqual([[m, ['diff-1']]]);
    // Set elsewhere wholesale (a car profile): the motors stay, unwired.
    useApp.setState({ settings: defaultDesign().settings });
    expect(drivelineOf(st()).motors!.map((x) => [x.id, x.to])).toEqual([[m, []]]);
    useApp.getState().applyDesign(defaultDesign(), null, null);
    initHistory();
    resetHistory();
    addMotor();
    expect(drivelineOf(st()).motors).toHaveLength(1);
    undo();
    expect(drivelineOf(st()).motors).toBeUndefined();
    const m2 = electricFront();
    const before = drivelineOf(st()).motors![0]!.pt.peakPower.value;
    applyEdit({ op: 'powertrain', key: 'peakPower', motor: m2 }, '55');
    expect(drivelineOf(st()).motors![0]!.pt.peakPower.value).not.toBe(before);
    const saved = JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'w6')));
    expect(saved.formatVersion).toBe(FORMAT_VERSION);
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(83);
    const back = importProject(saved).design;
    expect(back.driveline).toEqual(st().driveline);
    expect((['FL', 'FR'] as const).map((c) => back.settings[c].powered)).toEqual([true, true]);
    // A motor's wire to what another motor drives is dropped (each driven from one place).
    saved.driveline.motors[0].to = ['diff-rear'];
    expect(importProject(saved).design.driveline?.motors?.[0]?.to ?? []).toEqual([]);
  });
});

describe('several motors in the simulation', () => {
  it('each motor drives its own corners; the first those no other drives; one motor as before', () => {
    const one = buildVehicleProblem(st()).problem;
    expect(one.motors).toBeUndefined();
    electricFront();
    const p = buildVehicleProblem(st()).problem;
    const asm = assembleVehicle(p, geoms(p) as never)!;
    const units = driveUnitsOf(p, asm);
    expect(units.map((u) => u.corners)).toEqual([['RL', 'RR'], ['FL', 'FR']]);
    // Together, the push is both motors'.
    const total = powertrainForce(p, asm)!;
    expect(total(10)).toBeCloseTo(units[0]!.force!(10) + units[1]!.force!(10), 6);
    const car = planCarOf(p, asm)!;
    expect(car.driveAxles!(10)).toEqual({ front: units[1]!.force!(10), rear: units[0]!.force!(10) });
    // (The slowest motor's top speed caps the plan: past it, that one would over-rev.)
    expect(car.gearTop).toBeCloseTo(Math.min(units[0]!.top!, units[1]!.top!), 6);
  });

  it('the plan: each axle within its own motors’ push; with more of it the car speeds up quicker', () => {
    st().setPowertrain({ kind: 'gas' });
    const base = buildVehicleProblem(st()).problem;
    const asm0 = assembleVehicle(base, geoms(base) as never)!;
    const rearOnly = planCarOf(base, asm0)!;
    electricFront();
    const p = buildVehicleProblem(st()).problem;
    const asm = assembleVehicle(p, geoms(p) as never)!;
    const awd = planCarOf(p, asm)!;
    const W = awd.mass * 9.80665;
    // A weak front motor adds no more than its push; none at all, the rear alone.
    const tires = combinedLimit({ ...awd, driveSplit: 0.5 }, 0.95, 0, 'drive');
    expect(axlesDriveLimit(awd, 0.95, 0, 0, { front: 0, rear: 1e9 })).toBeCloseTo(combinedLimit({ ...awd, drivenFront: false }, 0.95, 0, 'drive'), 6);
    const weak = axlesDriveLimit(awd, 0.95, 0, 0, { front: 0.05 * W, rear: 0.1 * W });
    expect(weak).toBeCloseTo(0.15, 3);
    expect(axlesDriveLimit(awd, 0.95, 0, 0, { front: Infinity, rear: Infinity })).toBeGreaterThanOrEqual(tires - 1e-9);
    // A straight from rest: the electric front's push added makes it quicker.
    const seg: SegmentSpec = { distance: 150, v0: 0, v1: 60, path: 'straight', radius: 0, grade: 0, bank: 0 } as SegmentSpec;
    const t1 = planSpeeds([seg], rearOnly, [0.95]).time, t2 = planSpeeds([seg], awd, [0.95]).time;
    expect(t2).toBeLessThan(t1);
  });

  it('driven over time: the road car on the drag strip, quicker with a hub motor added at each wheel it doesn’t drive', () => {
    const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Drag strip'))!.make(), id: 't' } as TestDesign;
    const drive = () => {
      const { problem: p } = buildVehicleProblem(st());
      return runTest(p, geoms(p) as never, t.segments.map((g) => segmentSpec(g, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t, false) });
    };
    useApp.getState().applyDesign(carProfileDesign('road'), null, null);
    const free = (['FL', 'FR', 'RL', 'RR'] as const).filter((c) => !st().settings[c].powered);
    expect(free).toHaveLength(2);
    const one = drive();
    for (const c of free) { const m = addMotor(); applyWire({ op: 'drive', from: { motor: m }, to: c }); }
    expect(buildVehicleProblem(st()).problem.motors!.map((m) => m.corners)).toEqual(free.map((c) => [c]));
    const two = drive();
    expect([one.ended, two.ended]).toEqual([undefined, undefined]);
    expect(two.driven).toBe(true);
    expect(two.time!).toBeLessThan(one.time!);
    // (The added motors' push was used: more at the wheels than the one engine's peak.)
    const peak = Math.max(...two.ride!.metrics!.driveUse!.map((x) => x.power));
    expect(peak).toBeGreaterThan(st().powertrain.peakPower.value * 1000);
  }, slow(480000));
});
