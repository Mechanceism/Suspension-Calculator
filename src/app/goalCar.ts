/**
 * Round 39, W1 (the user: "some goals are still missing visuals for the goal view. For this I don't think a graph is just
 * suitable. A car visual is needed for each. Ex: for bump steer showing an exagerated view of the tire steer through
 * travel would be good"): the car itself showing what a goal or a limit is about — moving through its travel, steering,
 * cornering, braking, dropped or on the course — with small changes drawn larger than life (how much larger is said).
 * This file works out what is where (no React, no drawing, so it can be tested); panels/GoalCar.tsx draws and plays it.
 *
 * Everything shown is solved: each corner at its travel and rack, the car at steps of the load. Only the exaggeration
 * (`times`) is added: a wheel's change of angle, or the body's movement from rest, times that number.
 *
 * World axes: x to the car's left, y up, z forward; the front axle at z = 0. mm.
 */
import { add, scale, sub, vec3, type Vec3 } from '../core/math/vec3';
import { DoubleWishbone, spinAxisFromCamberToe, type CornerPoints, type CornerState, type DoubleWishboneGeometry, type SuspensionKind } from '../core/suspension/doubleWishbone';
import { characteristics, deg, rad, type Characteristics } from '../core/suspension/characteristics';
import { ackermann } from '../core/suspension/derived';
import { goalValue, sampleCorner } from '../core/optimize/corner';
import { evaluateVehicle, LIMIT_BRAKING_G, type CaseEval, type VehicleEval, type VehicleGoalKind, type VehicleProblem } from '../core/optimize/vehicle';
import { shimmyReport, steerReturnTrace } from '../core/optimize/shimmyOf';
import type { PlaybackFrame } from '../core/tests/run';
import type { RoadState } from '../core/tests/segments';
import { cornerRack } from '../core/tests/steer';
import type { TireProfile } from '../core/tire/geometry';
import { CORNER_IDS, isFront, isLeft, placement, poseFns, type ChassisPose, type CornerId } from '../core/vehicle/vehicle';
import { aimEnds, antiBasis, antiLines, caseFor, curveAim, insideAngle, shownUntil, type Aim, type P2 } from './goalPicture';
import type { ListKind } from './goalList';
import { gripColor } from './gripColors';
import { pieceOf, type PieceKey } from './strengthPaint';

export type Geoms = Partial<Record<CornerId, DoubleWishboneGeometry>>;

// ---------------------------------------------------------------- what is drawn

/** `now`: the number itself; `aim`: the target; `allowed`: a limit's ends; `was`: the design a run started from. */
export type Role = 'now' | 'aim' | 'allowed' | 'was' | 'part' | 'force' | 'warn';
/** A number to write beside a mark (in the app's units), or words. */
export interface Said { text?: string; v?: number; unit?: string; digits?: number }
export type CarMark =
  | { t: 'line'; role: Role; a: Vec3; b: Vec3; label?: Said }
  | { t: 'path'; role: Role; pts: Vec3[]; faint?: boolean }
  | { t: 'dot'; role: Role; p: Vec3; label?: Said }
  | { t: 'arrow'; role: Role; from: Vec3; vec: Vec3; label?: Said; color?: string }
  | { t: 'fill'; role: Role; pts: Vec3[]; color?: string };
export interface GhostWheel { center: Vec3; axis: Vec3; profile: TireProfile; role: Role }
export interface CarCorner {
  id: CornerId; kind: SuspensionKind; pts: CornerPoints; center: Vec3; axis: Vec3; profile: TireProfile;
  /** The wheels the picture is about; the others are drawn faint. */
  bright: boolean;
  tint?: string; paint?: Partial<Record<PieceKey, string>>;
}
export interface CarFrame {
  corners: CarCorner[]; ghosts: GhostWheel[]; marks: CarMark[];
  /** The body, and outlines of it where the target or the start has it. */
  body: ChassisPose; outlines: { pose: ChassisPose; role: Role }[];
}
export interface Reading { name: string; v?: number; unit?: string; digits?: number; text?: string }
export type View = 'front' | 'rear' | 'side' | 'top' | 'high' | 'low' | 'near' | 'chase';
export interface CarScene {
  title: string; view: View;
  /** How much larger than life, and what (1: nothing is). */
  times: number; timesOf: string;
  note?: string;
  /** What the slider moves. `rest`: where the car is as designed; `once`: it runs through and starts again (time), not back and forth. */
  control: { name: string; unit: string; digits: number; lo: number; hi: number; rest: number; ends: [string, string]; once?: boolean; seconds: number };
  frame(x: number): CarFrame;
  read(x: number): Reading[];
  /** What the camera should have in view. */
  fit: Vec3[];
  /** The ground's height. */
  ground: number;
  shell: Shell;
  /** Load cases to choose from, and which this is. */
  cases?: { names: string[]; at: number };
  /** The segment of the test driven at x. */
  segment?(x: number): number;
}
export interface SceneInput {
  kind: ListKind; aim: Aim; slope: number; root: CornerId; p: VehicleProblem;
  geoms: Geoms;
  /** The design a run started from (none: no run). */
  was?: Geoms | null;
  /** The car solved, when it already is. */
  e?: VehicleEval | null;
  value: number | null;
  /** The load case picked (none: the one the number comes from). */
  pick?: number | null;
  /** The Corner optimizer: the roll angle its roll goal is at, °. */
  rollAngle?: number;
  trip?: { frames: PlaybackFrame[]; names: string[] } | null;
}

// ---------------------------------------------------------------- the car's shape

/** A simple body: its side view (z, height) low part and cabin, and half widths. */
export interface Shell { low: [number, number][]; cabin: [number, number][]; half: number; roof: number }
function shellOf(p: VehicleProblem, half: number, ground: number): Shell {
  const L = p.wheelbase, rf = p.designs[p.roots.FL]!.profile.radius, rr = p.designs[p.roots.RL]!.profile.radius, r = (rf + rr) / 2, y = (k: number) => ground + k * r;
  return {
    low: [[1.35 * rf, y(0.75)], [1.35 * rf, y(1.6)], [-0.26 * L, y(2.25)], [-0.95 * L, y(2.3)], [-L - 1.3 * rr, y(2.05)], [-L - 1.3 * rr, y(0.75)]],
    cabin: [[-0.26 * L, y(2.25)], [-0.43 * L, y(3.45)], [-0.78 * L, y(3.45)], [-0.95 * L, y(2.3)]],
    half, roof: half * 0.78,
  };
}

/** The points fixed to the chassis: they move with the body, larger than life with it. */
const ON_BODY: ReadonlySet<string> = new Set(['ucaFwd', 'ucaAft', 'lcaFwd', 'lcaAft', 'trInner', 'damperChassis', 'secondChassis', 'strutTop', 'steerPivot1', 'steerPivot2', 'pitmanEnd', 'idlerPivot1', 'idlerPivot2', 'idlerEnd', 'panhardChassis', 'leafEye', 'leafShackle', 'rockerPivot1', 'rockerPivot2']);

type Place = (v: Vec3) => Vec3;
/** Every point of a corner moved: `body` for the chassis's, `wheel` for the rest. */
function placed(raw: CornerPoints, wheel: Place, body: Place): CornerPoints {
  const out: Record<string, unknown> = {};
  const pair = (q: [Vec3, Vec3]): [Vec3, Vec3] => [wheel(q[0]), wheel(q[1])];
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined || v === null || k === 'travelTwist') continue;
    if (k === 'crossTieRod' || k === 'axleEnds') out[k] = pair(v as [Vec3, Vec3]);
    else if (k === 'wattsLinks') out[k] = (v as [Vec3, Vec3][]).map(pair);
    else if (k === 'customJoints') out[k] = (v as NonNullable<CornerPoints['customJoints']>).map((j) => ({ ...j, pts: j.pts.map((q, i) => ([j.a, j.b][j.kind === 'rod' ? i : 0] === 'chassis' || j.a === 'rack' ? body : wheel)(q)) }));
    else if (typeof v === 'object' && 'x' in (v as object)) out[k] = (ON_BODY.has(k) ? body : wheel)(v as Vec3);
  }
  return out as unknown as CornerPoints;
}

const NICE = [1, 2, 3, 5, 10, 20, 50, 100];
/** The largest round number of times `most` can be drawn within `room`. */
export const timesFor = (most: number, room: number, cap = 100): number => NICE.filter((n) => n <= cap && n * most <= room).at(-1) ?? 1;
const finite = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const mix = (a: Vec3, b: Vec3, t: number): Vec3 => add(a, scale(sub(b, a), t));
const LEVEL: ChassisPose = { heave: 0, roll: 0, pitch: 0 };
const each = <T,>(f: (id: CornerId) => T): Record<CornerId, T> => ({ FL: f('FL'), FR: f('FR'), RL: f('RL'), RR: f('RR') });
const axleOf = (id: CornerId): [CornerId, CornerId] => (isFront(id) ? ['FL', 'FR'] : ['RL', 'RR']);

/** The car's corners, solved at any travel and rack. */
class Rig {
  readonly at: Record<CornerId, ReturnType<typeof placement>>;
  readonly shell: Shell;
  readonly ground: number;
  readonly rest: Record<CornerId, Characteristics>;
  private made = new Map<CornerId, DoubleWishbone>();
  private kept = new Map<string, CornerState>();
  constructor(readonly p: VehicleProblem, readonly geoms: Geoms) {
    this.at = each((id) => placement(id, p.wheelbase));
    this.rest = each((id) => characteristics(this.state(id, each(() => 0), 0)));
    this.ground = this.rest.FL.groundY;
    this.shell = shellOf(p, Math.max(120, Math.min(...CORNER_IDS.map((id) => this.rest[id].wheelCenter.x - (this.profile(id).width + (this.profile(id).dualSpacing ?? 0)) / 2)) - 25), this.ground);
  }
  profile(id: CornerId): TireProfile { return this.p.designs[this.p.roots[id]]!.profile; }
  corner(id: CornerId): DoubleWishbone {
    const r = this.p.roots[id];
    if (!this.made.has(r)) this.made.set(r, new DoubleWishbone(this.design(id)));
    return this.made.get(r)!;
  }
  /** A corner's design. */
  design(id: CornerId): DoubleWishboneGeometry { const r = this.p.roots[id]; return this.geoms[r] ?? this.p.designs[r]!.geometry; }
  steers(id: CornerId): boolean { return !!this.p.steering?.steered[id]; }
  /** A corner with the wheels at these travels and the first rack at `rack`. */
  state(id: CornerId, travel: Record<CornerId, number>, rack: number): CornerState {
    const c = this.corner(id), [l, r] = axleOf(id), whole = !!c.solidAxle || !!c.twistBeam;
    const own = this.steers(id) ? cornerRack(this.p.steering!, id, rack) : 0;
    const key = whole ? `${id}|${travel[l]}|${travel[r]}|${own}` : `${id}|${travel[id]}|${own}`;
    let s = this.kept.get(key);
    if (!s) {
      if (whole) {
        const both = c.solveAxle({ left: travel[l], right: travel[r], rack: c.geometry.steeredAxle ? own : 0 });
        s = isLeft(id) ? both.left : both.right;
      } else s = c.solve({ travel: travel[id], rack: isLeft(id) ? own : -own });
      if (this.kept.size > 600) this.kept.clear();
      this.kept.set(key, s);
    }
    return s;
  }
  /** A corner drawn: the wheel where it is solved, unless it is given another place or turn. */
  draw(id: CornerId, s: CornerState, bright: boolean, o: { axis?: Vec3; center?: Vec3; wheel?: Place; body?: Place; tint?: string | null; paint?: CarCorner['paint'] } = {}): CarCorner {
    const pl = this.at[id], w = o.wheel ?? ((v: Vec3) => v), b = o.body ?? w;
    return {
      id, kind: s.kind, pts: placed(s.points, (v) => w(pl.point(v)), (v) => b(pl.point(v))), center: o.center ?? w(pl.point(s.points.wheelCenter)), axis: o.axis ?? pl.dir(s.spinAxis), profile: this.profile(id), bright,
      ...(o.tint ? { tint: o.tint } : {}), ...(o.paint ? { paint: o.paint } : {}),
    };
  }
  /** A wheel's spin axis for a camber and a toe. */
  axis(id: CornerId, camber: number, toe: number): Vec3 { return this.at[id].dir(spinAxisFromCamberToe(camber, toe)); }
  /** The box round some wheels. */
  box(ids: readonly CornerId[], up = 1): Vec3[] {
    return ids.flatMap((id) => {
      const c = this.at[id].point(this.rest[id].wheelCenter), r = this.profile(id).radius, w = this.profile(id).width;
      return [vec3(c.x + w, this.ground, c.z + r), vec3(c.x - w, this.ground + 2 * r * up, c.z - r)];
    });
  }
  whole(): Vec3[] { return [...this.box(CORNER_IDS), vec3(0, Math.max(...this.shell.cabin.map((q) => q[1])), -this.p.wheelbase / 2)]; }
}

