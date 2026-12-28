/**
 * Solid (beam) axle kinematics (docs/MATH.md § L1, solid axle): one rigid axle carries both wheels and is
 * located by links to the frame. Coordinates: x left of the centerline, y up, z forward from the axle line
 * (the vehicle frame shifted to this axle).
 *
 *   axle body: 6 DOF − 4 link equations (rods with ball ends, fixed lengths) = 2 DOF
 *   inputs:    left and right wheel-center travel (vertical, mm) → 2 driver equations
 *
 * Link sets that give 4 equations: 4-link (two lower trailing links + two upper links angled to locate the
 * axle sideways), 3-link + Panhard rod, or the leaf-spring equivalent (see leafLinks). Rolling the axle
 * (left up, right down) and heaving it give the roll center, roll steer, the side-view instant center and
 * the axle's wind-up (pinion angle change).
 */
import { call, engine, keepIn, type Kept, type Sent } from '../../sim/engine';
import { type Vec3, vec3 } from '../math/vec3';
import type { Poses, SolveResult } from '../solver/system';
import type { BushingStiffness, ComplianceResult } from './compliance';

export interface AxleLink {
  name: string;
  /** Frame end and axle end, mm. */
  chassis: Vec3;
  axle: Vec3;
}

export interface SolidAxleGeometry {
  readonly kind: 'solidAxle';
  /** The left wheel (x > 0): center, spin axis (outboard; static camber / toe), rolling radius. The right one mirrors it. */
  readonly wheel: { readonly center: Vec3; readonly spinAxis: Vec3; readonly radius: number; readonly width?: number };
  /** Links locating the axle: four equations in total (4-link, 3-link + Panhard, leaf equivalent). */
  readonly links: readonly AxleLink[];
  /** Coilovers / spring seats: frame end and axle end per side (left; the right mirrors unless given). */
  readonly springs?: { readonly left: { chassis: Vec3; axle: Vec3 }; readonly right?: { chassis: Vec3; axle: Vec3 } };
  /**
   * Watt's linkage (locates the axle sideways, like a Panhard rod, but its pivot moves straight up and down):
   * a bar on a pivot on the axle (turning about the car's length), its top end linked to the frame on one
   * side and its bottom end to the frame on the other.
   */
  readonly watts?: { readonly pivot: Vec3; readonly top: { chassis: Vec3; bar: Vec3 }; readonly bottom: { chassis: Vec3; bar: Vec3 } };
  /**
   * Steered axle: each wheel on a knuckle turning on a kingpin at the axle's end (left given, right
   * mirrored); a cross tie rod joins the knuckles' arms (left arm point and its mirror), and a drag link
   * runs from the steering (its frame end moves with the rack along X) to the left arm.
   */
  readonly steering?: { readonly kingpinLower: Vec3; readonly kingpinUpper: Vec3; readonly arm: Vec3; readonly dragLink: Vec3 };
}

export interface AxleInputs { left?: number; right?: number; /** Steered axle: rack travel, mm. */ rack?: number }

export interface AxleWheel { center: Vec3; spinAxis: Vec3; contact: Vec3 }

export interface AxleState {
  inputs: { left: number; right: number; rack?: number };
  solve: SolveResult;
  poses: Poses;
  left: AxleWheel;
  right: AxleWheel;
  /** Each link's axle end now. */
  links: { name: string; chassis: Vec3; axle: Vec3 }[];
  /** Spring lengths (mount to mount), mm. */
  springLength?: { left: number; right: number };
  /** The bodies carrying each wheel in `poses` (a solid axle: 'axle' for both). */
  bodies?: { left: string; right: string };
  /** Steered axle: the kingpins (lower, upper), the knuckles' arm points and the drag link's frame end, now. */
  steer?: { kingpin: { left: [Vec3, Vec3]; right: [Vec3, Vec3] }; arm: { left: Vec3; right: Vec3 }; drag: Vec3 };
  /** Twist beam: its heave and twist angles (rad) and where the shear center is now. */
  twist?: { heave: number; twist: number; shearCenter: Vec3 };
}

/** Anything solved from the two wheels' travels (a solid axle, a twist beam). */
export interface TwoTravelAxle {
  design(): AxleState;
  solve(inputs: AxleInputs, initial?: Poses): AxleState;
}

const mirror = (p: Vec3): Vec3 => vec3(-p.x, p.y, p.z);
/** A solid axle on its links, solved in the engine (sim/src/suspension/solid_axle.rs). */
export class SolidAxle implements TwoTravelAxle {
  private readonly kept: Kept;
  constructor(readonly geometry: SolidAxleGeometry) { this.kept = keepIn('solidAxle', geometry); }
  toJSON(): Sent { return this.kept.toJSON(); }

  design(): AxleState { return this.solve({}); }

  /**
   * Round 17, R9: compliance steer and camber of the left wheel (deg per kN of side force pushing it inboard, and of
   * braking) at a solved position, each link held by its rubber end bushings (half the radial rate along it, the two
   * ends in series), the wheels held at their travels and the steering held; null when the links don't locate the axle.
   */
  compliance(inputs: AxleInputs, stiff?: BushingStiffness): { lateral: ComplianceResult; braking: ComplianceResult } | null { return call('solidAxleCompliance', [this, inputs, stiff]); }

  /** Solve the axle at each wheel's travel (mm, + = up) and, for a steered axle, the rack travel. */
  solve(inputs: AxleInputs, initial?: Poses): AxleState { return call('solidAxleSolve', [this, inputs, initial]); }
}

export interface AxleCharacteristics {
  /** Per wheel: camber (+ top outboard) and toe (+ in), rad; half track (contact |x|), mm. */
  camber: { left: number; right: number };
  toe: { left: number; right: number };
  halfTrack: { left: number; right: number };
  /** Roll center height above the ground (axle rolling about it relative to the body), mm, and its lateral position (+ left). */
  rollCenterHeight: number | null;
  rollCenterX: number | null;
  /** Roll steer: the axle's yaw per degree of its roll relative to the body (deg/deg; + = steers left when the left side rises). */
  rollSteer: number;
  /** Side-view instant center of the axle in heave (y, z), and its angle from the contact patch (anti-squat / anti-dive). */
  sideViewIC: { y: number; z: number } | null;
  antiAngleContact: number;
  /** Axle wind-up: its pitch per mm of heave (deg/mm, + = top of the axle rotates forward). */
  windUp: number;
  /** Lateral shift of the axle per mm of heave (Panhard rod arc), mm/mm. */
  lateralShift: number;
}

/** Characteristics at a solved state (± h mm in roll and heave for the instant centers and rates). */
export const axleCharacteristics: (axle: SolidAxle, s: AxleState, h?: number) => AxleCharacteristics = engine('axleCharacteristics');

/** Helpers for common link sets (left side given; mirrored to the right). */
export function mirroredLinks(left: { name: string; chassis: Vec3; axle: Vec3 }[]): AxleLink[] {
  return left.flatMap((l) => [
    { name: `${l.name} (left)`, chassis: l.chassis, axle: l.axle },
    { name: `${l.name} (right)`, chassis: mirror(l.chassis), axle: mirror(l.axle) },
  ]);
}

