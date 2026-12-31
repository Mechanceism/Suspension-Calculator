/**
 * Round 39, L1 and L2 (the user: "they cant select edges. The user also needs the ability to rotate edges, planes, and
 * parts. That means the user also needs to be able to natively see the angles parts are at to make informed moves. I
 * should also have the option to move the lower and upper control arm frame mounts separately"): a corner's edges — the
 * line between two of its points: an arm's leg, an arm's pivot axis (its two frame mounts), a link, the steering axis —
 * their angles, and turning any points about a point.
 *
 * All in the design's own coordinates (a left-hand corner: X outboard, Y up, Z forward), at the design height.
 */
import { create } from 'zustand';
import { spinAxisFromCamberToe, isBeam } from '../core/suspension/doubleWishbone';
import { vec3, sub, add, scale, dot, cross, length, normalize, type Vec3 } from '../core/math/vec3';
import { pointAxisLocked, lockKeys, type Locks } from './locks';
import { activePointKeys, layoutOf, type ComponentId, type EditableGeometry, type PointKey, type Selection } from './store';
import type { CornerId } from '../core/vehicle/vehicle';

const DEG = 180 / Math.PI;
export const AXIS = [vec3(1, 0, 0), vec3(0, 1, 0), vec3(0, 0, 1)] as const;
export const placeOf = (g: EditableGeometry, k: PointKey): Vec3 => vec3(g.points[k][0].value, g.points[k][1].value, g.points[k][2].value);

// ---------------------------------------------------------------- the edges

export interface Edge {
  a: PointKey; b: PointKey; label: string; part: ComponentId;
  /** Both ends are on the frame: an arm's mounts, its pivot axis. */
  mounts?: boolean;
  /** The line the wheel steers about (the kingpin): the knuckle's own direction. */
  axis?: boolean;
}
export const edgeId = (e: { a: PointKey; b: PointKey }): string => [e.a, e.b].sort().join('–');

