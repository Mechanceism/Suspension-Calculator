/** Round 39, L1 and L2: a corner's edges, their angles, and turning points. */
import { beforeEach, describe, expect, it } from 'vitest';
import { armPlane, AXIS, edgeAngles, edgesFor, edgesOf, heldEnd, middleOf, nearestEdge, placed, placeOf, planeAngles, rayToSegment, turnAbout, turned, turnLock, withEdgeAngle } from '../src/app/edges';
import { activePointKeys, layoutOf, selectedPoints, toGeometry, useApp, type PointKey } from '../src/app/store';
import { armMetrics } from '../src/core/suspension/armGeometry';
import { deg } from '../src/core/suspension/characteristics';
import { DoubleWishbone, SUSPENSION_KINDS } from '../src/core/suspension/doubleWishbone';
import { characteristics } from '../src/core/suspension/characteristics';
import { distance, vec3 } from '../src/core/math/vec3';
import { lockKeys } from '../src/app/locks';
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
