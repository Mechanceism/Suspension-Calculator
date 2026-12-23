// Round 24, Y2: settings edited on the nodes — each row's value is the design's own field, and editing it makes the
// same store call the panels make (on the design the node is on), so Undo, locks and held dimensions work as there.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, resolvedCorner, pickDesign, convertGeometry } from '../src/app/store';
import { nodeGraph, nodeWidth, type NodeRow } from '../src/app/nodes/graph';
import { applyEdit, applyChoice } from '../src/app/nodes/edits';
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
    expect(row('car', 'aero', 'on').checks![0]).toMatchObject({ value: false, to: { op: 'aeroOn' } });
    expect(row('car', 'group-RL', 'kind').choice!.to).toEqual({ op: 'kind', corner: 'RL' });
    expect(row('car', 'group-FR', 'role-FR').checks!.map((c) => c.to)).toEqual([{ op: 'steered', corner: 'FR' }, { op: 'powered', corner: 'FR' }]);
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
    applyChoice({ op: 'aeroOn' }, true);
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