/** The edges of a corner's design, by its type and what it has. */
export function edgesOf(g: EditableGeometry): Edge[] {
  const k = g.kind, arm = (p: 'uca' | 'lca', name: string): Edge[] => {
    const [f, r, o] = p === 'uca' ? (['ucaFwd', 'ucaAft', 'ucaOut'] as const) : (['lcaFwd', 'lcaAft', 'lcaOut'] as const);
    return [
      { a: f, b: r, label: `${name}’s frame mounts (pivot axis)`, part: p, mounts: true },
      { a: f, b: o, label: `${name}, front leg`, part: p }, { a: r, b: o, label: `${name}, rear leg`, part: p },
    ];
  };
  const link = (a: PointKey, b: PointKey, label: string, part: ComponentId, mounts = false): Edge => ({ a, b, label, part, ...(mounts ? { mounts } : {}) });
  const steer = (a: PointKey, b: PointKey, label = 'Steering axis'): Edge => ({ ...link(a, b, label, 'upright'), axis: true });
  // (V1, the user: "The steering axis triangle only has 1 edge that is selectable": the knuckle's other sides, as it is drawn: linkageShape.)
  const knuckle = (...sides: [PointKey, PointKey, string][]) => sides.map(([a, b, name]) => link(a, b, `Knuckle, ${name}`, 'upright'));
  const toRod = knuckle(['ucaOut', 'trOuter', 'upper joint to tie rod'], ['lcaOut', 'trOuter', 'lower joint to tie rod']);
  const rod = link('trInner', 'trOuter', isBeam(k) ? 'Drag link' : k === 'multilink' ? 'Toe link / tie rod' : 'Tie rod', 'tieRod');
  const by: Partial<Record<typeof k, Edge[]>> = {
    doubleWishbone: [...arm('uca', 'Upper arm'), ...arm('lca', 'Lower arm'), steer('lcaOut', 'ucaOut'), ...toRod, rod],
    macpherson: [...arm('lca', 'Lower arm'), steer('lcaOut', 'dmpChassis'),
      ...knuckle(['lcaOut', 'dmpArm', 'lower joint to strut'], ['dmpArm', 'trOuter', 'strut to tie rod'], ['lcaOut', 'trOuter', 'lower joint to tie rod']), rod],
    singleArm: [...arm('lca', 'Arm'), steer('lcaOut', 'ucaOut', 'Kingpin'), ...toRod, rod],
    rigid: [steer('lcaOut', 'ucaOut', 'Kingpin'), ...toRod, rod],
    multilink: [
      link('ucaFwd', 'ucaOut', 'Upper front link', 'uca'), link('ucaAft', 'ucaOut2', 'Upper rear link', 'uca'),
      link('lcaFwd', 'lcaOut', 'Lower front link', 'lca'), link('lcaAft', 'lcaOut2', 'Lower rear link', 'lca'),
      link('ucaFwd', 'ucaAft', 'Upper links’ frame mounts', 'uca', true), link('lcaFwd', 'lcaAft', 'Lower links’ frame mounts', 'lca', true),
      ...knuckle(['ucaOut', 'ucaOut2', 'between the upper links'], ['ucaOut2', 'lcaOut2', 'rear side'], ['lcaOut', 'lcaOut2', 'between the lower links']), ...toRod, rod,
    ],
    twistBeam: [link('lcaFwd', 'lcaOut', 'Trailing arm', 'lca')],
    beamLeaf: [link('lcaFwd', 'lcaAft', 'Leaf spring (front eye to rear shackle)', 'lca', true)],
  };
  const links = (up: string): Edge[] => [link('lcaFwd', 'lcaOut', 'Lower link', 'lca'), link('ucaFwd', 'ucaOut', up, 'uca')];
  const base = by[k] ?? (k === 'custom' ? [] : links(k === 'beam4' ? 'Upper link' : 'Upper center link'));
  const all: Edge[] = [
    ...base,
    ...(isBeam(k) ? [steer('lcaOut2', 'ucaOut2', 'Kingpin (steered axle)'), rod, link('phChs', 'phAxle', k === 'beamWatts' ? 'Watt’s top link' : 'Panhard rod', 'lca')] : []),
    link('dmpChassis', 'dmpArm', k === 'macpherson' ? 'Strut' : layoutOf(g) === 'rocker' ? 'Coilover (frame to rocker)' : 'Coilover', 'spring'),
    link('prArm', 'prRkr', 'Pushrod', 'spring'), link('rkrPiv1', 'rkrPiv2', 'Rocker’s pivot axis', 'spring', true),
    link('secChassis', 'secArm', 'Second spring / damper', 'second'),
    link('strPiv1', 'strPiv2', 'Steering arm’s pivot axis', 'rack', true), link('idlPiv1', 'idlPiv2', 'Idler arm’s pivot axis', 'rack', true),
  ];
  const used = new Set(activePointKeys(k, layoutOf(g), g.steerMechanism, g.steeredAxle, g.second));
  return all.filter((e) => used.has(e.a) && used.has(e.b));
}
export const findEdge = (g: EditableGeometry, a: PointKey, b: PointKey): Edge | undefined => edgesOf(g).find((e) => edgeId(e) === edgeId({ a, b }));

/** The edge of `edges` a pointer's ray passes nearest (`at`: where a point is drawn). */
export function nearestEdge(edges: readonly Edge[], at: (k: PointKey) => Vec3 | undefined, from: Vec3, dir: Vec3): Edge | null {
  let best: Edge | null = null, least = Infinity;
  for (const e of edges) {
    const a = at(e.a), b = at(e.b);
    if (!a || !b) continue;
    const d = rayToSegment(from, dir, a, b);
    if (d < least) { least = d; best = e; }
  }
  return best;
}
/** The shortest distance from a ray to a segment. */
export function rayToSegment(o: Vec3, dir: Vec3, a: Vec3, b: Vec3): number {
  const u = normalize(dir), ab = sub(b, a), L = length(ab);
  if (L < 1e-9) return length(cross(sub(a, o), u));
  const v = scale(ab, 1 / L), w = sub(o, a), k = dot(u, v), den = 1 - k * k;
  const s = Math.min(L, Math.max(0, den < 1e-9 ? 0 : (dot(w, v) - k * dot(w, u)) / den)), p = add(a, scale(v, s));
  const t = Math.max(0, dot(sub(p, o), u));
  return length(sub(p, add(o, scale(u, t))));
}

// ---------------------------------------------------------------- the angles

