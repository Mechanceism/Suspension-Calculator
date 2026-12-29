// Round 38, step 6: a second spring, damper or both at a corner (the user: "have all the nodes that currently used and
// that could be used"): beside the coilover, on mounts of its own.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign, toGeometry, activePointKeys, resolvedCorner } from '../src/app/store';
import { newSecond, secondArm, secondArms, secondKeys } from '../src/app/second';
import { buildVehicleProblem } from '../src/app/optimizer';
import { newSegment, segmentSpec, defaultChecks, type TestDesign } from '../src/app/tests';
import { nodeGraph, wireFor, type NodeLevel, type WireOp } from '../src/app/nodes/graph';
import { addSecond, addVersions, applyChoice, applyEdit, applyWire, makeCustom, removeDiffNode } from '../src/app/nodes/edits';
import { setNodeLevel } from '../src/app/nodes/nodeViewStore';
import { addMenu } from '../src/app/nodes/addMenu';
import { importProject, serializeProject } from '../src/app/project';
import { DoubleWishbone, SUSPENSION_KINDS, type DoubleWishboneGeometry, type SuspensionKind } from '../src/core/suspension/doubleWishbone';
import { fitFreeLength, secondForceAt, secondLength, solveEquilibrium, springLength, wheelLoadAt } from '../src/core/suspension/spring';
import { assembleVehicle, rideRun, type VehicleProblem } from '../src/core';
import { vec3, sub, dot } from '../src/core/math/vec3';

const st = () => useApp.getState();
beforeEach(() => { st().applyDesign(defaultDesign(), null, null); });
const SPRUNG = SUSPENSION_KINDS.filter((k) => k !== 'rigid');
const as = (kind: SuspensionKind) => { if (kind !== 'doubleWishbone') st().setSuspensionKind(kind); if (kind === 'custom') expect(st().geom.custom).toBeDefined(); };
/** The corner's own spring's twin: a second one on the very same mounts. */
const twin = (g: DoubleWishboneGeometry, more: object): DoubleWishboneGeometry => ({ ...g, second: { chassis: g.damper!.chassis, armPoint: g.damper!.armPoint, arm: g.custom?.damperBody ?? g.damper!.arm, ...more } });

