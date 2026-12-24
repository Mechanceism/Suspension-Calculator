// Round 24, Y2: settings edited on the nodes — each row's value is the design's own field, and editing it makes the
// same store call the panels make (on the design the node is on), so Undo, locks and held dimensions work as there.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, resolvedCorner, pickDesign, convertGeometry } from '../src/app/store';
import { nodeGraph, nodeWidth, wireFor, steerVia, type NodeRow } from '../src/app/nodes/graph';
import { applyEdit, applyChoice, applyMode, applyWire } from '../src/app/nodes/edits';
import { powerSteeringOn, steerSystemOf } from '../src/app/optimizer';
import { serializeProject, importProject } from '../src/app/project';
import { undo, initHistory, resetHistory } from '../src/app/history';
import { SUSPENSION_KINDS } from '../src/core/suspension/doubleWishbone';

const row = (level: 'car' | 'FL' | 'RL', node: string, id: string): NodeRow => {
  const n = nodeGraph(pickDesign(useApp.getState()), level).nodes.find((x) => x.id === node);
  const r = n?.rows.find((x) => x.id === id);
  if (!r) throw new Error(`no row ${node}/${id}`);
  return r;
};

beforeEach(() => {
  useApp.getState().applyDesign(defaultDesign(), null, null);
  const s = useApp.getState();
  s.setLink('frontPair', false);
  s.setLink('rearPair', false);
  s.setLink('rearFromFront', false);
  s.setActiveCorner('FL');
});

describe('the rows carry the design’s own fields', () => {
  it('the car: the body’s values with their locks, choices for the systems, the overall safety factor', () => {
    const s = useApp.getState();
    const mass = row('car', 'body', 'mass');
    expect(mass.inputs![0]).toMatchObject({ to: { op: 'vehicle', key: 'mass' }, unit: 'kg', lockKey: 'vehicle.mass' });
    expect(mass.inputs![0]!.field.value).toBe(s.vehicle.mass.value);
    expect(row('car', 'steering', 'mech').choice!.to).toEqual({ op: 'steerMech' });
    expect(row('car', 'axle-front', 'arbType').choice!.value).toBe(s.shared.front.antiRollBar);
    expect(row('car', 'body', 'factor').inputs![0]!.field.value).toBe(s.strength.factor);
    // W3: on / off in the node's header; the steering is wired, so a corner has no Steers box (Powered stays for now).
    const g = nodeGraph(pickDesign(useApp.getState()), 'car');
    expect(g.nodes.find((n) => n.id === 'aero')!.mode).toMatchObject({ value: 'off', options: ['on', 'off'], to: 'aero' });
    expect(g.nodes.find((n) => n.id === 'psteer')!.mode).toMatchObject({ value: 'on', options: ['on', 'off', 'bypass'], to: 'powerSteering' });
    // (W5: the master cylinder On / Off, the hydraulics modelled its own drop-down; the valve On / Off / Bypass; the handbrake.)
    expect(g.nodes.find((n) => n.id === 'mc')!.mode).toMatchObject({ value: 'on', options: ['on', 'off'], to: 'brakes' });
    expect(row('car', 'mc', 'hyd').choice).toMatchObject({ value: s.brakes.on ? 'on' : 'off', to: { op: 'hydraulics' } });
    expect(g.nodes.find((n) => n.id === 'valve')!.mode).toMatchObject({ value: 'on', options: ['on', 'off', 'bypass'], to: 'valve' });
    expect(g.nodes.find((n) => n.id === 'handbrake')!.mode).toMatchObject({ value: 'on', options: ['on', 'off'], to: 'handbrake' });
    expect(row('car', 'corner-RL', 'kind').choice!.to).toEqual({ op: 'kind', corner: 'RL' });
    // (W4: the drive and the brake each on its own socket, saying what it is — no Powered tick box: the wire is it.)
    // (W14: the one Brake socket says what reaches it: ABS, a handbrake.)
    expect([row('car', 'corner-FR', 'drive').text, row('car', 'corner-FR', 'brake').text, row('car', 'corner-RR', 'drive').text, row('car', 'corner-RR', 'brake').text]).toEqual(['not driven', 'outboard · ABS', 'through a differential', 'outboard · ABS · handbrake']);
    expect(g.nodes.find((n) => n.id === 'corner-FR')!.rows.some((r) => r.checks)).toBe(false);
    expect(row('car', 'corner-FR', 'steer')).toMatchObject({ in: 'steer', wire: true });
  });

  it('inside a corner: each point’s X / Y / Z with the point’s locks; the spring, damper and wheel values', () => {
    const s = useApp.getState();
    const ball = row('RL', 'part-lca', 'pt-lcaOut');
    expect(ball.inputs!.map((i) => i.to)).toEqual([0, 1, 2].map((axis) => ({ op: 'point', key: 'lcaOut', axis })));
    expect(ball.inputs!.map((i) => i.field.value)).toEqual(resolvedCorner(s, 'RL').geom.points.lcaOut.map((f) => f.value));
    expect(ball.lockKeys).toEqual(['RL.point.lcaOut.x', 'RL.point.lcaOut.y', 'RL.point.lcaOut.z']);
    expect(row('RL', 'part-spring', 'springRate').inputs![0]).toMatchObject({ to: { op: 'spring', key: 'springRate' }, lockKey: 'RL.spring.springRate' });
    expect(row('RL', 'part-wheel', 'staticCamber').inputs![0]!.to).toEqual({ op: 'scalar', key: 'staticCamber' });
    expect(row('RL', 'part-uca', 'strength')).toMatchObject({ text: 'Estimate', action: { to: 'strength' } });
  });

  it('no node is drawn wider than 400 px, on the car or inside any type', () => {
    for (const kind of SUSPENSION_KINDS) {
      const d = pickDesign(useApp.getState());
      for (const level of ['car', 'FL'] as const) {
        for (const n of nodeGraph({ ...d, geom: convertGeometry(d.geom, kind) }, level).nodes) expect(nodeWidth(n), `${kind} ${n.id}`).toBeLessThanOrEqual(400);
      }
    }
  });
});