export type EdgeView = 'front' | 'side' | 'top';
export interface EdgeAngle { view: EdgeView; /** ° */ value: number; from: 'level' | 'upright' | 'straight ahead' | 'straight across'; plus: string }
/** Which way a line runs most: across (0), up (1) or along the car (2). A line has two angles, seen square to that. */
const mainAxis = (d: Vec3): 0 | 1 | 2 => { const [x, y, z] = [Math.abs(d.x), Math.abs(d.y), Math.abs(d.z)]; return x >= y && x >= z ? 0 : z >= y ? 2 : 1; };

/**
 * A line's two angles: one mostly across the car seen from the front and the top, one along it from the side and the top,
 * an upright one from the front and the side (as the kingpin angle and the caster).
 */
export function edgeAngles(a: Vec3, b: Vec3): EdgeAngle[] {
  const d0 = sub(b, a), m = mainAxis(d0), way = [d0.x, d0.y, d0.z][m]! < 0 ? -1 : 1, d = scale(d0, way);
  const ang = (off: number, on: number) => Math.atan2(off, on) * DEG;
  if (m === 0) return [
    { view: 'front', value: ang(d.y, d.x), from: 'level', plus: 'the wheel end higher' },
    { view: 'top', value: ang(d.z, d.x), from: 'straight across', plus: 'the wheel end further forward' },
  ];
  if (m === 2) return [
    { view: 'side', value: ang(d.y, d.z), from: 'level', plus: 'the front end higher' },
    { view: 'top', value: ang(d.x, d.z), from: 'straight ahead', plus: 'the front end further out' },
  ];
  return [
    { view: 'front', value: ang(-d.x, d.y), from: 'upright', plus: 'the top leaning inboard' },
    { view: 'side', value: ang(-d.z, d.y), from: 'upright', plus: 'the top leaning rearward' },
  ];
}

/** The line with one of its angles set (°): the other angle, the length and the point `hold` along it (0: a, 1: b) stay. */
export function withEdgeAngle(a: Vec3, b: Vec3, view: EdgeView, value: number, hold: number): { a: Vec3; b: Vec3 } | null {
  const now = edgeAngles(a, b), k = now.findIndex((x) => x.view === view);
  if (k < 0 || !Number.isFinite(value) || Math.abs(value) >= 89) return null;
  const [t1, t2] = now.map((x, i) => Math.tan((i === k ? value : x.value) / DEG)) as [number, number];
  const d0 = sub(b, a), m = mainAxis(d0), way = [d0.x, d0.y, d0.z][m]! < 0 ? -1 : 1;
  const d1 = m === 0 ? vec3(1, t1, t2) : m === 2 ? vec3(t2, t1, 1) : vec3(-t1, 1, -t2);
  const d = scale(normalize(d1), way * length(d0)), p = add(a, scale(d0, hold));
  return { a: sub(p, scale(d, hold)), b: add(p, scale(d, 1 - hold)) };
}

// ---------------------------------------------------------------- turning points

/** `p` turned about the line through `at` along `axis` (unit) by `angle` (rad, right-handed). */
export function turnAbout(p: Vec3, at: Vec3, axis: Vec3, angle: number): Vec3 {
  const r = sub(p, at), c = Math.cos(angle), s = Math.sin(angle);
  return add(at, add(add(scale(r, c), scale(cross(axis, r), s)), scale(axis, dot(axis, r) * (1 - c))));
}
export interface Placement { points: { key: PointKey; axis: 0 | 1 | 2; value: number }[]; camber?: number; toe?: number }
const near0 = (x: number) => Math.abs(x) < 1e-7;
const changed = (key: PointKey, p: Vec3, q: Vec3): Placement['points'] => ([0, 1, 2] as const).flatMap((axis) => {
  const [x, y] = [[p.x, p.y, p.z][axis]!, [q.x, q.y, q.z][axis]!];
  return near0(y - x) ? [] : [{ key, axis, value: Number(y.toFixed(4)) }];
});
/** Points moved to new places, as what changes. */
export const placed = (g: EditableGeometry, to: Partial<Record<PointKey, Vec3>>): Placement =>
  ({ points: (Object.keys(to) as PointKey[]).flatMap((k) => changed(k, placeOf(g, k), to[k]!)) });

/** The camber and toe (°) of a wheel's spin axis. */
const camberToeOf = (n: Vec3) => ({ camber: Math.asin(Math.max(-1, Math.min(1, -n.y))) * DEG, toe: Math.atan2(n.z, n.x) * DEG });

