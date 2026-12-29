/**
 * Twist-beam axle kinematics (docs/MATH.md § L1, twist beam): two trailing arms, each on a bushing, joined
 * by a cross beam that is stiff in bending and soft in torsion. Coordinates as for the solid axle.
 *
 * The usual kinematic model, with two parameters:
 *   heave θ: both arms swing together about the line through the two bushings (a lateral line), so the
 *            wheels move like plain trailing arms (no camber or toe change);
 *   twist ψ: each arm turns about the line from its bushing to the beam's shear center on the centerline
 *            (where that point is after the heave), the left by ψ and the right by −ψ (mirrored).
 * So in pure heave it is a trailing arm, in pure roll each wheel moves like a semi-trailing arm about
 * bushing → shear center: the roll center, roll camber and roll steer come from where the shear center is.
 * Inputs are the two wheel-center travels; θ and ψ are found from them (Newton, 2 × 2).
 */
import { call, keepIn, type Kept, type Sent } from '../../sim/engine';
import type { Vec3 } from '../math/vec3';
import type { AxleState, TwoTravelAxle } from './solidAxle';

export interface TwistBeamGeometry {
  readonly kind: 'twistBeam';
  /** The left wheel (x > 0): center, spin axis (outboard), rolling radius. */
  readonly wheel: { readonly center: Vec3; readonly spinAxis: Vec3; readonly radius: number; readonly width?: number };
  /** The left arm's bushing (frame end), mm. */
  readonly bushing: Vec3;
  /** The beam's shear center (on the centerline; its x is taken as 0), mm. */
  readonly shearCenter: Vec3;
  /** Left coilover: frame end, and its end on the left arm (the right mirrors). */
  readonly spring?: { readonly chassis: Vec3; readonly arm: Vec3 };
}

/** A twist-beam axle, solved in the engine (sim/src/suspension/twist_beam.rs). */
export class TwistBeam implements TwoTravelAxle {
  private readonly kept: Kept;
  constructor(readonly geometry: TwistBeamGeometry) { this.kept = keepIn('twistBeam', geometry); }
  toJSON(): Sent { return this.kept.toJSON(); }
  design(): AxleState { return this.solve({}); }
  solve(inputs: { left?: number; right?: number }): AxleState { return call('twistBeamSolve', [this, inputs]); }
}
