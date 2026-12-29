/**
 * Pre-computed corner kinematics (L6).
 *
 * A corner has one degree of freedom (travel q) for a given rack position. The vehicle solve
 * evaluates corners thousands of times, so each corner is solved once on a grid of q and then
 * interpolated with a Catmull–Rom spline (smooth values and derivatives) — fast and accurate.
 * An optional extra point fixed to an arm (e.g. an anti-roll-bar drop-link mount) is tracked too.
 */
import type { Vec3 } from '../math/vec3';
import { call, Kept, type Sent } from '../../sim/engine';
import type { DoubleWishbone } from '../suspension/doubleWishbone';

export interface CornerSampleAt {
  /** Wheel center, rigid contact point and unit spin axis (corner frame). */
  wc: Vec3;
  cp: Vec3;
  axis: Vec3;
  /** Spring mount-to-mount length (NaN if no spring). */
  L: number;
  /** Tracked extra point (corner frame), or the wheel center if none was given. */
  ex: Vec3;
  /** Derivatives with respect to q (per mm of wheel-center travel). */
  dwc: Vec3;
  /** Path of the lowest point of the wheel (slides around the tire as it rises / tilts). */
  dcp: Vec3;
  /**
   * Velocity (per mm of travel) of the material point of the wheel/upright that is touching the
   * ground. This — not the lowest-point path — is what the tire forces do virtual work through.
   */
  dcpm: Vec3;
  dL: number;
  dex: Vec3;
}

export interface TrackedPoint {
  /** An arm, the upright, the rocker, or a custom linkage's body. */
  body: string;
  /** Design position, corner frame. */
  point: Vec3;
}

/** What the engine says of a table it made. */
export interface TableMade { id: number; lo: number; hi: number; /** Makes it again (its new number) after the engine was started anew. */ again?: () => number }

/** A corner's movement, tabulated in the engine (sim/src/vehicle/corner_table.rs). */
export class CornerTable {
  readonly lo: number;
  readonly hi: number;
  private readonly kept: Kept;

  /**
   * @param range wheel-center travel range to tabulate (mm); trimmed if the linkage can't reach it
   * @param n     number of grid points
   * @param extra a point on one of the moving bodies to track through travel
   */
  constructor(corner: DoubleWishbone | null, rack: number, range: [number, number], n = 41, extra?: TrackedPoint, made?: TableMade) {
    const make = () => call<TableMade>('cornerTable', [corner, rack, range, n, extra]);
    const m = made ?? make();
    this.lo = m.lo; this.hi = m.hi;
    this.kept = new Kept(m.id, made?.again ?? (() => make().id));
  }
  toJSON(): Sent { return this.kept.toJSON(); }

  /** Interpolated values and derivatives at travel q (clamped to the table range). */
  at(q: number): CornerSampleAt { return call('cornerTableAt', [this, q]); }
}