const roleOf = (a: Aim): Role => (a.limit || a.lo !== a.hi ? 'allowed' : 'aim');
/** What an end of what is asked is called. */
const askedAs = (a: Aim, v: number) => (roleOf(a) === 'aim' ? 'target' : a.lo === -Infinity ? 'at most' : a.hi === Infinity ? 'at least' : v === a.lo ? 'from' : 'to');
const label = (v: number, unit: string, digits: number): Said => ({ v, unit, digits });
const words = (text: string): Said => ({ text });
/** A flat rectangle on the ground: `half` across the car, `long` along it, turned by `turn`. */
const flat = (c: Vec3, half: number, long: number, turn = 0): Vec3[] => ([[-half, -long], [half, -long], [half, long], [-half, long]] as const).map(([x, z]) => vec3(c.x + x * Math.cos(turn) + z * Math.sin(turn), c.y, c.z - x * Math.sin(turn) + z * Math.cos(turn)));
const ring = (c: Vec3, r: number): Vec3[] => Array.from({ length: 49 }, (_, i) => vec3(c.x + r * Math.cos((i * Math.PI) / 24), c.y, c.z + r * Math.sin((i * Math.PI) / 24)));
/** What a wheel stands on. */
const pad = (c: Vec3, t: TireProfile): CarMark => ({ t: 'fill', role: 'part', pts: flat(vec3(c.x, c.y - 1, c.z), t.width * 0.8 + (t.dualSpacing ?? 0) / 2, t.radius * 0.75) });

/** A design's scenes share what they are built from. */
interface Ctx extends SceneInput { rig: Rig; old: Rig | null; axle: [CornerId, CornerId]; back: boolean }

// ---------------------------------------------------------------- through the travel, and steering

type Move = { control: CarScene['control']; travel(x: number): Record<CornerId, number>; rack(x: number): number };
const moveTravel = (c: Ctx): Move => ({
  control: { name: 'Wheel travel', unit: 'mm', digits: 0, lo: -Math.abs(c.p.droop), hi: Math.abs(c.p.bump), rest: 0, ends: ['droop', 'bump'], seconds: 5 },
  travel: (x) => each((id) => (c.axle.includes(id) ? x : 0)), rack: () => 0,
});
/** Lock to lock (+ to the left), as a share of it. */
function moveSteer(c: Ctx, oneWay = false): Move | null {
  const lim = c.p.steering?.rackLimit ?? 0, [l] = c.axle;
  if (!c.rig.steers(l) || !(lim > 0)) return null;
  const left = c.rig.state(l, each(() => 0), lim), way = characteristics(left).toe < c.rig.rest[l].toe ? 1 : -1;
  return {
    control: { name: 'Steering', unit: '%', digits: 0, lo: oneWay ? 0 : -100, hi: 100, rest: 0, ends: oneWay ? ['straight', 'full left'] : ['full right', 'full left'], seconds: 6 },
    travel: () => each(() => 0), rack: (x) => (way * lim * x) / 100,
  };
}
/** The angle a wheel is steered by, rad, + = to the left. */
const steered = (id: CornerId, ch: Characteristics) => (isLeft(id) ? -ch.toe : ch.toe);
/** The rack that steers the front left wheel by `angle` (rad, + left; small angles: along the start of its travel). */
function rackFor(rig: Rig, id: CornerId, angle: number): number {
  const lim = rig.p.steering?.rackLimit ?? 0, none = each(() => 0);
  const f = (r: number) => steered(id, characteristics(rig.state(id, none, r))) - steered(id, rig.rest[id]);
  const way = Math.sign(f(lim) || 1);
  let lo = 0, hi = lim;
  const want = Math.min(Math.abs(angle), Math.abs(f((Math.sign(angle) || 1) * way * lim)));
  for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (Math.abs(f((Math.sign(angle) || 1) * way * m)) < want) lo = m; else hi = m; }
  return (Math.sign(angle) || 1) * way * lo;
}

/** The whole car standing, with the wheels of the axle the row is about at a travel and rack. */
function bench(c: Ctx, m: Move, x: number, over: (id: CornerId, s: CornerState, ch: Characteristics) => { axis?: Vec3; center?: Vec3 } = () => ({})): { corners: CarCorner[]; at: Record<CornerId, { s: CornerState; ch: Characteristics; pt: Place }> } {
  const travel = m.travel(x), rack = m.rack(x);
  const at = each((id) => { const s = c.rig.state(id, travel, rack); return { s, ch: characteristics(s), pt: c.rig.at[id].point }; });
  return { at, corners: CORNER_IDS.map((id) => { const on = c.axle.includes(id); return c.rig.draw(id, at[id].s, on, on ? over(id, at[id].s, at[id].ch) : {}); }) };
}
const still = (x: Omit<CarFrame, 'body' | 'outlines'>): CarFrame => ({ ...x, body: LEVEL, outlines: [] });

/** The largest change of a number over the travel. */
const mostOf = (rig: Rig, id: CornerId, m: Move, f: (c: Characteristics) => number): number => {
  const z = f(rig.rest[id]);
  return Math.max(...[0, 0.25, 0.5, 0.75, 1].map((t) => Math.abs(f(characteristics(rig.state(id, m.travel(lerp(m.control.lo, m.control.hi, t)), 0))) - z)));
};

/** Bump steer, camber gain, track change, caster gain: the wheel through its travel, its change larger than life. */
function throughTravel(c: Ctx): CarScene {
  const m = moveTravel(c), { kind, rig, old, aim, root } = c, far = Math.max(Math.abs(m.control.lo), m.control.hi);
  const of = (x: Characteristics) => (kind === 'camberGain' ? deg(x.camber) : kind === 'bumpSteer' ? deg(x.toe) : kind === 'casterGain' ? deg(x.caster) : x.halfTrack);
  const asked = (x: number): number[] => { const a = curveAim(kind, aim, c.slope, [x]); return a ? [...new Set([a.lo[0]!, a.hi[0]!])].filter(Number.isFinite) : []; };
  const most = Math.max(mostOf(rig, root, m, of), old ? mostOf(old, root, m, of) : 0);
  // (A target far from the design still fits the picture.)
  const reach = Math.max(most, ...[-far, far].flatMap(asked).map((v) => Math.min(Math.abs(v), 4 * Math.max(most, 0.02))));
  const times = kind === 'trackChange' ? timesFor(reach, 90, 20) : timesFor(reach, 14);
  const change = (r: Rig, id: CornerId, x: number) => of(characteristics(r.state(id, m.travel(x), 0))) - of(r.rest[id]);
  const turned = (id: CornerId, ch: Characteristics, by: number): Vec3 => {
    const z = rig.rest[id];
    return kind === 'camberGain' ? rig.axis(id, z.camber + rad(by * times), ch.toe) : rig.axis(id, ch.camber, z.toe + rad(by * times));
  };
  const role = roleOf(aim), wheels = kind === 'camberGain' || kind === 'bumpSteer';
  const top = (id: CornerId) => 1.25 * rig.profile(id).radius;
  /** The steering axis through the wheel's height, leaning by a caster. */
  const axisLine = (id: CornerId, ch: Characteristics, caster: number): [Vec3, Vec3] => {
    const q = vec3(ch.wheelCenter.x - ch.kingpinOffsetAtWheelCenter, ch.wheelCenter.y, ch.wheelCenter.z + ch.casterOffsetAtWheelCenter), h = top(id);
    const to = (y: number) => rig.at[id].point(vec3(q.x - Math.tan(ch.kpi) * y, q.y + y, q.z - Math.tan(caster) * y));
    return [to(-h * 0.8), to(h)];
  };
  const name = { camberGain: 'Camber change', bumpSteer: 'Toe change (+ = toe-in)', casterGain: 'Caster change', trackChange: 'Tire sideways (+ = outward)' }[kind as 'camberGain'];
  const unit = kind === 'trackChange' ? 'mm' : '°', digits = kind === 'bumpSteer' ? 3 : kind === 'trackChange' ? 1 : 2;
  return {
    title: { camberGain: 'The wheels leaning as they move up and down', bumpSteer: 'The wheels steering by themselves as they move up and down', casterGain: 'The steering axis leaning as the wheel moves up and down', trackChange: 'The tires sliding sideways as they move up and down' }[kind as 'camberGain'],
    view: kind === 'bumpSteer' ? 'high' : kind === 'casterGain' ? 'side' : c.back ? 'rear' : 'front', times, timesOf: kind === 'trackChange' ? 'the sideways movement' : `the ${{ camberGain: 'camber', bumpSteer: 'toe', casterGain: 'caster' }[kind as 'camberGain']} change`,
    control: m.control, ground: rig.ground, shell: rig.shell, fit: kind === 'casterGain' ? rig.box([root]) : rig.box(c.axle),
    note: kind === 'bumpSteer' ? 'With no bump steer the wheels stay pointing straight ahead all the way.' : kind === 'trackChange' ? 'The upright line is where the tire stands at ride height.' : undefined,
    read: (x) => {
      const v = change(rig, root, x), a = asked(x);
      return [{ name, v, unit, digits }, ...(old ? [{ name: 'Start', v: change(old, root, x), unit, digits }] : []), ...(a.length ? [{ name: role === 'aim' ? 'Target here' : a.length > 1 ? 'Allowed here' : a[0]! >= 0 ? 'At most here' : 'At least here', ...(a.length > 1 ? { text: `${Math.min(...a).toFixed(digits)} … ${Math.max(...a).toFixed(digits)} ${unit}` } : { v: a[0]!, unit, digits }) }] : [])];
    },
    frame: (x) => {
      const ghosts: GhostWheel[] = [], marks: CarMark[] = [];
      const { corners, at } = bench(c, m, x, (id, s, ch) => {
        const by = of(ch) - of(rig.rest[id]), pt = rig.at[id].point;
        if (kind === 'trackChange') return { center: pt(vec3(s.points.wheelCenter.x + by * (times - 1), s.points.wheelCenter.y, s.points.wheelCenter.z)) };
        return wheels ? { axis: turned(id, ch, by) } : {};
      });
      for (const id of c.axle) {
        const { ch, pt } = at[id], z = rig.rest[id], t = rig.profile(id), by = of(ch) - of(z), was = old ? change(old, id, x) : null;
        const shift = kind === 'trackChange' ? by * (times - 1) : 0;
        marks.push(pad(pt(vec3(ch.contactPoint.x + shift, ch.groundY, ch.contactPoint.z)), t));
        // (A line drawn on the ground under each wheel, straight ahead: what the toe is seen against.)
        if (kind === 'bumpSteer') marks.push({ t: 'line', role: 'part', a: pt(vec3(ch.contactPoint.x, ch.groundY, ch.contactPoint.z - t.radius * 1.4)), b: pt(vec3(ch.contactPoint.x, ch.groundY, ch.contactPoint.z + t.radius * 1.9)) });
        if (wheels) {
          const put = (v: number, r: Role) => { ghosts.push({ center: pt(ch.wheelCenter), axis: turned(id, ch, v), profile: t, role: r }); };
          if (was !== null) put(was, 'was');
          for (const v of asked(x)) put(v, role);
        } else if (kind === 'casterGain') {
          const line = (v: number, r: Role): void => { const [a, b] = axisLine(id, ch, z.caster + rad(v * times)); marks.push({ t: 'line', role: r, a, b }); };
          if (was !== null) line(was, 'was');
          for (const v of asked(x)) line(v, role);
          line(by, 'now');
        } else {
          const up = (v: number, r: Role): void => { const X = z.halfTrack + v * times; marks.push({ t: 'line', role: r, a: pt(vec3(X, ch.groundY, ch.contactPoint.z)), b: pt(vec3(X, ch.groundY + t.radius * 2.2, ch.contactPoint.z)) }); };
          up(0, 'part');
          if (was !== null) up(was, 'was');
          for (const v of asked(x)) up(v, role);
          if (Math.abs(by * times) > 3) marks.push({ t: 'arrow', role: 'now', from: pt(vec3(z.halfTrack, ch.groundY + 4, ch.contactPoint.z + t.radius)), vec: rig.at[id].dir(vec3(by * times, 0, 0)), label: id === root ? label(by, 'mm', 1) : undefined });
        }
      }
      return still({ corners, ghosts, marks });
    },
  };
}

