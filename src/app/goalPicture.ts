/**
 * Round 39, O6 (the user: "I don't know how the visualizer is helpful in this tab. Perhaps a visual on what the goal could
 * do?"): what the Optimize tab's middle draws for the goal or limit clicked. This file works the pictures out (no React,
 * so they can be tested); panels/GoalView.tsx draws them.
 *
 * Every kind has a scale (now, target, what a limit allows). By kind, beside it: a curve through the travel (camber gain,
 * bump steer…), the corner from the front or the side to scale (kingpin, scrub radius, roll center, caster, trail, anti
 * angles), the four tires in a load case, a wheel's or the body's lean, or the parts' shares of their strength.
 */
import { deg, type Characteristics } from '../core/suspension/characteristics';
import type { CornerSamples } from '../core/optimize/corner';
import type { CaseEval, VehicleProblem } from '../core/optimize/vehicle';
import type { DoubleWishboneGeometry } from '../core/suspension/doubleWishbone';
import type { Vec3 } from '../core/math/vec3';
import { brakeOnChassis, type CornerId } from '../core/vehicle/vehicle';
import { bandOf, metaOf, type GoalRow, type ListKind } from './goalList';
import { endsOf, type LimitRow } from './limitList';

const rad = (d: number) => (d * Math.PI) / 180;

// ---------------------------------------------------------------- what the row asks for

/** The values that meet a row (one value: lo = hi), or only more / less of it. */
export interface Aim { lo: number; hi: number; wants: 'within' | 'more' | 'less'; limit: boolean }

export function aimOfGoal(g: GoalRow): Aim {
  const m = metaOf(g.kind), t = g.target.value, b = bandOf(g.kind, g);
  if (m.maximize) return { lo: -Infinity, hi: Infinity, wants: 'more', limit: false };
  if ('minimize' in m && m.minimize) return { lo: -Infinity, hi: Infinity, wants: 'less', limit: false };
  // (Bump steer's number is how far the curve strays from its slope: none is what it wants.)
  if (g.kind === 'bumpSteer') return { lo: 0, hi: 0, wants: 'within', limit: false };
  if (m.limit || g.kind === 'testPass') return { lo: b.lo ?? -Infinity, hi: t, wants: 'within', limit: false };
  if ('atLeast' in m && m.atLeast) return { lo: t, hi: Infinity, wants: 'within', limit: false };
  return { lo: b.lo ?? t, hi: b.hi ?? t, wants: 'within', limit: false };
}
export function aimOfLimit(l: Pick<LimitRow, 'min' | 'max'>): Aim {
  const [lo, hi] = endsOf(l);
  return { lo, hi, wants: 'within', limit: true };
}
/** The ends that are set. */
export const aimEnds = (a: Aim): number[] => [...new Set([a.lo, a.hi])].filter(Number.isFinite);
/** Whether a value meets it (null: nothing to meet, or no value). */
export const meets = (a: Aim, v: number | null, slack = 0): boolean | null =>
  (a.wants !== 'within' || v === null || !Number.isFinite(v) || (a.lo === -Infinity && a.hi === Infinity) ? null : v >= a.lo - slack && v <= a.hi + slack);

/** The scale's ends: every value on it, with room around them. */
export function scaleSpan(values: readonly (number | null)[], a: Aim, tolerance: number): [number, number] {
  const all = [...values, ...aimEnds(a)].filter((v): v is number => v !== null && Number.isFinite(v));
  if (!all.length) return [0, 1];
  const lo = Math.min(...all), hi = Math.max(...all);
  const room = Math.max((hi - lo) * 0.25, tolerance * 4, Math.max(Math.abs(lo), Math.abs(hi)) * 0.04);
  return [lo - room, hi + room];
}

// ---------------------------------------------------------------- which picture

export type PictureKind = 'curve' | 'front' | 'side' | 'tires' | 'lean' | 'parts';
const PICTURE: Partial<Record<ListKind, PictureKind>> = {
  camberGain: 'curve', bumpSteer: 'curve', trackChange: 'curve', casterGain: 'curve', rcMigration: 'curve',
  kpi: 'front', scrubRadius: 'front', scrubLimit: 'front', rollCenter: 'front', parkingEffort: 'front',
  caster: 'side', trail: 'side', recentering: 'side', steeringEffort: 'side', antiAngle: 'side', antiDive: 'side', antiSquat: 'side',
  grip: 'tires', contactArea: 'tires', testReserve: 'tires', testPass: 'tires', lltd: 'tires', rollStiffness: 'tires',
  inclination: 'lean', roll: 'lean', pitch: 'lean', partStrength: 'parts',
};
/** `corner`: in the Corner optimizer, which has no load cases. */
export const pictureOf = (kind: ListKind, corner: boolean): PictureKind | null => {
  const p = PICTURE[kind] ?? null;
  return corner && (p === 'tires' || p === 'parts') ? null : p;
};

