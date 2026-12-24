// Round 24, W8: several master cylinders and proportioning valves (the user: "Master cylinder and proportioning valve
// should be allowed to have multiple … a handbrake is a type of master cylinder, so on master cylinder just have a drop
// down for handbreak and pedal"; "2 master cylinders on the same pedal where 1 goes to both front tires and the other
// goes to both rear"; "a steering brake"; a valve: "1 input and 1, 2, or 4 outputs with a valve to control flow between
// each. 50% would be 50% of the flow to output 1 in a setup with 2").
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign } from '../src/app/store';
import { nodeGraph, wireFor, ADDABLE, ONE_ONLY, type WireOp } from '../src/app/nodes/graph';
import { applyWire, applyEdit, applyChoice, applyMode, addBrakePart, removeDiffNode } from '../src/app/nodes/edits';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';
import { brakesOf, brakeBiasOf, buildVehicleProblem } from '../src/app/optimizer';
import { dualOf, valveBias, valveShares, valveOf, handbrakeCorners, steerBrakeCorners, mcsOf, absCorners } from '../src/app/brakeLines';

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
const brakes = () => (['FL', 'FR', 'RL', 'RR'] as const).map((id) => st().settings[id].brake);
/** The front share of the braking from the hydraulics alone (every valve bypassed). */
const hydraulic = () => brakesOf({ ...st(), brakes: { ...st().brakes, on: true }, nodeModes: { valve: 'bypass' }, brakeLines: { ...(st().brakeLines ?? {}), valves: (st().brakeLines?.valves ?? []).map((v) => ({ ...v, mode: 'bypass' as const })) } })!.capacity.bias;

describe('the Add menu', () => {
  it('master cylinders and valves can be added, as many as wanted; only the trailer is one per car', () => {
    expect(ADDABLE.map((a) => a.kind)).toEqual(expect.arrayContaining(['mc', 'valve']));
    expect(ONE_ONLY.map((a) => a.label)).toEqual(['Trailer']);
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(85);
  });
});

