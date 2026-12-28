/**
 * The road in the world (round 11, M3a; docs/MATH.md § Tests, the road in the world): where a point of the
 * ground plane (x, y, m — the course's top view: heading 0 = +x, + = left) is on the course — which segment,
 * how far along it, how far off its centerline — and the road's height and surface normal there.
 *
 * The course is the one drawn (course.ts): straights and arcs of the segments' radius, each segment's grades
 * (a transition's changing evenly) and bank (+ = the left side lower), its rough surface and bumps / potholes
 * across its width. Before the start and past the end the road goes straight on at the first / last grade.
 * Where the bank changes from one segment to the next it eases across the join, over 1 m of road per cm the
 * edge 1 m out rises or falls (at least 4 m, at most half of either segment): a step would be a ledge under the
 * outer wheels, and a short ease a ramp that throws a fast car into the air.
 *
 * A lookup starts from the segment found last time (`hint`), so a car on a course that passes near itself
 * stays on the part it is driving; the others are searched only when that fails.
 */
import { call, engine, Kept, sentAs } from '../../sim/engine';
import type { SegmentSpec } from './segments';

export type SurfaceSegment = Pick<SegmentSpec, 'distance' | 'path' | 'radius' | 'grade' | 'gradeEnd' | 'gradeIn' | 'gradeOut' | 'bank' | 'road'>;

/** The course laid out: kept by the engine. */
export interface SurfaceMap {
  /** The whole course's length along the road, m. */
  length: number;
  /** Each segment's start: top view (m), height (m), heading (rad), distance from the course start (m); its curvature (1/m, + = left) and length (m). */
  pieces: { x0: number; y0: number; z0: number; h0: number; total0: number; C: number; D: number }[];
}

/** Where a ground point is on the course. */
export interface CourseWhere {
  segment: number;
  /** Along the segment and from the course start, m (negative before the start; past its distance after the end). */
  s: number;
  total: number;
  /** Off the centerline, m, horizontal (+ = left). */
  lateral: number;
  /** The centerline's heading there (rad), its grade (rad, + = uphill), the bank (rad, + = left lower), curvature (1/m along the road, + = left). */
  heading: number;
  grade: number;
  bank: number;
  curvature: number;
}

export interface SurfacePoint {
  /** The road's height, m. */
  z: number;
  /** Its surface normal (unit, z up). */
  normal: { x: number; y: number; z: number };
  where: CourseWhere;
  /** Round 11, M3c2 (with a footprint): the road under a tire without its rough surface and bumps / potholes — height (m) and normal. */
  base: { z: number; normal: { x: number; y: number; z: number } };
  /** Round 11, M3c2 (with a footprint): rough surface or bumps / potholes within reach, the most they rise above `base` (m) and their shortest shape (m); null on smooth road. */
  rough: { up: number; fine: number } | null;
  /** Round 11 (with a footprint): the footprint spans a join where the grade changes — `base` the plane through both sides. */
  kink?: boolean;
}

/** A tire's footprint for surfaceAt: half its length (m) and how far from its center the road can reach it (m). */
export interface Footprint { half: number; reach: number }

/** The course laid out once: each segment's start, heading and curvature. */
export function surfaceMap(segs: SurfaceSegment[]): SurfaceMap {
  // (The road alone: what speeds the segments are driven at doesn't matter.)
  const make = () => call<SurfaceMap & { id: number }>('surfaceMap', [segs.map((sg) => ({ v0: 0, v1: 0, ...sg }))]);
  const { id, ...m } = make();
  return sentAs(m, new Kept(id, () => make().id));
}

/** Where a ground point is on the course, looked for from segment `hint` on. */
export const locate: (m: SurfaceMap, x: number, y: number, hint?: number) => CourseWhere = engine('locate');

/** The road's height (m) at a ground point, where that is, and the rough surface's and bumps' share of it (m). */
export const roadZ: (m: SurfaceMap, x: number, y: number, hint?: number) => { z: number; where: CourseWhere; bumps: number } = engine('roadZ');

/**
 * The road's height and surface normal at a ground point. `hint`: the segment found last time. The slope comes from
 * the road itself — its grade along, the bank (and its easing) across, a distance along stretched by 1 / (1 − κ n)
 * off the centerline of a turn — and the rough surface's and bumps' own slope over ±5 mm: one lookup.
 *
 * Round 11, M3c2, for a tire (`foot`): `base`, the road without its rough surface and bumps as the footprint sees it —
 * the tangent plane, but within half a footprint of a join where the grade changes (a kink) the plane through the road's
 * heights half a footprint either side and under its center (a tire's patch rests on both sides of a kink); and `rough`,
 * whether rough surface or bumps / potholes are within reach (the tire then follows the real road).
 */
export const surfaceAt: (m: SurfaceMap, x: number, y: number, hint?: number, foot?: Footprint) => SurfacePoint = engine('surfaceAt');

/** A tire's lookup as the driving model asks it. */
export interface SurfaceSlot {
  /** As surfaceAt's `base`: height and normal. */
  z: number; nx: number; ny: number; nz: number;
  where: CourseWhere;
  rough: { up: number; fine: number } | null;
  kink: boolean;
  /** A join where the grade falls is at one of this segment's ends. */
  crest: boolean;
}
/** Round 34, L2: as surfaceAt for a tire (its `base`, `where`, `rough` and `kink`), the driving model's fast way. */
export const surfaceInto: (m: SurfaceMap, x: number, y: number, hint: number, foot: Footprint) => SurfaceSlot = engine('surfaceInto');

/** The centerline's ground point and height at a distance from the course start (for placing a car on it). */
export const centerAt: (m: SurfaceMap, total: number) => { x: number; y: number; z: number; heading: number; segment: number; s: number } = engine('centerAt');