describe('A second spring at one corner', () => {
  it.each(SPRUNG)('%s: is added where it can work, and its spring just touches at ride height', (kind) => {
    as(kind);
    const free = st().spring.freeLength.value;
    st().setSecond('coilover');
    const g = toGeometry(st().geom), c = new DoubleWishbone(g), s = c.design();
    expect(s.solve.status).toBe('converged');
    expect(g.second!.springRate).toBeGreaterThan(0);
    expect(Math.abs(secondLength(s)! - g.second!.freeLength!)).toBeLessThan(0.06);
    // (The car stands as it did.)
    expect(st().spring.freeLength.value).toBeCloseTo(free, 0);
    // It shortens in bump: it helps there.
    const up = c.solve({ travel: 20 }), down = c.solve({ travel: -20 });
    expect(secondForceAt(g, secondLength(up))).toBeGreaterThan(0);
    expect(secondForceAt(g, secondLength(down))).toBe(0);
  });

  it.each(SPRUNG.filter((k) => k !== 'beamLeaf'))('%s: on the coilover’s own mounts it is the same as a stiffer coilover', (kind) => {
    as(kind);
    const g = toGeometry(st().geom), one = new DoubleWishbone(g);
    const L = springLength(one.design())!;
    const two = new DoubleWishbone(twin(g, { springRate: 20, freeLength: L + 40 }));
    for (const travel of [-15, 0, 25]) {
      const a = wheelLoadAt(one, { rate: 50, freeLength: L + 40 }, travel), b = wheelLoadAt(two, { rate: 30, freeLength: L + 40 }, travel);
      expect(b.wheelForce).toBeCloseTo(a.wheelForce, 4);
      expect(b.secondForce! / b.springForce).toBeCloseTo(20 / 30, 6);
    }
    // The preload fitted leaves the second one its own share.
    const fl = fitFreeLength(two, 30, 2500);
    expect(solveEquilibrium(two, { rate: 30, freeLength: fl }, 2500, [-60, 60]).travel).toBeCloseTo(0, 3);
  });

  it('its force on the wheel is what virtual work says, wherever its mounts are', () => {
    st().setSecond('spring');
    st().setSecondField('freeLength', '420');
    const g = toGeometry(st().geom), c = new DoubleWishbone(g);
    const a = c.solve({ travel: 9.5 }), b = c.solve({ travel: 10.5 }), m = c.solve({ travel: 10 });
    const w = wheelLoadAt(c, { rate: 0, freeLength: 0 }, 10);
    expect(w.wheelForce).toBeCloseTo(-secondForceAt(g, secondLength(m)) * (secondLength(b)! - secondLength(a)!) / (b.points.contact.y - a.points.contact.y), 1);
  });

  it('the parts’ loads are shared by rate and leverage: on the same mounts, half each', () => {
    const g = toGeometry(st().geom), one = new DoubleWishbone(g), s = one.design();
    const F = [vec3(0, 3000, 0), vec3(-900, 3000, 400)];
    const alone = one.partForces(s, F)!;
    const two = new DoubleWishbone(twin(g, { springRate: 25, freeLength: 300, mainRate: 25 }));
    const both = two.partForces(two.design(), F)!;
    F.forEach((_, i) => {
      const f = (list: { part: string; force: number }[], part: string) => list.find((p) => p.part === part)!.force;
      const all = f(alone[i]!, 'coilover and its mounts');
      expect(f(both[i]!, 'coilover and its mounts')).toBeCloseTo(all / 2, 3);
      expect(f(both[i]!, 'second spring and its mounts')).toBeCloseTo(all / 2, 3);
      // (The arms and joints carry the same: nothing else changed.)
      for (const p of alone[i]!) if (p.part !== 'coilover and its mounts') expect(f(both[i]!, p.part)).toBeCloseTo(p.force, 3);
    });
  });

  it('a second one elsewhere: the shares still hold the wheel up together', () => {
    st().setSecond('spring');
    const g = toGeometry(st().geom, 30), c = new DoubleWishbone(g), s = c.design();
    const list = c.partForces(s, [vec3(0, 3000, 0)])![0]!;
    const f = (part: string) => list.find((p) => p.part === part)!.force;
    const a = c.solve({ travel: -0.5 }), b = c.solve({ travel: 0.5 });
    const q = c.designPointOf(s, 'upright', s.points.contact);
    const dy = dot(sub(c.pointOn(b, 'upright', q), c.pointOn(a, 'upright', q)), vec3(0, 1, 0));
    const d1 = springLength(a)! - springLength(b)!, d2 = secondLength(a)! - secondLength(b)!;
    expect(f('coilover and its mounts') * d1 + f('second spring and its mounts') * d2).toBeCloseTo(3000 * dy, -1);
    expect(f('second spring and its mounts') / f('coilover and its mounts')).toBeCloseTo((g.second!.springRate! * d2) / (30 * d1), 3);
  });
});

