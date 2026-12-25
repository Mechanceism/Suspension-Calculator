// Round 28, C3: a custom linkage in nodes — its bodies as nodes, each joint a wire (its kind chosen on it), a joint
// added by wiring two bodies, a body added and taken out, the freedom count live, the coilover's body by wiring.
// C4: a rewire beyond the corner's type offers to make it a custom linkage that moves as it does now, with the rewire.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign, resolvedCorner } from '../src/app/store';
import { nodeGraph, wireFor, type WireOp } from '../src/app/nodes/graph';
import { applyWire, applyEdit, addLinkBody, removeDiffNode, renameLinkBody } from '../src/app/nodes/edits';
import { undo, initHistory, resetHistory } from '../src/app/history';
import { customFreedom } from '../src/core/suspension/customLinkage';

const st = () => pickDesign(useApp.getState());
const link = () => resolvedCorner(st(), 'FL').geom.custom!;
const graph = () => nodeGraph(st(), 'FL');
const draw = (from: string, fromRow: string, to: string, toRow: string) => wireFor({ node: from, row: fromRow }, { node: to, row: toRow }, st(), 'FL');
const wire = (from: string, fromRow: string, to: string, toRow: string) => {
  const w = draw(from, fromRow, to, toRow);
  if ('refused' in w) throw new Error(w.refused);
  applyWire(w);
};
const row = (node: string, id: string) => graph().nodes.find((n) => n.id === node)?.rows.find((r) => r.id === id);

beforeEach(() => {
  useApp.getState().applyDesign(defaultDesign(), null, null);
  const s = useApp.getState();
  s.setLink('frontPair', false);
  s.setLink('rearPair', false);
  s.setLink('rearFromFront', false);
  s.setActiveCorner('FL');
});

describe('C3: a custom linkage in nodes', () => {
  beforeEach(() => useApp.getState().setSuspensionKind('custom'));

  it('its bodies are nodes and each joint a wire between them, its kind on it; the Linkage node counts the free motions', () => {
    const g = graph();
    for (const id of ['part-chassis', 'part-rack', 'body-FL-uca', 'body-FL-lca', 'part-upright', 'part-spring', 'linkage']) expect(g.nodes.some((n) => n.id === id), id).toBe(true);
    const joints = g.edges.filter((e) => e.joint);
    expect(joints.map((e) => `${e.from}→${e.to}:${e.joint!.kind}`).sort()).toEqual([
      'body-FL-lca→part-upright:ball', 'body-FL-uca→part-upright:ball', 'part-chassis→body-FL-lca:hinge', 'part-chassis→body-FL-uca:hinge', 'part-rack→part-upright:rod',
    ]);
    expect(joints.every((e) => e.cut?.op === 'linkUnjoin')).toBe(true);
    // The coilover's lower end from the lower arm (as the double wishbone's was).
    expect(g.edges.some((e) => e.from === 'body-FL-lca' && e.fromRow === 'pt-dmpArm' && e.to === 'part-spring')).toBe(true);
    expect(row('linkage', 'free')!.text).toBe('✓ 1 (the travel)');
    // A joint's points are typed on its rows (a hinge: both its axis points on the first body).
    expect(row('part-chassis', 'j-j1')!.inputs).toHaveLength(3);
    expect(row('part-chassis', 'j-j1-q')!.inputs).toHaveLength(3);
    expect(row('body-FL-uca', 'join')).toMatchObject({ in: 'ball', out: 'ball', wire: true });
  });

  it('wiring two bodies joins them with a rod (one undo); its kind changed on the wire; taken away as a wire', () => {
    initHistory();
    resetHistory();
    wire('body-FL-uca', 'join', 'part-upright', 'join');
    expect(link().joints).toHaveLength(6);
    const rod = link().joints.at(-1)!;
    expect(rod).toMatchObject({ kind: 'rod', a: 'uca', b: 'upright' });
    expect(row('linkage', 'free')!.text).toBe('0 (needs 1)');
    expect(graph().nodes.find((n) => n.id === 'linkage')!.rows.some((r) => /over-constrained/.test(r.text ?? ''))).toBe(true);
    applyWire({ op: 'linkKind', corner: 'FL', joint: rod.id, kind: 'ball' });
    expect(customFreedom(link())).toBe(-2);
    const cut = graph().edges.find((e) => e.joint?.id === rod.id)!.cut!;
    applyWire(cut);
    expect(link().joints).toHaveLength(5);
    expect(customFreedom(link())).toBe(1);
    undo(); undo(); undo();
    expect(link().joints).toHaveLength(5);
  });

  it('a point typed on a row; a body added, renamed and taken out; the coilover’s body by wiring', () => {
    applyEdit({ op: 'joint', id: 'j3', end: 'p', axis: 1 }, '330', 'FL');
    expect(link().joints.find((j) => j.id === 'j3')!.p.y).toBe(330);
    const id = addLinkBody('FL', [100, 200])!;
    expect(graph().nodes.find((n) => n.id === `body-FL-${id}`)).toMatchObject({ removable: true });
    expect(useApp.getState().nodeLayout?.[`FL/body-FL-${id}`]).toEqual([100, 200]);
    expect(row('linkage', 'free')!.text).toMatch(/needs 1/);
    renameLinkBody(`body-FL-${id}`, 'Toe link carrier');
    expect(link().bodies.find((b) => b.id === id)!.name).toBe('Toe link carrier');
    removeDiffNode(`body-FL-${id}`);
    expect(link().bodies.some((b) => b.id === id)).toBe(false);
    wire('body-FL-uca', 'pt-dmpArm', 'part-spring', 'pt-dmpArm');
    expect(link().damperBody).toBe('uca');
    expect(useApp.getState().notice!.text).toMatch(/lower end is now on Upper arm, its point where it was/);
  });

  it('refused, with why: the frame to the steering, a body to itself', () => {
    expect(draw('part-chassis', 'join', 'part-rack', 'join')).toHaveProperty('refused', expect.stringMatching(/don’t move against each other/));
    expect(draw('body-FL-uca', 'join', 'body-FL-uca', 'join')).toHaveProperty('refused');
    expect(draw('part-chassis', 'pt-dmpArm', 'part-spring', 'pt-dmpArm')).toHaveProperty('refused');
  });
});

