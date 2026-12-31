/** Round 39, L1 and L2: a corner's edges, their angles, and turning points. */
import { beforeEach, describe, expect, it } from 'vitest';
import { asDrawn, isLine, referenceFor, setReference, useEdgeTool, angleBetween, armPlane, AXIS, axesAlong, axesFor, directionOf, edgeAngles, edgesFor, edgesOf, edgesToPick, heldEnd, references, referenceDir, turnToAngle, type Direction, middleOf, nearestEdge, placed, placeOf, planeAngles, rayToSegment, turnAbout, turned, turnLock, withEdgeAngle } from '../src/app/edges';
import { activePointKeys, layoutOf, selectedPoints, toGeometry, useApp, type PointKey } from '../src/app/store';
import { armMetrics } from '../src/core/suspension/armGeometry';
import { deg } from '../src/core/suspension/characteristics';
import { DoubleWishbone, SUSPENSION_KINDS } from '../src/core/suspension/doubleWishbone';
import { characteristics } from '../src/core/suspension/characteristics';
import { cross, distance, dot, length, normalize, scale, sub, vec3 } from '../src/core/math/vec3';
import { drawnAt } from '../src/app/anchors';
import { lockKeys } from '../src/app/locks';
import { linkageShape } from '../src/app/viewport/linkageShape';
import { linesFirst } from '../src/app/viewport/Scene';
import * as THREE from 'three';
import { initHistory, resetHistory, undo } from '../src/app/history';

const S = () => useApp.getState();
beforeEach(() => useApp.setState(useApp.getInitialState(), true));
const at = (k: PointKey) => placeOf(S().geom, k);

describe('edges', () => {
  it.each(SUSPENSION_KINDS)('%s: every edge joins two points it uses, each listed once', (k) => {
    S().setSuspensionKind(k);
    const g = S().geom, on = new Set(activePointKeys(g.kind, layoutOf(g), g.steerMechanism, g.steeredAxle, g.second)), es = edgesOf(g);
    if (k !== 'custom') expect(es.length).toBeGreaterThan(0);
    for (const e of es) { expect(on.has(e.a) && on.has(e.b)).toBe(true); expect(distance(at(e.a), at(e.b))).toBeGreaterThan(1); }
    expect(new Set(es.map((e) => [e.a, e.b].sort().join())).size).toBe(es.length);
  });

  it('the upper and the lower arm’s frame mounts are edges of their own, and move apart', () => {
    const g = S().geom, sets = edgesFor(g, { kind: 'component', id: 'chassis' }).filter((e) => e.part === 'uca' || e.part === 'lca');
    expect(sets.map((e) => [e.a, e.b])).toEqual([['ucaFwd', 'ucaAft'], ['lcaFwd', 'lcaAft']]);
    const low = at('lcaFwd'), up = at('ucaFwd');
    S().movePoints(selectedPoints({ kind: 'edge', a: 'ucaFwd', b: 'ucaAft' }, () => []), vec3(0, 5, 0));
    expect(at('ucaFwd').y).toBeCloseTo(up.y + 5, 6);
    expect(at('lcaFwd')).toEqual(low);
  });

  it('angles agree with the arm’s own, and with KPI and caster', () => {
    const g = S().geom, geo = toGeometry(g), m = armMetrics(geo.uca);
    const [side, top] = edgeAngles(at('ucaFwd'), at('ucaAft'));
    expect(side!.value).toBeCloseTo(deg(m.inclination), 6);
    expect(top!.value).toBeCloseTo(deg(m.planAngle), 6);
    const c = characteristics(new DoubleWishbone(geo).solve({ travel: 0, rack: 0 }));
    const [front, back] = edgeAngles(at('lcaOut'), at('ucaOut'));
    expect(front!.value).toBeCloseTo(deg(c.kpi), 3);
    expect(back!.value).toBeCloseTo(deg(c.caster), 3);
  });

  it('an angle set keeps the length, the other angle and the held end', () => {
    for (const e of edgesOf(S().geom)) {
      const a = at(e.a), b = at(e.b), h = heldEnd(e), was = edgeAngles(a, b);
      for (const [i, x] of was.entries()) {
        const to = withEdgeAngle(a, b, x.view, x.value + 2, h)!, now = edgeAngles(to.a, to.b);
        expect(distance(to.a, to.b)).toBeCloseTo(distance(a, b), 6);
        expect(now[i]!.value).toBeCloseTo(x.value + 2, 6);
        expect(now[1 - i]!.value).toBeCloseTo(was[1 - i]!.value, 6);
        const keep = (p: typeof a, q: typeof b) => vec3(p.x + (q.x - p.x) * h, p.y + (q.y - p.y) * h, p.z + (q.z - p.z) * h);
        expect(distance(keep(a, b), keep(to.a, to.b))).toBeLessThan(1e-6);
      }
    }
  });

  it('the plane’s tilts: a level arm 0, tipped as its points say', () => {
    const p = planeAngles(vec3(0, 0, 100), vec3(0, 0, -100), vec3(300, 300 * Math.tan(5 / 57.29577951), 0))!;
    expect(p.map((x) => x.view)).toEqual(['front', 'side']);
    expect(p[0]!.value).toBeCloseTo(5, 5); expect(p[1]!.value).toBeCloseTo(0, 6);
    const q = planeAngles(vec3(0, 10, 100), vec3(0, -10, -100), vec3(300, 0, 0))!;
    expect(q[1]!.value).toBeCloseTo(Math.atan(0.1) * 57.29577951, 5);
    expect(planeAngles(vec3(0, 0, 0), vec3(1, 0, 0), vec3(2, 0, 0))).toBeNull();
    expect(armPlane(S().geom, { kind: 'component', id: 'lca' })).toEqual(['lcaFwd', 'lcaAft', 'lcaOut']);
  });
});