// ---------------------------------------------------------------- curves through the travel

export interface Curve { title: string; unit: string; digits: number; x: number[]; y: number[] }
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
    default: return null;
  }
}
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
  const line = (m: number, t: number) => (m === -Infinity || m === Infinity ? (t === 0 ? 0 : m * Math.sign(t)) : (m / 100) * t);
  return { lo: x.map((t) => Math.min(line(a.lo, t), line(a.hi, t))), hi: x.map((t) => Math.max(line(a.lo, t), line(a.hi, t))) };
}

// ---------------------------------------------------------------- the corner, to scale

export interface P2 { u: number; v: number }
/** What is drawn: `now` and `aim` lines and points stand out, `part` is the car behind them. */
export type Mark =
  | { t: 'line'; role: 'part' | 'now' | 'aim' | 'faint'; a: P2; b: P2 }
  | { t: 'dot'; role: 'part' | 'now' | 'aim'; p: P2; label?: string }
  | { t: 'poly'; role: 'wheel' | 'band'; pts: P2[] }
  | { t: 'circle'; p: P2; r: number }
  /** A length along the ground (from the contact point), written under it. */
  | { t: 'span'; role: 'now' | 'aim'; from: number; to: number };
/** A drawing in mm: across (front view: outboard; side view: rearward), and up from the ground. */
export interface Drawing { view: 'front' | 'side'; marks: Mark[]; box: { u0: number; u1: number; v0: number; v1: number } }

const arms = (g: DoubleWishboneGeometry): [Vec3, Vec3][] => {
  const k = g.kind ?? 'doubleWishbone';
  const lower: [Vec3, Vec3][] = [[g.lca.fwd, g.lca.out], [g.lca.aft, g.lca.out2 ?? g.lca.out]];
  const upper: [Vec3, Vec3][] = [[g.uca.fwd, g.uca.out], [g.uca.aft, g.uca.out2 ?? g.uca.out]];
  const rod: [Vec3, Vec3] = [g.tieRod.inner, g.tieRod.outer];
  if (k === 'doubleWishbone') return [...lower, ...upper, rod];
  if (k === 'multilink') return [...lower, ...upper, rod];
  if (k === 'macpherson') return [...lower, rod, ...(g.damper ? [[g.damper.chassis, g.damper.armPoint] as [Vec3, Vec3]] : [])];
  return [];
};
/** A line through `p` at `lean` (rad from upright; + = its top toward +u), from the ground up to `top`. */
const upright = (p: P2, lean: number, top: number): { a: P2; b: P2 } => ({ a: { u: p.u - Math.tan(lean) * p.v, v: 0 }, b: { u: p.u + Math.tan(lean) * (top - p.v), v: top } });

