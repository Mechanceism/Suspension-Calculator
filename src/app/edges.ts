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
  const steer = (a: PointKey, b: PointKey, label = 'Steering axis') => link(a, b, label, 'upright');
  const rod = link('trInner', 'trOuter', isBeam(k) ? 'Drag link' : k === 'multilink' ? 'Toe link / tie rod' : 'Tie rod', 'tieRod');
  const by: Partial<Record<typeof k, Edge[]>> = {
    doubleWishbone: [...arm('uca', 'Upper arm'), ...arm('lca', 'Lower arm'), steer('lcaOut', 'ucaOut'), rod],
    macpherson: [...arm('lca', 'Lower arm'), steer('lcaOut', 'dmpChassis'), rod],
    singleArm: [...arm('lca', 'Arm'), steer('lcaOut', 'ucaOut', 'Kingpin'), rod],
    rigid: [steer('lcaOut', 'ucaOut', 'Kingpin'), rod],
    multilink: [
      link('ucaFwd', 'ucaOut', 'Upper front link', 'uca'), link('ucaAft', 'ucaOut2', 'Upper rear link', 'uca'),
      link('lcaFwd', 'lcaOut', 'Lower front link', 'lca'), link('lcaAft', 'lcaOut2', 'Lower rear link', 'lca'),
      link('ucaFwd', 'ucaAft', 'Upper links’ frame mounts', 'uca', true), link('lcaFwd', 'lcaAft', 'Lower links’ frame mounts', 'lca', true), rod,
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

/** `keys` turned as one body by `degrees` about `axis` through `at`; with the wheel, its camber and toe turn too. */
export function turned(g: EditableGeometry, keys: readonly PointKey[], at: Vec3, axis: Vec3, degrees: number, wheel = false): Placement {
  const u = normalize(axis), a = degrees / DEG;
  const out = placed(g, Object.fromEntries([...new Set(keys)].map((k) => [k, turnAbout(placeOf(g, k), at, u, a)])));
  if (wheel) {
    const s = g.scalars, n = turnAbout(spinAxisFromCamberToe(s.staticCamber.value / DEG, s.staticToe.value / DEG), vec3(0, 0, 0), u, a);
    out.camber = Math.asin(Math.max(-1, Math.min(1, -n.y))) * DEG;
    out.toe = Math.atan2(n.z, n.x) * DEG;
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

/** Whether turning a selection turns the wheel (the knuckle or the wheel itself). */
export const turnsWheel = (sel: Selection): boolean => sel?.kind === 'component' && (sel.id === 'upright' || sel.id === 'wheel');
/** The middle of the points. */
export const middleOf = (ps: readonly Vec3[]): Vec3 => scale(ps.reduce((t, p) => add(t, p), vec3(0, 0, 0)), 1 / Math.max(1, ps.length));

// ---------------------------------------------------------------- the tools' state

export const TURN_STEPS = [0.1, 0.5, 1, 5] as const;
/**
 * `pick`: what a click in the Corner view picks — parts (a second click on the part picked: its nearest edge) or edges.
 * `about`: what a turn is about (null: the middle of what is picked). `step`: the buttons' and the snap's step, °.
 */
export const useEdgeTool = create<{ pick: 'parts' | 'edges'; about: PointKey | null; step: number }>(() => ({ pick: 'parts', about: null, step: 0.5 }));
/** The turn's center for these points. */
export const aboutOf = (about: PointKey | null, ids: readonly PointKey[]): PointKey | null => (about && ids.includes(about) ? about : null);

// ---------------------------------------------------------------- what the panels show

/** What stays when an edge's angle or length is set: a frame axis turns about its middle, the steering axis and a pushrod about their lower end, a link about its wheel end. */
export const heldEnd = (e: Edge): number => (e.mounts ? 0.5 : e.part === 'upright' || e.a === 'prArm' ? 0 : 1);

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