/** The roll center moving with the wheels, and the damper's travel against the wheel's. */
function rollCenterTravel(c: Ctx): CarScene {
  const m = moveTravel(c), { rig, old, aim, root } = c, role = roleOf(aim), z0 = rig.at[root].point(rig.rest[root].contactPoint).z;
  const h0 = rig.rest[root].rollCenterHeight;
  const h = (r: Rig, x: number) => characteristics(r.state(root, m.travel(x), 0)).rollCenterHeight;
  const asked = (x: number) => { const a = curveAim('rcMigration', aim, 0, [x]); return a && h0 !== null ? [...new Set([a.lo[0]!, a.hi[0]!])].filter(Number.isFinite) : []; };
  return {
    title: 'The roll center moving as the wheels move up and down', view: c.back ? 'rear' : 'front', times: 1, timesOf: '', control: m.control, ground: rig.ground, shell: rig.shell, fit: rig.box(c.axle),
    note: 'The body rolls about the roll center: where the lines from the two tires through their instant centers meet.',
    read: (x) => { const v = h(rig, x), w = old && h(old, x), a = asked(x); return [{ name: 'Roll center height', v: v ?? undefined, unit: 'mm', digits: 0 }, ...(v !== null && h0 !== null ? [{ name: 'Change', v: v - h0, unit: 'mm', digits: 1 }] : []), ...(finite(w) ? [{ name: 'Start', v: w, unit: 'mm', digits: 0 }] : []), ...(a.length === 1 && h0 !== null ? [{ name: role === 'aim' ? 'Target here' : aim.lo === -Infinity ? 'At most here' : 'At least here', v: h0 + a[0]!, unit: 'mm', digits: 0 }] : [])]; },
    frame: (x) => {
      const { corners, at } = bench(c, m, x), marks: CarMark[] = [];
      // (The height is above the tires' own ground, which moves with them.)
      const G = at[root].ch.groundY, put = (v: number): Vec3 => vec3(0, G + v, z0);
      const lines = (v: number, r: Role) => { for (const id of c.axle) marks.push({ t: 'line', role: r, a: at[id].pt(at[id].ch.contactPoint), b: put(v) }); };
      for (const id of c.axle) marks.push(pad(at[id].pt(at[id].ch.contactPoint), rig.profile(id)));
      marks.push({ t: 'line', role: 'part', a: put(0), b: put(rig.profile(root).radius * 2.4) });
      const now = at[root].ch.rollCenterHeight, was = old && h(old, x);
      if (finite(was)) { lines(was, 'was'); marks.push({ t: 'dot', role: 'was', p: put(was) }); }
      if (h0 !== null) for (const v of asked(x)) marks.push({ t: 'dot', role, p: put(h0 + v), label: words(askedAs(aim, v)) });
      if (now !== null) { lines(now, 'now'); marks.push({ t: 'dot', role: 'now', p: put(now), label: words('roll center') }); }
      return still({ corners, ghosts: [], marks });
    },
  };
}
function damperTravel(c: Ctx): CarScene {
  const m = moveTravel(c), { rig, old, aim, root } = c, role = roleOf(aim);
  // (The arrows drawn longer than the travel: 60 mm is little on a car.)
  const long = 3, inner = rig.state(root, each(() => 0), 0).points.lcaFwd;
  const push = (r: Rig, id: CornerId, x: number) => { const q = characteristics(r.state(id, m.travel(x), 0)); return { lift: q.contactPoint.y - r.rest[id].contactPoint.y, damper: (r.rest[id].damperLength ?? NaN) - (q.damperLength ?? NaN) }; };
  return {
    title: 'How far the damper moves for the wheel’s travel', view: c.back ? 'rear' : 'front', times: long, timesOf: 'the arrows', control: m.control, ground: rig.ground, shell: rig.shell, fit: [...rig.box([root], 1.1), ...(inner ? [rig.at[root].point(inner)] : [])],
    note: 'The arrow at the wheel is its travel; the one at the damper is how far that pushes it in. The motion ratio is the second over the first.',
    read: (x) => {
      const a = push(rig, root, x), b = old && push(old, root, x), asked = aimEnds(aim);
      return [{ name: 'Wheel moved', v: a.lift, unit: 'mm', digits: 1 }, { name: 'Damper pushed in', v: a.damper, unit: 'mm', digits: 1 }, ...(b ? [{ name: 'Start', v: b.damper, unit: 'mm', digits: 1 }] : []), ...(asked.length === 1 ? [{ name: role === 'aim' ? 'Target here' : aim.lo === -Infinity ? 'At most here' : 'At least here', v: asked[0]! * a.lift, unit: 'mm', digits: 1 }] : [])];
    },
    frame: (x) => {
      const { corners, at } = bench(c, m, x), marks: CarMark[] = [];
      for (const id of c.axle) {
        const { s, ch, pt } = at[id], a = push(rig, id, x), t = rig.profile(id), P = s.points, z = rig.rest[id];
        marks.push(pad(pt(ch.contactPoint), t));
        const out = z.wheelCenter.x + t.width * 0.75 + (t.dualSpacing ?? 0) / 2;
        marks.push({ t: 'arrow', role: 'force', from: pt(vec3(out, z.wheelCenter.y, z.wheelCenter.z)), vec: vec3(0, a.lift * long, 0), label: id === root ? label(a.lift, 'mm', 0) : undefined });
        if (P.damperArm && P.damperChassis && finite(a.damper)) {
          const top = pt(P.damperChassis), foot = pt(P.damperArm), L = Math.hypot(top.x - foot.x, top.y - foot.y, top.z - foot.z), dir = scale(sub(top, foot), 1 / Math.max(L, 1));
          // (Beside the damper, toward the middle of the car.)
          const side = vec3(-Math.sign(foot.x) * 95, 0, 0), from = add(add(foot, side), scale(dir, L * 0.25));
          for (const v of aimEnds(aim)) { const end = add(from, scale(dir, v * a.lift * long)); marks.push({ t: 'line', role, a: add(end, vec3(-28, 0, 0)), b: add(end, vec3(28, 0, 0)) }); }
          marks.push({ t: 'arrow', role: 'now', from, vec: scale(dir, a.damper * long), label: id === root ? label(a.damper, 'mm', 0) : undefined });
        }
      }
      return still({ corners, ghosts: [], marks });
    },
  };
}

/** Kingpin angle, caster, scrub radius, trail and parking: the steering axis and where it meets the ground, the wheel turning about it. */
function steeringAxis(c: Ctx): CarScene {
  const { kind, rig, old, aim, root } = c, steer = moveSteer(c), m = steer ?? moveTravel(c), role = roleOf(aim), z = rig.rest[root], pt = rig.at[root].point, R = rig.profile(root).radius;
  const foot = (q: Characteristics) => q.steeringAxisAtGround ?? vec3(q.contactPoint.x - q.scrubRadius, q.groundY, q.contactPoint.z + q.mechanicalTrail);
  const lean = kind === 'kpi' || kind === 'caster', along = kind === 'caster' || kind === 'trail';
  /** The axis from the ground up, through `q` (its height above the ground kept) with these leans. */
  const axis = (q: Vec3, kpi: number, caster: number, G: number): [Vec3, Vec3] => {
    const to = (y: number) => pt(vec3(q.x - Math.tan(kpi) * (y - q.y), y, q.z - Math.tan(caster) * (y - q.y)));
    return [to(G), to(G + 2.35 * R)];
  };
  const middle = (q: Characteristics) => { const f = foot(q), y = R * 0.9; return vec3(f.x - Math.tan(q.kpi) * y, f.y + y, f.z - Math.tan(q.caster) * y); };
  const at0 = middle(z), ends = kind === 'scrubLimit' && Number.isFinite(aim.hi) ? [-aim.hi, aim.hi] : kind === 'parkingEffort' ? [] : aimEnds(aim);
  const chars = (x: number) => characteristics(rig.state(root, m.travel(x), m.rack(x)));
  // (Where the contact point goes as the wheel turns.)
  const swing = steer ? Array.from({ length: 25 }, (_, i) => { const q = chars(-100 + (200 * i) / 24); return pt(vec3(q.contactPoint.x, z.groundY + 1, q.contactPoint.z)); }) : [];
  const near = (k: number): Vec3[] => { const q = pt(z.contactPoint); return [vec3(q.x - R * k, q.y - R * 0.1, q.z - R * k), vec3(q.x + R * k, q.y + R * (along ? 1.1 : 1.6), q.z + R * k)]; };
  const name = { kpi: 'Kingpin angle', caster: 'Caster', scrubRadius: 'Scrub radius', scrubLimit: 'Scrub radius', parkingEffort: 'Scrub radius', trail: 'Trail' }[kind as 'kpi'];
  const number = (q: Characteristics) => (kind === 'kpi' ? deg(q.kpi) : kind === 'caster' ? deg(q.caster) : kind === 'trail' ? q.mechanicalTrail : q.scrubRadius);
  return {
    title: lean ? `The line the wheel steers about, and how far it leans ${kind === 'kpi' ? 'inward' : 'back'}` : kind === 'trail' ? 'The tire trailing behind the line it steers about' : kind === 'parkingEffort' ? 'The tire dragged round as the wheels turn standing still' : 'The tire swinging about the point it steers about',
    view: along ? 'side' : lean ? (c.back ? 'rear' : 'front') : 'near', times: 1, timesOf: '', control: m.control, ground: rig.ground, shell: rig.shell, fit: lean ? rig.box([root], 1.15) : near(along ? 1.1 : 1.35),
    note: kind === 'parkingEffort' ? 'The further the tire stands from the steering axis’s point on the ground, the further it is dragged for the same turn, and the heavier the steering.' : lean ? 'The thin upright line is no lean at all.' : 'The dot is where the steering axis meets the ground; the bar runs from it to the middle of the tire.',
    read: (x) => {
      const q = chars(x), out: Reading[] = [{ name: `${name}, straight ahead`, v: number(z), unit: lean ? '°' : 'mm', digits: lean ? 2 : 1 }];
      if (steer) out.push({ name: 'Wheel turned (+ = left)', v: deg(steered(root, q) - steered(root, z)), unit: '°', digits: 1 });
      if (lean) out.push({ name: 'Camber', v: deg(q.camber), unit: '°', digits: 2 });
      if (old) out.push({ name: 'Start', v: number(old.rest[root]), unit: lean ? '°' : 'mm', digits: lean ? 2 : 1 });
      return out;
    },
    frame: (x) => {
      const { corners, at } = bench(c, m, x), { ch } = at[root], G = ch.groundY, marks: CarMark[] = [], t = rig.profile(root);
      const line = (r: Role, q: Vec3, kpi: number, caster: number, y = z.groundY): void => { const [a, b] = axis(q, kpi, caster, y); marks.push({ t: 'line', role: r, a, b }); };
      for (const id of c.axle) if (!lean || !steer) marks.push(pad(at[id].pt(vec3(at[id].ch.contactPoint.x, at[id].ch.groundY, at[id].ch.contactPoint.z)), rig.profile(id)));
      const f = foot(steer ? z : ch), o = old?.rest[root];
      if (lean) {
        const up = pt(at0);
        marks.push({ t: 'line', role: 'part', a: vec3(up.x, z.groundY, up.z), b: vec3(up.x, z.groundY + 2.35 * R, up.z) });
        if (o) line('was', middle(o), o.kpi, o.caster);
        for (const v of ends) if (Math.abs(v) < 60) line(role, at0, kind === 'kpi' ? rad(v) : z.kpi, kind === 'caster' ? rad(v) : z.caster);
        line('now', steer ? at0 : middle(ch), (steer ? z : ch).kpi, (steer ? z : ch).caster, steer ? z.groundY : G);
      } else {
        const touch = vec3(ch.contactPoint.x, G + 2, ch.contactPoint.z), hub = vec3(f.x, G + 2, f.z);
        if (swing.length) marks.push({ t: 'path', role: 'part', pts: swing });
        // (The patch: a hand's breadth, turned with the wheel.)
        marks.push({ t: 'fill', role: 'now', pts: flat(pt(touch), t.width * 0.42 + (t.dualSpacing ?? 0) / 2, t.radius * 0.24, steered(root, ch)) });
        if (o) marks.push({ t: 'dot', role: 'was', p: pt(foot(o)) });
        for (const v of ends) if (Math.abs(v) < 3 * R) marks.push({ t: 'dot', role, p: pt(kind === 'trail' ? vec3(f.x, G + 2, z.contactPoint.z + v) : vec3(z.contactPoint.x - v, G + 2, f.z)), label: words(askedAs(aim, v)) });
        line('now', f, (steer ? z : ch).kpi, (steer ? z : ch).caster, G);
        // (Straight ahead, the trail and the scrub radius each on their own.)
        marks.push({ t: 'line', role: 'now', a: pt(hub), b: pt(touch) }, { t: 'dot', role: 'now', p: pt(hub), label: label(number(z), 'mm', 1) }, { t: 'dot', role: 'part', p: pt(touch) });
      }
      return still({ corners, ghosts: [], marks });
    },
  };
}