describe('A second spring on the car', () => {
  const problem = () => buildVehicleProblem(st()).problem;
  const geoms = (p: VehicleProblem) => Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry])) as Parameters<typeof assembleVehicle>[1];
  const t = { id: 't', name: 't', checks: defaultChecks(), segments: [newSegment({ kind: 'straight', length: { text: '25', value: 25 }, speed: { text: '14', value: 14 } } as never), newSegment({ kind: 'left', length: { text: '30', value: 30 }, speed: { text: '14', value: 14 } } as never)] } as unknown as TestDesign;
  const run = (p: VehicleProblem) => rideRun(p, geoms(p), t.segments.map((s) => segmentSpec(s, t)), { handling: true, driverSpeed: true });
  /** Every corner's spring and damper made two, on the same mounts: `share` of them in the second. */
  const split = (p: VehicleProblem, share: number): VehicleProblem => ({ ...p, designs: Object.fromEntries(Object.entries(p.designs).map(([r, d]) => {
    const damp = d!.damping!;
    const part = (k: number) => ({ bump: damp.bump * k, rebound: damp.rebound * k });
    return [r, { ...d!, springRate: d!.springRate * (1 - share), damping: part(1 - share), geometry: twin(d!.geometry, { springRate: d!.springRate * share, freeLength: d!.freeLength, damping: part(share) }) }];
  })) as VehicleProblem['designs'] });
  const plain = (p: VehicleProblem): VehicleProblem => ({ ...split(p, 0), autoPreload: false, designs: Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, { ...d!, damping: { bump: d!.damping!.bump, rebound: d!.damping!.rebound }, geometry: d!.geometry }])) as VehicleProblem['designs'] });

  it.each(['doubleWishbone', 'beam4', 'twistBeam'] as const)('%s: a coilover split in two drives the same', (kind) => {
    if (kind !== 'doubleWishbone') { st().setLink('rearFromFront', false); st().setActiveCorner('RL'); as(kind); }
    const p = plain(problem());
    const a = run(p), b = run(split(p, 0.4));
    expect(a.frames.length).toBeGreaterThan(20);
    expect(b.frames.length).toBe(a.frames.length);
    a.frames.forEach((f, i) => {
      const g = b.frames[i]!;
      for (const id of ['FL', 'FR', 'RL', 'RR'] as const) expect(Math.abs(g.ride!.travel[id] - f.ride!.travel[id])).toBeLessThan(0.05);
    });
  }, 60_000);

  it('a damper alone changes how the car moves, not how it stands, and the same run gives the same result', () => {
    const before = problem();
    st().setSecond('damper');
    const after = problem();
    expect(after.designs.FL!.freeLength).toBeCloseTo(before.designs.FL!.freeLength, 1);
    const one = run(after), two = run(after), none = run(before);
    expect(JSON.stringify(two.frames)).toBe(JSON.stringify(one.frames));
    expect(JSON.stringify(none.frames)).not.toBe(JSON.stringify(one.frames));
  }, 60_000);

  it('the assembled car carries it at the corners that have it', () => {
    st().setLink('rearFromFront', false);
    st().setActiveCorner('RL');
    st().setSecond('coilover');
    const p = problem(), asm = assembleVehicle(p, geoms(p))!;
    expect(asm.corners.map((c) => !!c.second)).toEqual([false, false, true, true]);
    const u = asm.corners[2]!.second!;
    expect(u.spring!.rate).toBeCloseTo(st().geom.second!.rate.value, 9);
    expect(u.table.at(5).L ?? NaN).not.toBeNaN();
  });
});