describe('turning', () => {
  const ids: PointKey[] = ['ucaFwd', 'ucaAft', 'ucaOut'];
  it('is rigid: every distance stays, and back again is where it was', () => {
    const g = S().geom, c = middleOf(ids.map(at)), before = ids.map(at);
    S().place(turned(g, ids, c, AXIS[2], 3));
    const now = ids.map(at);
    for (let i = 0; i < 3; i++) for (let j = 0; j < i; j++) expect(distance(now[i]!, now[j]!)).toBeCloseTo(distance(before[i]!, before[j]!), 3);
    expect(distance(now[2]!, before[2]!)).toBeGreaterThan(1);
    S().place(turned(S().geom, ids, c, AXIS[2], -3));
    ids.forEach((k, i) => expect(distance(at(k), before[i]!)).toBeLessThan(1e-3));
  });
  it('the way it says: + about Z lifts the outer end, + about Y moves the front outboard', () => {
    expect(turnAbout(vec3(1, 0, 0), vec3(0, 0, 0), AXIS[2], 0.1).y).toBeGreaterThan(0);
    expect(turnAbout(vec3(0, 0, 1), vec3(0, 0, 0), AXIS[1], 0.1).x).toBeGreaterThan(0);
    expect(turnAbout(vec3(0, 0, 1), vec3(0, 0, 0), AXIS[0], -0.1).y).toBeGreaterThan(0);
  });
  it('the wheel turns with the knuckle: camber in the front view, toe in the top view', () => {
    const g = S().geom, c = at('wheelCenter'), camber = g.scalars.staticCamber.value, toe = g.scalars.staticToe.value;
    const f = turned(g, ['wheelCenter'], c, AXIS[2], 1, true), t = turned(g, ['wheelCenter'], c, AXIS[1], 1, true);
    expect(f.points).toEqual([]);
    // (Outer end up: the top leans in.)
    expect(f.camber!).toBeCloseTo(camber - 1, 2); expect(f.toe!).toBeCloseTo(toe, 1);
    // (The front outboard: toe-out.)
    expect(t.toe!).toBeCloseTo(toe - 1, 2); expect(t.camber!).toBeCloseTo(camber, 1);
    S().place(f);
    expect(S().geom.scalars.staticCamber.value).toBeCloseTo(camber - 1, 2);
  });
  it('a locked coordinate stops only the turns that would change it', () => {
    const g = S().geom, c = middleOf(ids.map(at)), locks = { [lockKeys.point('FL', 'ucaOut', 1)]: true } as never;
    expect(turnLock(g, locks, 'FL', ids, c, AXIS[2])).toMatch(/Y/);
    expect(turnLock(g, locks, 'FL', ids, c, AXIS[1])).toBeNull();
    expect(turnLock(g, {}, 'FL', ids, c, AXIS[2])).toBeNull();
  });
  it('undo puts it back and keeps the part picked; a drag places from where it began', () => {
    initHistory(); resetHistory();
    const g = S().geom, c = middleOf(ids.map(at)), was = at('ucaOut');
    S().select({ kind: 'component', id: 'uca' });
    S().set('interacting', true);
    for (const by of [1, 2, 3]) S().place(turned(g, ids, c, AXIS[2], by), g);
    const end = at('ucaOut');
    S().set('interacting', false);
    S().place(turned(g, ids, c, AXIS[2], 3), g);
    expect(distance(at('ucaOut'), end)).toBeLessThan(1e-3);
    undo();
    expect(at('ucaOut')).toEqual(was);
    expect(S().selection).toEqual({ kind: 'component', id: 'uca' });
  });
  it('nothing moves when nothing changes', () => {
    const g = S().geom;
    expect(placed(g, { ucaOut: at('ucaOut') }).points).toEqual([]);
    S().place({ points: [] });
    expect(S().geom).toBe(g);
  });
});

