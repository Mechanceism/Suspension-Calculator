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
import { absCorners, kneeOut, valveOf } from '../src/app/brakeLines';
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

describe('the ABS module', () => {
  it('in the Add menu; the first is wired to every corner with ABS, its wires the corners’ ABS ticks', () => {
    expect(ADDABLE.map((a) => a.kind)).toContain('abs');
    expect(graph().edges.filter((e) => e.kind === 'abs').map((e) => e.to)).toEqual(['corner-FL', 'corner-FR', 'corner-RL', 'corner-RR']);
    expect(absCorners(st())).toEqual(['FL', 'FR', 'RL', 'RR']);
    // Its wire taken away: that corner has no ABS (the tests lock it); wired again, it has.
    applyWire(graph().edges.find((e) => e.kind === 'abs' && e.to === 'corner-RL')!.cut!);
    expect(st().settings.RL.abs).toBe(false);
    expect(buildVehicleProblem(st()).problem.settings.RL.abs).toBe(false);
    wire('abs', 'abs', 'corner-RL', 'abs');
    expect(st().settings.RL.abs).toBe(true);
    expect(wireFor({ node: 'abs', row: 'abs' }, { node: 'corner-RL', row: 'brake' }, st())).toHaveProperty('refused');
  });

  it('Off: no corner has it (wires kept, faint); ABS ticked in a corner’s inputs turns it back on', () => {
    applyMode('abs', 'off');
    expect(absCorners(st())).toEqual([]);
    expect(Object.values(buildVehicleProblem(st()).problem.settings).every((x) => x.abs === false)).toBe(true);
    expect(graph().edges.filter((e) => e.kind === 'abs').every((e) => e.off)).toBe(true);
    expect(graph().nodes.find((n) => n.id === 'corner-FL')!.rows.find((r) => r.id === 'abs')!.text).toBe('off');
    st().setCornerSetting('FL', 'abs', true);
    expect(st().nodeModes?.abs).toBeUndefined();
    expect(absCorners(st())).toContain('FL');
  });

  it('one added gives its corners ABS; taken out, they lose it', () => {
    for (const id of ['RL', 'RR'] as const) applyWire(graph().edges.find((e) => e.kind === 'abs' && e.to === `corner-${id}`)!.cut!);
    const id = addBrakePart('abs');
    expect(id).toBe('abs-2');
    wire(id, 'abs', 'corner-RL', 'abs');
    expect(absCorners(st())).toEqual(['FL', 'FR', 'RL']);
    applyMode({ abs: id }, 'off');
    expect(absCorners(st())).toEqual(['FL', 'FR']);
    applyMode({ abs: id }, 'on');
    removeDiffNode(id);
    expect(absCorners(st())).toEqual(['FL', 'FR']);
  });

  it('a corner is on one module: wired to another it moves; its tick follows (off takes it from either)', () => {
    const id = addBrakePart('abs');
    wire(id, 'abs', 'corner-RL', 'abs'); // (RL was on the first)
    const on = () => graph().edges.filter((e) => e.kind === 'abs' && e.to === 'corner-RL').map((e) => e.from);
    expect(on()).toEqual([id]);
    expect(st().settings.RL.abs).toBe(false);
    expect(absCorners(st())).toContain('RL');
    wire('abs', 'abs', 'corner-RL', 'abs'); // back to the first
    expect(on()).toEqual(['abs']);
    wire(id, 'abs', 'corner-RL', 'abs');
    st().setCornerSetting('RL', 'abs', false); // the tick off: no ABS at all
    expect(absCorners(st())).not.toContain('RL');
    st().setCornerSetting('RL', 'abs', true); // on: the first's
    expect(on()).toEqual(['abs']);
  });
});

describe('saved and opened', () => {
  it('a knee valve’s settings, the ABS modules and the first’s mode', () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(86);
    applyChoice({ op: 'valveKind', id: 'valve' }, 'knee');
    applyEdit({ op: 'valveKnee', id: 'valve', out: 1, key: 'knee' }, '25');
    const id = addBrakePart('abs');
    wire(id, 'abs', 'corner-FR', 'abs');
    applyMode('abs', 'off');
    const back = importProject(JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'w9')))).design;
    expect(back.brakeLines).toEqual(st().brakeLines);
    expect(back.nodeModes?.abs).toBe('off');
    expect(absCorners(back)).toEqual(['FR']);
  });
});
