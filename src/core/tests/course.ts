/**
 * The test course in 3D (round 3, V2; docs/MATH.md § Tests, dynamic view): the centerline the segments
 * make (straights and arcs, the same exact arcs as the playback frames and the track map), its height from
 * the grades, its bank, and the road under it (rough surface, bumps / potholes) across its width.
 */
import { call } from '../../sim/engine';
import type { SegmentSpec } from './segments';
import { roadHeights } from './road';
import type { PlaybackFrame } from './run';

export interface CoursePoint {
  /** Segment and distance along it (m); distance from the start (m). */
  segment: number;
  s: number;
  total: number;
  /** Top view (m; heading 0 = +x, + = left) and height (m). */
  x: number;
  y: number;
  z: number;
  heading: number;
  /** Road bank (rad, + = left side lower) and grade (rad, + = uphill). */
  bank: number;
  grade: number;
}

/**
 * Centerline samples: about every `step` m (finer on arcs, and on rough or bumpy segments so their shape
 * shows), plus each segment's ends.
 */
export const course = (segs: Pick<SegmentSpec, 'distance' | 'path' | 'radius' | 'grade' | 'gradeEnd' | 'gradeIn' | 'gradeOut' | 'bank' | 'road'>[], step = 1): CoursePoint[] =>
  call('course', [segs.map((sg) => ({ v0: 0, v1: 0, ...sg })), step]);

/** Road heights (mm) at places on the course: the segment, the distance along it (m), and how far left of the centerline (m). */
export function courseRoadHeights(segs: Pick<SegmentSpec, 'road'>[], at: { segment: number; s: number; lateral: number }[]): number[] {
  const out = at.map(() => 0);
  segs.forEach((sg, i) => {
    if (!sg.road) return;
    const here = at.flatMap((p, k) => (p.segment === i ? [k] : []));
    if (here.length) roadHeights(sg.road, here.map((k) => [at[k]!.s, at[k]!.lateral] as const)).forEach((h, j) => { out[here[j]!] = h; });
  });
  return out;
}

export interface CoursePlace { x: number; y: number; z: number; heading: number; grade: number; bank: number }

/**
 * A frame placed on the course: by its distance along (segment + distance in it), so the car sits on the
 * road as drawn (the frames' own top-view positions are a coarse step-by-step sum), moved sideways by the
 * driver's distance off the line and turned by the sideslip (handling).
 */
export function placeOnCourse(points: CoursePoint[], segStart: number[], f: Pick<PlaybackFrame, 'segment' | 's' | 'grade' | 'bank' | 'handling'>): CoursePlace {
  const d = (segStart[f.segment] ?? 0) + f.s;
  let lo = 0, hi = points.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (points[m]!.total <= d) lo = m; else hi = m - 1; }
  const a = points[lo]!, b = points[Math.min(points.length - 1, lo + 1)]!;
  const u = b.total > a.total ? Math.min(1, Math.max(0, (d - a.total) / (b.total - a.total))) : 0;
  const L = (p: number, q: number) => p + (q - p) * u;
  const heading = L(a.heading, b.heading);
  const off = f.handling?.pathError ?? 0;
  return {
    x: L(a.x, b.x) - off * Math.sin(heading), y: L(a.y, b.y) + off * Math.cos(heading), z: L(a.z, b.z),
    heading: heading - ((f.handling?.sideslip ?? 0) * Math.PI) / 180, grade: f.grade, bank: f.bank,
  };
}