it('the nearest edge to the pointer', () => {
  expect(rayToSegment(vec3(0, 5, 10), vec3(0, 0, -1), vec3(-1, 0, 0), vec3(1, 0, 0))).toBeCloseTo(5, 9);
  expect(rayToSegment(vec3(4, 0, 10), vec3(0, 0, -1), vec3(-1, 0, 0), vec3(1, 0, 0))).toBeCloseTo(3, 9);
  const es = edgesFor(S().geom, { kind: 'component', id: 'uca' }), m = at('ucaFwd'), n = at('ucaOut');
  const mid = vec3((m.x + n.x) / 2, (m.y + n.y) / 2 + 500, (m.z + n.z) / 2);
  expect(nearestEdge(es, at, mid, vec3(0, -1, 0))).toMatchObject({ a: 'ucaFwd', b: 'ucaOut' });
});

// The user's trial of round 39 (T6–T8): parts and edges picked together, what the arrows and rings line up with, the hub's face.
describe('what a click on a line picks', () => {
  it('each arm’s frame mounts are their own line: neither takes the other’s along', () => {
    const mounts = edgesToPick(S().geom).filter((e) => e.mounts).map((e) => [e.a, e.b]);
    expect(mounts).toContainEqual(['ucaFwd', 'ucaAft']); expect(mounts).toContainEqual(['lcaFwd', 'lcaAft']);
  });
  it('an arm’s legs and the steering axis; a part that is one line is picked as itself', () => {
    const es = edgesToPick(S().geom);
    expect(es.filter((e) => e.part === 'uca')).toHaveLength(3);
    expect(es.some((e) => e.part === 'upright')).toBe(true);
    expect(es.some((e) => e.part === 'tieRod' || (e.part === 'spring' && !e.mounts))).toBe(false);
  });
  it('two lines picked together are their four points', () => {
    S().select({ kind: 'edge', a: 'ucaFwd', b: 'ucaAft' });
    S().toggleSelectPoints(['lcaFwd', 'lcaAft']);
    expect([...selectedPoints(S().selection, () => [])].sort()).toEqual(['lcaAft', 'lcaFwd', 'ucaAft', 'ucaFwd']);
  });
});