/** `keys` turned as one body by `degrees` about `axis` through `at`; with the wheel, its camber and toe turn too. */
export function turned(g: EditableGeometry, keys: readonly PointKey[], at: Vec3, axis: Vec3, degrees: number, wheel = false): Placement {
  const u = normalize(axis), a = degrees / DEG;
  const out = placed(g, Object.fromEntries([...new Set(keys)].map((k) => [k, turnAbout(placeOf(g, k), at, u, a)])));
  if (wheel) {
    const s = g.scalars, n = turnAbout(spinAxisFromCamberToe(s.staticCamber.value / DEG, s.staticToe.value / DEG), vec3(0, 0, 0), u, a);
    Object.assign(out, camberToeOf(n));
  }
  return out;
}

/** What keeps `keys` from turning about `axis` through `at` (a locked coordinate that would change), or null. */
export function turnLock(g: EditableGeometry, locks: Locks, root: CornerId, keys: readonly PointKey[], at: Vec3, axis: Vec3, wheel = false): string | null {
  // (A few degrees either way: a point on the axis stays, and a coordinate along the axis never changes.)
  const tried = turned(g, keys, at, axis, 3, wheel);
  const hit = tried.points.find((p) => pointAxisLocked(locks, root, p.key, p.axis, g.damperArm, g.kind, layoutOf(g), g.steerMechanism, g.steeredAxle, g.second));
  if (hit) return `${'XYZ'[hit.axis]} of a point it moves is locked.`;
  const s = g.scalars;
  if (tried.camber !== undefined && !near0(tried.camber - s.staticCamber.value) && locks[lockKeys.field(root, 'scalar', 'staticCamber')]) return 'The static camber is locked.';
  if (tried.toe !== undefined && !near0(tried.toe - s.staticToe.value) && locks[lockKeys.field(root, 'scalar', 'staticToe')]) return 'The static toe is locked.';
  return null;
}

/** Whether turning a selection turns the wheel (the knuckle, the wheel itself, or the hub's face it bolts to). */
export const turnsWheel = (sel: Selection): boolean => (sel?.kind === 'component' && (sel.id === 'upright' || sel.id === 'wheel')) || (sel?.kind === 'point' && sel.id === 'wheelCenter');
/** The middle of the points. */
export const middleOf = (ps: readonly Vec3[]): Vec3 => scale(ps.reduce((t, p) => add(t, p), vec3(0, 0, 0)), 1 / Math.max(1, ps.length));

// ---------------------------------------------------------------- what the arrows and rings line up with

/**
 * Round 39, T7 (the user: "there also needs to be a way to set its reference … the tool will align to the world grid,
 * but the option to align the the line axis would be nice too. Or, a plane to the plane's normal axis"). The car's axes;
 * the picked thing's own (a line's direction, a plane's normal, the wheel's spin axis); or those of another edge
 * (`edge:` + edgeId), arm (`plane:uca`) or the hub, to turn and move things square to it and read the angle to it.
 */
export type Reference = 'car' | 'own' | 'hub' | `edge:${string}` | `plane:${string}`;
/** A direction things are measured against: along a line, or square to a plane. */
export interface Direction { kind: 'line' | 'plane'; dir: Vec3; label: string; /** In a plane: a line to lay the second axis along. */ hint?: Vec3 }

const spinOf = (g: EditableGeometry): Vec3 => spinAxisFromCamberToe(g.scalars.staticCamber.value / DEG, g.scalars.staticToe.value / DEG);
const planeDir = (g: EditableGeometry, three: readonly [PointKey, PointKey, PointKey], label: string): Direction | null => {
  const [a, b, c] = three.map((k) => placeOf(g, k)) as [Vec3, Vec3, Vec3], n = cross(sub(b, a), sub(c, a));
  return length(n) < 1e-6 ? null : { kind: 'plane', dir: normalize(n), label, hint: sub(a, b) };
};
const lineDir = (g: EditableGeometry, e: Edge): Direction | null => { const d = sub(placeOf(g, e.b), placeOf(g, e.a)); return length(d) < 1e-6 ? null : { kind: 'line', dir: normalize(d), label: e.label }; };

