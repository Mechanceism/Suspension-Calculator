// Round 28, C1: mounts by wiring. Inside a corner's node view, a mount the solver lets go on more than one part has a
// socket on each of them; a wire drawn from another part's socket moves the mount there, its point kept where it is
// (the user: "Stays where it is"), with a notice that it may sit off that part. One undo step.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign, resolvedCorner } from '../src/app/store';
import { nodeGraph, wireFor, type NodeRow } from '../src/app/nodes/graph';
import { applyWire } from '../src/app/nodes/edits';
import { mountOn, mountChoices } from '../src/app/nodes/mounts';
import { undo, initHistory, resetHistory } from '../src/app/history';

const st = () => pickDesign(useApp.getState());
const rowOf = (node: string, id: string, level: 'FL' | 'RL' = 'FL'): NodeRow | undefined =>
  nodeGraph(st(), level).nodes.find((n) => n.id === node)?.rows.find((r) => r.id === id);
const wire = (from: string, fromRow: string, to: string, toRow: string, level: 'FL' | 'RL' = 'FL') => {
  const w = wireFor({ node: from, row: fromRow }, { node: to, row: toRow }, st(), level);
  if ('refused' in w) throw new Error(w.refused);
  applyWire(w);
};
const point = (k: 'dmpArm' | 'prArm') => resolvedCorner(st(), 'FL').geom.points[k].map((f) => f.value);

beforeEach(() => {
  useApp.getState().applyDesign(defaultDesign(), null, null);
  const s = useApp.getState();
  s.setLink('frontPair', false);
  s.setLink('rearPair', false);
  s.setLink('rearFromFront', false);
  s.setActiveCorner('FL');
});

describe('the sockets', () => {
  it('every part a mount may go on has its socket, wired or not', () => {
    expect(resolvedCorner(st(), 'FL').geom.damperArm).toBe('lca');
    // The coilover's lower end: carried by the lower arm (its point), a spare socket on the upper arm and the upright.
    expect(rowOf('part-lca', 'pt-dmpArm')).toMatchObject({ point: 'dmpArm', out: 'mount', wire: true });
    for (const p of ['part-uca', 'part-upright']) expect(rowOf(p, 'pt-dmpArm')).toMatchObject({ text: 'Not on this part', out: 'mount', wire: true });
    expect(rowOf('part-spring', 'pt-dmpArm')).toMatchObject({ in: 'mount', wire: true });
    // The brake: at the wheel (on the upright), a spare socket on the chassis; the drop link on the lower arm.
    expect(rowOf('part-upright', 'in-brake')).toMatchObject({ in: 'brake', wire: true });
    expect(rowOf('part-chassis', 'in-brake')).toMatchObject({ text: 'Not inboard', wire: true });
    expect(rowOf('part-lca', 'in-bar')).toMatchObject({ in: 'bar', wire: true });
    expect(rowOf('part-uca', 'in-bar')).toMatchObject({ text: 'Not on this part' });
    // Only the spare sockets were added: the joints' wires are as before.
    const g = nodeGraph(st(), 'FL');
    expect(g.edges.filter((e) => e.fromRow === 'pt-dmpArm').map((e) => `${e.from}→${e.to}`)).toEqual(['part-lca→part-spring']);
  });

  it('a mount with nowhere else to go keeps its fixed sockets (a MacPherson strut’s lower end)', () => {
    useApp.getState().setSuspensionKind('macpherson');
    expect(mountChoices(st(), 'FL').damper).toEqual([]);
    expect(rowOf('part-lca', 'pt-dmpArm')).toBeUndefined();
    expect(rowOf('part-spring', 'pt-dmpArm')?.wire).toBeUndefined();
  });
});