describe('what the arrows and rings line up with', () => {
  const square = (a: readonly { x: number; y: number; z: number }[]) => {
    for (let i = 0; i < 3; i++) {
      expect(length(a[i]!)).toBeCloseTo(1, 9);
      expect(dot(a[i]!, a[(i + 1) % 3]!)).toBeCloseTo(0, 9);
    }
    // (Right-handed, as the car's: a turn's + stays the same way.)
    expect(dot(cross(a[0]!, a[1]!), a[2]!)).toBeCloseTo(1, 9);
  };
  it.each(SUSPENSION_KINDS)('%s: square, right-handed axes along every edge and plane, as near the car’s as they can be', (k) => {
    S().setSuspensionKind(k);
    const g = S().geom;
    for (const r of references(g)) {
      const d = referenceDir(g, null, r.id)!;
      expect(d, r.id).not.toBeNull();
      const { axes, along } = axesAlong(d);
      square(axes);
      expect(Math.abs(dot(axes[along], normalize(d.dir)))).toBeCloseTo(1, 9);
      axes.forEach((v, i) => expect(dot(v, AXIS[i]!), `${r.id} ${i}`).toBeGreaterThan(0));
    }
  });
  it('an arm’s own axes: one square to its plane, the others in it; the car’s where it has none', () => {
    const g = S().geom, arm = { kind: 'component', id: 'uca' } as const, { axes, along } = axesFor(g, arm, 'own');
    for (const [a, b] of [['ucaFwd', 'ucaOut'], ['ucaAft', 'ucaOut'], ['ucaFwd', 'ucaAft']] as const) expect(dot(axes[along!], normalize(sub(at(b), at(a))))).toBeCloseTo(0, 9);
    expect(axesFor(g, { kind: 'point', id: 'ucaOut' }, 'own')).toMatchObject({ axes: AXIS, of: null });
    expect(axesFor(g, arm, 'car').axes).toBe(AXIS);
    expect(directionOf(g, { kind: 'edge', a: 'ucaFwd', b: 'ucaOut' })?.kind).toBe('line');
  });
  it('the angle to a reference: typed, the thing turns to it', () => {
    const line = (x: number, y: number, z: number): Direction => ({ kind: 'line', dir: vec3(x, y, z), label: '' }), plane = (x: number, y: number, z: number): Direction => ({ ...line(x, y, z), kind: 'plane' });
    expect(angleBetween(line(1, 0, 0), line(-1, 1, 0))).toBeCloseTo(45, 9);
    expect(angleBetween(line(1, 0, 0), plane(0, 1, 0))).toBeCloseTo(0, 9);
    expect(angleBetween(plane(0, 2, 0), plane(0, 1, 1))).toBeCloseTo(45, 9);
    const pairs = [[line(1, 0.2, 0.1), line(0.9, -0.3, 0.4)], [line(1, 0.2, 0.1), plane(0.1, 1, 0.2)], [plane(0.1, 1, 0.2), plane(-0.2, -1, 0.3)], [line(1, 0, 0), line(1, 0, 0)]] as const;
    for (const [a, b] of pairs) for (const want of [0, 12, 75, 90]) {
      const t = turnToAngle(a, b, want)!, dir = turnAbout(normalize(a.dir), vec3(0, 0, 0), t.axis, (t.by * Math.PI) / 180);
      expect(angleBetween({ ...a, dir }, b)).toBeCloseTo(want, 4);
    }
    expect(turnToAngle(line(1, 0, 0), line(0, 1, 0), 91)).toBeNull();
  });
  it('the lower arm turned level with the upper one', () => {
    const g = S().geom, lower = { kind: 'component', id: 'lca' } as const, ids = ['lcaFwd', 'lcaAft', 'lcaOut'] as const, up = referenceDir(g, lower, 'plane:uca')!;
    const t = turnToAngle(directionOf(g, lower)!, up, 0)!;
    S().place(turned(g, ids, middleOf(ids.map(at)), t.axis, t.by));
    expect(angleBetween(directionOf(S().geom, lower)!, up)).toBeLessThan(0.01);
  });
});

it('the hub’s face is drawn where the wheel bolts on: the wheel offset outboard of the tire’s middle', () => {
  S().setScalar('wheelOffset', '35 mm');
  const g = S().geom, s = new DoubleWishbone(toGeometry(g)).solve({ travel: 0, rack: 0 });
  expect(distance(drawnAt('wheelCenter', s, 35)!, at('wheelCenter'))).toBeLessThan(0.01);
  expect(distance(s.points.wheelCenter, at('wheelCenter'))).toBeCloseTo(35, 2);
  expect(drawnAt('ucaOut', s, 35)).toEqual(s.points.ucaOut);
  expect(length(scale(s.spinAxis, 1))).toBeCloseTo(1, 9);
});

