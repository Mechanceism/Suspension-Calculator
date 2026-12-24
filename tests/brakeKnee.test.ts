// Round 24, W9: a proportioning valve's *Knee and slope* (the user: "Knee&slope and Fixed pressure percentage should be
// options"), and the ABS module node (the user: "we need a node for an ABS module"). With a knee, each output passes
// the full pressure up to its knee, then its slope of each bar above it: the bias moves with how hard the car brakes,
// and the tests take it at each braking's force.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign } from '../src/app/store';
import { nodeGraph, wireFor, ADDABLE, type WireOp } from '../src/app/nodes/graph';
import { applyWire, applyEdit, applyChoice, applyMode, addBrakePart, removeDiffNode } from '../src/app/nodes/edits';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';
import { brakeBiasOf, brakeBiasCurveOf, buildVehicleProblem } from '../src/app/optimizer';
import { absCorners, absLowFor, kneeOut, valveOf } from '../src/app/brakeLines';
import { brakeSplit } from '../src/core/vehicle/vehicle';
import { biasAt, mostBraking } from '../src/core/vehicle/brakes';
import { runTest } from '../src/core';
import { newSegment, segmentSpec, defaultChecks, type TestDesign } from '../src/app/tests';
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
const brakes = () => (['FL', 'FR', 'RL', 'RR'] as const).map((id) => st().settings[id].brake);

describe('the bias as the braking force rises (core)', () => {
  it('no curve: the one bias, and the most braking as before', () => {
    expect(biasAt(0.6, undefined, 5000)).toBe(0.6);
    expect(mostBraking(6000, 3000, 0.6, undefined)).toBeCloseTo(Math.min(6000 / 0.6, 3000 / 0.4), 9);
  });
  it('a curve: read between its points, held at its ends; the most braking where both shares fit', () => {
    const c = { force: [1000, 3000], bias: [0.6, 0.8] };
    expect(biasAt(0.5, c, 500)).toBe(0.6);
    expect(biasAt(0.5, c, 2000)).toBeCloseTo(0.7, 9);
    expect(biasAt(0.5, c, 9000)).toBe(0.8);
    // Front 2400, rear 1000: at F, F·b(F) ≤ 2400 and F·(1 − b(F)) ≤ 1000.
    const F = mostBraking(2400, 1000, 0.5, c);
    const b = biasAt(0.5, c, F);
    expect(F * b).toBeLessThanOrEqual(2400 + 1e-6);
    expect(F * (1 - b)).toBeLessThanOrEqual(1000 + 1e-6);
    expect(Math.max(F * b - 2400, F * (1 - b) - 1000)).toBeGreaterThan(-1);
  });
});

describe('Knee and slope', () => {
  it('an output passes the full pressure up to its knee, then its slope of each bar above it', () => {
    const v = { id: 'v', from: 'mc', outputs: 2 as const, kind: 'knee' as const, knees: [30, 20], slopes: [100, 50] };
    expect(kneeOut(v, 1, 15)).toBe(15);
    expect(kneeOut(v, 1, 40)).toBeCloseTo(20 + 0.5 * 20, 9);
    expect(kneeOut(v, 0, 70)).toBe(70);
  });

  it('the valve’s drop-down: its outputs show a knee and a slope; the bias then rises toward the front with the force', () => {
    expect(brakeBiasCurveOf(st())).toBeUndefined();
    expect(buildVehicleProblem(st()).problem.brakeBiasCurve).toBeUndefined();
    applyChoice({ op: 'valveKind', id: 'valve' }, 'knee');
    expect(valveOf(st(), 'valve')!.kind).toBe('knee');
    const row = graph().nodes.find((n) => n.id === 'valve')!.rows.find((r) => r.id === 'out1')!;
    expect(row.inputs!.map((i) => [i.unit, i.field.value])).toEqual([['bar', 20], ['%', 50]]);
    const c = brakeBiasCurveOf(st())!;
    expect(c.force.length).toBeGreaterThan(5);
    // Light braking under the knees: the hydraulics' own; hard braking: the rears held back.
    expect(c.bias[c.bias.length - 1]!).toBeGreaterThan(c.bias[0]! + 0.02);
    for (let k = 1; k < c.bias.length; k++) expect(c.bias[k]!).toBeGreaterThanOrEqual(c.bias[k - 1]! - 1e-9);
    expect(buildVehicleProblem(st()).problem.brakeBiasCurve).toEqual(c);
    // The rear's knee raised past the pressure the pedal makes: no change with the force.
    applyEdit({ op: 'valveKnee', id: 'valve', out: 1, key: 'knee' }, '500');
    const flat = brakeBiasCurveOf(st())!;
    expect(flat.bias[flat.bias.length - 1]!).toBeCloseTo(flat.bias[0]!, 9);
    // Its slope at 100 %: nothing taken off either.
    applyEdit({ op: 'valveKnee', id: 'valve', out: 1, key: 'knee' }, '20');
    applyEdit({ op: 'valveKnee', id: 'valve', out: 1, key: 'slope' }, '100');
    const none = brakeBiasCurveOf(st())!;
    expect(none.bias[none.bias.length - 1]!).toBeCloseTo(none.bias[0]!, 9);
    // Back to Fixed %: the shares again.
    applyChoice({ op: 'valveKind', id: 'valve' }, 'fixed');
    expect(brakeBiasCurveOf(st())).toBeUndefined();
    expect(brakeBiasOf(st())).toBeCloseTo(st().vehicle.brakeBias.value / 100, 9);
  });
});