describe('wiring moves the mount', () => {
  it('the coilover’s lower end to the upper arm: its point stays where it is; a notice with Select; one Undo', () => {
    initHistory();
    resetHistory();
    const before = point('dmpArm');
    wire('part-uca', 'pt-dmpArm', 'part-spring', 'pt-dmpArm');
    expect(resolvedCorner(st(), 'FL').geom.damperArm).toBe('uca');
    expect(point('dmpArm')).toEqual(before);
    const n = useApp.getState().notice!;
    expect(n.text).toMatch(/coilover’s lower end is now on the upper arm, its point where it was/);
    n.action!.run();
    expect(useApp.getState().selection).toEqual({ kind: 'point', id: 'dmpArm' });
    // Now the upper arm carries it: its wire, and the lower arm has the spare socket.
    const g = nodeGraph(st(), 'FL');
    expect(g.edges.filter((e) => e.fromRow === 'pt-dmpArm').map((e) => e.from)).toEqual(['part-uca']);
    expect(rowOf('part-lca', 'pt-dmpArm')?.text).toBe('Not on this part');
    undo();
    expect(resolvedCorner(st(), 'FL').geom.damperArm).toBe('lca');
  });

  it('the pushrod’s lower end on a rocker layout', () => {
    useApp.getState().setSpringLayout('rocker');
    expect(mountChoices(st(), 'FL').damper).toEqual([]);
    const on = mountOn(st(), 'FL', 'pushrod');
    const to = on === 'upright' ? 'uca' : 'upright';
    const before = point('prArm');
    wire(`part-${to}`, 'pt-prArm', 'part-spring', 'pt-prArm');
    expect(mountOn(st(), 'FL', 'pushrod')).toBe(to);
    expect(point('prArm')).toEqual(before);
    // On a rocker layout the drop link may go on the rocker too.
    expect(mountChoices(st(), 'FL').bar).toContain('spring');
  });

  it('the drop link and the brake, from the From the car node', () => {
    wire('in', 'bar', 'part-upright', 'in-bar');
    expect(useApp.getState().shared.front.dropLinkOn).toBe('upright');
    expect(useApp.getState().shared.rear.dropLinkOn ?? 'lca').toBe('lca');
    wire('in', 'brake', 'part-chassis', 'in-brake');
    expect(useApp.getState().settings.FL.brake).toBe('inboard');
    expect(useApp.getState().settings.FR.brake).toBe('outboard');
    expect(useApp.getState().notice!.text).toBe('The brake is now inboard, on the chassis (FL).');
    expect(nodeGraph(st(), 'FL').edges.some((e) => e.from === 'in' && e.fromRow === 'brake' && e.to === 'part-chassis')).toBe(true);
  });

  it('a design two corners share moves both', () => {
    useApp.getState().setLink('frontPair', true);
    wire('in', 'brake', 'part-chassis', 'in-brake');
    expect([useApp.getState().settings.FL.brake, useApp.getState().settings.FR.brake]).toEqual(['inboard', 'inboard']);
  });
});

describe('refused, with why', () => {
  const refusal = (from: string, fromRow: string, to: string, toRow: string) => {
    const w = wireFor({ node: from, row: fromRow }, { node: to, row: toRow }, st(), 'FL');
    return 'refused' in w ? w.refused : null;
  };
  it('a part the type doesn’t allow, a corner without a brake, and any other wire inside a corner', () => {
    useApp.getState().setSuspensionKind('singleArm');
    expect(mountChoices(st(), 'FL').damper).toEqual(['lca', 'upright']);
    expect(refusal('part-chassis', 'pt-dmpArm', 'part-spring', 'pt-dmpArm')).toMatch(/can’t go on the chassis/);
    useApp.getState().setCornerSetting('FL', 'brake', 'none');
    expect(refusal('in', 'brake', 'part-chassis', 'in-brake')).toMatch(/no brake/);
    expect(refusal('part-lca', 'pt-lcaOut', 'part-upright', 'pt-lcaOut')).toMatch(/a wire moves a mount/);
    // The car's level is as before.
    expect(wireFor({ node: 'mc', row: 'brake' }, { node: 'corner-FL', row: 'brake' })).toEqual({ op: 'brake', corner: 'FL', from: 'mc' });
  });
});