// The user's second trial: "The steering axis triangle only has 1 edge that is selectable", "the arrow is not alligned properly with the line".
describe('the knuckle’s sides and the arrows along a line (V1, V2)', () => {
  const sides = (k: (typeof SUSPENSION_KINDS)[number]) => { S().setSuspensionKind(k); return edgesToPick(S().geom).filter((e) => e.part === 'upright').map((e) => [e.a, e.b].sort().join('–')); };
  it('every side of the knuckle as drawn can be picked', () => {
    for (const k of SUSPENSION_KINDS.filter((x) => ['doubleWishbone', 'macpherson', 'singleArm', 'rigid', 'multilink'].includes(x))) {
      const can = sides(k), g = S().geom, st = new DoubleWishbone(toGeometry(g)).solve({ travel: 0, rack: 0 }), shape = linkageShape(st.points, k).upright;
      const near = (p: typeof shape[number]) => activePointKeys(g.kind, layoutOf(g), g.steerMechanism, g.steeredAxle, g.second).filter((q) => distance(drawnAt(q, st, 0) ?? vec3(9e9, 0, 0), p) < 0.01);
      for (let i = 1; i < shape.length; i++) expect(near(shape[i - 1]!).some((a) => near(shape[i]!).some((b) => can.includes([a, b].sort().join('–')))), `${k}, side ${i}`).toBe(true);
    }
  });
  it('the knuckle’s own direction is still its steering axis; with none, it has none', () => {
    const g = S().geom, d = directionOf(g, { kind: 'component', id: 'upright' })!;
    expect(d.label).toBe('Steering axis');
    S().setSuspensionKind('multilink');
    expect(directionOf(S().geom, { kind: 'component', id: 'upright' })).toBeNull();
  });
  it('at any travel and steering, one arrow lies along the line as it is drawn', () => {
    const g = S().geom, m = new DoubleWishbone(toGeometry(g));
    for (const e of edgesToPick(g)) for (const [travel, rack] of [[0, 0], [60, 0], [-60, 0], [30, 25]] as const) {
      const s = m.solve({ travel, rack }), at = (k: PointKey) => drawnAt(k, s, 0), line = normalize(sub(at(e.b)!, at(e.a)!));
      const { axes, along } = axesFor(asDrawn(g, at, s.spinAxis), { kind: 'edge', a: e.a, b: e.b }, 'own');
      expect(Math.abs(dot(axes[along!], line)), `${e.label} at ${travel}`).toBeGreaterThan(1 - 1e-9);
      if (travel) continue;
      const still = axesFor(g, { kind: 'edge', a: e.a, b: e.b }, 'own');
      expect(distance(axes[along!], still.axes[along!])).toBeLessThan(1e-3);
    }
  });
  it('the wheel’s face turns with it', () => {
    const g = S().geom, s = new DoubleWishbone(toGeometry(g)).solve({ travel: 0, rack: 25 });
    const { axes, along } = axesFor(asDrawn(g, (k) => drawnAt(k, s, 0), s.spinAxis), { kind: 'component', id: 'wheel' }, 'own');
    expect(Math.abs(dot(axes[along!], s.spinAxis))).toBeGreaterThan(1 - 1e-9);
  });
  it('a line picked has its own arrows, a part the car’s; another reference isn’t left over for the next pick', () => {
    const g = S().geom, leg = { kind: 'edge', a: 'ucaFwd', b: 'ucaOut' } as const, rear = { kind: 'edge', a: 'ucaAft', b: 'ucaOut' } as const, arm = { kind: 'component', id: 'uca' } as const;
    const ref = (sel: Parameters<typeof isLine>[1]) => referenceFor(useEdgeTool.getState(), g, sel);
    useEdgeTool.setState(useEdgeTool.getInitialState(), true);
    expect([ref(leg), ref(arm), ref({ kind: 'component', id: 'tieRod' }), ref({ kind: 'component', id: 'upright' }), ref({ kind: 'point', id: 'ucaOut' })]).toEqual(['own', 'car', 'own', 'car', 'car']);
    expect(ref({ kind: 'points', ids: ['ucaFwd', 'ucaOut'] })).toBe('own'); expect(ref({ kind: 'points', ids: ['ucaFwd', 'lcaOut'] })).toBe('car');
    setReference(g, leg, 'plane:uca');
    expect([ref(leg), ref({ kind: 'edge', a: 'ucaOut', b: 'ucaFwd' }), ref(rear)]).toEqual(['plane:uca', 'plane:uca', 'own']);
    setReference(g, leg, 'car');
    expect([ref(leg), ref(rear), ref(arm)]).toEqual(['car', 'car', 'car']);
    setReference(g, arm, 'own');
    expect([ref(rear), ref(arm)]).toEqual(['car', 'own']);
  });
});

it('a line seen through the tire or the hub’s face takes the click; one behind anything else doesn’t', () => {
  const hit = (mark: Record<string, boolean>) => { const g = new THREE.Group(), o = new THREE.Object3D(); g.userData = mark; g.add(o); return { object: o }; };
  const tire = hit({ through: true }), hub = hit({ joint: true, hub: true, through: true }), line = hit({ edge: true }), other = hit({ edge: true }), arm = hit({}), joint = hit({ joint: true });
  expect(linesFirst([tire, hub, line, other])).toEqual([line, tire, hub, other]);
  expect(linesFirst([tire, hub, line])[0]).toBe(line);
  for (const as of [[arm, line], [tire, joint, line], [line, tire], [tire, arm], []]) expect(linesFirst(as)).toBe(as);
});