/** The side force on the trail, which turns the steering back: at speed's effort and recentering. */
function sideForce(c: Ctx): CarScene | null {
  const { kind, rig, old, root } = c, spec = c.p.effort?.[c.p.roots[root]], z = rig.rest[root], lat = spec?.lateralG || 0.6;
  if (!rig.steers(root) || !(c.p.steering!.rackLimit > 0)) return null;
  const rack = rackFor(rig, root, rad(8)), none = each(() => 0), load = spec?.load ?? 2500, extra = kind === 'steeringEffort' ? spec?.pneumaticTrail ?? 0 : 0, R = rig.profile(root).radius, pt = rig.at[root].point;
  const foot = (q: Characteristics) => q.steeringAxisAtGround ?? vec3(q.contactPoint.x - q.scrubRadius, q.groundY, q.contactPoint.z + q.mechanicalTrail);
  const m: Move = { control: { name: 'Cornering', unit: 'g', digits: 2, lo: 0, hi: lat, rest: lat, ends: ['straight on', 'the check’s turn'], seconds: 4 }, travel: () => none, rack: (x) => (rack * x) / lat };
  const q0 = pt(z.contactPoint);
  return {
    title: kind === 'recentering' ? 'The road pushing the tire behind its steering axis: it turns the wheel back' : 'What the driver holds against: the road’s push behind the steering axis', view: 'near', times: 1, timesOf: '',
    control: m.control, ground: rig.ground, shell: rig.shell, fit: [vec3(q0.x - R * 1.3, q0.y, q0.z - R * 1.1), vec3(q0.x + R * 2.1, q0.y + R * 1.9, q0.z + R * 1.3)],
    note: z.mechanicalTrail + extra < 1 ? `With no trail the push goes through the steering axis: nothing turns the wheels back, and the driver feels nothing. Caster (or a tire’s own trail) puts the tire behind the axis.` : `The bar is how far behind the steering axis the push acts: the trail${extra ? ' and the tire’s own (pneumatic) trail' : ', from the caster'}. The longer it is, the harder the wheels turn back${kind === 'recentering' ? '' : ', and the heavier the steering'}. The turn of the wheels is drawn at 8° at most.`,
    read: (x) => [{ name: 'Side force on this tire', v: load * x, unit: 'N', digits: 0 }, { name: extra ? 'Trail, with the tire’s own' : 'Trail', v: z.mechanicalTrail + extra, unit: 'mm', digits: 1 }, { name: 'Turning it back, at the wheel’s axis', v: (load * x * (z.mechanicalTrail + extra)) / 1000, unit: 'N·m', digits: 1 }, ...(old ? [{ name: 'Start’s trail', v: old.rest[root].mechanicalTrail + extra, unit: 'mm', digits: 1 }] : [])],
    frame: (x) => {
      const { corners, at } = bench(c, m, x), { ch, s } = at[root], marks: CarMark[] = [], turn = steered(root, ch), G = ch.groundY + 2;
      const f = pt(foot(z)), touch = pt(vec3(ch.contactPoint.x, G, ch.contactPoint.z)), back = vec3(-Math.sin(turn), 0, -Math.cos(turn)), acts = add(touch, scale(back, extra));
      const hub = vec3(f.x, G, f.z), pushed = pt(s.points.wheelCenter);
      marks.push({ t: 'fill', role: 'part', pts: flat(touch, rig.profile(root).width * 0.42, R * 0.24, turn) });
      const up = pt(vec3(foot(z).x - Math.tan(z.kpi) * 2.2 * R, G + 2.2 * R, foot(z).z - Math.tan(z.caster) * 2.2 * R));
      marks.push({ t: 'line', role: 'part', a: hub, b: up }, { t: 'line', role: 'now', a: hub, b: acts, label: words('') }, { t: 'dot', role: 'now', p: hub, label: label(z.mechanicalTrail + extra, 'mm', 1) }, { t: 'dot', role: 'part', p: acts });
      if (old) { const w = pt(foot(old.rest[root])); marks.push({ t: 'dot', role: 'was', p: vec3(w.x, G, w.z) }); }
      if (x > 0.01) {
        const N = (R * 1.15 * x) / lat;
        // (Turning left, the road pushes the tire to the left: across the wheel.)
        marks.push({ t: 'arrow', role: 'force', from: acts, vec: vec3(Math.cos(turn) * N, 0, -Math.sin(turn) * N), label: label(load * x, 'N', 0) });
        // The way it turns the wheel: an arc in front of it, back toward straight.
        const r = R * 1.25, arc = Array.from({ length: 13 }, (_, i) => { const a = turn * (1 - i / 12); return vec3(pushed.x + Math.sin(a) * r, pushed.y, pushed.z + Math.cos(a) * r); });
        marks.push({ t: 'path', role: 'force', pts: arc });
      }
      return still({ corners, ghosts: [], marks });
    },
  };
}

/** Ackermann: the front wheels steered to the left, a line square to each to the rear axle's. */
function turning(c: Ctx): CarScene | null {
  const { rig, old, aim } = c, m = moveSteer({ ...c, axle: ['FL', 'FR'] }, true), role = roleOf(aim), L = c.p.wheelbase;
  if (!m) return null;
  const track = 2 * Math.abs((rig.rest.FL.steeringAxisAtGround ?? rig.rest.FL.contactPoint).x), far = L * 2.2, G = rig.ground + 3;
  const angles = (r: Rig, x: number) => { const of = (id: CornerId) => { const q = characteristics(r.state(id, each(() => 0), m.rack(x))); return steered(id, q); }; return { inside: of('FL'), outside: of('FR') }; };
  const share = (a: { inside: number; outside: number }) => (a.outside > rad(2) ? ackermann(a.inside, a.outside, L, track).percent : null);
  const ctx: Ctx = { ...c, axle: ['FL', 'FR'] };
  return {
    title: 'The car turning left, from above', view: 'top', times: 1, timesOf: '', control: m.control, ground: rig.ground, shell: rig.shell, fit: [vec3(far * 0.75, G, 0), ...rig.whole()],
    note: 'A line square to each front wheel, to the line of the rear axle. At 100 % they meet there and neither tire scrubs; at 0 % the wheels stay parallel.',
    read: (x) => { const a = angles(rig, x), s = share(a), w = old && share(angles(old, x)); return [{ name: 'Inside wheel', v: deg(a.inside), unit: '°', digits: 1 }, { name: 'Outside wheel', v: deg(a.outside), unit: '°', digits: 1 }, { name: 'Ackermann here', ...(s === null ? { text: '–' } : { v: s, unit: '%', digits: 0 }) }, ...(finite(w) ? [{ name: 'Start', v: w, unit: '%', digits: 0 }] : [])]; },
    frame: (x) => {
      const { corners, at } = bench(ctx, m, x), marks: CarMark[] = [], ghosts: GhostWheel[] = [], a = angles(rig, x);
      const from = (id: CornerId): Vec3 => { const q = at[id].pt(at[id].ch.wheelCenter); return vec3(q.x, G, q.z); };
      /** From a wheel, square to it, to the rear axle's line or the picture's edge. */
      const ray = (o: Vec3, angle: number): { b: Vec3; met: boolean } => {
        const reach = angle > 1e-3 ? (o.z + L) / Math.tan(angle) : Infinity, met = o.x + reach <= far;
        return { met, b: met ? vec3(o.x + reach, G, -L) : vec3(far, G, o.z - (far - o.x) * Math.tan(angle)) };
      };
      marks.push({ t: 'line', role: 'part', a: vec3(-track / 2, G, -L), b: vec3(far, G, -L) });
      const inO = from('FL'), outO = from('FR'), show = a.outside > rad(1);
      if (show) {
        const o = ray(outO, a.outside), i = ray(inO, a.inside);
        if (old) { const w = angles(old, x); marks.push({ t: 'line', role: 'was', a: inO, b: ray(inO, w.inside).b }); }
        for (const v of aimEnds(aim)) if (Math.abs(v) <= 300) {
          const want = insideAngle(v, a.outside, L, track), q = at.FL.ch;
          marks.push({ t: 'line', role, a: inO, b: ray(inO, want).b });
          ghosts.push({ center: at.FL.pt(q.wheelCenter), axis: rig.axis('FL', q.camber, -want), profile: rig.profile('FL'), role });
        }
        marks.push({ t: 'line', role: 'force', a: outO, b: o.b }, { t: 'line', role: 'now', a: inO, b: i.b });
        if (o.met) marks.push({ t: 'dot', role: 'force', p: o.b, label: words('outside wheel') });
        if (i.met) marks.push({ t: 'dot', role: 'now', p: i.b, label: words('inside wheel') });
      }
      return still({ corners: corners.map((q) => ({ ...q, bright: true })), ghosts, marks });
    },
  };
}

// ---------------------------------------------------------------- the car under load

/** The car solved in one state of a sweep. */
interface Step { x: number; pose: ChassisPose; corners: Record<CornerId, { travel: number; load: number; fx: number; fz: number; contact: Vec3; center: Vec3; axis: Vec3; lean: number; use: number; most: number; area: number }>; converged: boolean }
const FREE: RoadState = { name: 'rest', segment: 0, speed: 0, ay: 0, ax: 0, lateralG: 0, brakingG: 0, accelG: 0, gravityScale: 1, groundOffset: {}, grade: 0, bank: 0 };
const stepOf = (x: number, c: CaseEval): Step => ({
  x, pose: c.result.pose, converged: c.result.converged,
  corners: each((id) => {
    const q = c.result.corners[id], g = c.result.grip?.corners[id];
    return { travel: q.travel, load: q.tireLoad, fx: q.lateralForce, fz: q.longitudinalForce, contact: q.contact, center: q.wheelCenter, axis: q.axisWorld, lean: q.inclination, use: g?.utilization ?? 0, most: g?.capacity ?? 0, area: c.grip[id].area };
  }),
});
/** The car solved at steps from rest (0) to `top`: `state` gives the road state at a share of it. */
function sweep(p: VehicleProblem, geoms: Geoms, top: number, state: (t: number) => RoadState, n = 8): Step[] {
  const states = Array.from({ length: n + 1 }, (_, i) => state(i / n));
  const e = evaluateVehicle({ ...p, goals: [], designGoals: [], bounds: [], states }, geoms);
  return (e?.cases ?? []).map((c, i) => stepOf((top * i) / n, c)).filter((s) => s.converged && CORNER_IDS.every((id) => Number.isFinite(s.corners[id].load) && Number.isFinite(s.corners[id].center.y)));
}
/** Between two steps. */
function between(steps: readonly Step[], x: number): Step {
  const j = Math.max(1, steps.findIndex((s) => s.x >= x - 1e-9)), a = steps[j - 1] ?? steps[0]!, b = steps[j] ?? steps.at(-1)!, t = b.x > a.x ? Math.min(1, Math.max(0, (x - a.x) / (b.x - a.x))) : 1;
  const m = (f: (s: Step) => number) => lerp(f(a), f(b), t);
  return {
    x, converged: true, pose: { heave: m((s) => s.pose.heave), roll: m((s) => s.pose.roll), pitch: m((s) => s.pose.pitch) },
    corners: each((id) => {
      const n = (k: 'travel' | 'load' | 'fx' | 'fz' | 'lean' | 'use' | 'most' | 'area') => m((s) => s.corners[id][k]), v = (k: 'contact' | 'center' | 'axis') => mix(a.corners[id][k], b.corners[id][k], t);
      return { travel: n('travel'), load: n('load'), fx: n('fx'), fz: n('fz'), lean: n('lean'), use: n('use'), most: n('most'), area: n('area'), contact: v('contact'), center: v('center'), axis: v('axis') };
    }),
  };
}
const larger = (rest: ChassisPose, now: ChassisPose, k: number): ChassisPose => ({ heave: rest.heave + k * (now.heave - rest.heave), roll: rest.roll + k * (now.roll - rest.roll), pitch: rest.pitch + k * (now.pitch - rest.pitch) });
/** The car drawn at a step: the wheels where they are, the body's movement from rest `times` as large. */
function loaded(c: Ctx, rest: Step, s: Step, times: number, o: { rack?: number; bright?: (id: CornerId) => boolean; tint?: (id: CornerId) => string | null; paint?: (id: CornerId) => CarCorner['paint']; axis?: (id: CornerId) => Vec3 } = {}): { corners: CarCorner[]; body: ChassisPose } {
  const body = larger(rest.pose, s.pose, times), B = poseFns(body), T = poseFns(s.pose), travel = each((id) => s.corners[id].travel);
  return { body, corners: CORNER_IDS.map((id) => c.rig.draw(id, c.rig.state(id, travel, o.rack ?? 0), o.bright?.(id) ?? true, { wheel: T.point, body: B.point, center: s.corners[id].center, axis: o.axis?.(id) ?? s.corners[id].axis, tint: o.tint?.(id) ?? null, paint: o.paint?.(id) })) };
}
/** The most the body turns in a sweep, °. */
const turnOf = (steps: readonly Step[]) => Math.max(...steps.flatMap((s) => [Math.abs(deg(s.pose.roll - steps[0]!.pose.roll)), Math.abs(deg(s.pose.pitch - steps[0]!.pose.pitch))]));
const CASE_NAMES: Record<string, string> = { lateral: 'Cornering', braking: 'Braking', accel: 'Accelerating', combined: 'Braking in a turn', exit: 'Accelerating out of a turn' };
export const caseName = (n: string) => CASE_NAMES[n] ?? n;

type Load = { lat: number; brake: number; accel: number };
const driving = (q: Load) => (t: number): RoadState => ({ ...FREE, lateralG: q.lat * t, brakingG: q.brake * t, accelG: q.accel * t, ay: q.lat * t, ax: (q.accel - q.brake) * t });
/** What the slider says for a load. */
const loadControl = (q: Load, name: string): CarScene['control'] => {
  const g = Math.abs(q.lat) || q.brake || q.accel;
  return { name, unit: 'g', digits: 2, lo: 0, hi: g || 1, rest: 0, ends: ['none', 'full'], seconds: 4 };
};
/** The car's number a goal is made of, worked out if it isn't yet. */
const evalFor = (p: VehicleProblem, geoms: Geoms, kind: VehicleGoalKind): VehicleEval | null => evaluateVehicle({ ...p, goals: [{ kind, target: 0, weight: 1 }], designGoals: [], bounds: [] }, geoms);