/** The front view (kingpin, scrub radius, roll center): the car's center at u = 0, outboard to the right. */
export function frontDrawing(kind: ListKind, g: DoubleWishboneGeometry, c: Characteristics, a: Aim): Drawing {
  const at = (p: Vec3): P2 => ({ u: p.x, v: p.y - c.groundY });
  const R = g.wheel.radius, half = (g.wheel.width ?? 160) / 2, w = at(c.wheelCenter), foot = at(c.contactPoint), top = w.v + R * 1.15;
  const s = Math.sin(c.camber), k = Math.cos(c.camber);
  const wheel = ([[-half, -R], [half, -R], [half, R], [-half, R]] as const).map(([x, y]) => ({ u: w.u + x * k + y * s, v: w.v - x * s + y * k }));
  const marks: Mark[] = [{ t: 'poly', role: 'wheel', pts: wheel }, ...arms(g).map(([p, q]): Mark => ({ t: 'line', role: 'part', a: at(p), b: at(q) }))];
  let u0 = Math.min(w.u - R * 1.6, ...arms(g).flatMap(([p, q]) => [p.x, q.x]));
  if (kind === 'rollCenter') {
    u0 = Math.min(0, u0);
    const line = (h: number, role: 'now' | 'aim'): Mark[] => [{ t: 'line', role, a: foot, b: { u: 0, v: h } }, { t: 'dot', role, p: { u: 0, v: h }, label: role === 'now' ? 'roll center' : 'target' }];
    marks.push({ t: 'line', role: 'faint', a: { u: 0, v: 0 }, b: { u: 0, v: top } });
    if (a.lo !== a.hi) marks.push({ t: 'poly', role: 'band', pts: [foot, { u: 0, v: Math.max(a.lo, -R) }, { u: 0, v: Math.min(a.hi, top) }] });
    else if (Number.isFinite(a.lo)) marks.push(...line(a.lo, 'aim'));
    if (c.rollCenterHeight !== null) marks.push(...line(c.rollCenterHeight, 'now'));
    const ic = c.frontViewIC && at(c.frontViewIC);
    if (ic && ic.u > u0 && ic.u < w.u && Math.abs(ic.v) < R * 2) marks.push({ t: 'dot', role: 'part', p: ic, label: 'instant center' });
  } else {
    const foot0 = c.steeringAxisAtGround ? at(c.steeringAxisAtGround) : { u: foot.u - c.scrubRadius, v: 0 };
    // (Leaning inboard at the top is a positive kingpin angle.)
    const now = upright(foot0, -c.kpi, top);
    const pivot: P2 = { u: foot0.u - Math.tan(c.kpi) * w.v * 0.5, v: w.v * 0.5 };
    if (kind === 'kpi') {
      const line = (x: number) => upright(pivot, -rad(x), top);
      if (a.lo === a.hi) marks.push({ t: 'line', role: 'aim', ...line(a.lo) });
      else { const p = line(Math.max(a.lo, -15)), q = line(Math.min(a.hi, 40)); marks.push({ t: 'poly', role: 'band', pts: [p.a, p.b, q.b, q.a] }); }
    } else if (kind === 'scrubRadius' || kind === 'scrubLimit') {
      const [lo, hi] = kind === 'scrubLimit' ? [-a.hi, a.hi] : [a.lo, a.hi];
      const line = (x: number) => upright({ u: foot.u - x, v: 0 }, -c.kpi, top);
      if (lo === hi) marks.push({ t: 'line', role: 'aim', ...line(lo) }, { t: 'span', role: 'aim', from: foot.u, to: foot.u - lo });
      else { const p = line(Math.max(lo, -R)), q = line(Math.min(hi, R)); marks.push({ t: 'poly', role: 'band', pts: [p.a, p.b, q.b, q.a] }); }
    }
    marks.push({ t: 'line', role: 'now', ...now }, { t: 'dot', role: 'now', p: now.a });
    if (kind !== 'kpi') marks.push({ t: 'span', role: 'now', from: foot.u, to: now.a.u });
  }
  marks.push({ t: 'dot', role: 'part', p: foot });
  return { view: 'front', marks, box: { u0, u1: w.u + half + R * 0.5, v0: Math.min(0, -R * 0.12, ...(kind === 'rollCenter' ? [c.rollCenterHeight ?? 0, Number.isFinite(a.lo) ? a.lo : 0].map((h) => Math.max(h, -R) - 20) : [])), v1: top } };
}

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

/**
 * The side view (caster, trail, anti angles): the car's front to the left, u = 0 at the contact point. `rear`: a rear
 * corner's; `anti`: what an anti-dive or anti-squat percentage goes by (antiBasis).
 */