describe('master cylinders', () => {
  it('each is a node titled Master cylinder, its type a drop-down (Pedal, Handbrake, Steering brake)', () => {
    const mcs = graph().nodes.filter((n) => n.title === 'Master cylinder');
    expect(mcs.map((n) => n.id)).toEqual(['mc', 'handbrake']);
    expect(mcs.map((n) => n.rows.find((r) => r.id === 'type')!.choice!.value)).toEqual(['pedal', 'handbrake']);
    expect(mcs[0]!.rows.find((r) => r.id === 'type')!.choice!.options.map((o) => o[0])).toEqual(['pedal', 'handbrake', 'steer']);
    // The first two stay (their type can change); one added can be taken out.
    expect(mcs.map((n) => !!n.removable)).toEqual([false, false]);
    const id = addBrakePart('mc');
    expect(id).toBe('mc-2');
    expect(graph().nodes.find((n) => n.id === id)).toMatchObject({ title: 'Master cylinder', removable: true });
  });

  it('two on the pedal, one to the fronts and one to the rears: a balance bar shares the pedal, and sets the bias', () => {
    const id = addBrakePart('mc');
    wire('mc', 'brake', 'corner-FL', 'brake');
    wire(id, 'brake', 'corner-RL', 'brake');
    // (An axle's two corners share one circuit: the other moves with it.)
    expect(st().brakeLines?.pedal).toEqual({ RL: id, RR: id });
    expect(dualOf(st())).toBe(true);
    expect(st().brakes.dualMc).toBe(true);
    expect(brakesOf({ ...st(), brakes: { ...st().brakes, on: true } })!.system.dualMc).toBe(true);
    // The bias is the hydraulics' (no valve between): the balance bar moves it.
    const b0 = brakeBiasOf(st());
    applyEdit({ op: 'brake', key: 'balanceFront' }, '70');
    expect(brakeBiasOf(st())).toBeGreaterThan(b0 + 0.02);
    // Each shows its circuit's bore and its share of the balance bar (the rear's the rest of the front's).
    applyChoice({ op: 'hydraulics' }, 'on');
    const g = graph();
    expect(g.nodes.find((n) => n.id === 'mc')!.rows.find((r) => r.id === 'bore')!.inputs![0]!.to).toEqual({ op: 'brake', key: 'mcBoreF' });
    expect(g.nodes.find((n) => n.id === id)!.rows.find((r) => r.id === 'bore')!.inputs![0]!.to).toEqual({ op: 'brake', key: 'mcBoreR' });
    expect(g.nodes.find((n) => n.id === id)!.rows.find((r) => r.id === 'balance')!.inputs![0]!.field.value).toBeCloseTo(30, 6);
    applyEdit({ op: 'balanceRear' }, '40');
    expect(st().brakes.balanceFront.value).toBeCloseTo(60, 6);
    // The Brakes panel's tick, off: every corner back on the first.
    st().setBrakes({ dualMc: false });
    expect(dualOf(st())).toBe(false);
    expect(st().brakes.dualMc).toBe(false);
    // And on: the rears from a second one (W14: through their ABS channels, kept — fed from it).
    st().setBrakes({ dualMc: true });
    expect(st().brakeLines?.pedal).toBeUndefined();
    expect(st().brakeLines?.abs).toEqual([{ id: 'abs', inputs: { 2: id, 3: id } }]);
    expect(dualOf(st())).toBe(true);
    // (The fronts were wired straight from the first above: around the ABS module.)
    expect(absCorners(st())).toEqual(['RL', 'RR']);
  });

  it('a Handbrake one locks the corners wired to it, with the first handbrake’s', () => {
    const id = addBrakePart('mc');
    applyChoice({ op: 'mcType', id }, 'handbrake');
    expect(mcsOf(st()).find((m) => m.id === id)!.type).toBe('handbrake');
    // (W14: into the corner's one Brake socket, not a valve's input.)
    expect(wireFor({ node: id, row: 'hand' }, { node: 'valve', row: 'in' }, st())).toHaveProperty('refused');
    wire(id, 'hand', 'corner-FL', 'brake');
    expect(handbrakeCorners(st())).toEqual(['FL', 'RL', 'RR']);
    expect(buildVehicleProblem(st()).problem.handbrake).toEqual(['FL', 'RL', 'RR']);
    applyMode({ mc: id }, 'off');
    expect(handbrakeCorners(st())).toEqual(['RL', 'RR']);
    expect(graph().edges.find((e) => e.from === id)!.off).toBe(true);
    // Taken off again (the wire cut).
    applyMode({ mc: id }, 'on');
    applyWire(graph().edges.find((e) => e.from === id)!.cut!);
    expect(handbrakeCorners(st())).toEqual(['RL', 'RR']);
  });

  it('a Steering brake one: wired to a corner’s Brake socket, with its pedal line (W14: one socket)', () => {
    const id = addBrakePart('mc');
    applyChoice({ op: 'mcType', id }, 'steer');
    expect(wireFor({ node: id, row: 'steerBrake' }, { node: 'abs', row: 'ch2' }, st())).toHaveProperty('refused');
    wire(id, 'steerBrake', 'corner-RL', 'brake');
    wire(id, 'steerBrake', 'corner-RR', 'brake');
    expect(steerBrakeCorners(st())).toEqual(['RL', 'RR']);
    // (Its pedal line kept: three wires into the one socket — the ABS channel's, the handbrake's, the steering brake's.)
    const into = graph().edges.filter((e) => e.to === 'corner-RL' && e.toRow === 'brake').map((e) => e.from).sort();
    expect(into).toEqual(['abs', 'handbrake', id].sort());
    expect(graph().nodes.find((n) => n.id === 'corner-RL')!.rows.find((r) => r.id === 'brake')!.text).toBe('outboard · ABS · handbrake · steering brake');
    expect(graph().nodes.find((n) => n.id === 'corner-RL')!.rows.some((r) => r.id === 'steerBrake' || r.id === 'hand' || r.id === 'abs')).toBe(false);
    // Not a handbrake: the drift style's handbrake stays the rears' as before.
    expect(handbrakeCorners(st())).toEqual(['RL', 'RR']);
  });

  it('a type that no longer gives pressure takes its corners off (they don’t brake, with why)', () => {
    applyChoice({ op: 'mcType', id: 'mc' }, 'handbrake');
    expect(brakes()).toEqual(['none', 'none', 'none', 'none']);
    expect(st().notice?.text ?? '').toMatch(/no longer brake/);
    // A pedal one added, wired: they brake again.
    const id = addBrakePart('mc');
    st().setCornerSetting('FL', 'brake', 'outboard');
    expect(st().settings.FL.brake).toBe('outboard');
    expect(mcsOf(st()).some((m) => m.id === id && m.type === 'pedal')).toBe(true);
  });

  it('one added taken out: the corners wired from it don’t brake', () => {
    const id = addBrakePart('mc');
    wire(id, 'brake', 'corner-RL', 'brake');
    removeDiffNode(id);
    expect(brakes()).toEqual(['outboard', 'outboard', 'none', 'none']);
    expect(graph().nodes.some((n) => n.id === id)).toBe(false);
  });
});