/** The load cases of the problem, as loads to sweep to. */
function casesOf(c: Ctx): { names: string[]; at: number; load: Load; state: (t: number) => RoadState } {
  const e = c.e?.cases.length ? c.e : evalFor(c.p, c.geoms, 'grip'), all = e?.cases ?? [];
  const i = finite(c.pick) && c.pick < all.length ? c.pick : all.length ? caseFor(c.kind, all) : 0, k = all[i];
  if (!k) { const load = { lat: 1, brake: 0, accel: 0 }; return { names: ['Cornering'], at: 0, load, state: driving(load) }; }
  const names = all.map((q) => caseName(q.name));
  if (k.state) {
    const s = k.state, load = { lat: s.lateralG, brake: s.brakingG, accel: s.accelG };
    // (A test's state: its turn, braking and speed growing together; its bumps and road as they are at the end.)
    return { names, at: i, load, state: (t) => ({ ...s, lateralG: s.lateralG * t, brakingG: s.brakingG * t, accelG: s.accelG * t, ay: s.ay * t, ax: s.ax * t, speed: s.speed * t, gravityScale: lerp(1, s.gravityScale, t), groundOffset: Object.fromEntries(Object.entries(s.groundOffset).map(([q, v]) => [q, (v ?? 0) * t])), ...(s.rack !== undefined ? { rack: s.rack * t } : {}) }) };
  }
  const load = { lat: k.lateralG, brake: k.brakingG, accel: k.name === 'accel' || k.name === 'exit' ? (k.name === 'exit' ? c.p.cases.exit?.accelG ?? 0 : c.p.cases.accelG) : 0 };
  return { names, at: i, load, state: driving(load) };
}

/** Roll, pitch and the outside tires' lean in the case their number comes from, with the target's beside them. */
function leaning(c: Ctx): CarScene | null {
  const { kind, rig, aim } = c, pitch = kind === 'pitch', wheel = kind === 'inclination', role = roleOf(aim);
  const load: Load = pitch ? { lat: 0, brake: c.p.cases.brakingG || 1, accel: 0 } : { lat: c.p.cases.lateralG || 1, brake: 0, accel: 0 }, top = pitch ? load.brake : load.lat;
  const steps = sweep(c.p, c.geoms, top, driving(load)), old = c.was ? sweep(c.p, c.was, top, driving(load)) : null;
  if (steps.length < 2) return null;
  const rest = steps[0]!, ends = aimEnds(aim), outside: CornerId[] = top >= 0 ? ['FR', 'RR'] : ['FL', 'RL'];
  // The target at x: the body's roll per g, or its angle at the full braking.
  const want = (v: number, x: number) => (kind === 'roll' ? v * x : (v * x) / top);
  const most = wheel ? Math.max(...steps.map((s) => Math.max(...CORNER_IDS.map((id) => Math.abs(deg(s.corners[id].lean))))), ...ends.map((v) => Math.min(20, Math.abs(v)))) : Math.max(turnOf(steps), ...ends.map((v) => Math.min(20, Math.abs(want(v, top)))));
  // (The body moves twice as far at 9° as it should at the wheels, so it stays under that.)
  const times = timesFor(most, wheel ? 16 : pitch ? 5 : 9, 20), turn = Math.min(times, timesFor(turnOf(steps), 9, 20));
  const pose = (s: Step, x: number, v: number): ChassisPose => { const q = larger(rest.pose, s.pose, times), a = rad(want(v, x)) * times; return pitch ? { ...q, heave: rest.pose.heave - (c.p.wheelbase / 2) * Math.sin(a), roll: 0, pitch: a } : { ...q, roll: a }; };
  const flatPose = (q: ChassisPose): ChassisPose => (pitch ? { ...q, heave: rest.pose.heave - (c.p.wheelbase / 2) * Math.sin(q.pitch) } : q);
  const lean = (s: Step, id: CornerId) => deg(s.corners[id].lean);
  return {
    title: wheel ? 'How the outside tires lean on the road in the turn' : pitch ? 'The body diving as the car brakes' : 'The body rolling as the car corners',
    view: pitch ? 'side' : 'front', times, timesOf: wheel ? 'the tires’ lean and the body’s roll' : 'the body’s movement', control: loadControl(load, pitch ? 'Braking' : 'Cornering (a left turn)'), ground: rig.ground, shell: rig.shell, fit: rig.whole(),
    note: wheel ? 'From the front, so the outside of the left turn is on the left of the picture. Best grip is with the outside tires upright or leaning slightly into the turn.' : pitch ? undefined : 'From the front: in a left turn the body leans to its right, the left of the picture.',
    read: (x) => {
      const s = between(steps, x), w = old && between(old, x);
      if (wheel) return outside.map((id) => ({ name: `${id} lean (+ = top outward)`, v: lean(s, id), unit: '°', digits: 2 })).concat(w ? outside.map((id) => ({ name: `Start ${id}`, v: lean(w, id), unit: '°', digits: 2 })) : []);
      const v = (q: Step) => deg(pitch ? q.pose.pitch : q.pose.roll);
      return [{ name: pitch ? 'Nose down' : 'Body roll', v: v(s), unit: '°', digits: 2 }, ...(w ? [{ name: 'Start', v: v(w), unit: '°', digits: 2 }] : []), ...(ends.length === 1 ? [{ name: role === 'aim' ? 'Target here' : aim.lo === -Infinity ? 'At most here' : 'At least here', v: want(ends[0]!, x), unit: '°', digits: 2 }] : [])];
    },
    frame: (x) => {
      const s = between(steps, x), w = old && between(old, x), marks: CarMark[] = [], ghosts: GhostWheel[] = [];
      const axis = (id: CornerId, l: number) => rig.axis(id, rad(l * times), rig.rest[id].toe);
      const { corners, body } = loaded(c, rest, s, wheel ? turn : times, wheel ? { bright: (id) => outside.includes(id), axis: (id) => axis(id, lean(s, id)) } : {});
      if (wheel && x > 0) for (const id of outside) {
        const g = (l: number, r: Role) => ghosts.push({ center: s.corners[id].center, axis: axis(id, l), profile: rig.profile(id), role: r });
        if (w) g(lean(w, id), 'was');
        for (const v of ends) if (Math.abs(v) <= 20) g(lerp(deg(rest.corners[id].lean), v, x / top), role);
      }
      const push = (rig.profile('FL').radius * 1.6 * x) / top, cg = vec3(c.p.cg.x, rig.ground + c.p.cg.height, c.p.cg.z);
      if (Math.abs(push) > 5) marks.push({ t: 'arrow', role: 'force', from: cg, vec: pitch ? vec3(0, 0, push) : vec3(-push, 0, 0), label: words(pitch ? 'its weight forward' : 'its weight outward') });
      marks.push({ t: 'dot', role: 'force', p: cg });
      const outlines = wheel ? [] : [...(w ? [{ pose: flatPose(larger(rest.pose, w.pose, times)), role: 'was' as Role }] : []), ...(x > 0 ? ends.filter((v) => Math.abs(want(v, top)) < 25).map((v) => ({ pose: pose(s, x, v), role })) : [])];
      return { corners, ghosts, marks, body, outlines };
    },
  };
}

/** The Corner optimizer's lean in roll: the outside wheel at a body roll, by the linkage alone. */
function cornerRoll(c: Ctx): CarScene | null {
  const { rig, old, aim, root } = c, top = Math.abs(c.rollAngle ?? 2) || 2, role = roleOf(aim), n = 6;
  const at = (r: Rig) => Array.from({ length: n + 1 }, (_, i) => {
    const q = sampleCorner(r.design(root), { droop: -Math.abs(c.p.droop), bump: Math.abs(c.p.bump), samples: 9, rollAngle: (top * i) / n, goals: [{ kind: 'rollCamber', target: 0, weight: 1 }] });
    return { travel: q?.roll?.travel ?? 0, lean: (q && goalValue('rollCamber', q)) ?? deg(r.rest[root].camber) };
  });
  const now = at(rig), was = old && at(old), pick = (s: typeof now, x: number) => { const f = (x / top) * n, i = Math.min(n - 1, Math.floor(f)); return { travel: lerp(s[i]!.travel, s[i + 1]!.travel, f - i), lean: lerp(s[i]!.lean, s[i + 1]!.lean, f - i) }; };
  const ends = aimEnds(aim).filter((v) => Math.abs(v) <= 20), times = timesFor(Math.max(...now.map((q) => Math.abs(q.lean)), top, ...ends.map(Math.abs)), 14, 10);
  const [l, r] = c.axle, h = rig.rest[root].rollCenterHeight ?? 0;
  return {
    title: 'How the outside tire leans as the body rolls', view: c.back ? 'rear' : 'front', times, timesOf: 'the tire’s lean and the body’s roll', control: { name: 'Body roll', unit: '°', digits: 2, lo: 0, hi: top, rest: 0, ends: ['level', 'in the turn'], seconds: 4 }, ground: rig.ground, shell: rig.shell, fit: rig.box(c.axle),
    read: (x) => [{ name: 'Outside tire’s lean (+ = top outward)', v: pick(now, x).lean, unit: '°', digits: 2 }, ...(was ? [{ name: 'Start', v: pick(was, x).lean, unit: '°', digits: 2 }] : [])],
    frame: (x) => {
      const q = pick(now, x), travel = each((id) => (id === r ? q.travel : id === l ? -q.travel : 0)), y = rig.ground + h, ghosts: GhostWheel[] = [];
      /** Rolled about the roll center, `k` as far. */
      const about = (k: number): ChassisPose => { const a = rad(x) * k; return { roll: a, pitch: 0, heave: y - y * Math.cos(a) }; };
      const B = poseFns(about(times)), T = poseFns(about(1)), leanOf = (id: CornerId, v: number) => rig.axis(id, rad(v * times), rig.rest[id].toe);
      const corners = CORNER_IDS.map((id) => {
        const s = rig.state(id, travel, 0), on = c.axle.includes(id), pl = rig.at[id], ch = characteristics(s), z = rig.rest[id];
        // (Each wheel stays on the ground it stood on.)
        const center = on ? pl.point(vec3(ch.wheelCenter.x, z.wheelCenter.y, z.wheelCenter.z)) : pl.point(z.wheelCenter);
        const lean = id === r ? q.lean : id === l ? deg(ch.camber) - x : 0;
        return rig.draw(id, s, id === r, { wheel: T.point, body: B.point, center, ...(on ? { axis: leanOf(id, lean) } : {}) });
      });
      const g = (v: number, role2: Role) => ghosts.push({ center: corners.find((q2) => q2.id === r)!.center, axis: leanOf(r, v), profile: rig.profile(r), role: role2 });
      if (was) g(pick(was, x).lean, 'was');
      if (x > 0) for (const v of ends) g(lerp(now[0]!.lean, v, x / top), role);
      return { corners, ghosts, marks: [{ t: 'dot', role: 'force', p: vec3(0, y, rig.at[l].point(rig.rest[l].contactPoint).z), label: words('roll center') }], body: about(times), outlines: [] };
    },
  };
}

/** The roll center's height: the body rolling about it in a turn. */
function rollCenter(c: Ctx): CarScene | null {
  const { rig, old, aim, root } = c, top = c.p.cases.lateralG || 1, load = { lat: top, brake: 0, accel: 0 }, steps = sweep(c.p, c.geoms, top, driving(load));
  if (steps.length < 2) return null;
  const rest = steps[0]!, times = timesFor(turnOf(steps), 9, 20), z = rig.rest[root], pt = rig.at[root].point, other = rig.at[c.axle[isLeft(root) ? 1 : 0]].point, role = roleOf(aim);
  const at = (h: number): Vec3 => { const q = pt(z.contactPoint); return vec3(0, rig.ground + h, q.z); };
  // (The instant center, when it is within the picture.)
  const q = z.frontViewIC, ic = q && Math.abs(q.x) < 2 * z.halfTrack && Math.abs(q.y - rig.ground) < 3 * rig.profile(root).radius ? q : null;
  return {
    title: 'The body rolling about the roll center in a turn', view: c.back ? 'rear' : 'front', times, timesOf: 'the body’s movement', control: loadControl(load, 'Cornering (a left turn)'), ground: rig.ground, shell: rig.shell, fit: rig.box(c.axle),
    note: 'The higher the roll center, the less the body rolls and the more of the cornering force goes straight through the links.',
    read: (x) => [{ name: 'Roll center height', v: z.rollCenterHeight ?? undefined, unit: 'mm', digits: 1 }, { name: 'Body roll', v: deg(between(steps, x).pose.roll), unit: '°', digits: 2 }, ...(old ? [{ name: 'Start height', v: old.rest[root].rollCenterHeight ?? undefined, unit: 'mm', digits: 1 }] : [])],
    frame: (x) => {
      const { corners, body } = loaded(c, rest, between(steps, x), times, { bright: (id) => c.axle.includes(id) }), marks: CarMark[] = [];
      const lines = (h: number, r: Role, text: string): void => { for (const f of [pt, other]) marks.push({ t: 'line', role: r, a: f(z.contactPoint), b: at(h) }); marks.push({ t: 'dot', role: r, p: at(h), label: words(text) }); };
      marks.push({ t: 'line', role: 'part', a: at(0), b: at(rig.profile(root).radius * 2.6) });
      const was = old?.rest[root].rollCenterHeight;
      if (finite(was)) lines(was, 'was', '');
      for (const v of aimEnds(aim)) if (Math.abs(v) < 2000) lines(v, role, askedAs(aim, v));
      if (z.rollCenterHeight !== null) lines(z.rollCenterHeight, 'now', 'roll center');
      if (ic) for (const f of [pt, other]) marks.push({ t: 'dot', role: 'part', p: f(vec3(ic.x, ic.y, z.contactPoint.z)), ...(f === pt ? { label: words('instant center') } : {}) });
      return { corners, ghosts: [], marks, body, outlines: [] };
    },
  };
}