describe('editing on a node', () => {
  it('a body value, a shared value, the safety factor (a nonsense factor is ignored)', () => {
    applyEdit({ op: 'vehicle', key: 'mass' }, '512');
    expect(useApp.getState().vehicle.mass.value).toBe(512);
    applyChoice({ op: 'arb', axle: 'front' }, 'wheelRate');
    applyEdit({ op: 'shared', axle: 'front', key: 'arbRate' }, '31');
    expect(useApp.getState().shared.front).toMatchObject({ antiRollBar: 'wheelRate', arbRate: { value: 31 } });
    applyEdit({ op: 'factor' }, '2');
    expect(useApp.getState().strength.factor).toBe(2);
    applyEdit({ op: 'factor' }, 'abc');
    applyEdit({ op: 'factor' }, '-1');
    expect(useApp.getState().strength.factor).toBe(2);
  });

  it('a corner design’s value goes to the design its node is on (that corner made the active one), not the active one', () => {
    const before = resolvedCorner(useApp.getState(), 'FL');
    const y = resolvedCorner(useApp.getState(), 'RL').geom.points.lcaOut[1].value + 2;
    applyEdit({ op: 'point', key: 'lcaOut', axis: 1 }, String(y), 'RL');
    const s = useApp.getState();
    expect(s.activeCorner).toBe('RL');
    expect(resolvedCorner(s, 'RL').geom.points.lcaOut[1].value).toBeCloseTo(y, 6);
    expect(resolvedCorner(s, 'FL').geom.points.lcaOut[1].value).toBe(before.geom.points.lcaOut[1].value);
    applyEdit({ op: 'spring', key: 'springRate' }, '44', 'FR');
    expect(resolvedCorner(useApp.getState(), 'FR').spring.springRate.value).toBe(44);
    expect(resolvedCorner(useApp.getState(), 'FL').spring.springRate.value).toBe(before.spring.springRate.value);
  });

  it('drop-downs and tick boxes: the type of another corner’s design, a corner steering, aero on', () => {
    applyChoice({ op: 'kind', corner: 'RL' }, 'macpherson');
    expect(resolvedCorner(useApp.getState(), 'RL').geom.kind).toBe('macpherson');
    expect(resolvedCorner(useApp.getState(), 'FL').geom.kind ?? 'doubleWishbone').toBe('doubleWishbone');
    const steered = useApp.getState().settings.RR.steered;
    applyChoice({ op: 'steered', corner: 'RR' }, !steered);
    expect(useApp.getState().settings.RR.steered).toBe(!steered);
    applyMode('aero', 'on');
    expect(useApp.getState().aero.on).toBe(true);
    expect(row('car', 'aero', 'CdA').inputs![0]!.to).toEqual({ op: 'aero', key: 'CdA' });
  });

  it('a part with its own strength says so', () => {
    const s = useApp.getState();
    s.set('strength', { ...s.strength, parts: { RL: { 'upper ball joint': { source: 'entered', tension: 9000, compression: 9000 } } } } as never);
    expect(row('RL', 'part-uca', 'strength').text).toBe('1 set by you');
    expect(row('RL', 'part-lca', 'strength').text).toBe('Estimate');
  });
});