describe('A second spring in the app', () => {
  const graph = (level: NodeLevel = 'FL') => nodeGraph(pickDesign(st()), level);
  const node = () => graph().nodes.find((n) => n.id === 'part-second');
  const file = () => importProject(JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'test')))).design;

  it('its points are the corner’s once it is there, and go with it', () => {
    const keys = () => activePointKeys(st().geom.kind, 'coilover', 'rack', false, st().geom.second);
    expect(keys()).not.toContain('secArm');
    st().setSecond('spring');
    expect(keys()).toEqual(expect.arrayContaining(['secChassis', 'secArm']));
    expect(secondKeys(st().geom.second!)).toEqual(['rate', 'freeLength']);
    st().select({ kind: 'point', id: 'secArm' });
    st().setSecond(null);
    expect(keys()).not.toContain('secArm');
    expect(st().selection).toBeNull();
  });

  it('is a node: added from the menu, its values typed there, taken out with ✕', () => {
    expect(node()).toBeUndefined();
    const item = (label: string) => addMenu(pickDesign(st()), 'FL').flatMap((s) => s.items).find((i) => i.label === label)!;
    expect(item('Second spring').off).toBeUndefined();
    item('Second spring').run([0, 0]);
    expect(node()!.rows.map((r) => r.id)).toEqual(expect.arrayContaining(['pt-secChassis', 'pt-secArm', 'what', 'on', 'rate', 'freeLength']));
    applyEdit({ op: 'second', key: 'rate' }, '18', 'FL');
    expect(st().geom.second!.rate.value).toBe(18);
    // A damper added to a corner with a second spring: the second one is both.
    expect(item('Second spring').off).toBeDefined();
    item('Second damper').run([0, 0]);
    expect(st().geom.second!.what).toBe('coilover');
    expect(st().geom.second!.rate.value).toBe(18);
    applyChoice({ op: 'secondWhat' }, 'damper', 'FL');
    expect(node()!.rows.some((r) => r.id === 'rate')).toBe(false);
    setNodeLevel('FL');
    removeDiffNode('part-second');
    expect(st().geom.second).toBeUndefined();
    setNodeLevel('car');
  });

  it('its lower end is moved by its wire or its choice, the point staying where it is', () => {
    addSecond('FL', 'coilover');
    const at = st().geom.points.secArm.map((f) => f.value);
    const r = wireFor({ node: 'part-upright', row: 'pt-secArm' }, { node: 'part-second', row: 'pt-secArm' }, st(), 'FL');
    expect(r).not.toHaveProperty('refused');
    applyWire(r as WireOp);
    expect(secondArm(st().geom)).toBe('upright');
    expect(st().geom.points.secArm.map((f) => f.value)).toEqual(at);
    expect(graph().edges.map((e) => `${e.from}:${e.fromRow}>${e.to}`)).toContain('part-upright:pt-secArm>part-second');
    applyChoice({ op: 'secondArm' }, 'uca', 'FL');
    expect(secondArm(st().geom)).toBe('uca');
  });

  it.each(SPRUNG)('%s: its node, its file and every choice of its lower end work', (kind) => {
    as(kind);
    addSecond('FL', 'coilover');
    expect(node()).toBeDefined();
    for (const a of secondArms(st().geom)) {
      st().setSecondArm(a.id);
      expect(secondArm(st().geom)).toBe(a.id);
      expect(new DoubleWishbone(toGeometry(st().geom)).solve({ travel: 10 }).solve.status).toBe('converged');
      const g = graph(), ids = new Set(g.nodes.map((n) => n.id));
      expect(g.edges.filter((e) => e.to === 'part-second').length).toBe(2);
      for (const e of g.edges) expect(ids.has(e.from) && ids.has(e.to)).toBe(true);
    }
    const back = resolvedCorner(file(), 'FL').geom;
    expect(back.second).toEqual(st().geom.second);
    expect(back.points.secArm.map((f) => f.value)).toEqual(st().geom.points.secArm.map((f) => f.value));
  });

  it('a corner made a custom linkage keeps it on its part', () => {
    addSecond('FL', 'spring');
    const before = secondLength(new DoubleWishbone(toGeometry(st().geom)).solve({ travel: 20 }))!;
    expect(makeCustom('FL')).toBe(true);
    expect(secondArm(st().geom)).toBe('lca');
    expect(secondLength(new DoubleWishbone(toGeometry(st().geom)).solve({ travel: 20 }))!).toBeCloseTo(before, 4);
  });

  it('a corner without suspension can’t have one, and its values are kept for when it has', () => {
    addSecond('FL', 'spring');
    st().setSecondField('rate', '21');
    as('rigid');
    expect(toGeometry(st().geom).second).toBeUndefined();
    expect(node()).toBeUndefined();
    expect(addMenu(pickDesign(st()), 'FL').flatMap((s) => s.items).find((i) => i.label === 'Second spring')!.off).toMatch(/no suspension/);
    st().setSuspensionKind('doubleWishbone');
    expect(toGeometry(st().geom).second!.springRate).toBe(21);
  });

  it('can have two versions of its values', () => {
    addSecond('FL', 'spring');
    addVersions('FL', 'part-second');
    const v = st().versions![0]!;
    st().setSecondField('rate', '33');
    st().setSuspensionKind('doubleWishbone');
    expect(file().versions).toHaveLength(1);
    expect(v.node).toBe('part-second');
  });

  it('files from before it have none', () => {
    const f = JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'test')));
    f.formatVersion = 93;
    for (const c of Object.values(f.corners) as { points: Record<string, unknown> }[]) for (const k of Object.keys(c.points)) if (/_Dmp2_/.test(k)) delete c.points[k];
    const r = importProject(f);
    expect(r.warnings.filter((w) => /Dmp2|second/.test(w))).toEqual([]);
    expect(resolvedCorner(r.design, 'FL').geom.second).toBeUndefined();
  });

  it('newSecond takes 30 % of the corner’s own values', () => {
    const g = newSecond(st().geom, 'coilover', { rate: 50, bump: 1500, rebound: 3000 });
    expect([g.second!.rate.value, g.second!.bump.value, g.second!.rebound.value]).toEqual([15, 450, 900]);
  });
});