describe('proportioning valves', () => {
  it('the first: two outputs, the fronts on the first and the rears on the second; its first share is the Brake bias', () => {
    const v = graph().nodes.find((n) => n.id === 'valve')!;
    expect(v.rows.filter((r) => r.out).map((r) => r.id)).toEqual(['out0', 'out1']);
    const bias = st().vehicle.brakeBias.value;
    expect(v.rows.find((r) => r.id === 'out0')!.inputs![0]!.field.value).toBeCloseTo(bias, 9);
    expect(brakeBiasOf(st())).toBeCloseTo(bias / 100, 9);
    applyEdit({ op: 'valveShare', id: 'valve', out: 1 }, '35');
    expect(st().vehicle.brakeBias.value).toBeCloseTo(65, 9);
    expect(brakeBiasOf(st())).toBeCloseTo(0.65, 9);
    // The tests' brakes (the capacity) follow it: the valve lowers the axle that would get more.
    expect(brakesOf({ ...st(), brakes: { ...st().brakes, on: true } })!.capacity.bias).toBeCloseTo(0.65, 9);
  });

  it('one added: from the first pedal master cylinder, two outputs at 50 %; its shares are its outputs’ parts of the braking', () => {
    const id = addBrakePart('valve');
    expect(id).toBe('valve-2');
    expect(valveOf(st(), id)).toMatchObject({ from: 'mc', outputs: 2 });
    expect(valveShares(st(), valveOf(st(), id)!)).toEqual([50, 50]);
    wire(id, 'out0', 'corner-FL', 'brake');
    wire(id, 'out1', 'corner-RL', 'brake');
    expect(valveBias(st())).toBeCloseTo(0.5, 9);
    applyEdit({ op: 'valveShare', id, out: 0 }, '70');
    expect(valveShares(st(), valveOf(st(), id)!)).toEqual([70, 30]);
    expect(brakeBiasOf(st())).toBeCloseTo(0.7, 9);
    // Bypassed: the hydraulics' own.
    applyMode({ valve: id }, 'bypass');
    expect(brakeBiasOf(st())).toBeCloseTo(hydraulic(), 9);
    // Off: its corners don't brake (wires kept, faint), back on when it is.
    applyMode({ valve: id }, 'off');
    expect(brakes()).toEqual(['none', 'none', 'none', 'none']);
    expect(graph().edges.filter((e) => e.from === id).every((e) => e.off)).toBe(true);
    applyMode({ valve: id }, 'on');
    expect(brakes()).toEqual(['outboard', 'outboard', 'outboard', 'outboard']);
  });

  it('one output: it passes its share of the pressure (50 % to start); four outputs; fewer outputs take the corners on those gone off', () => {
    const id = addBrakePart('valve');
    wire(id, 'out1', 'corner-RL', 'brake');
    applyChoice({ op: 'valveOutputs', id }, '1');
    expect(brakes()).toEqual(['outboard', 'outboard', 'none', 'none']);
    expect(st().notice?.text ?? '').toMatch(/no longer has/);
    wire(id, 'out0', 'corner-RL', 'brake');
    wire('mc', 'brake', 'corner-FL', 'brake');
    const full = brakesOf({ ...st(), brakes: { ...st().brakes, on: true }, brakeLines: { ...st().brakeLines, valves: [{ ...valveOf(st(), id)!, mode: 'bypass' }] } })!.capacity.axleForce.rear;
    expect(brakesOf({ ...st(), brakes: { ...st().brakes, on: true } })!.capacity.axleForce.rear).toBeCloseTo(full / 2, 6);
    applyChoice({ op: 'valveOutputs', id }, '4');
    expect(graph().nodes.find((n) => n.id === id)!.rows.filter((r) => r.out).map((r) => r.id)).toEqual(['out0', 'out1', 'out2', 'out3']);
    expect(valveShares(st(), valveOf(st(), id)!)).toEqual([25, 25, 25, 25]);
  });

  it('wired from another pedal master cylinder', () => {
    const mc = addBrakePart('mc');
    const id = addBrakePart('valve');
    wire(mc, 'brake', id, 'in');
    expect(valveOf(st(), id)!.from).toBe(mc);
    expect(graph().edges.some((e) => e.from === mc && e.to === id && e.toRow === 'in')).toBe(true);
    // A handbrake gives no pressure.
    expect(wireFor({ node: 'handbrake', row: 'brake' }, { node: id, row: 'in' }, st())).toHaveProperty('refused');
  });
});

describe('saved and opened', () => {
  it('the master cylinders, valves and lines as wired', () => {
    const mc = addBrakePart('mc');
    const v = addBrakePart('valve');
    applyChoice({ op: 'mcType', id: 'handbrake' }, 'steer');
    wire('handbrake', 'steerBrake', 'corner-RL', 'brake');
    wire(mc, 'brake', v, 'in');
    wire(v, 'out1', 'corner-RL', 'brake');
    applyEdit({ op: 'valveShare', id: v, out: 0 }, '60');
    const back = importProject(JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'w8')))).design;
    expect(back.brakeLines).toEqual(st().brakeLines);
    expect(steerBrakeCorners(back)).toEqual(['RL']);
  });

  it('an older file with two master cylinders: the rears straight from a second one', () => {
    const f = JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'old')));
    const opened = importProject({ ...f, formatVersion: 84, brakes: { ...f.brakes, dualMc: true } }).design;
    // (W14, format 90: their ABS kept — through the first ABS module's channels, fed from the second.)
    expect(opened.brakeLines).toMatchObject({ abs: [{ id: 'abs', inputs: { 2: 'mc-2', 3: 'mc-2' } }], mcs: [{ id: 'mc-2', type: 'pedal' }] });
    expect(opened.brakeLines?.pedal).toBeUndefined();
    expect(absCorners(opened)).toEqual(['FL', 'FR', 'RL', 'RR']);
    expect(dualOf(opened)).toBe(true);
    expect(opened.brakes.dualMc).toBe(true);
    // One without: as it was.
    expect(importProject({ ...f, formatVersion: 84 }).design.brakeLines).toBeUndefined();
  });
});