export function sideDrawing(kind: ListKind, g: DoubleWishboneGeometry, c: Characteristics, a: Aim, rear = false, basis: AntiBasis = { hub: true, per: NaN }): Drawing {
  const at = (p: Vec3): P2 => ({ u: c.contactPoint.z - p.z, v: p.y - c.groundY });
  const R = g.wheel.radius, w = at(c.wheelCenter), top = w.v + R * 1.15;
  const marks: Mark[] = [{ t: 'circle', p: w, r: R }, ...arms(g).map(([p, q]): Mark => ({ t: 'line', role: 'part', a: at(p), b: at(q) }))];
  const anti = kind === 'antiAngle' || kind === 'antiDive' || kind === 'antiSquat';
  let u0 = w.u - R * 1.3, u1 = w.u + R * 1.3;
  if (anti) {
    const way = rear ? -1 : 1, slope = Math.tan(basis.hub ? c.antiAngleContact : c.antiAngleWheelCenter), long = R * 3.2;
    if (rear) u0 = -long; else u1 = long;
    // (From the contact point, or the wheel's center when the brake or the drive is on the chassis.)
    const O: P2 = basis.hub ? { u: 0, v: 0 } : w;
    const end = (m: number): P2 => ({ u: way * long, v: O.v + m * (way * long - O.u) });
    const slopeOf = (x: number) => (kind === 'antiAngle' ? Math.tan(rad(x)) : x / basis.per);
    const [lo, hi] = [slopeOf(a.lo), slopeOf(a.hi)];
    if (a.lo === a.hi) { if (Number.isFinite(lo)) marks.push({ t: 'line', role: 'aim', a: O, b: end(lo) }); }
    else {
      const [p, q] = [Number.isFinite(lo) ? end(lo) : { u: way * long, v: -R * 0.1 }, Number.isFinite(hi) ? end(hi) : { u: way * long, v: top }];
      if (Number.isFinite(lo) || Number.isFinite(hi)) marks.push({ t: 'poly', role: 'band', pts: [O, p, q] });
    }
    marks.push({ t: 'line', role: 'now', a: O, b: end(slope) });
    const ic = c.sideViewIC && at(c.sideViewIC);
    if (ic && ic.u > u0 && ic.u < u1 && Math.abs(ic.v) < top) marks.push({ t: 'dot', role: 'now', p: ic, label: 'instant center' });
  } else {
    // (The top leaning rearward is a positive caster; the axis meets the ground ahead of the contact by the trail.)
    const foot = { u: -c.mechanicalTrail, v: 0 }, now = upright(foot, c.caster, top);
    if (kind === 'caster') {
      const pivot: P2 = { u: foot.u + Math.tan(c.caster) * w.v * 0.5, v: w.v * 0.5 };
      const line = (x: number) => upright(pivot, rad(x), top);
      if (a.lo === a.hi) marks.push({ t: 'line', role: 'aim', ...line(a.lo) });
      else { const p = line(Math.max(a.lo, -20)), q = line(Math.min(a.hi, 45)); marks.push({ t: 'poly', role: 'band', pts: [p.a, p.b, q.b, q.a] }); }
    } else if (kind === 'trail') {
      const line = (x: number) => upright({ u: -x, v: 0 }, c.caster, top);
      if (a.lo === a.hi) marks.push({ t: 'line', role: 'aim', ...line(a.lo) }, { t: 'span', role: 'aim', from: 0, to: -a.lo });
      else { const p = line(Math.max(a.lo, -R)), q = line(Math.min(a.hi, R)); marks.push({ t: 'poly', role: 'band', pts: [p.a, p.b, q.b, q.a] }); }
    }
    marks.push({ t: 'line', role: 'now', ...now }, { t: 'dot', role: 'now', p: now.a });
    if (kind !== 'caster') marks.push({ t: 'span', role: 'now', from: 0, to: now.a.u });
  }
  marks.push({ t: 'dot', role: 'part', p: { u: 0, v: 0 } });
  return { view: 'side', marks, box: { u0, u1, v0: -R * 0.12, v1: top } };
}

// ---------------------------------------------------------------- the four tires in a load case

export interface TireBars { title: string; unit: string; digits: number; values: Record<CornerId, number>; /** All a bar can be (none: the largest). */ full?: number }
/** What a row is made of, tire by tire, in one load case. */
export function tireBars(kind: ListKind, c: CaseEval): TireBars | null {
  const all = (f: (id: CornerId) => number): Record<CornerId, number> => ({ FL: f('FL'), FR: f('FR'), RL: f('RL'), RR: f('RR') });
  const g = c.result.grip?.corners;
  switch (kind) {
    case 'grip': return g ? { title: 'The most each tire can push', unit: 'N', digits: 0, values: all((id) => g[id].capacity) } : null;
    case 'contactArea': return c.grip ? { title: 'Contact patch', unit: 'cm²', digits: 1, values: all((id) => c.grip[id].area / 100) } : null;
    case 'testReserve': case 'testPass': return g ? { title: 'Grip used', unit: '%', digits: 0, values: all((id) => 100 * g[id].utilization), full: 100 } : null;
    case 'lltd': case 'rollStiffness': return { title: 'Load on each tire', unit: 'N', digits: 0, values: all((id) => c.result.corners[id].tireLoad) };
    default: return null;
  }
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
