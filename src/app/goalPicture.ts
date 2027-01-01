/**
 * Round 39, O6 (the user: "I don't know how the visualizer is helpful in this tab. Perhaps a visual on what the goal could
 * do?"): what a goal or a limit asks for, as numbers to draw: its scale, the graph beside the car, and the line its force
 * goes along. No React, so it can be tested; goalCar.ts puts the car behind each one, panels/GoalView.tsx draws them.
 */
import { deg, type Characteristics } from '../core/suspension/characteristics';
import type { CornerSamples, Want } from '../core/optimize/corner';
import type { CaseEval, VehicleProblem } from '../core/optimize/vehicle';
import type { DoubleWishboneGeometry } from '../core/suspension/doubleWishbone';
import type { Vec3 } from '../core/math/vec3';
import { shimmyReport, steerReturnTrace } from '../core/optimize/shimmyOf';
import { brakeOnChassis, type CornerId } from '../core/vehicle/vehicle';
import { metaOf, pairOf, rowCovers, wantOf, type GoalRow, type ListKind } from './goalList';
import { endsOf, type LimitRow } from './limitList';

const rad = (d: number) => (d * Math.PI) / 180;

// ---------------------------------------------------------------- what the row asks for

/**
 * The values that meet a row (one value: lo = hi), or only more / less of it. `out` (G1, *Outside*): the values outside
 * lo – hi meet it instead.
 */
export interface Aim { lo: number; hi: number; wants: 'within' | 'more' | 'less'; limit: boolean; out?: boolean }

/** G1 (round 42): what a want meets, with its value(s): `target` for one, `lo` – `hi` for two. */
export function aimOfWant(kind: ListKind | string, want: Want, target: number, lo?: number, hi?: number): Aim {
  // (Bump steer's number is how far the curve strays from its slope: none is what it wants.)
  if (kind === 'bumpSteer') return { lo: 0, hi: 0, wants: 'within', limit: false };
  const a = Math.min(lo ?? target, hi ?? target), b = Math.max(lo ?? target, hi ?? target);
  switch (want) {
    case 'highest': return { lo: -Infinity, hi: Infinity, wants: 'more', limit: false };
    case 'lowest': return { lo: -Infinity, hi: Infinity, wants: 'less', limit: false };
    case 'below': return { lo: -Infinity, hi: target, wants: 'within', limit: false };
    case 'above': return { lo: target, hi: Infinity, wants: 'within', limit: false };
    case 'between': return { lo: a, hi: b, wants: 'within', limit: false };
    case 'outside': return { lo: a, hi: b, wants: 'within', limit: false, out: true };
    default: return { lo: target, hi: target, wants: 'within', limit: false };
  }
}
export function aimOfGoal(g: GoalRow): Aim {
  const w = wantOf(g.kind, g), [lo, hi] = pairOf(g);
  return w === 'between' || w === 'outside' ? aimOfWant(g.kind, w, g.target.value, lo, hi) : aimOfWant(g.kind, w, g.target.value);
}
export function aimOfLimit(l: Pick<LimitRow, 'min' | 'max'>): Aim {
  const [lo, hi] = endsOf(l);
  return { lo, hi, wants: 'within', limit: true };
}
/** The ends that are set. */
export const aimEnds = (a: Aim): number[] => [...new Set([a.lo, a.hi])].filter(Number.isFinite);
/** Whether a value meets it (null: nothing to meet, or no value). */
export const meets = (a: Aim, v: number | null, slack = 0): boolean | null =>
  (a.wants !== 'within' || v === null || !Number.isFinite(v) || (a.lo === -Infinity && a.hi === Infinity) ? null
    : a.out ? v <= a.lo + slack || v >= a.hi - slack : v >= a.lo - slack && v <= a.hi + slack);
/** How far a value is from meeting it (0: it meets it, or there is nothing to meet). */
export const aimMiss = (a: Aim, v: number | null): number =>
  (v === null || !Number.isFinite(v) || a.wants !== 'within' ? 0 : a.out ? Math.max(0, Math.min(v - a.lo, a.hi - v)) : Math.max(a.lo - v, v - a.hi, 0));

/** The scale's ends: every value on it, with room around them. */
export function scaleSpan(values: readonly (number | null)[], a: Aim, tolerance: number): [number, number] {
  const all = [...values, ...aimEnds(a)].filter((v): v is number => v !== null && Number.isFinite(v));
  if (!all.length) return [0, 1];
  const lo = Math.min(...all), hi = Math.max(...all);
  const room = Math.max((hi - lo) * 0.25, tolerance * 4, Math.max(Math.abs(lo), Math.abs(hi)) * 0.04);
  return [lo - room, hi + room];
}