/** The direction of what is picked: an arm's or three points' plane, a line, the steering axis, the hub's face. */
export function directionOf(g: EditableGeometry, sel: Selection): Direction | null {
  const three = armPlane(g, sel);
  if (three) return planeDir(g, three, sel?.kind === 'points' ? 'the three points’ plane' : sel?.kind === 'component' && sel.id === 'uca' ? 'the upper arm’s plane' : 'the lower arm’s plane');
  if ((sel?.kind === 'component' && sel.id === 'wheel') || (sel?.kind === 'point' && sel.id === 'wheelCenter')) return { kind: 'plane', dir: spinOf(g), label: 'the hub’s face' };
  if (!sel || sel.kind === 'point' || (sel.kind === 'component' && sel.id === 'chassis')) return null;
  const es = edgesFor(g, sel), e = sel.kind === 'component' && sel.id === 'upright' ? es.find((x) => x.axis) : es.length === 1 || sel.kind === 'component' ? es[0] : undefined;
  return e ? lineDir(g, e) : null;
}
/** The direction a reference gives (null: the car's axes, or what it named isn't there). */
export function referenceDir(g: EditableGeometry, sel: Selection, ref: Reference): Direction | null {
  if (ref === 'car') return null;
  if (ref === 'own') return directionOf(g, sel);
  if (ref === 'hub') return { kind: 'plane', dir: spinOf(g), label: 'the hub’s face' };
  if (ref.startsWith('plane:')) return directionOf(g, { kind: 'component', id: ref.slice(6) as ComponentId });
  const e = edgesOf(g).find((x) => edgeId(x) === ref.slice(5));
  return e ? lineDir(g, e) : null;
}
/** Every reference a corner's design offers beside the car's axes and the thing's own. */
export function references(g: EditableGeometry): { id: Reference; label: string }[] {
  const planes = (['uca', 'lca'] as const).filter((id) => armPlane(g, { kind: 'component', id }));
  return [
    ...planes.map((id) => ({ id: `plane:${id}` as const, label: `${id === 'uca' ? 'Upper' : 'Lower'} arm’s plane` })),
    { id: 'hub' as const, label: 'Hub’s face' },
    ...edgesOf(g).map((e) => ({ id: `edge:${edgeId(e)}` as const, label: e.label })),
  ];
}

export type Axes = readonly [Vec3, Vec3, Vec3];
const part = (v: Vec3, i: number) => [v.x, v.y, v.z][i]!;
/**
 * Three square axes with one along `d`: the one of the car's that `d` runs nearest, pointing the same way, so X stays
 * across, Y up and Z ahead as nearly as they can. `along`: which one it is.
 */
export function axesAlong(d: Direction): { axes: Axes; along: 0 | 1 | 2 } {
  const m = mainAxis(d.dir), n = scale(normalize(d.dir), part(d.dir, m) < 0 ? -1 : 1), out: Vec3[] = [];
  const flat = (v: Vec3) => sub(v, scale(n, dot(v, n)));
  const h = d.hint && length(flat(d.hint)) > 1e-6 * Math.max(1, length(d.hint)) ? flat(d.hint) : null;
  // (The second along the hint, at the car axis it is nearest; else as level, or as square across, as it goes.)
  const w = h && mainAxis(h) !== m ? mainAxis(h) : (((m + 2) % 3) as 0 | 1 | 2), v = h && mainAxis(h) === w ? h : flat(AXIS[w]);
  out[m] = n;
  out[w] = scale(normalize(v), part(v, w) < 0 ? -1 : 1);
  const k = 3 - m - w;
  out[k] = cross(out[(k + 1) % 3]!, out[(k + 2) % 3]!);
  return { axes: out as unknown as Axes, along: m };
}
/** The axes in use for a selection: the car's where the reference has none for it. */
export function axesFor(g: EditableGeometry, sel: Selection, ref: Reference): { axes: Axes; along: 0 | 1 | 2 | null; of: Direction | null } {
  const of = referenceDir(g, sel, ref);
  return of ? { ...axesAlong(of), of } : { axes: AXIS, along: null, of: null };
}

/**
 * V2 (the user: "the arrow is not alligned properly with the line"): the design with its points and its wheel where they
 * are drawn, at the corner's travel and steering, for the arrows and rings to lie along the lines and planes seen. `at`:
 * where a point is drawn.
 */