describe('C4: beyond the type', () => {
  it('two parts of a double wishbone joined: offered as a custom linkage that moves as it did, with a rod joining them', () => {
    expect(row('part-uca', 'join')).toMatchObject({ wire: true });
    const w = draw('part-uca', 'join', 'part-upright', 'join') as { refused: string; offer?: WireOp };
    expect(w.refused).toMatch(/between the upper arm and the upright is beyond a double wishbone/);
    expect(w.offer).toEqual({ op: 'toCustom', corner: 'FL', then: { op: 'linkJoin', corner: 'FL', a: 'uca', b: 'upright' } });
    initHistory();
    resetHistory();
    applyWire(w.offer!);
    const g = resolvedCorner(st(), 'FL').geom;
    expect(g.kind).toBe('custom');
    expect(g.custom!.joints).toHaveLength(6);
    expect(g.custom!.joints.at(-1)).toMatchObject({ kind: 'rod', a: 'uca', b: 'upright' });
    expect(useApp.getState().notice!.text).toMatch(/now a custom linkage that moved as the double wishbone did/);
    undo();
    expect(resolvedCorner(st(), 'FL').geom.kind).toBe('doubleWishbone');
  });

  it('a strut’s rod is a body (its spring node); the tie rod and a multilink’s links are rods; a solid axle is refused', () => {
    useApp.getState().setSuspensionKind('macpherson');
    const w = draw('part-spring', 'join', 'part-lca', 'join') as { offer?: { then: unknown } };
    expect(w.offer?.then).toEqual({ op: 'linkJoin', corner: 'FL', a: 'strut', b: 'lca' });
    expect(draw('part-tieRod', 'join', 'part-lca', 'join')).toHaveProperty('refused', expect.stringMatching(/is a rod/));
    expect(row('part-tieRod', 'join')).toBeUndefined();
    useApp.getState().setSuspensionKind('multilink');
    expect(row('part-uca', 'join')).toBeUndefined();
    useApp.getState().setLink('frontPair', true);
    useApp.getState().setSuspensionKind('beam4');
    expect(draw('part-lca', 'join', 'part-upright', 'join')).toHaveProperty('refused', expect.stringMatching(/solid axle/));
  });
});