/** Anti-dive, anti-squat and the anti angle: the body pitching, and the line the force goes along. */
function antiPitch(c: Ctx): CarScene | null {
  const { kind, rig, old, aim, root, back } = c, driven = CORNER_IDS.some((id) => !isFront(id) && c.p.settings[id].drive !== 'none');
  const accel = kind === 'antiSquat' || (kind === 'antiAngle' && back && driven), load: Load = accel ? { lat: 0, brake: 0, accel: c.p.cases.accelG || 0.5 } : { lat: 0, brake: c.p.cases.brakingG || 1, accel: 0 }, top = accel ? load.accel : load.brake;
  const steps = sweep(c.p, c.geoms, top, driving(load)), was = c.was ? sweep(c.p, c.was, top, driving(load)) : null;
  if (steps.length < 2) return null;
  const rest = steps[0]!, times = timesFor(turnOf(steps), 5, 20);
  const draw = (r: Rig, v: number | null) => antiLines(kind, r.profile(root).radius, r.rest[root], aim, back, kind === 'antiAngle' ? undefined : antiBasis(kind as 'antiDive', c.p, v, r.rest[root]));
  const lines = (r: Rig, d: ReturnType<typeof draw>, roles: Role[]): CarMark[] => {
    const q = r.rest[root], to = (p: P2): Vec3 => r.at[root].point(vec3(q.contactPoint.x, q.groundY + p.v, q.contactPoint.z - p.u));
    return d.flatMap((m): CarMark[] => {
      if (m.t === 'line' && roles.includes(m.role)) return [{ t: 'line', role: r === old ? 'was' : m.role, a: to(m.a), b: to(m.b) }];
      if (m.t === 'dot' && r !== old) return [{ t: 'dot', role: 'now', p: to(m.p), label: words(m.label) }];
      if (m.t === 'poly' && roles.includes('aim')) return [{ t: 'fill', role: 'allowed', pts: m.pts.map(to) }];
      return [];
    });
  };
  const fixed = [...(old ? lines(old, draw(old, null), ['now']) : []), ...lines(rig, draw(rig, c.value), ['now', 'aim'])];
  const pitchOf = (s: Step) => deg(s.pose.pitch - rest.pose.pitch) * (accel ? -1 : 1), end = (s: Step) => { const z = isFront(root) ? 0 : -c.p.wheelbase, P = poseFns(s.pose), Q = poseFns(rest.pose); return P.point(vec3(0, 0, z)).y - Q.point(vec3(0, 0, z)).y; };
  return {
    title: accel ? 'The rear squatting as the car accelerates' : back ? 'The rear lifting as the car brakes' : 'The nose diving as the car brakes', view: 'side', times, timesOf: 'the body’s movement', control: loadControl(load, accel ? 'Accelerating' : 'Braking'), ground: rig.ground, shell: rig.shell, fit: rig.whole(),
    note: `The steeper the line, the more of the load goes through the links instead of the springs, and the less the ${accel ? 'tail squats' : back ? 'tail rises' : 'nose dives'}.`,
    read: (x) => { const s = between(steps, x), w = was && was.length > 1 ? between(was, x) : null; return [{ name: accel ? 'Nose up' : 'Nose down', v: pitchOf(s), unit: '°', digits: 2 }, { name: back ? 'Rear of the body' : 'Front of the body', v: end(s), unit: 'mm', digits: 1 }, ...(w ? [{ name: 'Start', v: end(w), unit: 'mm', digits: 1 }] : [])]; },
    frame: (x) => {
      const s = between(steps, x), w = was && was.length > 1 ? between(was, x) : null, { corners, body } = loaded(c, rest, s, times, { bright: (id) => c.axle.includes(id) }), marks = [...fixed];
      const L = rig.profile(root).radius * 1.5 / Math.max(...steps.flatMap((q) => CORNER_IDS.map((id) => Math.abs(q.corners[id].fz))), 1);
      for (const id of CORNER_IDS) if (Math.abs(s.corners[id].fz * L) > 6 && isLeft(id)) marks.push({ t: 'arrow', role: 'force', from: vec3(s.corners[id].contact.x, s.corners[id].contact.y + 4, s.corners[id].contact.z), vec: vec3(0, 0, s.corners[id].fz * L) });
      return { corners, ghosts: [], marks, body, outlines: w ? [{ pose: larger(rest.pose, w.pose, times), role: 'was' }] : [] };
    },
  };
}

/** The tires in a load case: what each can push and does, its load, or its patch. */
function tires(c: Ctx): CarScene | null {
  const { kind, rig, aim } = c, q = casesOf(c), top = Math.abs(q.load.lat) || q.load.brake || q.load.accel || 1;
  const steps = sweep(c.p, c.geoms, top, q.state), old = c.was ? sweep(c.p, c.was, top, q.state) : null;
  if (steps.length < 2) return null;
  const rest = steps[0]!, last = steps.at(-1)!, times = timesFor(turnOf(steps), 7, 20), R = rig.profile('FL').radius, all = CORNER_IDS;
  const loads = kind === 'lltd' || kind === 'rollStiffness', patches = kind === 'contactArea';
  const full = Math.max(...steps.flatMap((s) => all.map((id) => (loads ? s.corners[id].load : Math.max(s.corners[id].most, Math.hypot(s.corners[id].fx, s.corners[id].fz))))), 1), k = (loads ? R * 2.3 : Math.min(R * 2.1, c.p.wheelbase * 0.42)) / full;
  const share = (s: Step) => { const f = s.corners.FR.load - s.corners.FL.load, r = s.corners.RR.load - s.corners.RL.load; return Math.abs(f + r) > 1 ? (100 * f) / (f + r) : null; };
  const worst = (s: Step) => Math.max(...all.map((id) => s.corners[id].use)), limit = kind === 'testPass' && Number.isFinite(aim.hi) ? aim.hi / 100 : null;
  const size = 2;
  return {
    title: loads ? 'The load moving from the inside tires to the outside ones' : patches ? 'The tires’ contact patches' : 'What each tire pushes, inside the circle of all it can push',
    view: loads ? 'low' : patches ? 'top' : 'high', times, timesOf: 'the body’s movement', control: loadControl(q.load, q.load.lat ? 'Cornering' : q.load.brake ? 'Braking' : 'Accelerating'), ground: rig.ground, shell: rig.shell,
    fit: patches || loads ? rig.whole() : [...rig.whole(), ...all.flatMap((id) => { const p = last.corners[id].contact, r = last.corners[id].most * k; return [vec3(p.x + r, p.y, p.z + r), vec3(p.x - r, p.y, p.z - r)]; })],
    cases: { names: q.names, at: q.at },
    note: loads ? 'Each arrow is the load on that tire. The front’s share is how much of what moves across goes over the front axle.' : patches ? `The patches are drawn ${size} times as long and wide.` : 'The circle is all that tire can push at its load; the arrow is what the car asks of it. An arrow at the circle’s edge is a sliding tire.',
    read: (x) => {
      const s = between(steps, x), w = old && old.length > 1 ? between(old, x) : null;
      if (loads) return [{ name: 'Moved across at the front', v: (s.corners.FR.load - s.corners.FL.load) / 2, unit: 'N', digits: 0 }, { name: 'At the rear', v: (s.corners.RR.load - s.corners.RL.load) / 2, unit: 'N', digits: 0 }, { name: 'Front’s share', ...(share(s) === null ? { text: '–' } : { v: share(s)!, unit: '%', digits: 1 }) }, ...(w && share(w) !== null ? [{ name: 'Start', v: share(w)!, unit: '%', digits: 1 }] : [])];
      const sum = (r: Step, f: 'most' | 'area') => all.reduce((t, id) => t + r.corners[id][f], 0);
      if (patches) return [{ name: 'All four patches', v: sum(s, 'area') / 100, unit: 'cm²', digits: 1 }, ...(w ? [{ name: 'Start', v: sum(w, 'area') / 100, unit: 'cm²', digits: 1 }] : [])];
      return [{ name: 'Most used tire', v: 100 * worst(s), unit: '%', digits: 0 }, { name: 'All four can push', v: sum(s, 'most'), unit: 'N', digits: 0 }, ...(w ? [{ name: 'Start', ...(kind === 'grip' ? { v: sum(w, 'most'), unit: 'N', digits: 0 } : { v: 100 * worst(w), unit: '%', digits: 0 }) }] : [])];
    },
    frame: (x) => {
      const s = between(steps, x), w = old && old.length > 1 ? between(old, x) : null, marks: CarMark[] = [];
      const { corners, body } = loaded(c, rest, s, times, loads || patches ? {} : { tint: (id) => gripColor(s.corners[id].use) });
      for (const id of all) {
        const a = s.corners[id], o = vec3(a.contact.x, a.contact.y + 3, a.contact.z), t = rig.profile(id);
        if (loads) {
          // (Outside the wheel, so it is seen.)
          const from = vec3(o.x + (isLeft(id) ? 1 : -1) * (t.width * 0.75 + (t.dualSpacing ?? 0) / 2), o.y, o.z), z0 = rest.corners[id].load * k;
          marks.push({ t: 'line', role: 'part', a: vec3(from.x - 40, from.y + z0, from.z), b: vec3(from.x + 40, from.y + z0, from.z) }, { t: 'arrow', role: 'now', from, vec: vec3(0, a.load * k, 0), label: label(a.load, 'N', 0) });
          if (w) marks.push({ t: 'line', role: 'was', a: vec3(from.x - 55, from.y + w.corners[id].load * k, from.z), b: vec3(from.x + 55, from.y + w.corners[id].load * k, from.z) });
        } else if (patches) {
          const patch = (area: number): Vec3[] => { const wide = Math.min(t.width * 0.85, Math.sqrt(Math.max(area, 1) * 1.4)); return flat(o, (wide * size) / 2, ((area / wide) * size) / 2); };
          marks.push({ t: 'fill', role: 'now', pts: patch(a.area) }, { t: 'dot', role: 'now', p: o, label: label(a.area / 100, 'cm²', 1) });
          if (w) marks.push({ t: 'path', role: 'was', pts: [...patch(w.corners[id].area), patch(w.corners[id].area)[0]!] });
        } else {
          marks.push({ t: 'path', role: 'now', pts: ring(o, a.most * k) });
          if (w) marks.push({ t: 'path', role: 'was', pts: ring(o, w.corners[id].most * k) });
          if (limit !== null) marks.push({ t: 'path', role: aim.limit ? 'allowed' : 'aim', pts: ring(o, a.most * k * limit) });
          const col = gripColor(a.use);
          if (Math.hypot(a.fx, a.fz) * k > 4) marks.push({ t: 'arrow', role: a.use >= 1 ? 'warn' : 'force', from: o, vec: vec3(a.fx * k, 0, a.fz * k), ...(col ? { color: col } : {}), label: label(kind === 'grip' ? a.most : 100 * a.use, kind === 'grip' ? 'N' : '%', 0) });
          else marks.push({ t: 'dot', role: 'part', p: o, label: label(kind === 'grip' ? a.most : 100 * a.use, kind === 'grip' ? 'N' : '%', 0) });
        }
      }
      return { corners, ghosts: [], marks, body, outlines: [] };
    },
  };
}