// ---------------------------------------------------------------- beside the car

/** What stands beside the car: a curve through the travel, one of the car's (over speed or time), the parts, or the tests' times. */
export const BESIDE: Partial<Record<ListKind, 'curve' | 'carCurve' | 'parts' | 'times'>> = {
  camberGain: 'curve', bumpSteer: 'curve', trackChange: 'curve', casterGain: 'curve', rcMigration: 'curve', motionRatio: 'curve',
  shimmy: 'carCurve', returnTime: 'carCurve', returnOvershoot: 'carCurve', partStrength: 'parts', testTime: 'times',
};
/** The kinds that are about one design (with several, one is picked to be shown). */
export const ABOUT_DESIGN: ReadonlySet<ListKind> = new Set<ListKind>([
  'camberGain', 'bumpSteer', 'trackChange', 'casterGain', 'rcMigration', 'motionRatio', 'ackermann', 'kpi', 'scrubRadius', 'scrubLimit', 'rollCenter', 'parkingEffort',
  'caster', 'trail', 'recentering', 'steeringEffort', 'antiAngle', 'antiDive', 'antiSquat',
]);

// ---------------------------------------------------------------- curves through the travel

export interface Curve {
  title: string; unit: string; digits: number; x: number[]; y: number[];
  /** What it runs along (none: the travel, mm, droop to bump). */
  along?: { text: string; unit: string; digits: number; ends: [string, string] };
  /** The least height worth filling the chart with (none: 0.05° or 1). */
  small?: number;
}
/** The curve a row is about, from its place at the design height. */
export function curveOf(kind: ListKind, s: CornerSamples): Curve | null {
  const c0 = s.chars[s.i0];
  if (!c0) return null;
  const from = (f: (c: Characteristics) => number | null) => { const b = f(c0); return s.chars.map((c) => { const v = f(c); return v === null || b === null ? NaN : v - b; }); };
  const x = s.travels;
  switch (kind) {
    case 'camberGain': return { title: 'Camber change', unit: '°', digits: 2, x, y: from((c) => deg(c.camber)) };
    case 'bumpSteer': return { title: 'Toe change (+ = toe-in)', unit: '°', digits: 3, x, y: from((c) => deg(c.toe)) };
    case 'casterGain': return { title: 'Caster change', unit: '°', digits: 2, x, y: from((c) => deg(c.caster)) };
    case 'trackChange': return { title: 'Contact patch, sideways (+ = outboard)', unit: 'mm', digits: 1, x, y: from((c) => c.halfTrack) };
    case 'rcMigration': return { title: 'Roll center height change', unit: 'mm', digits: 1, x, y: from((c) => c.rollCenterHeight) };
    case 'motionRatio': {
      if (c0.damperLength === undefined) return null;
      const lift = s.chars.map((c) => c.contactPoint.y - c0.contactPoint.y);
      return { title: 'Damper pushed in, for the wheel’s travel', unit: 'mm', digits: 1, x: lift, y: from((c) => (c.damperLength === undefined ? null : -c.damperLength)) };
    }
    default: return null;
  }
}

/**
 * The curves that are the car's: the least damping of the steered wheels' wobble over the speeds (worn parts, as the
 * goal), and the steering's angle after the driver lets go mid-turn. `geoms`: a run's design (none: the problem's own).
 */
