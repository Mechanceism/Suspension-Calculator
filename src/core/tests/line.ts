/**
 * Round 13, O3: the planned line — where across the track the car's center goes, as an offset n (m, + = left) from
 * the road's center every ≈ 1 m over the whole test.
 *
 * The line is the one with the least curvature (outside – apex – outside, not the shortest), plus a term on how fast
 * its curvature changes (the car can't yaw at once: gate reversals are smoothed), within the track less the car's
 * width and a small margin for the driver's error:
 *
 *   minimise  ∫ κ² ds  +  L_r² ∫ (dκ/ds)² ds  +  w_d · (the line's length)  +  ε ∫ n² ds
 *   over n(s), −h ≤ n ≤ h,  h = room − max(margin, 0.35 room),  room = (track − car width) / 2,  n(0) = 0 (the car
 *   starts on the center; O8b: at least 0.45 m or 35 % of the room off the track's edges, LINE_MARGIN / LINE_MARGIN_SHARE),
 *
 * on points ds apart, the line's curvature at each the exact one through it and its two neighbours (Menger: 2 sin of
 * the turn ÷ the chord), and its length ≈ ∫ (1 − κ₀ n + ½ n′²) ds. Gauss–Newton: each curvature linearised in its three
 * offsets at the line so far makes a quadratic problem with box bounds, its matrix banded (3 either side: the change of
 * κ spans four points); solved, then again from the new line until it moves less than 2 mm (a few times). (Tried first:
 * second differences of the points, which also count the points bunching up on the inside of a turn; then the
 * curvature linearised once at the road's center, κ ≈ κ₀ + n″ + κ₀² n, which leaves out n′² — 15–40 % too much
 * curvature where the line crosses the track at a slope of 0.3–0.5. Both kept the line off the apex.) Each is solved by ADMM (one banded factorisation of H + ρI,
 * then cheap steps), finished by an active set from its answer: the free offsets by a banded Cholesky solve with the
 * others at their bounds, ones past a bound clamped, ones whose gradient points into the box released.
 */
import { engine } from '../../sim/engine';
import type { SurfaceSegment } from './surface';
import type { CheckProfile } from './checks';

export type LineSegment = SurfaceSegment & { trackWidth?: number; checks?: CheckProfile };

export interface LineOptions {
  /** The car's width over its tires (track + widest tire), m. */
  carWidth: number;
  /** In an optimize run, the car's width as the run started (the lane where no track width is set), m. */
  laneCar?: number;
  /** Kept inside the track's edges for the driver's error, m (default LINE_MARGIN)… */
  margin?: number;
  /** … and at least this share of the room either side (default LINE_MARGIN_SHARE; 0: the margin only). */
  marginShare?: number;
  /** O5: the share per segment, where given (the ladder's gentler line in a segment the car can't hold it in). */
  shares?: (number | undefined)[];
  /**
   * O5: where the apex goes — the curvature weighed 1 + apex·u along each turn (u from −1 at its entry to +1 at its exit):
   * > 0 straightens the exit (a later apex, earlier on the throttle), < 0 the entry (an earlier apex). Default 0.
   */
  apex?: number;
  /** The length over which a change of curvature is weighed like curvature, m (default LINE_RATE_LENGTH). */
  rateLength?: number;
  /** Weight on the line's length (0 = least curvature only; O5's variants). */
  distWeight?: number;
  /** Spacing of the points along the road, m (default 1; longer courses use more, at most 2000 points). */
  step?: number;
}

export interface PlannedLine {
  /** Distance along the road from the start, m, of each point. */
  total: number[];
  /** The segment and the distance along it of each point. */
  segment: number[];
  s: number[];
  /** The offset from the road's center (m, + = left), and the most it may be either way (m). */
  n: number[];
  half: number[];
  /** The line's points (top view, m), heading (rad) and curvature (1/m, + = left). */
  x: number[];
  y: number[];
  heading: number[];
  k: number[];
  /** The road center's curvature at each point (1/m). */
  k0: number[];
  /** The line's length per metre of road from each point to the next (the last: the one before), for the planner (O4). */
  stretch: number[];
  /** How many active-set rounds the solve took (a check). */
  rounds: number;
}

/** The planned line for a test's segments and a car. */
export const plannedLine: (segs: LineSegment[], o: LineOptions) => PlannedLine = engine('plannedLine');

/** The line's offset (m) and curvature (1/m) at a distance along the road (linear between its points). */
export const lineAt: (line: PlannedLine, total: number) => { n: number; k: number; heading: number; stretch: number } = engine('lineAt');