/** The car cornering harder and harder until an axle lets go. */
function toTheLimit(c: Ctx): CarScene | null {
  const { kind, rig } = c, braking = kind === 'brakingLimit', key = braking ? 'brakeLimit' : 'limit', of = (g: Geoms, e?: VehicleEval | null) => (e?.[key] ?? evalFor(c.p, g, kind as VehicleGoalKind)?.[key]) ?? null;
  const l = of(c.geoms, c.e), l0 = c.was ? of(c.was) : null;
  if (!l || !(l.g > 0.01)) return null;
  const brake = braking ? c.p.limitBrakingG ?? LIMIT_BRAKING_G : 0;
  // (While braking: it brakes all the way, and turns harder and harder.)
  const steps = sweep(c.p, c.geoms, l.g, (t) => ({ ...FREE, lateralG: l.g * t, ay: l.g * t, brakingG: brake, ax: -brake }), 10);
  if (steps.length < 2) return null;
  const rest = braking ? sweep(c.p, c.geoms, 1, () => FREE, 1)[0] ?? steps[0]! : steps[0]!, times = timesFor(turnOf([rest, ...steps]), 7, 20), R = rig.profile('FL').radius;
  const k = Math.min(R * 2.1, c.p.wheelbase * 0.42) / Math.max(...steps.flatMap((s) => CORNER_IDS.map((id) => s.corners[id].most)), 1), front = l.axle === 'front', last = steps.at(-1)!;
  const axle = (s: Step, ids: CornerId[]) => Math.hypot(ids.reduce((t, id) => t + s.corners[id].fx, 0), ids.reduce((t, id) => t + s.corners[id].fz, 0)) / Math.max(1, ids.reduce((t, id) => t + s.corners[id].most, 0));
  return {
    title: `Turning left harder and harder${braking ? ' while braking' : ''}, until an axle slides`, view: 'high', times, timesOf: 'the body’s movement', ground: rig.ground, shell: rig.shell, control: { name: 'Cornering', unit: 'g', digits: 2, lo: 0, hi: l.g, rest: 0, ends: ['straight on', 'the limit'], seconds: 5 },
    fit: [...rig.whole(), ...CORNER_IDS.flatMap((id) => { const p = last.corners[id].contact, r = last.corners[id].most * k; return [vec3(p.x + r, p.y, p.z + r), vec3(p.x - r, p.y, p.z - r)]; })],
    note: `${front ? 'The front goes first: the car pushes wide (understeer).' : 'The rear goes first: the car spins (oversteer).'} The nearer the other axle is to its limit too, the more of the car’s grip is used. The circle is all a tire can push; the arrow is what it does.`,
    read: (x) => { const s = between(steps, x); return [{ name: 'Front axle’s grip used', v: x >= l.g - 1e-6 ? 100 * (front ? 1 : l.other) : 100 * axle(s, ['FL', 'FR']), unit: '%', digits: 0 }, { name: 'Rear axle’s', v: x >= l.g - 1e-6 ? 100 * (front ? l.other : 1) : 100 * axle(s, ['RL', 'RR']), unit: '%', digits: 0 }, ...(l0 ? [{ name: 'Start’s limit', v: l0.g, unit: 'g', digits: 2 }] : [])]; },
    frame: (x) => {
      const s = between(steps, x), marks: CarMark[] = [], { corners, body } = loaded(c, rest, s, times, { tint: (id) => gripColor(s.corners[id].use) }), end = x >= l.g * 0.985;
      for (const id of CORNER_IDS) {
        const a = s.corners[id], o = vec3(a.contact.x, a.contact.y + 3, a.contact.z), col = gripColor(a.use);
        marks.push({ t: 'path', role: 'part', pts: ring(o, a.most * k) });
        if (Math.hypot(a.fx, a.fz) * k > 4) marks.push({ t: 'arrow', role: 'force', from: o, vec: vec3(a.fx * k, 0, a.fz * k), ...(col ? { color: col } : {}) });
      }
      if (end) marks.push({ t: 'dot', role: 'warn', p: vec3(0, rig.ground + 5, front ? R * 1.2 : -c.p.wheelbase - R * 1.2), label: words(front ? 'the front slides' : 'the rear slides') });
      return { corners, ghosts: [], marks, body, outlines: [] };
    },
  };
}

/** Rolling over: the car from behind up to the g its inside wheels lift at. */
function tipping(c: Ctx): CarScene | null {
  const { rig, aim } = c, lift = c.e?.liftOff ?? evalFor(c.p, c.geoms, 'rollover')?.liftOff, l0 = c.was ? evalFor(c.p, c.was, 'rollover')?.liftOff : null;
  if (!lift || !(lift.g > 0.01)) return null;
  const top = lift.g * 0.997, load = { lat: top, brake: 0, accel: 0 }, steps = sweep(c.p, c.geoms, top, driving(load), 12);
  if (steps.length < 2) return null;
  const rest = steps[0]!, R = rig.profile('FL').radius, most = Math.max(...steps.flatMap((s) => CORNER_IDS.map((id) => s.corners[id].load)), 1), k = (R * 2.2) / most, cg = vec3(c.p.cg.x, rig.ground + c.p.cg.height, c.p.cg.z), role = roleOf(aim);
  const hi = steps.at(-1)!.x, foot = (g: number) => vec3(cg.x - g * c.p.cg.height, rig.ground + 2, cg.z);
  return {
    title: 'Turning left until the inside wheels lift, from behind', view: 'rear', times: 1, timesOf: '', control: { name: 'Cornering', unit: 'g', digits: 2, lo: 0, hi, rest: 0, ends: ['straight on', 'they lift'], seconds: 5 }, ground: rig.ground, shell: rig.shell,
    fit: [...rig.whole(), ...[lift.g, ...aimEnds(aim)].map((g) => foot(Math.min(g, 3)))],
    note: 'The line is the car’s weight and its cornering force together, from the center of gravity to the ground. As it nears the outside tires, the inside ones are left with little but the wheels’ own weight. A wider track or a lower center of gravity takes more g.',
    read: (x) => { const s = between(steps, x), w = CORNER_IDS.reduce((t, id) => t + s.corners[id].load, 0); return [{ name: 'On the inside tires', v: (100 * (s.corners.FL.load + s.corners.RL.load)) / Math.max(w, 1), unit: '%', digits: 0 }, { name: 'Body roll', v: deg(s.pose.roll), unit: '°', digits: 2 }, ...(l0 ? [{ name: 'Start lifts at', v: l0.g, unit: 'g', digits: 2 }] : [])]; },
    frame: (x) => {
      const s = between(steps, x), marks: CarMark[] = [], { corners, body } = loaded(c, rest, s, 1);
      for (const id of CORNER_IDS) { const a = s.corners[id]; marks.push({ t: 'arrow', role: a.load < most * 0.04 ? 'warn' : 'force', from: vec3(a.contact.x + (isLeft(id) ? 1 : -1) * rig.profile(id).width * (isFront(id) ? 1.5 : 0.8), a.contact.y, a.contact.z), vec: vec3(0, a.load * k, 0) }); }
      for (const g of aimEnds(aim)) marks.push({ t: 'line', role, a: cg, b: foot(Math.min(g, 4)) });
      if (l0) marks.push({ t: 'line', role: 'was', a: cg, b: foot(l0.g) });
      marks.push({ t: 'line', role: 'now', a: cg, b: foot(x) }, { t: 'dot', role: 'now', p: cg, label: words('center of gravity') });
      return { corners, ghosts: [], marks, body, outlines: [] };
    },
  };
}

/** The drop the car takes: it falls, lands and its suspension goes to full bump. */
function dropping(c: Ctx): CarScene | null {
  const { rig, aim } = c, d = c.e?.drop ?? evalFor(c.p, c.geoms, 'drop')?.drop, d0 = c.was ? evalFor(c.p, c.was, 'drop')?.drop : null;
  if (!d) return null;
  const bump = Math.abs(c.p.bump), droop = -Math.abs(c.p.droop), H = Math.max(0, d.height * 1000), rest = sweep(c.p, c.geoms, 1, () => FREE, 1)[0], stand = each((id) => rest?.corners[id].travel ?? 0), role = roleOf(aim);
  // The body moves down H while the wheels hang, then on as the suspension takes it from hanging to full bump.
  const squash = bump - droop, whole = H + squash, L = c.p.wheelbase, R = rig.profile('FL').radius;
  const at = (x: number) => { const air = Math.max(0, H - x), t = Math.min(bump, droop + Math.max(0, x - H)); return { air, travel: t, heave: air - t }; };
  const plane = (y: number): [Vec3, Vec3] => { const X = rig.at.FL.point(rig.rest.FL.contactPoint).x; return [vec3(X, rig.ground + y, R * 1.5), vec3(X, rig.ground + y, -L - R * 1.5)]; };
  const tall = Math.max(H, ...aimEnds(aim).map((v) => v * 1000));
  return {
    title: 'The highest drop the car takes before its suspension runs out', view: 'side', times: 1, timesOf: '', control: { name: 'Body’s way down', unit: 'mm', digits: 0, lo: 0, hi: whole, rest: whole, ends: ['let go', 'full bump'], once: true, seconds: 3 }, ground: rig.ground, shell: rig.shell,
    fit: [...rig.whole(), vec3(0, rig.ground + tall + R * 3.6, -L / 2)],
    note: `${d.height <= 0 ? 'It bottoms out standing still: it takes no drop at all. ' : ''}From rest to full bump the body sinks ${Math.round(d.sink)} mm, and the springs, bump stops and tires take ${(d.energy / 1000).toFixed(1)} kJ. The wheels are drawn hanging at full droop in the air.`,
    read: (x) => { const q = at(x); return [{ name: 'Tires above the ground', v: q.air, unit: 'mm', digits: 0 }, { name: 'Suspension from ride height', v: q.travel - stand.FL, unit: 'mm', digits: 0 }, ...(d0 ? [{ name: 'Start’s drop', v: d0.height, unit: 'm', digits: 2 }] : [])]; },
    frame: (x) => {
      const q = at(x), body: ChassisPose = { heave: q.heave, roll: 0, pitch: 0 }, P = poseFns(body), travel = each(() => q.travel), marks: CarMark[] = [];
      const line = (y: number, r: Role, text?: string): void => { const [a, b] = plane(y); marks.push({ t: 'line', role: r, a, b }, ...(text ? [{ t: 'dot' as const, role: r, p: b, label: words(text) }] : [])); };
      if (d0 && d0.height > 0) line(d0.height * 1000, 'was');
      for (const v of aimEnds(aim)) if (v >= 0) line(v * 1000, role, askedAs(aim, v));
      if (H > 0) line(H, 'now', 'takes this');
      return { corners: CORNER_IDS.map((id) => rig.draw(id, rig.state(id, travel, 0), true, { wheel: P.point, ...(q.travel >= bump - 1e-6 ? { tint: gripColor(1) } : {}) })), ghosts: [], marks, body, outlines: [] };
    },
  };
}

// ---------------------------------------------------------------- the front wheels over time

/** Shimmy: the wheels wobbling at the speed where it dies out slowest, slowed down. */
function wobble(c: Ctx): CarScene | null {
  const { rig, aim } = c, look = (g: Geoms) => { const w = shimmyReport(c.p, g, 15)?.worn; const q = w?.points.reduce((a, b) => (b.zeta < a.zeta ? b : a), w.points[0]!); return q && q.frequency > 0 ? q : null; };
  const now = look(c.geoms), was = c.was ? look(c.was) : null, ctx: Ctx = { ...c, axle: ['FL', 'FR'] };
  if (!now || !rig.steers('FL') || !(c.p.steering!.rackLimit > 0)) return null;
  const big = 10, T = 5 / now.frequency, w = 2 * Math.PI * now.frequency, per = rackFor(rig, 'FL', rad(big)) / big;
  /** The swing left at t, °: from 10° down, or up to it. */
  const swing = (z: number, t: number) => big * Math.min(1, z >= 0 ? Math.exp(-z * w * t) : Math.exp(-z * w * (t - T)));
  const angle = (z: number, t: number) => swing(z, t) * Math.cos(w * t), role = roleOf(aim), ends = aimEnds(aim).filter((v) => v > -0.5 && v < 1);
  return {
    title: 'The front wheels wobbling after a knock', view: 'top', times: 1, timesOf: '', ground: rig.ground, shell: rig.shell, fit: rig.box(['FL', 'FR']), control: { name: 'Time', unit: 's', digits: 2, lo: 0, hi: T, rest: 0, ends: ['the knock', ''], once: true, seconds: 7 },
    note: `Slowed down ${Math.max(1, Math.round(7 / T))} times, and drawn from a 10° knock, at the speed where it dies out slowest, with worn parts. ${now.zeta < 0 ? 'Its damping is below 0: the wobble grows by itself (shimmy).' : 'The more damping, the sooner the wheels are still.'}`,
    read: (t) => [{ name: 'Damping', v: now.zeta, unit: '', digits: 3 }, { name: 'At', v: now.speed, unit: 'm/s', digits: 1 }, { name: 'Swings a second', v: now.frequency, unit: '', digits: 1 }, { name: 'Swing now', v: swing(now.zeta, t), unit: '°', digits: 1 }, ...(was ? [{ name: 'Start’s damping', v: was.zeta, unit: '', digits: 3 }] : [])],
    frame: (t) => {
      const m: Move = { control: null as never, travel: () => each(() => 0), rack: () => per * angle(now.zeta, t) }, { corners, at } = bench(ctx, m, t), ghosts: GhostWheel[] = [];
      const put = (deg2: number, r: Role) => { for (const id of ['FL', 'FR'] as const) ghosts.push({ center: at[id].pt(at[id].ch.wheelCenter), axis: rig.axis(id, at[id].ch.camber, rig.rest[id].toe + (isLeft(id) ? -1 : 1) * rad(deg2)), profile: rig.profile(id), role: r }); };
      if (was) put(angle(was.zeta, t), 'was');
      // (As far as it may still swing by now, both ways.)
      for (const z of ends) for (const s of [-1, 1]) put(s * swing(z, t), role);
      return still({ corners, ghosts, marks: [] });
    },
  };
}