export function carCurveOf(kind: ListKind, p: VehicleProblem, geoms?: Partial<Record<CornerId, DoubleWishboneGeometry>>): Curve | null {
  if (kind === 'shimmy') {
    const pts = shimmyReport(p, geoms, 15)?.worn.points;
    return pts?.length ? { title: 'Damping of the front wheels’ wobble, worn parts (below 0 it grows)', unit: '', digits: 3, small: 0.05, x: pts.map((q) => q.speed), y: pts.map((q) => q.zeta), along: { text: 'over the speeds', unit: 'm/s', digits: 0, ends: ['slow', 'fast'] } } : null;
  }
  const path = steerReturnTrace(p, geoms);
  return path && { title: 'Steering angle after letting go mid-turn (100 = where it was)', unit: '%', digits: 0, x: path.map((q) => q[0]), y: path.map((q) => q[1]), along: { text: 'over time', unit: 's', digits: 2, ends: ['let go', ''] } };
}
/** What a row asks of a car's curve (as curveAim): a least damping, back within 10 % by a time, no further past center. */
export function carCurveAim(kind: ListKind, a: Aim, x: readonly number[]): { lo: number[]; hi: number[] } | null {
  if (a.lo === -Infinity && a.hi === Infinity) return null;
  if (kind === 'shimmy') return { lo: x.map(() => a.lo), hi: x.map(() => a.hi) };
  if (kind === 'returnTime') return Number.isFinite(a.hi) ? { lo: x.map(() => -Infinity), hi: x.map((t) => (t >= a.hi ? 10 : Infinity)) } : null;
  return Number.isFinite(a.hi) ? { lo: x.map(() => -a.hi), hi: x.map(() => Infinity) } : null;
}
/** The part of the let-go curves worth showing: until they settle, and past the time asked for. */
export function shownUntil(curves: readonly Curve[], a: Aim): number {
  const settled = curves.map((c) => { let i = c.y.length - 1; while (i > 0 && Math.abs(c.y[i]! - c.y.at(-1)!) < 1.5) i--; return c.x[i]!; });
  return Math.min(5, Math.max(1, ...settled.map((t) => t + 0.3), Number.isFinite(a.hi) && a.hi < 5 ? a.hi * 1.25 : 0));
}
export const cutAt = (c: Curve, end: number): Curve => { const n = c.x.filter((v) => v <= end + 1e-9).length; return { ...c, x: c.x.slice(0, n), y: c.y.slice(0, n) }; };

/**
 * What a row asks of the curve: two lines it must stay between (the same line twice: a target), over the travel. A slope
 * per 100 mm goes through the design height; a bump-steer limit is a strip of one width.
 */
export function curveAim(kind: ListKind, a: Aim, slope: number, x: readonly number[]): { lo: number[]; hi: number[] } | null {
  if (kind === 'bumpSteer') {
    if (!a.limit) { const y = x.map((t) => (slope / 100) * t); return { lo: y, hi: y }; }
    return Number.isFinite(a.hi) ? { lo: x.map(() => -a.hi), hi: x.map(() => a.hi) } : null;
  }
  if (a.lo === -Infinity && a.hi === Infinity) return null;
  // (Past the design height the lower slope is the upper line: in droop they change places.)
  const per = kind === 'motionRatio' ? 1 : 100;
  const line = (m: number, t: number) => (m === -Infinity || m === Infinity ? (t === 0 ? 0 : m * Math.sign(t)) : (m / per) * t);
  return { lo: x.map((t) => Math.min(line(a.lo, t), line(a.hi, t))), hi: x.map((t) => Math.max(line(a.lo, t), line(a.hi, t))) };
}

// ---------------------------------------------------------------- the anti line, from the side

/** mm: rearward from the contact point, and up from the ground. */
export interface P2 { u: number; v: number }
/** `now` and `aim` lines, the instant center, and a range as a filled wedge. */
export type Mark =
  | { t: 'line'; role: 'now' | 'aim'; a: P2; b: P2 }
  | { t: 'dot'; role: 'now'; p: P2; label: string }
  | { t: 'poly'; role: 'band'; pts: P2[] };

/** Which line an anti-dive or anti-squat percentage goes by, and the percentage per unit of its slope (dv/du, below). */
export interface AntiBasis { hub: boolean; per: number }
/** As the optimizer works the percentages out (the engine's `anti`). */
export function antiBasis(kind: 'antiDive' | 'antiSquat', p: Pick<VehicleProblem, 'settings' | 'wheelbase' | 'cg' | 'brakeBias'>, value: number | null, c: Characteristics): AntiBasis {
  const k = (100 * p.wheelbase) / p.cg.height;
  if (kind === 'antiDive') return { hub: !brakeOnChassis(p.settings.FL.brake === 'none' ? p.settings.FR.brake : p.settings.FL.brake), per: k * p.brakeBias };
  const hub = (p.settings.RL.drive === 'none' ? p.settings.RR.drive : p.settings.RL.drive) === 'hub';
  // (With the front driven too the rear has a share of it, read from the number now.)
  const slope = Math.tan(hub ? c.antiAngleContact : c.antiAngleWheelCenter), fourWheel = p.settings.FL.drive !== 'none' || p.settings.FR.drive !== 'none';
  return { hub, per: !fourWheel ? -k : value !== null && Math.abs(slope) > 1e-6 ? value / slope : NaN };
}

/** What the anti angle goal asks of the front and what the anti-dive goal does, as anti-dive (%), when they can't both be met. */
export interface AntiClash { dive: string; angle: string; angleAs: [number, number]; diveAsks: [number, number] }
/**
 * Anti-dive and the anti angle on together for a front design (round 39; the user asked what sets them apart): with outboard
 * brakes both are the same line, so targets that disagree pull the same points two ways. (With the brakes on the chassis
 * anti-dive goes by another line, and both may be met.) Null when they agree to within their tolerances.
 */