describe('over time', () => {
  it('a hard stop with a knee valve: driven to the end, the bias at each braking’s force', () => {
    applyChoice({ op: 'valveKind', id: 'valve' }, 'knee');
    const brake = newSegment({ name: 'Brake', distance: { text: '45', value: 45 }, speedStart: { text: '', value: 60 * 0.44704 }, speedEnd: { text: '0', value: 0 } });
    const t = { id: 't', name: 't', segments: [brake], checks: defaultChecks() } as unknown as TestDesign;
    const { problem: p } = buildVehicleProblem(st());
    expect(p.brakeBiasCurve).toBeTruthy();
    const geoms = Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));
    const out = runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', ride: true, handling: false });
    expect(out.ended).toBeUndefined();
  }, slow(300000));
});

describe('the ABS module (W14: in the line, 1–4 channels)', () => {
  // (The user: "Pedal,abs,propotioning valve and then to the corner"; ABS: "Channels 1–4".)
  const into = (corner: string) => graph().edges.filter((e) => e.to === corner && e.toRow === 'brake').map((e) => `${e.from}:${e.fromRow}`);
  const absNode = (id = 'abs') => graph().nodes.find((n) => n.id === id)!;

  it('the first: four channels, each fed from the valve’s usual output, each to its own corner', () => {
    expect(ADDABLE.map((a) => a.kind)).toContain('abs');
    expect(absNode().rows.filter((r) => /^ch\d$/.test(r.id)).map((r) => r.id)).toEqual(['ch0', 'ch1', 'ch2', 'ch3']);
    expect(['FL', 'FR', 'RL', 'RR'].map((c) => into(`corner-${c}`))).toEqual([['abs:ch0'], ['abs:ch1'], ['abs:ch2', 'handbrake:hand'], ['abs:ch3', 'handbrake:hand']]);
    expect(graph().edges.filter((e) => e.to === 'abs').map((e) => `${e.from}:${e.fromRow}->${e.toRow}`)).toEqual(['valve:out0->ch0', 'valve:out0->ch1', 'valve:out1->ch2', 'valve:out1->ch3']);
    expect(absCorners(st())).toEqual(['FL', 'FR', 'RL', 'RR']);
    // (No socket of its own on a corner any more: one Brake.)
    expect(graph().nodes.find((n) => n.id === 'corner-FL')!.rows.some((r) => r.id === 'abs')).toBe(false);
    // The bias is the valve's, as before.
    expect(brakeBiasOf(st())).toBeCloseTo(st().vehicle.brakeBias.value / 100, 9);
  });

  it('a corner wired around it has none (the tests lock it); its tick puts it back through its channel', () => {
    wire('valve', 'out1', 'corner-RL', 'brake');
    // (RR stays on its channel: the same circuit, the valve's second output.)
    expect(absCorners(st())).toEqual(['FL', 'FR', 'RR']);
    expect(buildVehicleProblem(st()).problem.settings.RL.abs).toBe(false);
    st().setCornerSetting('RL', 'abs', true);
    expect(absCorners(st())).toContain('RL');
    expect(into('corner-RL')).toContain('abs:ch2');
    // Ticked off: the ABS taken out of its line, wired from what fed its channel.
    st().setCornerSetting('FL', 'abs', false);
    expect(absCorners(st())).not.toContain('FL');
    expect(into('corner-FL')).toEqual(['valve:out0']);
  });

  it('three channels: one for each front, one for both rears — select-low (both held at the lesser grip)', () => {
    applyChoice({ op: 'absChannels', id: 'abs' }, '3');
    expect(absNode().rows.filter((r) => /^ch\d$/.test(r.id)).map((r) => r.id)).toEqual(['ch0', 'ch1', 'ch2']);
    expect(into('corner-RR')).toContain('abs:ch2');
    expect(absCorners(st())).toEqual(['FL', 'FR', 'RL', 'RR']);
    expect([absLowFor(st(), 'FL'), absLowFor(st(), 'RL'), absLowFor(st(), 'RR')]).toEqual([false, true, true]);
    const { problem: p } = buildVehicleProblem(st());
    expect([p.settings.RL.absLow, p.settings.RR.absLow, p.settings.FL.absLow]).toEqual([true, true, undefined]);
    expect(absNode().rows.find((r) => r.id === 'ch2')!.text).toMatch(/RL, RR \(select-low\)/);
    expect(graph().nodes.find((n) => n.id === 'corner-RL')!.rows.find((r) => r.id === 'brake')!.text).toMatch(/ABS, select-low/);
    // Back to four: each its own again.
    applyChoice({ op: 'absChannels', id: 'abs' }, '4');
    expect(absLowFor(st(), 'RL')).toBe(false);
  });

  it('in either order: the valve before it, or it before the valve — one of each to a line', () => {
    // (Channel 1 is fed from the valve: feeding the valve from it would put the valve on its line twice.)
    expect(wireFor({ node: 'abs', row: 'ch0' }, { node: 'valve', row: 'in' }, st())).toHaveProperty('refused');
    // ABS before the valve: the master cylinder into channel 1 (one channel on all four: from it, as usual), channel 1
    // into the valve.
    applyChoice({ op: 'absChannels', id: 'abs' }, '1');
    wire('mc', 'brake', 'abs', 'ch0');
    wire('abs', 'ch0', 'valve', 'in');
    for (const c of ['FL', 'FR', 'RL', 'RR']) wire('valve', c.startsWith('F') ? 'out0' : 'out1', `corner-${c}`, 'brake');
    expect(absCorners(st())).toEqual(['FL', 'FR', 'RL', 'RR']);
    // (One channel on everything: each axle's wheels held together.)
    expect(absLowFor(st(), 'FL') && absLowFor(st(), 'RL')).toBe(true);
    // The valve still sets the bias.
    expect(brakeBiasOf(st())).toBeCloseTo(st().vehicle.brakeBias.value / 100, 9);
    // A second ABS module after the valve would put two on a line.
    const id = addBrakePart('abs');
    expect(wireFor({ node: 'valve', row: 'out0' }, { node: id, row: 'ch0' }, st())).toHaveProperty('refused');
    // An ABS channel doesn't feed another.
    expect(wireFor({ node: 'abs', row: 'ch0' }, { node: id, row: 'ch0' }, st())).toHaveProperty('refused');
  });

  it('Off: no pressure through it (the brakes wait, wires faint); Bypass: the pressure passes, no anti-lock', () => {
    applyMode('abs', 'off');
    expect(brakes()).toEqual(['none', 'none', 'none', 'none']);
    expect(graph().edges.filter((e) => e.from === 'abs').every((e) => e.off)).toBe(true);
    applyMode('abs', 'bypass');
    expect(brakes()).toEqual(['outboard', 'outboard', 'outboard', 'outboard']);
    expect(absCorners(st())).toEqual([]);
    expect(Object.values(buildVehicleProblem(st()).problem.settings).every((x) => x.abs === false)).toBe(true);
    // A corner's ABS ticked turns it back on.
    st().setCornerSetting('FL', 'abs', true);
    expect(st().nodeModes?.abs).toBeUndefined();
    expect(absCorners(st())).toContain('FL');
  });

  it('one added: wired into a line; taken out, what it fed is fed from what fed it', () => {
    const id = addBrakePart('abs');
    expect(id).toBe('abs-2');
    expect(graph().nodes.find((n) => n.id === id)!.rows.filter((r) => /^ch\d$/.test(r.id)).length).toBe(1);
    wire('valve', 'out1', 'corner-RL', 'brake');
    wire('valve', 'out1', id, 'ch0');
    wire(id, 'ch0', 'corner-RL', 'brake');
    expect(absCorners(st())).toEqual(['FL', 'FR', 'RL', 'RR']);
    expect(into('corner-RL')).toContain(`${id}:ch0`);
    applyMode({ abs: id }, 'bypass');
    expect(absCorners(st())).toEqual(['FL', 'FR', 'RR']);
    removeDiffNode(id);
    expect(into('corner-RL')).toContain('valve:out1');
    expect(brakes()).toEqual(['outboard', 'outboard', 'outboard', 'outboard']);
  });

  it('its wire into a channel taken away: the corners on it wait for a line', () => {
    const cut = graph().edges.find((e) => e.to === 'abs' && e.toRow === 'ch0')!.cut!;
    applyWire(cut);
    expect(st().settings.FL.brake).toBe('none');
    expect(st().nodeModes?.brakesWired?.FL).toBe('outboard');
    wire('valve', 'out0', 'abs', 'ch0');
    expect(st().settings.FL.brake).toBe('outboard');
  });

  it('select-low in the simulation: both wheels of the axle braked alike, by the lesser', () => {
    applyChoice({ op: 'absChannels', id: 'abs' }, '3');
    const { problem: p } = buildVehicleProblem(st());
    const loads = { FL: 4000, FR: 4000, RL: 3000, RR: 1000 };
    const corners = (['FL', 'FR', 'RL', 'RR'] as const).map((id) => ({ id, brake: 'outboard' as const, abs: true, ...(p.settings[id].absLow ? { absLow: true } : {}) }));
    expect(brakeSplit({ corners } as never, 'RL', 'RR', loads)).toEqual([0.5, 0.5]);
    // (Each its own channel: by load.)
    expect(brakeSplit({ corners: corners.map(({ absLow: _a, ...c }) => c) } as never, 'RL', 'RR', loads)).toEqual([0.75, 0.25]);
  });
});

