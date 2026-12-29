/**
 * Pre-computed solid-axle kinematics (L6): the axle solved once on a grid of left / right wheel travel and
 * interpolated with a tensor Catmull–Rom spline (smooth values and both partial derivatives).
 *
 * Each wheel's sample is given in its corner's frame (the right wheel mirrored in X, as for independent
 * corners), so the vehicle solve treats the two wheels as corners whose motion also depends on the other
 * side's travel: `dwcX`, `dcpmX`, `dLX` are the derivatives with respect to the other side's travel.
 */
import type { Vec3 } from '../math/vec3';
import { call, Kept, type Sent } from '../../sim/engine';
import type { SolidAxle } from '../suspension/solidAxle';
import { TwistBeam } from '../suspension/twistBeam';
import type { CornerSampleAt } from './cornerTable';

export interface AxleSampleAt extends CornerSampleAt {
  /** Derivatives with respect to the other side's travel (per mm). */
  dwcX: Vec3;
  dcpmX: Vec3;
  dLX: number;
  /** The tracked extra point's (e.g. a drop-link mount's) derivative with respect to the other side's travel. */
  dexX: Vec3;
}

/** What the engine says of an axle's table it made. */
export interface AxleTableMade { id: number; lo: number; hi: number; hasExtra: boolean; again?: () => number }

/** A whole axle's movement, tabulated in the engine (sim/src/vehicle/axle_table.rs). */
export class AxleTable {
  readonly lo: number;
  readonly hi: number;
  /** Whether an extra point is tracked (else `ex` is the wheel center). */
  readonly hasExtra: boolean;
  private readonly kept: Kept;

  /**
   * `extra`: a point (left side, design position) fixed to the axle (a solid axle) or to the left arm (a
   * twist beam; the right one is mirrored), tracked through both travels, e.g. a drop-link mount.
   */
  constructor(axle: SolidAxle | TwistBeam | null, range: [number, number], n = 17, rack = 0, extra?: Vec3, made?: AxleTableMade) {
    const make = () => call<AxleTableMade>(axle instanceof TwistBeam ? 'beamTable' : 'axleTable', [axle, range, n, rack, extra]);
    const m = made ?? make();
    this.lo = m.lo; this.hi = m.hi; this.hasExtra = m.hasExtra;
    this.kept = new Kept(m.id, made?.again ?? (() => make().id));
  }
  toJSON(): Sent { return this.kept.toJSON(); }

  /** One wheel at its own travel and the other side's (clamped to the grid). */
  at(side: 'L' | 'R', qSelf: number, qOther: number): AxleSampleAt { return call('axleTableAt', [this, side, qSelf, qOther]); }
}

/** A one-travel view of an axle wheel (other side held at the same travel): for limits and quick looks. */
export class AxleCornerTable {
  constructor(readonly axle: AxleTable, readonly side: 'L' | 'R') {}
  get lo() { return this.axle.lo; }
  get hi() { return this.axle.hi; }
  at(q: number): CornerSampleAt { return this.axle.at(this.side, q, q); }
}