export function asDrawn(g: EditableGeometry, at: (k: PointKey) => Vec3 | undefined, spin: Vec3): EditableGeometry {
  const points = { ...g.points }, put = (f: EditableGeometry['points'][PointKey][0], value: number) => ({ ...f, value });
  for (const k of Object.keys(points) as PointKey[]) {
    const p = at(k), was = points[k];
    if (p) points[k] = [put(was[0], p.x), put(was[1], p.y), put(was[2], p.z)] as typeof was;
  }
  const s = g.scalars, w = camberToeOf(spin);
  return { ...g, points, scalars: { ...s, staticCamber: { ...s.staticCamber, value: w.camber }, staticToe: { ...s.staticToe, value: w.toe } } };
}

/** The angle between two directions, 0 – 90°: two lines, two planes, or a line and a plane (0: along it). */
export function angleBetween(a: Direction, b: Direction): number {
  const c = Math.min(1, Math.abs(dot(normalize(a.dir), normalize(b.dir)))), between = Math.acos(c) * DEG;
  return a.kind === b.kind ? between : 90 - between;
}
/** The turn (about which axis, by how much) that gives `a` the angle `value` (0 – 90°) to `b`. */
export function turnToAngle(a: Direction, b: Direction, value: number): { axis: Vec3; by: number } | null {
  if (!Number.isFinite(value) || value < 0 || value > 90) return null;
  const u = normalize(a.dir), r0 = normalize(b.dir), r = scale(r0, dot(u, r0) < 0 ? -1 : 1), n = cross(u, r);
  // (Along it already: any axis square to it does; the car's nearest one.)
  const axis = length(n) > 1e-7 ? normalize(n) : axesAlong(a).axes[(mainAxis(u) + 1) % 3]!;
  const now = Math.acos(Math.min(1, dot(u, r))) * DEG, want = a.kind === b.kind ? value : 90 - value;
  return { axis, by: now - want };
}

// ---------------------------------------------------------------- the tools' state

export const TURN_STEPS = [0.1, 0.5, 1, 5] as const;
/**
 * `about`: what a turn is about (null: the middle of what is picked). `step`: the buttons' and the snap's step, °.
 * What the arrows and rings line up with (V2): a line's its own and a part's the car's, till `Car` or `Its line` is pressed
 * for one (`lines`, `others`: kept for the next pick of that sort); another edge or plane only while the thing it was
 * picked for is (`other`), so none is left over from an earlier pick.
 */
export const useEdgeTool = create<{ about: PointKey | null; step: number; lines: 'car' | 'own'; others: 'car' | 'own'; other: { ref: Reference; sel: string } | null }>(() => ({ about: null, step: 0.5, lines: 'own', others: 'car', other: null }));
const selKey = (sel: Selection): string => (sel?.kind === 'edge' ? edgeId(sel) : JSON.stringify(sel));
/** One line is picked: an edge, its two points, or a part that is one (a tie rod). */
export const isLine = (g: EditableGeometry, sel: Selection): boolean => !!sel && (sel.kind === 'edge' || (sel.kind === 'points' && sel.ids.length === 2 && !!findEdge(g, sel.ids[0]!, sel.ids[1]!))
  || (sel.kind === 'component' && sel.id !== 'upright' && directionOf(g, sel)?.kind === 'line'));
/** What the arrows and rings line up with for what is picked. */
export const referenceFor = (t: Pick<ReturnType<typeof useEdgeTool.getState>, 'lines' | 'others' | 'other'>, g: EditableGeometry, sel: Selection): Reference =>
  (t.other && t.other.sel === selKey(sel) ? t.other.ref : isLine(g, sel) ? t.lines : t.others);
export const useReference = (g: EditableGeometry, sel: Selection): Reference => useEdgeTool((t) => referenceFor(t, g, sel));
export const setReference = (g: EditableGeometry, sel: Selection, ref: Reference): void =>
  useEdgeTool.setState(ref === 'car' || ref === 'own' ? { [isLine(g, sel) ? 'lines' : 'others']: ref, other: null } : { other: { ref, sel: selKey(sel) } });
/** The turn's center for these points. */
export const aboutOf = (about: PointKey | null, ids: readonly PointKey[]): PointKey | null => (about && ids.includes(about) ? about : null);

// ---------------------------------------------------------------- what the panels show