describe('saved and opened', () => {
  it('a knee valve’s settings, the ABS modules (channels, lines in) and the first’s mode', () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(90);
    applyChoice({ op: 'valveKind', id: 'valve' }, 'knee');
    applyEdit({ op: 'valveKnee', id: 'valve', out: 1, key: 'knee' }, '25');
    applyChoice({ op: 'absChannels', id: 'abs' }, '3');
    const id = addBrakePart('abs');
    wire('valve', 'out0', 'corner-FR', 'brake');
    wire('valve', 'out0', id, 'ch0');
    wire(id, 'ch0', 'corner-FR', 'brake');
    applyMode('abs', 'bypass');
    const back = importProject(JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'w14')))).design;
    expect(back.brakeLines).toEqual(st().brakeLines);
    expect(back.nodeModes?.abs).toBe('bypass');
    expect(absCorners(back)).toEqual(['FR']);
  });

  it('an older file (format 89): ABS off is Bypass; a module added gets a channel per corner it had', () => {
    const f = JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'old')));
    const old = {
      ...f, formatVersion: 89, nodeModes: { abs: 'off' },
      settings: { ...f.settings, RL: { ...f.settings.RL, abs: false }, RR: { ...f.settings.RR, abs: false } },
      brakeLines: { abs: [{ id: 'abs-2', corners: ['RL', 'RR'] }] },
    };
    const d = importProject(old).design;
    expect(d.nodeModes?.abs).toBe('bypass');
    expect(d.brakeLines?.abs).toEqual([{ id: 'abs-2', channels: 2, inputs: { 0: 'valve:1', 1: 'valve:1' } }]);
    expect(d.brakeLines?.pedal).toEqual({ RL: 'abs-2:0', RR: 'abs-2:1' });
    expect(absCorners(d)).toEqual(['RL', 'RR']);
  });
});