/** The steering let go in a turn: the front wheels coming back. */
function letGo(c: Ctx): CarScene | null {
  const { kind, rig, aim } = c, now = steerReturnTrace(c.p, c.geoms), was = c.was ? steerReturnTrace(c.p, c.was) : null, ctx: Ctx = { ...c, axle: ['FL', 'FR'] };
  if (!now?.length || !rig.steers('FL') || !(c.p.steering!.rackLimit > 0)) return null;
  const curve = (q: [number, number][]) => ({ title: '', unit: '%', digits: 0, x: q.map((v) => v[0]), y: q.map((v) => v[1]) }), T = shownUntil([now, ...(was ? [was] : [])].map(curve), aim), big = 20, per = rackFor(rig, 'FL', rad(big)) / 100, back = kind === 'returnTime';
  const pct = (q: [number, number][], t: number) => { const i = q.findIndex((v) => v[0] >= t); if (i <= 0) return i < 0 ? q.at(-1)![1] : q[0]![1]; const [a, b] = [q[i - 1]!, q[i]!]; return lerp(a[1], b[1], (t - a[0]) / (b[0] - a[0] || 1)); };
  const role = roleOf(aim);
  return {
    title: 'The steering wheel let go in the middle of a left turn', view: 'top', times: 1, timesOf: '', ground: rig.ground, shell: rig.shell, fit: rig.box(['FL', 'FR']), control: { name: 'Time', unit: 's', digits: 2, lo: 0, hi: T, rest: 0, ends: ['let go', ''], once: true, seconds: Math.max(3, T) },
    note: `The wheels are drawn turned ${big}° at the start, whatever the check’s turn needs. ${back ? 'It counts as back once they stay within a tenth of that from straight (the thin lines).' : 'How far they swing past straight is the overshoot.'}`,
    read: (t) => [{ name: 'Steering angle left', v: pct(now, t), unit: '%', digits: 0 }, ...(was ? [{ name: 'Start', v: pct(was, t), unit: '%', digits: 0 }] : [])],
    frame: (t) => {
      const m: Move = { control: null as never, travel: () => each(() => 0), rack: () => per * pct(now, t) }, { corners, at } = bench(ctx, m, t), ghosts: GhostWheel[] = [], marks: CarMark[] = [];
      for (const id of ['FL', 'FR'] as const) {
        const q = at[id].pt(at[id].ch.wheelCenter), r = rig.profile(id).radius * 1.7, G = rig.ground + 2;
        const ghost = (p: number, role2: Role) => ghosts.push({ center: q, axis: rig.axis(id, at[id].ch.camber, rig.rest[id].toe + (isLeft(id) ? -1 : 1) * rad((big * p) / 100)), profile: rig.profile(id), role: role2 });
        const ray = (p: number, role2: Role) => { const a = rad((big * p) / 100); marks.push({ t: 'line', role: role2, a: vec3(q.x, G, q.z), b: vec3(q.x + Math.sin(a) * r, G, q.z + Math.cos(a) * r) }); };
        ray(0, 'part');
        if (was) ghost(pct(was, t), 'was');
        if (back) { const late = Number.isFinite(aim.hi) && t >= aim.hi; ray(10, late ? role : 'part'); ray(-10, late ? role : 'part'); }
        else if (Number.isFinite(aim.hi)) ghost(-aim.hi, role);
      }
      return still({ corners, ghosts, marks });
    },
  };
}

// ---------------------------------------------------------------- strength, and the tests

/** Each part's colour by how near its worst load brings it to its strength, the car in the case that loads the worst one. */
function strength(c: Ctx): CarScene | null {
  const parts = c.e?.parts ?? evalFor(c.p, c.geoms, 'partStrength')?.parts;
  if (!parts?.length) return null;
  const sorted = [...parts].sort((a, b) => Number(b.own) - Number(a.own) || b.share - a.share), worst = sorted[0]!, e = c.e?.cases.length ? c.e : evalFor(c.p, c.geoms, 'grip');
  const q = casesOf({ ...c, pick: finite(c.pick) ? c.pick : Math.max(0, e?.cases.findIndex((k) => k.name === worst.case) ?? 0) }), top = Math.abs(q.load.lat) || q.load.brake || q.load.accel || 1, steps = sweep(c.p, c.geoms, top, q.state);
  if (steps.length < 2) return null;
  const rest = steps[0]!, times = timesFor(turnOf(steps), 7, 20), paint: Partial<Record<CornerId, Partial<Record<PieceKey, string>>>> = {}, top2: Partial<Record<string, number>> = {};
  for (const x of parts) { const k = pieceOf(x.part), key = `${x.id}${k}`; if (!k || (top2[key] ?? -1) >= x.share) continue; top2[key] = x.share; (paint[x.id] ??= {})[k] = gripColor(x.share) ?? undefined; }
  const own = parts.some((x) => x.own), k = (c.rig.profile('FL').radius * 1.4) / Math.max(...steps.flatMap((s) => CORNER_IDS.map((id) => Math.hypot(s.corners[id].fx, s.corners[id].fz))), 1);
  return {
    title: 'How near each part is to its strength', view: 'high', times, timesOf: 'the body’s movement', control: loadControl(q.load, q.load.lat ? 'Cornering' : q.load.brake ? 'Braking' : 'Accelerating'), ground: c.rig.ground, shell: c.rig.shell, fit: c.rig.whole(), cases: { names: q.names, at: q.at },
    note: `Each part’s color is its worst over all the load cases: gray is little used, yellow 60 %, red at its safety factor or past it.${own ? '' : ' No part has a strength of its own yet, so these are the app’s estimates and the goal judges none of them.'}`,
    read: () => sorted.slice(0, 3).map((x) => ({ name: `${x.id} ${x.part}`, v: 100 * x.share, unit: '%', digits: 0 })),
    frame: (x) => {
      const s = between(steps, x), { corners, body } = loaded(c, rest, s, times, { paint: (id) => paint[id] ?? {} }), marks: CarMark[] = [];
      for (const id of CORNER_IDS) { const a = s.corners[id]; if (Math.hypot(a.fx, a.fz) * k > 5) marks.push({ t: 'arrow', role: 'force', from: vec3(a.contact.x, a.contact.y + 3, a.contact.z), vec: vec3(a.fx * k, 0, a.fz * k) }); }
      const w = corners.find((q2) => q2.id === worst.id)!;
      marks.push({ t: 'dot', role: worst.share >= 1 ? 'warn' : 'part', p: vec3(w.center.x, w.center.y + w.profile.radius * 1.15, w.center.z), label: words(`${worst.id} ${worst.part}`) });
      return { corners, ghosts: [], marks, body, outlines: [] };
    },
  };
}

/** The car driving a test it has run (none: standing). */
function onCourse(c: Ctx): CarScene {
  const { rig, trip } = c, f = trip?.frames ?? [], T = f.at(-1)?.t ?? 0;
  const base = { times: 1, timesOf: '', ground: rig.ground, shell: rig.shell };
  if (f.length < 2 || !(T > 0)) return {
    ...base, title: 'The car, ready to drive', view: 'chase', control: { name: 'Time', unit: 's', digits: 1, lo: 0, hi: 1, rest: 0, ends: ['', ''], once: true, seconds: 0 }, fit: rig.whole(), read: () => [],
    note: 'Run the tests (Tests tab), then this shows the car driving them and where the time goes.', frame: () => still({ corners: CORNER_IDS.map((id) => rig.draw(id, rig.state(id, each(() => 0), 0), true)), ghosts: [], marks: [] }),
  };
  const index = (t: number) => { let lo = 0, hi = f.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (f[m]!.t <= t) lo = m; else hi = m; } return lo; };
  const at = (t: number) => {
    const i = index(t), a = f[i]!, b = f[i + 1] ?? a, s = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0, n = (g: (q: PlaybackFrame) => number) => lerp(g(a), g(b), s);
    const turn = Math.atan2(Math.sin(b.heading - a.heading), Math.cos(b.heading - a.heading));
    return { i, a, speed: n((q) => q.speed), rack: n((q) => q.rack), x: n((q) => q.pos.x), y: n((q) => q.pos.y), heading: a.heading + turn * s, pose: a.ride && b.ride ? { heave: n((q) => q.ride!.pose.heave), roll: n((q) => q.ride!.pose.roll), pitch: n((q) => q.ride!.pose.pitch) } : LEVEL, travel: a.ride && b.ride ? each((id) => n((q) => q.ride!.travel[id])) : each(() => 0) };
  };
  return {
    ...base, title: 'The car driving the test', view: 'chase', fit: rig.whole(), control: { name: 'Time', unit: 's', digits: 1, lo: 0, hi: T, rest: 0, ends: ['start', 'finish'], once: true, seconds: Math.min(30, T) },
    note: `The tires are colored by the grip they use: red is sliding.${T > 30 ? ` Played ${(T / 30).toFixed(1)} times as fast as it was driven.` : ''}`, segment: (t) => f[index(t)]!.segment,
    read: (t) => { const q = at(t); return [{ name: 'Speed', v: q.speed, unit: 'm/s', digits: 1 }, { name: 'Segment', text: trip!.names[q.a.segment] || String(q.a.segment + 1) }, { name: 'Sideways', v: q.a.ay, unit: 'g', digits: 2 }]; },
    frame: (t) => {
      const q = at(t), ch = Math.cos(q.heading), sh = Math.sin(q.heading), P = poseFns(q.pose), marks: CarMark[] = [];
      // The course from the car: ahead of it, and to its left. The nearest 150 m each way.
      const local = (g: PlaybackFrame): Vec3 => { const dx = (g.pos.x - q.x) * 1000, dy = (g.pos.y - q.y) * 1000; return vec3(-dx * sh + dy * ch, rig.ground + 2, dx * ch + dy * sh); };
      const near = (from: number, step: number): Vec3[] => { const out: Vec3[] = []; for (let i = from; i >= 0 && i < f.length && out.length < 400; i += step) { const v = local(f[i]!); if (Math.hypot(v.x, v.z) > 150000) break; const l = out.at(-1); if (!l || Math.hypot(v.x - l.x, v.z - l.z) > 200) out.push(v); } return out; };
      const here = vec3(0, rig.ground + 2, 0), ahead = near(q.i + 1, 1), behind = near(q.i, -1);
      if (ahead.length) marks.push({ t: 'path', role: 'part', pts: [here, ...ahead] });
      if (behind.length) marks.push({ t: 'path', role: 'now', pts: [here, ...behind] });
      return { corners: CORNER_IDS.map((id) => rig.draw(id, rig.state(id, q.travel, q.rack), true, { wheel: P.point, axis: P.rot(rig.at[id].dir(rig.state(id, q.travel, q.rack).spinAxis)), tint: gripColor(q.a.utilization[id]) })), ghosts: [], marks, body: q.pose, outlines: [] };
    },
  };
}

// ---------------------------------------------------------------- which one

/** The car showing what a row is about (null: this car has nothing to show it with, e.g. it doesn't steer). */
/** These are about the line a wheel steers about: a beam axle that doesn't steer has none. */
const ABOUT_AXIS: ReadonlySet<ListKind> = new Set<ListKind>(['casterGain', 'kpi', 'caster', 'scrubRadius', 'scrubLimit', 'trail', 'parkingEffort', 'steeringEffort', 'recentering']);
/** These need front wheels that steer. */
const FRONT_STEERS: ReadonlySet<ListKind> = new Set<ListKind>(['ackermann', 'shimmy', 'returnTime', 'returnOvershoot']);
const hasAxis = (q: Characteristics) => [q.kpi, q.caster, q.scrubRadius, q.mechanicalTrail].every(Number.isFinite);
function noAxis(c: Ctx): CarScene {
  const { rig } = c, m = moveTravel(c);
  return {
    title: hasAxis(rig.rest[c.root]) ? 'These wheels don’t steer' : 'These wheels have no steering axis', view: c.back ? 'rear' : 'front', times: 1, timesOf: '', control: m.control, ground: rig.ground, shell: rig.shell, fit: rig.box(c.axle),
    note: 'So there is nothing for this goal to measure here. Pick a corner that steers, or let this axle steer.',
    read: () => [], frame: (x) => still({ corners: bench(c, m, x).corners, ghosts: [], marks: [] }),
  };
}

export function carScene(asked: SceneInput): CarScene | null {
  // (These are about one axle, also when both have the same design.)
  const input = { ...asked, root: asked.kind === 'antiSquat' ? 'RL' as const : asked.kind === 'antiDive' ? 'FL' as const : asked.root };
  const rig = new Rig(input.p, input.geoms), old = input.was ? new Rig(input.p, input.was) : null, axle = axleOf(input.root);
  const c: Ctx = { ...input, rig, old, axle, back: !isFront(input.root) };
  if (ABOUT_AXIS.has(input.kind) && !hasAxis(rig.rest[input.root])) return noAxis(c);
  if (FRONT_STEERS.has(input.kind) && !rig.steers('FL')) return noAxis({ ...c, root: 'FL', axle: ['FL', 'FR'], back: false });
  switch (input.kind) {
    case 'camberGain': case 'bumpSteer': case 'casterGain': case 'trackChange': return throughTravel(c);
    case 'rcMigration': return rollCenterTravel(c);
    case 'motionRatio': return damperTravel(c);
    case 'kpi': case 'caster': case 'scrubRadius': case 'scrubLimit': case 'trail': case 'parkingEffort': return steeringAxis(c);
    case 'steeringEffort': case 'recentering': return sideForce(c) ?? steeringAxis({ ...c, kind: 'trail', aim: { lo: -Infinity, hi: Infinity, wants: 'within', limit: false } });
    case 'ackermann': return turning(c);
    case 'rollCenter': return rollCenter(c);
    case 'antiAngle': case 'antiDive': case 'antiSquat': return antiPitch(c);
    case 'inclination': return input.rollAngle !== undefined ? cornerRoll(c) : leaning(c);
    case 'roll': case 'pitch': return leaning(c);
    case 'grip': case 'contactArea': case 'lltd': case 'rollStiffness': case 'testPass': case 'testReserve': return tires(c);
    case 'lateralLimit': case 'brakingLimit': return toTheLimit(c);
    case 'rollover': return tipping(c);
    case 'drop': return dropping(c);
    case 'shimmy': return wobble(c);
    case 'returnTime': case 'returnOvershoot': return letGo(c);
    case 'partStrength': return strength(c);
    case 'testTime': return onCourse(c);
  }
}