// Round 24, W3 (the user: "If a steering node goes to a corner, then that corner steers. Then a power steering node can
// be put inbetween if it has power steering. Each node like that can have an on/off/or passthrough option").
describe('wiring the car', () => {
  const wires = () => nodeGraph(pickDesign(useApp.getState()), 'car').edges;
  const steerWires = () => wires().filter((e) => e.kind === 'steer' && e.to.startsWith('corner-')).map((e) => `${e.from}→${e.to}${e.off ? ' (off)' : ''}`).sort();

  it('what a wire may be drawn between: steering and power steering to a corner’s Steering, the brakes to its Brake', () => {
    expect(wireFor({ node: 'steering', row: 'steer' }, { node: 'corner-RL', row: 'steer' })).toEqual({ op: 'steer', corner: 'RL', via: 'direct' });
    expect(wireFor({ node: 'psteer', row: 'steer' }, { node: 'corner-FR', row: 'steer' })).toEqual({ op: 'steer', corner: 'FR', via: 'assist' });
    // (W8: from a valve's output, its first or second.)
    expect(wireFor({ node: 'valve', row: 'out1' }, { node: 'corner-RR', row: 'brake' })).toEqual({ op: 'brake', corner: 'RR', from: 'valve:1' });
    expect(wireFor({ node: 'mc', row: 'brake' }, { node: 'corner-FL', row: 'brake' })).toEqual({ op: 'brake', corner: 'FL', from: 'mc' });
    // (W8: a handbrake is a master cylinder of that type: wired as any lever — W14: into the corner's one Brake socket.)
    expect(wireFor({ node: 'handbrake', row: 'hand' }, { node: 'corner-FL', row: 'brake' })).toEqual({ op: 'lever', corner: 'FL', mc: 'handbrake', on: true });
    expect(wireFor({ node: 'handbrake', row: 'hand' }, { node: 'corner-FL', row: 'hand' })).toHaveProperty('refused');
    // (W14: an ABS channel in the line: from a valve's output, to a corner or a valve's input.)
    expect(wireFor({ node: 'valve', row: 'out0' }, { node: 'abs', row: 'ch1' })).toEqual({ op: 'absIn', abs: 'abs', ch: 1, from: 'valve:0' });
    expect(wireFor({ node: 'abs', row: 'ch2' }, { node: 'corner-RL', row: 'brake' })).toEqual({ op: 'brake', corner: 'RL', from: 'abs:2' });
    expect(wireFor({ node: 'steering', row: 'steer' }, { node: 'corner-RL', row: 'brake' })).toHaveProperty('refused');
    expect(wireFor({ node: 'body', row: 'chassis' }, { node: 'corner-RL', row: 'body' })).toHaveProperty('refused');
  });

  it('a wire from the steering to a corner makes it steer (by hand); taken away, it doesn’t; through the power steering, with assist', () => {
    expect(steerWires()).toEqual(['psteer→corner-FL', 'psteer→corner-FR']);
    applyWire({ op: 'steer', corner: 'RL', via: 'direct' });
    let st = useApp.getState().settings;
    expect([st.RL.steered, st.RL.powerSteering]).toEqual([true, false]);
    expect(steerWires()).toEqual(['psteer→corner-FL', 'psteer→corner-FR', 'steering→corner-RL']);
    // Its other side isn't touched (a corner each).
    expect(st.RR.steered).toBe(false);
    applyWire({ op: 'steer', corner: 'FL', via: 'direct' });
    expect(steerVia(pickDesign(useApp.getState()), 'FL')).toBe('direct');
    expect(steerVia(pickDesign(useApp.getState()), 'FR')).toBe('assist');
    applyWire({ op: 'steer', corner: 'RL', via: null });
    st = useApp.getState().settings;
    expect([st.RL.steered, st.RL.powerSteering]).toEqual([false, false]);
    expect(steerWires()).toEqual(['psteer→corner-FR', 'steering→corner-FL']);
  });

  it('Undo takes a wire back (and the power steering’s mode is saved with the design: an undo step too)', () => {
    initHistory();
    resetHistory();
    applyWire({ op: 'steer', corner: 'RL', via: 'direct' });
    expect(steerWires()).toContain('steering→corner-RL');
    undo();
    expect(steerWires()).not.toContain('steering→corner-RL');
    expect(useApp.getState().settings.RL.steered).toBe(false);
  });

  it('the power steering: Bypass steers its corners by hand, Off stops them steering (still wired, faint); saved with the project', () => {
    const assist = () => steerSystemOf(useApp.getState()).assistPower;
    expect(assist()).toBeGreaterThan(0);
    applyMode('powerSteering', 'bypass');
    expect(useApp.getState().nodeModes).toEqual({ powerSteering: 'bypass' });
    expect(assist()).toBe(0);
    expect(powerSteeringOn(useApp.getState().settings, useApp.getState().nodeModes)).toBe(false);
    expect(useApp.getState().settings.FL.steered).toBe(true);
    applyMode('powerSteering', 'off');
    let st = useApp.getState().settings;
    expect([st.FL.steered, st.FR.steered]).toEqual([false, false]);
    expect(steerWires()).toEqual(['psteer→corner-FL (off)', 'psteer→corner-FR (off)']);
    // A corner wired to it while it's Off: wired, not steering.
    applyWire({ op: 'steer', corner: 'RR', via: 'assist' });
    expect(useApp.getState().settings.RR.steered).toBe(false);
    // Saved and opened again: the same.
    const back = importProject(JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'w3')))).design;
    expect(back.nodeModes).toEqual({ powerSteering: 'off' });
    expect(steerVia(back, 'RR')).toBe('assist');
    // On again: every corner behind it steers, with assist.
    applyMode('powerSteering', 'on');
    st = useApp.getState().settings;
    expect([st.FL.steered, st.FR.steered, st.RR.steered]).toEqual([true, true, true]);
    expect(useApp.getState().nodeModes).toEqual({});
    expect(assist()).toBeGreaterThan(0);
  });

  it('the brakes: a wire gives a corner a brake, taking it away leaves it with none; a twist beam refuses the steering', () => {
    applyWire({ op: 'brake', corner: 'RR', from: null });
    expect(useApp.getState().settings.RR.brake).toBe('none');
    expect(wires().some((e) => (e.from === 'valve' || e.from === 'mc') && e.to === 'corner-RR')).toBe(false);
    applyWire({ op: 'brake', corner: 'RR', from: 'valve' });
    expect(useApp.getState().settings.RR.brake).toBe('outboard');
    expect(wires().some((e) => e.from === 'valve' && e.to === 'corner-RR' && e.toRow === 'brake')).toBe(true);
    applyChoice({ op: 'kind', corner: 'RL' }, 'twistBeam');
    applyWire({ op: 'steer', corner: 'RL', via: 'direct' });
    expect(useApp.getState().settings.RL.steered).toBe(false);
  });

  it('the Steers box on the Corner page wires the corner straight to the steering while the power steering is Off', () => {
    applyMode('powerSteering', 'off');
    useApp.getState().setCornerSetting('RL', 'steered', true);
    expect(steerVia(pickDesign(useApp.getState()), 'RL')).toBe('direct');
    // Ticking Steers on one side doesn't wire the other side's corner to the power steering.
    applyMode('powerSteering', 'on');
    useApp.getState().setCornerSetting('RL', 'steered', false);
    useApp.getState().setCornerSetting('RL', 'steered', true);
    expect(useApp.getState().settings.RR.powerSteering).toBe(false);
    expect(steerVia(pickDesign(useApp.getState()), 'RR')).toBeNull();
  });
});