export function antiClash(rows: readonly GoalRow[], p: Pick<VehicleProblem, 'settings' | 'wheelbase' | 'cg' | 'brakeBias'>): AntiClash | null {
  const dive = rows.find((r) => r.on && r.kind === 'antiDive');
  if (!dive || brakeOnChassis(p.settings.FL.brake === 'none' ? p.settings.FR.brake : p.settings.FL.brake)) return null;
  const per = ((100 * p.wheelbase) / p.cg.height) * p.brakeBias, d = aimOfGoal(dive);
  if (!(per > 0) || !Number.isFinite(per)) return null;
  const as = (v: number) => per * Math.tan(rad(v)), slack = metaOf('antiDive').tolerance + as(metaOf('antiAngle').tolerance);
  for (const r of rows) {
    if (!r.on || r.kind !== 'antiAngle' || !(rowCovers(r, 'FL') || rowCovers(r, 'FR'))) continue;
    const a = aimOfGoal(r), lo = as(a.lo), hi = as(a.hi);
    if (lo > d.hi + slack || hi < d.lo - slack) return { dive: dive.id, angle: r.id, angleAs: [lo, hi], diveAsks: [d.lo, d.hi] };
  }
  return null;
}

/**
 * The line the braking or driving force's push on the body goes along (anti-dive, anti-squat, the anti angle), from the
 * contact point, or the wheel's center when the brake or the drive is on the chassis: as it is, and as asked. `rear`: a
 * rear corner's; `basis`: what a percentage goes by (antiBasis).
 */
export function antiLines(kind: ListKind, radius: number, c: Characteristics, a: Aim, rear = false, basis: AntiBasis = { hub: true, per: NaN }): Mark[] {
  const at = (p: Vec3): P2 => ({ u: c.contactPoint.z - p.z, v: p.y - c.groundY });
  const R = radius, w = at(c.wheelCenter), top = w.v + R * 1.15, marks: Mark[] = [];
  const way = rear ? -1 : 1, slope = Math.tan(basis.hub ? c.antiAngleContact : c.antiAngleWheelCenter), long = R * 3.2, O: P2 = basis.hub ? { u: 0, v: 0 } : w;
  const end = (m: number): P2 => ({ u: way * long, v: O.v + m * (way * long - O.u) });
  const slopeOf = (x: number) => (kind === 'antiAngle' ? Math.tan(rad(x)) : x / basis.per);
  const [lo, hi] = [slopeOf(a.lo), slopeOf(a.hi)];
  if (a.lo === a.hi) { if (Number.isFinite(lo)) marks.push({ t: 'line', role: 'aim', a: O, b: end(lo) }); }
  else if (Number.isFinite(lo) || Number.isFinite(hi)) marks.push({ t: 'poly', role: 'band', pts: [O, Number.isFinite(lo) ? end(lo) : { u: way * long, v: -R * 0.1 }, Number.isFinite(hi) ? end(hi) : { u: way * long, v: top }] });
  marks.push({ t: 'line', role: 'now', a: O, b: end(slope) });
  const ic = c.sideViewIC && at(c.sideViewIC);
  if (ic && way * ic.u > 0 && way * ic.u < long && Math.abs(ic.v) < top) marks.push({ t: 'dot', role: 'now', p: ic, label: 'instant center' });
  return marks;
}

/** The inside front wheel's angle (rad) for an Ackermann share of `percent` with the outside one at `outside` (as ackermann, derived.ts). */
export function insideAngle(percent: number, outside: number, wheelbase: number, track: number): number {
  const ideal = Math.atan(wheelbase / (wheelbase / Math.tan(outside) - track));
  return outside + (percent / 100) * (ideal - outside);
}

/** The case a row's number comes from (test passes: the worst; the load transfer: the cornering one), else the first. */
export function caseFor(kind: ListKind, cases: readonly CaseEval[]): number {
  if (kind === 'testPass' || kind === 'testReserve') {
    const most = cases.map((c) => c.result.grip?.maxUtilization ?? 0);
    return Math.max(0, most.indexOf(Math.max(...most)));
  }
  if (kind === 'lltd' || kind === 'rollStiffness') {
    const g = cases.map((c) => Math.abs(c.lateralG));
    return Math.max(0, g.indexOf(Math.max(...g)));
  }
  return 0;
}