/** What stays when an edge's angle or length is set: a frame axis turns about its middle, the steering axis and a pushrod about their lower end, a link about its wheel end. */
export const heldEnd = (e: Edge): number => (e.mounts ? 0.5 : e.part === 'upright' || e.a === 'prArm' ? 0 : 1);

/**
 * T6: the edges a click in the Corner view picks straight away, beside the parts: those a part has more than one of (an
 * arm's legs, a set of links), what sits on the frame, and the steering axis. A part that is one line is picked as itself.
 */
export function edgesToPick(g: EditableGeometry): Edge[] {
  const all = edgesOf(g), many = (p: ComponentId) => all.filter((e) => e.part === p).length > 1;
  return all.filter((e) => e.mounts || ((e.part === 'uca' || e.part === 'lca' || e.part === 'upright') && (many(e.part) || e.part === 'upright')));
}

/** The edges to show for a selection: a part's own (the frame: its mounts), the edge itself, those ending at a point, or those between the points. */
export function edgesFor(g: EditableGeometry, sel: Selection): Edge[] {
  if (!sel) return [];
  const all = edgesOf(g);
  if (sel.kind === 'component') return all.filter((e) => (sel.id === 'chassis' ? e.mounts : e.part === sel.id));
  if (sel.kind === 'edge') return [findEdge(g, sel.a, sel.b) ?? { a: sel.a, b: sel.b, label: 'Line between two points', part: 'chassis' }];
  if (sel.kind === 'point') return all.filter((e) => e.a === sel.id || e.b === sel.id);
  const between = all.filter((e) => sel.ids.includes(e.a) && sel.ids.includes(e.b));
  return between.length || sel.ids.length !== 2 ? between : [{ a: sel.ids[0]!, b: sel.ids[1]!, label: 'Line between the two', part: 'chassis' }];
}

/** The two tilts of the plane through three points, as edgeAngles gives them for a line (null: they are in a line). */
export function planeAngles(a: Vec3, b: Vec3, c: Vec3): EdgeAngle[] | null {
  const n0 = cross(sub(b, a), sub(c, a));
  if (length(n0) < 1e-6) return null;
  const n1 = normalize(n0), [x, y, z] = [Math.abs(n1.x), Math.abs(n1.y), Math.abs(n1.z)];
  const main = y >= x && y >= z ? n1.y : x >= z ? n1.x : n1.z, n = scale(n1, main < 0 ? -1 : 1), t = (p: number, q: number) => Math.atan2(p, q) * DEG;
  if (main === n1.y) return [
    { view: 'front', value: t(-n.x, n.y), from: 'level', plus: 'the outer side higher' },
    { view: 'side', value: t(-n.z, n.y), from: 'level', plus: 'the front higher' },
  ];
  if (main === n1.x) return [
    { view: 'front', value: t(n.y, n.x), from: 'upright', plus: 'the top leaning inboard' },
    { view: 'top', value: t(-n.z, n.x), from: 'straight ahead', plus: 'the front further out' },
  ];
  return [
    { view: 'side', value: t(n.y, n.z), from: 'upright', plus: 'the top leaning rearward' },
    { view: 'top', value: t(-n.x, n.z), from: 'straight across', plus: 'the outer side further forward' },
  ];
}

/** The three points whose plane's tilt is shown: an arm with two frame mounts, or three points picked. */
export function armPlane(g: EditableGeometry, sel: Selection): [PointKey, PointKey, PointKey] | null {
  if (sel?.kind === 'points') return sel.ids.length === 3 ? [sel.ids[0]!, sel.ids[1]!, sel.ids[2]!] : null;
  if (sel?.kind !== 'component' || (sel.id !== 'uca' && sel.id !== 'lca')) return null;
  const arm = g.kind === 'doubleWishbone' || (sel.id === 'lca' && (g.kind === 'macpherson' || g.kind === 'singleArm'));
  const three: [PointKey, PointKey, PointKey] = sel.id === 'uca' ? ['ucaFwd', 'ucaAft', 'ucaOut'] : ['lcaFwd', 'lcaAft', 'lcaOut'];
  const on = new Set(activePointKeys(g.kind, layoutOf(g), g.steerMechanism, g.steeredAxle, g.second));
  return arm && three.every((k) => on.has(k)) ? three : null;
}
