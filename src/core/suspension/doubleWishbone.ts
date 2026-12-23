/**
 * Corner kinematics (L1): double wishbone (SLA), MacPherson strut and five-link multilink, all built from
 * the same relations (docs/MATH.md § L1).
 *
 * Double wishbone:
 * Bodies: chassis (fixed), rack (fixed, positioned by rack travel), UCA, LCA, upright.
 * Relations:
 *   UCA ↔ chassis   revolute about UCA_Fwd–UCA_Aft         5 eq
 *   LCA ↔ chassis   revolute about LCA_Fwd–LCA_Aft         5 eq
 *   UCA ↔ upright   ball joint at UCA_Out                  3 eq
 *   LCA ↔ upright   ball joint at LCA_Out                  3 eq
 *   tie rod         fixed length TR_In (rack) → TR_Out     1 eq
 *   travel driver   wheel center / contact patch / arm angle  1 eq
 *                                                     total 18 = 3 free bodies × 6
 *
 * MacPherson strut (bodies: chassis, rack, LCA, upright with the strut tube):
 *   LCA ↔ chassis revolute 5 · LCA ↔ upright ball joint 3 · strut axis (on the upright) through the
 *   top mount (chassis) 2 · tie rod 1 · travel 1                                 total 12 = 2 × 6
 *   The steering axis runs from the lower ball joint to the top mount.
 * Multilink, five links (bodies: chassis, rack, upright): each link is a rod with ball ends between a
 *   chassis point and an upright point (upper front, upper rear, lower front, lower rear, tie rod / toe
 *   link) 5 · travel 1                                                             total 6 = 1 × 6
 *   A double wishbone is the special case where each pair of links meets at one ball joint. The
 *   steering axis is virtual: through the points where each pair of links passes closest.
 *
 * Single arm (bodies: chassis, rack, arm, upright): the knuckle rides on the arm, turning only on a kingpin
 *   fixed to the arm (UCA_Out top, LCA_Out bottom); the arm pivots on the frame (LCA_Fwd – LCA_Aft):
 *   arm revolute 5 · kingpin revolute 5 · tie rod 1 · travel 1                      total 12 = 2 × 6
 *   The suspension's instant axis is the arm's pivot line. Pivot line along the car = swing arm (long-
 *   travel trophy-truck style), across it = trailing arm, angled = semi-trailing.
 * Twist beam (bodies: chassis, rack, the arm = the upright): the hub is fixed to its trailing arm. As a
 *   corner (both wheels in heave) the arm swings about the line through the two bushings (LCA_Fwd and its
 *   mirror): revolute 5 · travel 1 = 6. In roll each arm turns about the line from its bushing to the
 *   beam's shear center (LCA_Aft, on the centerline): the whole axle is a TwistBeam (two travels), which
 *   the car uses. The beam's twist stiffness is the axle's anti-roll bar.
 * No suspension (rigid; bodies: chassis, a "carrier" that only takes the travel input as a vertical shift,
 *   rack, upright): the upright turns on a fixed kingpin (UCA_Out top, LCA_Out bottom) for steering:
 *   revolute 5 · tie rod 1 = 6. Travel lifts the whole corner straight up (no camber or toe change); the
 *   vehicle and ride models hold a rigid corner's travel at 0, so only the tire is compliant.
 *
 * Pushrod / pullrod + rocker (any type but MacPherson and rigid): a rocker body on a frame pivot axis
 *   (revolute 5) and a pushrod of fixed length from an arm / the knuckle to the rocker (1) = 6, so it adds
 *   no freedom; the spring / damper then runs from the rocker to the frame.
 *
 * Pivot axes are NOT assumed parallel to Z and ball joints are NOT assumed centered between pivots.
 * Steering jacking is not a separate formula: moving the rack rotates the upright about the
 * UBJ–LBJ line and the solve produces the height change directly.
 */
import {
  type Vec3, vec3, add, sub, scale, length, normalize, rejectFrom, Y_AXIS, X_AXIS, distance as dist,
} from '../math/vec3';
import { mulVec, transpose, fromAxisAngle, type Mat3 } from '../math/mat3';
import { TwistBeam, type TwistBeamGeometry } from './twistBeam';
import { centerLinkPose, type CenterLinkGeometry } from './steering';
import { complianceOf, DEFAULT_BUSHING, type Bushing, type BushingStiffness, type ComplianceResult } from './compliance';
import { jointForces, partsOf, worstDirections, RATED_CASES, hingeForces, jointLoad, legLoad, nearerLeg, linkForce, type PartForce, type JointForce, type LegMount } from './partForces';
import { loadSize, type PartLoad } from './strength';
import { buildCustom, customOrigin, customProblems, movingBodies, screwBetween, type CustomLinkage, type CustomJoint } from './customLinkage';
import { SolidAxle, axleCharacteristics, mirroredLinks, type SolidAxleGeometry, type AxleState, type AxleCharacteristics } from './solidAxle';
import {
  ConstraintSystem, PoseContext, type Poses, type SolveResult, type PointRef,
  coincident, fixedDistance, revolute, coordinate, hingeAngle, pointOnLine,
} from '../solver/system';

/** Suspension type of a corner. */
export type SuspensionKind = 'doubleWishbone' | 'macpherson' | 'multilink' | 'singleArm' | 'twistBeam' | 'beam4' | 'beam3' | 'beamWatts' | 'beamLeaf' | 'rigid' | 'custom';
export const SUSPENSION_KINDS: SuspensionKind[] = ['doubleWishbone', 'macpherson', 'multilink', 'singleArm', 'twistBeam', 'beam4', 'beam3', 'beamWatts', 'beamLeaf', 'rigid', 'custom'];
/** Solid (beam) axle types: one design spans the whole axle (both wheels). */
export const isBeam = (k: SuspensionKind | undefined) => k === 'beam4' || k === 'beam3' || k === 'beamWatts' || k === 'beamLeaf';
/** Types with one axle under both wheels (the solid axles, the twist beam): left and right share that part, so they share one design. */
export const isOneAxle = (k: SuspensionKind | undefined) => isBeam(k) || k === 'twistBeam';
export const SUSPENSION_LABELS: Record<SuspensionKind, string> = {
  doubleWishbone: 'Double wishbone (SLA)', macpherson: 'MacPherson strut', multilink: 'Multilink (5 links)',
  singleArm: 'Single arm (swing / trailing arm, knuckle on the arm)',
  custom: 'Custom linkage (your own bodies and joints)',
  twistBeam: 'Twist beam (trailing arms on a twisting beam)',
  beam4: 'Solid axle, 4-link', beam3: 'Solid axle, 3-link + Panhard rod', beamWatts: "Solid axle, 3-link + Watt's linkage", beamLeaf: 'Solid axle on leaf springs', rigid: 'No suspension (rigid, e.g. a kart)',
};

export interface ArmPoints {
  /** Forward inboard pivot (larger Z). */
  readonly fwd: Vec3;
  /** Rearward inboard pivot (smaller Z). */
  readonly aft: Vec3;
  /** Outboard ball joint (multilink: the front link's upright end). */
  readonly out: Vec3;
  /** Multilink only: the rear link's upright end (the two links of a pair no longer share a ball joint). */
  readonly out2?: Vec3;
}

/**
 * Geometry of one corner, any type (`kind`, default double wishbone). The point names are shared:
 * MacPherson uses the lower arm, tie rod, wheel and the damper as the strut (the upper arm is ignored); multilink uses
 * both arms' pivots as the chassis ends of four links, with `out` / `out2` as their upright ends.
 */
export interface DoubleWishboneGeometry {
  readonly kind?: SuspensionKind;
  readonly uca: ArmPoints;
  readonly lca: ArmPoints;
  readonly tieRod: { readonly inner: Vec3; readonly outer: Vec3 };
  readonly wheel: {
    readonly center: Vec3;
    /** Spin axis direction, pointing outboard. Need not be unit length. */
    readonly spinAxis: Vec3;
    /** Rolling radius used for the kinematic (rigid) contact point. */
    readonly radius: number;
    /** Tire section width (display; used by the tire layer later). */
    readonly width?: number;
  };
  /** Direction TR_In moves for positive rack travel. Default +X (outboard). */
  readonly rackAxis?: Vec3;
  /**
   * Steering mechanism: a rack (TR_In slides along rackAxis by the rack input, mm; default) or a steering
   * arm / plate (TR_In swings about the axis pivot1 → pivot2 by the input in degrees): an ATV-style plate
   * on the steering column, or a pitman / idler arm driving a center link (each inner joint then moves on
   * the arm's circle).
   */
  readonly steering?: { readonly kind: 'rack' } | { readonly kind: 'arm'; readonly pivot1: Vec3; readonly pivot2: Vec3 } | ({ readonly kind: 'centerLink' } & CenterLinkGeometry);
  /**
   * Pushrod (or pullrod) and rocker: the rocker pivots on the frame axis pivot1 → pivot2; the pushrod
   * runs from `pushrodLower` (on `pushrodBody`) to `pushrodUpper` (on the rocker). The damper's armPoint
   * is then on the rocker (damper.arm = 'rocker').
   */
  /** Solid axle, 3-link: the Panhard rod (frame end — usually on the other side — and axle end). */
  readonly panhard?: { readonly chassis: Vec3; readonly axle: Vec3 };
  /**
   * Solid axle: steered (kingpins on the axle ends: UCA_Out2 top, LCA_Out2 bottom; the knuckle arm TR_Out
   * joined across by a cross tie rod; a drag link from TR_In, moved by the rack).
   */
  readonly steeredAxle?: boolean;
  /** Custom linkage: its bodies and joints (the knuckle is the upright). */
  readonly custom?: CustomLinkage;
  readonly rocker?: {
    readonly pivot1: Vec3; readonly pivot2: Vec3;
    readonly pushrodBody: MountBody; readonly pushrodLower: Vec3; readonly pushrodUpper: Vec3;
  };
  /**
   * Optional spring/damper: chassis mount and a mount on an arm, the upright or the rocker. MacPherson:
   * required, it is the strut (chassis = the top mount, armPoint = a point on the strut axis fixed to the upright).
   */
  readonly damper?: { readonly chassis: Vec3; readonly arm: MountBody; readonly armPoint: Vec3 };
}

/** Any corner type's geometry. */
export type CornerGeometry = DoubleWishboneGeometry;
/** Moving body a mount is fixed to. */
export type MountBody = 'uca' | 'lca' | 'upright' | 'rocker';
export const kindOf = (g: DoubleWishboneGeometry): SuspensionKind => g.kind ?? 'doubleWishbone';
/** MacPherson strut: top mount and its point on the upright (the damper's two mounts). */
export const strutOf = (g: DoubleWishboneGeometry): { top: Vec3; lower: Vec3 } | null =>
  (g.damper ? { top: g.damper.chassis, lower: g.damper.armPoint } : null);

/**
 * How suspension travel is prescribed.
 * - wheelCenter:   wheel center Y = design Y + travel (mm)
 * - contactPatch:  rigid-tire contact point Y = design Y + travel (mm)
 * - lowerArmAngle: LCA rotation about its pivot axis = armAngle (rad, + = ball joint up)
 */
export type TravelDriver = 'wheelCenter' | 'contactPatch' | 'lowerArmAngle';

export interface CornerInputs {
  /** Bump-positive travel, mm (wheelCenter / contactPatch drivers). */
  readonly travel?: number;
  /** LCA angle, rad (lowerArmAngle driver). */
  readonly armAngle?: number;
  /** Rack travel, mm along rackAxis. */
  readonly rack?: number;
  readonly driver?: TravelDriver;
}

export interface CornerPoints {
  ucaFwd: Vec3; ucaAft: Vec3; ucaOut: Vec3;
  lcaFwd: Vec3; lcaAft: Vec3; lcaOut: Vec3;
  trInner: Vec3; trOuter: Vec3;
  wheelCenter: Vec3;
  /** Rigid-tire contact point (lowest point of the wheel center-plane circle). */
  contact: Vec3;
  damperChassis?: Vec3;
  damperArm?: Vec3;
  /** Steering (kingpin) axis: lower and upper points (ball joints; MacPherson: LBJ and top mount; multilink: virtual pivots). */
  steerLower: Vec3;
  steerUpper: Vec3;
  /** Multilink: the rear links' upright ends. */
  ucaOut2?: Vec3;
  lcaOut2?: Vec3;
  /** MacPherson: strut top mount (chassis) and the strut's point on the upright. */
  strutTop?: Vec3;
  /** Center-link steering: the pitman arm's end, the idler arm's pivot axis and end, now. */
  pitmanEnd?: Vec3;
  idlerPivot1?: Vec3;
  idlerPivot2?: Vec3;
  idlerEnd?: Vec3;
  /** Custom linkage: two points on the instant axis in travel, and each joint's points now (for drawing). */
  axisA?: Vec3;
  axisB?: Vec3;
  /** Custom linkage: the knuckle's small motion in travel (rotation ω, velocity v of the origin; up to scale). */
  travelTwist?: { w: Vec3; v: Vec3 };
  customJoints?: { id: string; kind: CustomJoint['kind']; name: string; a: string; b: string; pts: Vec3[] }[];
  strutLower?: Vec3;
  /** Steering-arm mechanism: its pivot axis (frame). */
  steerPivot1?: Vec3;
  steerPivot2?: Vec3;
  /** Solid axle: the Panhard rod's ends now, and the right wheel's center (the axle's other end). */
  panhardChassis?: Vec3;
  panhardAxle?: Vec3;
  /** Solid axle: Watt's linkage (top link, bottom link, bar), and a steered axle's cross tie rod (left → right arm). */
  wattsLinks?: [Vec3, Vec3][];
  crossTieRod?: [Vec3, Vec3];
  axleRight?: Vec3;
  /**
   * Solid axle: the axle's two ends (on the axle, at the wheel centers' design positions: this corner's,
   * then the other's). Twist beam: the cross beam's ends on this arm and on the other one.
   */
  axleEnds?: [Vec3, Vec3];
  /** Leaf springs: the front eye and rear shackle (frame), for drawing. */
  leafEye?: Vec3;
  leafShackle?: Vec3;
  /** Rocker layout: the rocker's pivot axis (frame) and the pushrod's two ends. */
  rockerPivot1?: Vec3;
  rockerPivot2?: Vec3;
  pushrodLower?: Vec3;
  pushrodUpper?: Vec3;
}

/** Round 17, R10: a part's strength: the least tire force that breaks it (× the corner's static load), which way (unit, the corner's frame: x outboard, y up, z forward) and where the part is. */
export interface PartStrength { part: string; multiple: number; dir: Vec3; at: Vec3 | null }

export interface CornerState {
  readonly kind: SuspensionKind;
  /** Solid axle: the whole axle's state and characteristics (the corner shows its left wheel in heave). */
  readonly axle?: { state: AxleState; chars: AxleCharacteristics };
  readonly inputs: Required<CornerInputs>;
  readonly solve: SolveResult;
  readonly poses: Poses;
  readonly points: CornerPoints;
  /** Unit spin axis, outboard. */
  readonly spinAxis: Vec3;
}

/**
 * Outboard spin axis for a static camber and toe (radians; + camber = top outboard, + toe = toe-in).
 * Inverse of the camber/toe definitions in characteristics.ts.
 */
export const spinAxisFromCamberToe = (camber: number, toe: number): Vec3 => ({
  x: Math.cos(camber) * Math.cos(toe),
  y: -Math.sin(camber),
  z: Math.cos(camber) * Math.sin(toe),
});

const centroid = (...pts: Vec3[]): Vec3 => scale(pts.reduce((a, b) => add(a, b)), 1 / pts.length);

/** A right corner's state given in the vehicle frame, mirrored in X into the corner's own frame. */
function mirrorState(s: CornerState): CornerState {
  const m = (v: Vec3) => vec3(-v.x, v.y, v.z);
  const mp = (v: unknown): unknown => Array.isArray(v) ? v.map(mp) : v && typeof v === 'object' && 'x' in v && 'y' in v && 'z' in v ? m(v as Vec3) : v;
  const points = Object.fromEntries(Object.entries(s.points).map(([k, v]) => [k, mp(v)])) as unknown as CornerPoints;
  // A pose seen in the mirror: position mirrored, rotation M R M (M = diag(−1, 1, 1)).
  const poses = Object.fromEntries(Object.entries(s.poses).map(([k, p]) => {
    const r = p.rotation;
    return [k, { position: m(p.position), rotation: [r[0], -r[1], -r[2], -r[3], r[4], r[5], -r[6], r[7], r[8]] as Mat3 }];
  })) as Poses;
  return { ...s, points, poses, spinAxis: m(s.spinAxis) };
}

/** An axle's characteristics seen from its right wheel (mirrored: the sides swap, lateral positions flip). */
function mirrorAxleChars(c: AxleCharacteristics): AxleCharacteristics {
  const swap = <T>(o: { left: T; right: T }) => ({ left: o.right, right: o.left });
  return { ...c, camber: swap(c.camber), toe: swap(c.toe), halfTrack: swap(c.halfTrack), rollCenterX: c.rollCenterX === null ? null : -c.rollCenterX };
}

/** Rigid-tire contact point: lowest point of the circle of `radius` in the wheel plane. */
export function contactPoint(center: Vec3, spinAxisUnit: Vec3, radius: number): Vec3 {
  const down = normalize(rejectFrom(Y_AXIS, spinAxisUnit));
  return sub(center, scale(down, radius));
}

export class DoubleWishbone {
  readonly rackAxis: Vec3;
  readonly kind: SuspensionKind;
  /** Moving bodies of this type (a mount on a body it doesn't have goes on the upright). */
  readonly bodies: MountBody[];
  private readonly spinAxisDesign: Vec3;

  /** Solid axle types: the axle itself. */
  readonly solidAxle: SolidAxle | null = null;
  /** Twist beam: the whole axle (two travels). */
  readonly twistBeam: TwistBeam | null = null;

  constructor(readonly geometry: DoubleWishboneGeometry) {
    this.rackAxis = normalize(geometry.rackAxis ?? X_AXIS);
    this.spinAxisDesign = normalize(geometry.wheel.spinAxis);
    this.kind = kindOf(geometry);
    if (isBeam(this.kind)) {
      this.bodies = ['upright'];
      this.solidAxle = new SolidAxle(solidAxleOf(geometry));
      return;
    }
    if (this.kind === 'custom') {
      const c = geometry.custom;
      if (!c) throw new Error('Custom linkage: no bodies or joints given');
      const problems = customProblems(c);
      if (problems.length) throw new Error(`Custom linkage: ${problems[0]}`);
      if (geometry.rocker) throw new Error('Custom linkage: build the rocker into the linkage instead (no separate pushrod and rocker layout here)');
      this.bodies = movingBodies(c) as MountBody[];
      return;
    }
    const sa = geometry.steering;
    if (sa?.kind === 'arm' && dist(sa.pivot1, sa.pivot2) < 1e-6) throw new Error('Degenerate geometry: steering arm pivot axis points coincide');
    if (sa?.kind === 'centerLink') {
      if (dist(sa.pivot1, sa.pivot2) < 1e-6) throw new Error('Degenerate geometry: the pitman arm pivot axis points coincide');
      if (dist(sa.idlerPivot1, sa.idlerPivot2) < 1e-6) throw new Error('Degenerate geometry: the idler arm pivot axis points coincide');
      if (dist(sa.pitmanEnd, sa.idlerEnd) < 1e-6) throw new Error('Degenerate geometry: the center link ends coincide');
    }
    const rk = geometry.rocker;
    if (rk) {
      if (this.kind === 'macpherson' || this.kind === 'rigid') throw new Error('A pushrod and rocker needs an arm or knuckle to push from (not a MacPherson strut or a rigid corner)');
      if (dist(rk.pivot1, rk.pivot2) < 1e-6) throw new Error('Degenerate geometry: rocker pivot axis points coincide');
      if (dist(rk.pushrodLower, rk.pushrodUpper) < 1e-6) throw new Error('Degenerate geometry: pushrod ends coincide');
    }
    this.bodies = this.kind === 'doubleWishbone' ? ['uca', 'lca', 'upright'] : this.kind === 'macpherson' || this.kind === 'singleArm' ? ['lca', 'upright'] : ['upright'];
    if (this.kind === 'twistBeam') {
      this.bodies = ['upright'];
      this.twistBeam = new TwistBeam(twistBeamOf(geometry));
      if (dist(geometry.lca.fwd, geometry.lca.aft) < 1e-6) throw new Error('Degenerate geometry: the arm bushing and the beam shear center coincide');
      return;
    }
    if (this.kind === 'singleArm') {
      const g = geometry;
      for (const [label, a, b] of [['arm pivots', g.lca.fwd, g.lca.aft], ['kingpin top and bottom', g.uca.out, g.lca.out], ['tie rod', g.tieRod.inner, g.tieRod.outer]] as const) {
        if (dist(a, b) < 1e-6) throw new Error(`Degenerate geometry: ${label} coincide`);
      }
      return;
    }
    if (this.kind === 'rigid') {
      if (dist(geometry.uca.out, geometry.lca.out) < 1e-6) throw new Error('Degenerate geometry: kingpin top and bottom coincide');
      if (dist(geometry.tieRod.inner, geometry.tieRod.outer) < 1e-6) throw new Error('Degenerate geometry: tie rod coincide');
      return;
    }
    const g = geometry;
    const pairs: [string, Vec3, Vec3][] = [['tie rod', g.tieRod.inner, g.tieRod.outer], ['LCA pivots', g.lca.fwd, g.lca.aft]];
    if (this.kind === 'doubleWishbone') pairs.push(['UCA pivots', g.uca.fwd, g.uca.aft], ['ball joints', g.uca.out, g.lca.out]);
    if (this.kind === 'macpherson') {
      const st = strutOf(g);
      if (!st) throw new Error('MacPherson strut: the strut (damper) top mount and lower point are missing');
      pairs.push(['strut points', st.top, st.lower], ['lower ball joint and strut top', g.lca.out, st.top]);
    }
    if (this.kind === 'multilink') {
      const l = multiLinks(g);
      for (const k of l) pairs.push([`${k.name} link ends`, k.chassis, k.upright]);
      pairs.push(['upper links', g.uca.fwd, g.uca.aft]);
    }
    for (const [label, a, b] of pairs) {
      if (dist(a, b) < 1e-6) throw new Error(`Degenerate geometry: ${label} coincide`);
    }
  }

  /** Body origin (design coordinates) of a moving body. */
  private originOf(body: MountBody): Vec3 {
    const g = this.geometry;
    if (this.kind === 'custom' && g.custom) return customOrigin(g.custom, body, g.wheel.center);
    if (body === 'rocker' && g.rocker) return centroid(g.rocker.pivot1, g.rocker.pivot2, g.rocker.pushrodUpper, ...(g.damper ? [g.damper.armPoint] : []));
    if (body === 'uca') return centroid(g.uca.fwd, g.uca.aft, g.uca.out);
    if (body === 'lca') return centroid(g.lca.fwd, g.lca.aft, g.lca.out);
    if (this.kind === 'macpherson') return centroid(g.lca.out, strutOf(g)!.lower, g.tieRod.outer, g.wheel.center);
    if (this.kind === 'multilink') return centroid(g.uca.out, g.uca.out2 ?? g.uca.out, g.lca.out, g.lca.out2 ?? g.lca.out, g.tieRod.outer, g.wheel.center);
    if (this.kind === 'twistBeam') return centroid(g.lca.fwd, g.lca.out, g.wheel.center);
    return centroid(g.uca.out, g.lca.out, g.tieRod.outer, g.wheel.center);
  }

  /** The body a mount ends up on for this type (the upright when this type has no such arm). */
  mountBody(body: MountBody): MountBody {
    if (body === 'rocker') return this.geometry.rocker ? 'rocker' : 'upright';
    return this.bodies.includes(body) ? body : 'upright';
  }

  /**
   * Where a point fixed to one of the moving bodies (given at its design position) is in a solved
   * state — e.g. an anti-roll-bar drop-link mount on the lower arm.
   */
  pointOn(state: CornerState, body: MountBody, designPoint: Vec3): Vec3 {
    const b = this.mountBody(body);
    return new PoseContext(state.poses).world({ body: b, local: sub(designPoint, this.originOf(b)) });
  }

  /** Inverse of pointOn: the design position of the body point that is at `worldPoint` in `state`. */
  designPointOf(state: CornerState, body: MountBody, worldPoint: Vec3): Vec3 {
    const b = this.mountBody(body);
    const pose = state.poses[b]!;
    return add(this.originOf(b), mulVec(transpose(pose.rotation), sub(worldPoint, pose.position)));
  }

  /** Design (static) state: all inputs zero. */
  design(): CornerState {
    return this.solve({});
  }

  solve(inputs: CornerInputs, initial?: Poses, internal = false): CornerState {
    const full: Required<CornerInputs> = {
      travel: inputs.travel ?? 0,
      armAngle: inputs.armAngle ?? 0,
      rack: inputs.rack ?? 0,
      // A custom linkage has no lower arm of its own to drive by angle.
      driver: this.kind === 'custom' && inputs.driver === 'lowerArmAngle' ? 'wheelCenter' : inputs.driver ?? 'wheelCenter',
    };
    if (this.solidAxle) return this.solveBeam(full, initial);
    const { sys, refs } = this.build(full);
    const start: Poses = { ...sys.designPoses(), ...(initial ?? {}) };
    // Fixed bodies always take their input-driven pose.
    const st = this.geometry.steering;
    if (st?.kind === 'arm') {
      // The steering arm turns by the input (degrees) about its pivot axis; the inner joint rides on it.
      const R = fromAxisAngle(normalize(sub(st.pivot2, st.pivot1)), (full.rack * Math.PI) / 180);
      const o = sys.getBody('rack').origin;
      start.rack = { position: add(st.pivot1, mulVec(R, sub(o, st.pivot1))), rotation: R };
    } else if (st?.kind === 'centerLink') {
      // The pitman arm turns by the input (degrees); the center link (carrying the inner joint) follows it and the idler.
      const cl = centerLinkPose(st, full.rack);
      const o = sys.getBody('rack').origin;
      start.rack = cl ? { position: add(cl.A, mulVec(cl.R, sub(o, cl.A0))), rotation: cl.R } : sys.designPoses().rack!;
    } else {
      start.rack = {
        position: add(sys.getBody('rack').origin, scale(this.rackAxis, full.rack)),
        rotation: sys.designPoses().rack!.rotation,
      };
    }
    start.chassis = sys.designPoses().chassis!;
    if (this.kind === 'rigid') {
      // The whole corner shifts up by the travel; the rack goes with it (nothing moves relative to the frame).
      const up = { x: 0, y: full.travel, z: 0 };
      start.carrier = { position: add(sys.getBody('carrier').origin, up), rotation: sys.designPoses().carrier!.rotation };
      start.rack = { ...start.rack, position: add(start.rack.position, up) };
    }
    const result = sys.solve(start);
    const ctx = new PoseContext(result.poses);
    const spinAxis = normalize(ctx.direction('upright', this.spinAxisDesign));
    const wheelCenter = ctx.world(refs.wheelCenter);
    const g = this.geometry;
    const ucaOut = ctx.world(refs.ucaOut), lcaOut = ctx.world(refs.lcaOut);
    const points: CornerPoints = {
      ucaFwd: g.uca.fwd, ucaAft: g.uca.aft, ucaOut,
      lcaFwd: g.lca.fwd, lcaAft: g.lca.aft, lcaOut,
      trInner: ctx.world(refs.trInner), trOuter: ctx.world(refs.trOuter),
      wheelCenter,
      contact: contactPoint(wheelCenter, spinAxis, g.wheel.radius),
      steerLower: lcaOut, steerUpper: ucaOut,
    };
    if (this.kind === 'macpherson') {
      points.strutTop = strutOf(g)!.top;
      points.strutLower = ctx.world(refs.strutLower!);
      points.steerUpper = points.strutTop;
    }
    if (this.kind === 'twistBeam') {
      // No steering: a vertical line through the wheel. The shear center moves with the arms in heave.
      points.steerLower = points.contact; points.steerUpper = add(wheelCenter, scale(Y_AXIS, 100));
      points.lcaAft = ctx.world({ body: 'upright', local: sub(g.lca.aft, this.originOf('upright')) });
    }
    if (this.kind === 'multilink') {
      points.ucaOut2 = ctx.world(refs.ucaOut2!);
      points.lcaOut2 = ctx.world(refs.lcaOut2!);
      points.steerUpper = virtualPivot(g.uca.fwd, ucaOut, g.uca.aft, points.ucaOut2);
      points.steerLower = virtualPivot(g.lca.fwd, lcaOut, g.lca.aft, points.lcaOut2);
    }
    if (refs.damperArm && g.damper) {
      points.damperChassis = g.damper.chassis;
      points.damperArm = ctx.world(refs.damperArm);
    }
    if (g.steering?.kind === 'arm') { points.steerPivot1 = g.steering.pivot1; points.steerPivot2 = g.steering.pivot2; }
    if (g.steering?.kind === 'centerLink') {
      // The pitman and idler axes (fixed) and the center link's two ends now.
      const st = g.steering, rk = result.poses.rack!;
      const on = (x: Vec3) => add(rk.position, mulVec(rk.rotation, sub(x, sys.getBody('rack').origin)));
      points.steerPivot1 = st.pivot1; points.steerPivot2 = st.pivot2;
      points.pitmanEnd = on(st.pitmanEnd); points.idlerEnd = on(st.idlerEnd);
      points.idlerPivot1 = st.idlerPivot1; points.idlerPivot2 = st.idlerPivot2;
    }
    if (g.rocker && refs.pushrodLower && refs.pushrodUpper) {
      points.rockerPivot1 = g.rocker.pivot1;
      points.rockerPivot2 = g.rocker.pivot2;
      points.pushrodLower = ctx.world(refs.pushrodLower);
      points.pushrodUpper = ctx.world(refs.pushrodUpper);
    }
    if (this.kind === 'custom' && !internal) this.customAxes(full, result.poses, points, sys, ctx);
    return { kind: this.kind, inputs: full, solve: result, poses: result.poses, points, spinAxis };
  }

  /**
   * Custom linkage: the instant axis (the knuckle's screw axis for a little more travel) and the steering
   * axis (its screw axis for a little rack); each joint's points now, for drawing.
   */
  private customAxes(full: Required<CornerInputs>, poses: Poses, points: CornerPoints, sys: ConstraintSystem, ctx: PoseContext) {
    const c = this.geometry.custom!;
    // Central differences: the screw axis between the poses a little either side of this one.
    const moved = (patch: (s: number) => Partial<CornerInputs>) => {
      const a = this.solve({ ...full, ...patch(-1) }, poses, true), b = this.solve({ ...full, ...patch(1) }, poses, true);
      return a.solve.status === 'converged' && b.solve.status === 'converged' ? screwBetween(a.poses.upright!, b.poses.upright!) : null;
    };
    const travel = moved((s) => ({ travel: full.travel + 0.25 * s }));
    if (travel) { points.axisA = travel.point; points.axisB = add(travel.point, scale(travel.dir, 1000)); points.travelTwist = { w: travel.w, v: travel.v }; }
    const steer = moved((s) => ({ rack: full.rack + 0.1 * s }));
    const wc = points.wheelCenter;
    if (steer && Math.abs(steer.dir.y) > 0.2) {
      // The steering axis between the ground and above the wheel center.
      const at = (y: number) => add(steer.point, scale(steer.dir, (y - steer.point.y) / steer.dir.y));
      points.steerLower = at(points.contact.y);
      points.steerUpper = at(wc.y + 150);
    } else {
      // Doesn't steer: a vertical line through the wheel.
      points.steerLower = points.contact; points.steerUpper = add(wc, scale(Y_AXIS, 150));
    }
    const fixed = (b: string) => b === 'chassis' || b === 'rack';
    points.customJoints = c.joints.map((j) => {
      const on = (b: string, p: Vec3) => ctx.world(sys.attach(b, p));
      const mover = fixed(j.b) ? j.a : j.b;
      const pts = j.kind === 'rod' ? [on(j.a, j.p), on(j.b, j.q!)] : j.kind !== 'ball' ? [on(mover, j.p), on(mover, j.q!)] : [on(mover, j.p)];
      return { id: j.id, kind: j.kind, name: j.name, a: j.a, b: j.b, pts };
    });
  }

  /**
   * Solid axle as a corner: the axle heaves by the travel (both wheels), and the corner is its left wheel.
   * The links show as the arm points (lower: LCA_Fwd → LCA_Out, upper: UCA_Fwd → UCA_Out); the steering
   * axis is a vertical line through the wheel (a beam axle here doesn't steer).
   */
  private solveBeam(full: Required<CornerInputs>, initial?: Poses): CornerState {
    const st = this.solidAxle!.solve({ left: full.travel, right: full.travel, rack: full.rack }, initial);
    return this.beamCorner(st, 'L', full);
  }

  /**
   * A solid axle or twist beam: both of its corners from ONE solve of the whole axle at the two wheels'
   * travels (and the rack, for a steered axle), so both wheels sit on the same axle. The right corner is
   * given in its own frame (mirrored in X), like any right corner; `axle` is the solved axle itself.
   */
  solveAxle(inputs: { left?: number; right?: number; rack?: number }, initial?: Poses): { left: CornerState; right: CornerState; axle: AxleState } {
    const left = inputs.left ?? 0, right = inputs.right ?? 0, rack = inputs.rack ?? 0;
    const at = (side: 'L' | 'R'): Required<CornerInputs> => ({ travel: side === 'L' ? left : right, armAngle: 0, rack, driver: 'wheelCenter' });
    if (this.solidAxle) {
      const st = this.solidAxle.solve({ left, right, rack }, initial);
      return { left: this.beamCorner(st, 'L', at('L')), right: this.beamCorner(st, 'R', at('R')), axle: st };
    }
    if (this.twistBeam) {
      const st = this.twistBeam.solve({ left, right });
      return { left: this.twistCorner(st, 'L', at('L')), right: this.twistCorner(st, 'R', at('R')), axle: st };
    }
    throw new Error('Only a solid axle or a twist beam has one axle for both wheels');
  }

  /**
   * One wheel of a solved solid axle as a corner. The left corner also carries the parts the wheels share
   * (Panhard rod, Watt's linkage, cross tie rod, the axle's ends); the right one is mirrored into its own frame.
   */
  private beamCorner(st: AxleState, side: 'L' | 'R', full: Required<CornerInputs>): CornerState {
    const ax = this.solidAxle!;
    const g = this.geometry;
    const R = side === 'R';
    const own = (k: 'left' | 'right') => (R ? (k === 'left' ? 'right' : 'left') : k);
    const find = (name: string) => st.links.find((l) => l.name === name);
    const lower = find(`lower (${own('left')})`), upper = find(`upper (${own('left')})`) ?? find('upper (center)');
    const pan = find('Panhard rod');
    const w = R ? st.right : st.left, other = R ? st.left : st.right;
    // Axle design origin (between the wheel centers) and where a point fixed to the axle is now.
    const c0 = vec3(0, g.wheel.center.y, g.wheel.center.z);
    const axle = st.poses.axle!;
    const onAxle = (q: Vec3) => add(axle.position, mulVec(axle.rotation, sub(q, c0)));
    const mq = (q: Vec3) => (R ? vec3(-q.x, q.y, q.z) : q);
    const points: CornerPoints = {
      // (Link ends come from the solved axle, already on this side; design points are mirrored to it.)
      ucaFwd: upper?.chassis ?? mq(g.uca.fwd), ucaAft: upper?.chassis ?? mq(g.uca.fwd), ucaOut: upper?.axle ?? onAxle(mq(g.uca.out)),
      lcaFwd: lower?.chassis ?? mq(g.lca.fwd), lcaAft: lower?.chassis ?? mq(g.lca.fwd), lcaOut: lower?.axle ?? onAxle(mq(g.lca.out)),
      trInner: mq(g.tieRod.inner), trOuter: mq(g.tieRod.outer),
      wheelCenter: w.center, contact: w.contact,
      steerLower: w.contact, steerUpper: add(w.center, scale(Y_AXIS, 100)),
      ...(pan ? { panhardChassis: pan.chassis, panhardAxle: pan.axle } : {}),
      axleRight: other.center,
      axleEnds: [onAxle(mq(g.wheel.center)), onAxle(mq(vec3(-g.wheel.center.x, g.wheel.center.y, g.wheel.center.z)))],
    };
    if (this.kind === 'beamLeaf') { points.lcaFwd = points.lcaAft = points.leafEye = mq(g.lca.fwd); points.leafShackle = mq(g.lca.aft); }
    const watts = st.links.filter((l) => l.name.startsWith("Watt's"));
    if (watts.length) points.wattsLinks = watts.map((l) => [l.chassis, l.axle] as [Vec3, Vec3]);
    if (st.steer) {
      // Steered axle: this side's kingpin is the steering axis. The left knuckle has the drag link; the
      // cross tie rod joins the knuckles' arms.
      const kp = R ? st.steer.kingpin.right : st.steer.kingpin.left;
      points.steerLower = kp[0]; points.steerUpper = kp[1];
      points.trInner = R ? st.steer.arm.left : st.steer.drag; points.trOuter = R ? st.steer.arm.right : st.steer.arm.left;
      points.crossTieRod = R ? [st.steer.arm.right, st.steer.arm.left] : [st.steer.arm.left, st.steer.arm.right];
    }
    const springs = ax.geometry.springs;
    if (springs && st.springLength) {
      // This side's spring: its axle end where the axle carries it now.
      points.damperChassis = mq(springs.left.chassis);
      points.damperArm = onAxle(mq(springs.left.axle));
    }
    // A mount on any moving body of this type sits on the axle: an "upright" pose fixed to it.
    const U = this.originOf('upright');
    const upright = { position: onAxle(mq(U)), rotation: axle.rotation };
    let chars: AxleCharacteristics | null = null;
    try { chars = axleCharacteristics(ax, st); } catch { chars = null; }
    const state: CornerState = {
      kind: this.kind, inputs: full, solve: st.solve, poses: { ...st.poses, upright }, points, spinAxis: w.spinAxis,
      ...(chars ? { axle: { state: st, chars: R ? mirrorAxleChars(chars) : chars } } : {}),
    };
    return R ? mirrorState(state) : state;
  }

  /** One arm of a solved twist beam as a corner (the arm carries the hub); the right one mirrored into its own frame. */
  private twistCorner(st: AxleState, side: 'L' | 'R', full: Required<CornerInputs>): CornerState {
    const g = this.geometry;
    const R = side === 'R';
    const arm = st.poses[R ? 'armR' : 'armL']!, otherArm = st.poses[R ? 'armL' : 'armR']!;
    const mq = (q: Vec3) => (R ? vec3(-q.x, q.y, q.z) : q);
    // The arms' poses map design points (origin at 0) to where they are now.
    const on = (pose: typeof arm, q: Vec3) => add(pose.position, mulVec(pose.rotation, q));
    const w = R ? st.right : st.left, other = R ? st.left : st.right;
    const sc = st.twist?.shearCenter ?? vec3(0, g.lca.aft.y, g.lca.aft.z);
    // The beam joins the arms at the shear center's design height and position, at the arm's outer end.
    const beamAt = vec3(g.lca.out.x, g.lca.aft.y, g.lca.aft.z);
    const points: CornerPoints = {
      ucaFwd: mq(g.uca.fwd), ucaAft: mq(g.uca.aft), ucaOut: on(arm, mq(g.uca.out)),
      lcaFwd: mq(g.lca.fwd), lcaAft: sc, lcaOut: on(arm, mq(g.lca.out)),
      trInner: mq(g.tieRod.inner), trOuter: on(arm, mq(g.tieRod.outer)),
      wheelCenter: w.center, contact: w.contact,
      steerLower: w.contact, steerUpper: add(w.center, scale(Y_AXIS, 100)),
      axleRight: other.center,
      axleEnds: [on(arm, mq(beamAt)), on(otherArm, mq(vec3(-beamAt.x, beamAt.y, beamAt.z)))],
    };
    if (g.damper) { points.damperChassis = mq(g.damper.chassis); points.damperArm = on(arm, mq(g.damper.armPoint)); }
    const U = this.originOf('upright');
    const upright = { position: on(arm, mq(U)), rotation: arm.rotation };
    const state: CornerState = { kind: this.kind, inputs: full, solve: st.solve, poses: { ...st.poses, upright }, points, spinAxis: w.spinAxis };
    return R ? mirrorState(state) : state;
  }

  /**
   * Solve a list of inputs, continuing from neighbouring solutions so large ranges converge.
   * Results are returned in the same order as `values`.
   */
  sweep(values: number[], make: (v: number) => CornerInputs): CornerState[] {
    const order = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
    const out = new Array<CornerState>(values.length);
    // Start from the value closest to zero (design), then walk outward both ways.
    let startIdx = 0;
    order.forEach((o, k) => { if (Math.abs(o.v) < Math.abs(order[startIdx]!.v)) startIdx = k; });
    const first = this.solve(make(order[startIdx]!.v));
    out[order[startIdx]!.i] = first;
    let prev = first.poses;
    for (let k = startIdx + 1; k < order.length; k++) {
      const s = this.solve(make(order[k]!.v), prev);
      out[order[k]!.i] = s; prev = s.poses;
    }
    prev = first.poses;
    for (let k = startIdx - 1; k >= 0; k--) {
      const s = this.solve(make(order[k]!.v), prev);
      out[order[k]!.i] = s; prev = s.poses;
    }
    return out;
  }

  /** Bushing mode (compliance): the frame pivots are recorded as bushings instead of rigid hinges. */
  private bushingMode = false;
  private bushingList: Bushing[] = [];
  private pivot(sys: ConstraintSystem, name: string, body: string, p1: Vec3, p2: Vec3) {
    if (this.bushingMode) { this.bushingList.push({ name, body, p1, p2 }); return; }
    sys.add(revolute(sys, name, 'chassis', body, p1, p2));
  }

  /**
   * Compliance steer and camber at a solved state: toe and camber change (deg) per kN of side force pushing
   * the tire inboard (an outside wheel in a turn) and per kN of braking force, with the arms' frame pivots as
   * rubber bushings (radial / axial N/mm). Round 17, R9: a multilink's and a solid axle's links by their end bushings, a
   * custom linkage's joints to the frame (hinges, rods, ball mounts). The rigid corner and the twist beam's: null.
   */
  compliance(state: CornerState, stiff: BushingStiffness = DEFAULT_BUSHING): { lateral: ComplianceResult; braking: ComplianceResult } | null {
    if (this.solidAxle) return this.solidAxle.compliance({ left: state.inputs.travel, right: state.inputs.travel, rack: state.inputs.rack }, stiff);
    if (this.kind === 'rigid') return null;
    this.bushingMode = true; this.bushingList = [];
    try {
      const { sys } = this.build(state.inputs);
      const r = complianceOf(sys, this.bushingList, state.poses, stiff, state.points.contact, state.spinAxis, [vec3(-1000, 0, 0), vec3(0, 0, -1000)]);
      return r ? { lateral: r[0]!, braking: r[1]! } : null;
    } finally { this.bushingMode = false; this.bushingList = []; }
  }

  /** Round 11, M4b: the coilover's length that holds the wheel in place of the travel input (part forces), or none. */
  private springHeld: number | undefined = undefined;

  /**
   * Round 11, M4b: each part's force (N) under each force at the contact point (the corner's frame: x outboard, y up,
   * z forward; N) at a solved state, the coilover (spring and damper together) holding the wheel at its travel. Null:
   * a type that isn't one linkage of its own (solid axles, the twist beam), or a linkage that can't hold the force.
   */
  partForces(state: CornerState, forces: Vec3[]): PartForce[][] | null {
    const r = this.partJoints(state, forces);
    return r ? r.all.map((js) => js.flatMap(r.parts)) : null;
  }

  /** The joints' forces under each force (see partForces) and how a joint's force maps to its parts' (partsOf). */
  private partJoints(state: CornerState, forces: Vec3[]): { all: JointForce[][]; parts: (j: JointForce) => PartForce[] } | null {
    if (this.solidAxle || this.twistBeam || this.kind === 'twistBeam') return null;
    const p = state.points;
    this.springHeld = p.damperChassis && p.damperArm ? dist(p.damperChassis, p.damperArm) : undefined;
    try {
      const { sys } = this.build(state.inputs);
      const all = jointForces(sys, state.poses, 'upright', p.contact, forces);
      const g = this.geometry;
      const kinds = new Map((g.custom?.joints ?? []).map((j) => [j.name, j.kind]));
      const axes: Record<string, Vec3> = { 'UCA pivot': sub(g.uca.aft, g.uca.fwd), 'LCA pivot': sub(g.lca.aft, g.lca.fwd), 'arm pivot': sub(g.lca.aft, g.lca.fwd) };
      const ends = this.armEnds();
      const parts = (j: JointForce) => partsOf(j, {
        strut: this.kind === 'macpherson', ends, ...(kinds.has(j.name) ? { kind: kinds.get(j.name)! } : axes[j.name] ? { axis: axes[j.name] } : {}),
      });
      return all ? { all, parts } : null;
    } catch { return null; } finally { this.springHeld = undefined; }
  }

  /**
   * Round 23, step 1: each part's load (strength.ts PartLoad: a link's force along it with its sign, an arm leg's along
   * and across it, a joint's radial and axial) under each force at the contact point (N, the corner's frame), the
   * coilover holding the wheel as in partForces. Null as partForces. The parts, by group:
   *   arms       — each leg (pivot → ball joint), each pivot's bushing, the ball joint (axis: the steering axis);
   *   tie rod, pushrod, multilink links — the rod, and the joint at each end (its force across it: radial);
   *   coilover (or strut) and its mounts; rocker pivot; kingpin; the strut's side load at its top mount;
   *   a custom linkage's joints — by their force's size only.
   */
  partLoads(state: CornerState, forces: Vec3[]): PartLoad[][] | null {
    const r = this.partJoints(state, forces);
    if (!r) return null;
    const toLoads = this.loadMapper(state, r.parts);
    return r.all.map(toLoads);
  }

  /**
   * Round 23, step 3: the parts' loads at a state for any force at the contact point, from one solve: the joints'
   * multipliers are linear in the force (the linkage's Jacobian is the state's), so those for the three unit forces,
   * combined, give any force's (exactly as partLoads would). Null as partLoads.
   */
  partLoadBasis(state: CornerState): ((F: Vec3) => PartLoad[]) | null {
    const r = this.partJoints(state, [vec3(1, 0, 0), vec3(0, 1, 0), vec3(0, 0, 1)]);
    if (!r) return null;
    const toLoads = this.loadMapper(state, r.parts);
    const [a, b, c] = r.all as [JointForce[], JointForce[], JointForce[]];
    return (F) => toLoads(a.map((j, i) => {
      const lb = b[i]!.lambda, lc = c[i]!.lambda;
      return { name: j.name, lambda: j.lambda.map((x, k) => F.x * x + F.y * lb[k]! + F.z * lc[k]!) };
    }));
  }

  /** The parts' loads (PartLoad, see partLoads) from the joints' forces at a state. */
  private loadMapper(state: CornerState, partsOfJoint: (j: JointForce) => PartForce[]): (js: JointForce[]) => PartLoad[] {
    const r = { parts: partsOfJoint };
    const p = state.points, g = this.geometry;
    const custom = new Set((g.custom?.joints ?? []).map((j) => j.name));
    // What else is mounted on each arm (round 23: its force bends the leg it is on between the leg's ends): the
    // coilover's lower end, a pushrod's lower end — each rod's force on the arm (N; + pulled: towards its other end).
    const damperBody = g.damper ? this.mountBody(g.damper.arm) : null;
    const pushrodBody = g.rocker ? this.mountBody(g.rocker.pushrodBody === 'rocker' ? 'lca' : g.rocker.pushrodBody) : null;
    let mounts: Partial<Record<'uca' | 'lca', LegMount[]>> = {};
    const mountsOf = (js: JointForce[]) => {
      const out: Partial<Record<'uca' | 'lca', LegMount[]>> = {};
      const put = (body: MountBody | null, what: string, at: Vec3 | undefined, to: Vec3 | undefined, j: JointForce) => {
        if ((body !== 'uca' && body !== 'lca') || !at || !to) return;
        (out[body] ??= []).push({ what, at, F: scale(normalize(sub(to, at)), linkForce(j)) });
      };
      for (const j of js) {
        if (j.name === 'spring / damper') put(damperBody, this.kind === 'macpherson' ? 'strut' : 'coilover', p.damperArm, p.damperChassis, j);
        else if (j.name === 'pushrod') put(pushrodBody, 'pushrod', p.pushrodLower, p.pushrodUpper, j);
      }
      return out;
    };
    const steerAxis = this.kind === 'macpherson' && p.strutTop ? sub(p.strutTop, p.lcaOut) : sub(p.ucaOut, p.lcaOut);
    const rodEnds = (part: string, ends: [string, string], N: number): PartLoad[] =>
      [{ part: `${part}, ${ends[0]}`, kind: 'joint', radial: Math.abs(N), axial: 0 }, { part: `${part}, ${ends[1]}`, kind: 'joint', radial: Math.abs(N), axial: 0 }];
    const arm = (j: JointForce, name: string, body: 'uca' | 'lca', fwd: Vec3, aft: Vec3, apex: Vec3, ends: [string, string]): PartLoad[] => {
      const h = hingeForces(j, fwd, aft);
      // Each mount on the arm goes on the nearer leg (one between the legs, on a brace or plate, is taken as on it).
      const on: [LegMount[], LegMount[]] = [[], []];
      for (const m of mounts[body] ?? []) on[nearerLeg(m.at, [fwd, aft], apex)].push(m);
      const leg = (e: string) => e.replace('pivot', 'leg');
      return [
        legLoad(`${name}, ${leg(ends[0])}`, h.at1, fwd, apex, on[0]), legLoad(`${name}, ${leg(ends[1])}`, h.at2, aft, apex, on[1]),
        jointLoad(`${name}, ${ends[0]}`, scale(h.at1, -1), h.axis), jointLoad(`${name}, ${ends[1]}`, scale(h.at2, -1), h.axis),
      ];
    };
    const loadsOf = (j: JointForce): PartLoad[] => {
      if (custom.has(j.name)) return r.parts(j).map((q) => ({ part: q.part, kind: 'other' as const, force: q.force }));
      const l = j.lambda;
      switch (j.name) {
        case 'UCA pivot': return arm(j, 'upper arm', 'uca', p.ucaFwd, p.ucaAft, p.ucaOut, ['front pivot', 'rear pivot']);
        case 'LCA pivot': return arm(j, 'lower arm', 'lca', p.lcaFwd, p.lcaAft, p.lcaOut, ['front pivot', 'rear pivot']);
        case 'arm pivot': { const e = this.armEnds(); return arm(j, 'arm', 'lca', p.lcaFwd, p.lcaAft, p.lcaOut, e); }
        case 'UCA ball joint': return [jointLoad('upper ball joint', vec3(l[0]!, l[1]!, l[2]!), steerAxis)];
        case 'LCA ball joint': return [jointLoad('lower ball joint', vec3(l[0]!, l[1]!, l[2]!), steerAxis)];
        case 'tie rod': { const N = linkForce(j); return [{ part: 'tie rod', kind: 'link', axial: N, length: dist(p.trInner, p.trOuter) }, ...rodEnds('tie rod', ['inner end', 'outer end'], N)]; }
        case 'pushrod': {
          const N = linkForce(j), a = p.pushrodLower, b = p.pushrodUpper;
          return [{ part: 'pushrod', kind: 'link', axial: N, length: a && b ? dist(a, b) : 0 }, ...rodEnds('pushrod', ['lower end', 'upper end'], N)];
        }
        case 'spring / damper': {
          const N = linkForce(j), a = p.damperChassis, b = p.damperArm;
          return [{ part: this.kind === 'macpherson' ? 'strut' : 'coilover and its mounts', kind: 'link', axial: N, length: a && b ? dist(a, b) : 0 }];
        }
        case 'strut through the top mount': return [{ part: 'strut (side load)', kind: 'joint', radial: Math.hypot(...l), axial: 0 }];
        case 'rocker pivot': case 'kingpin': {
          const [a, b] = j.name === 'kingpin' ? [p.lcaOut, p.ucaOut] : [p.rockerPivot1, p.rockerPivot2];
          if (!a || !b) return [{ part: j.name, kind: 'other', force: Math.hypot(...l) }];
          const h = hingeForces(j, a, b);
          // One part with two bearings: the more loaded across, and the whole thrust.
          const r1 = jointLoad(j.name, h.at1, h.axis), r2 = jointLoad(j.name, h.at2, h.axis);
          return [{ part: j.name, kind: 'joint', radial: Math.max((r1 as { radial: number }).radial, (r2 as { radial: number }).radial), axial: (r1 as { axial: number }).axial + (r2 as { axial: number }).axial }];
        }
      }
      if (j.name.startsWith('travel')) return [];
      const link = multiLinks(g).find((k) => `${k.name} link` === j.name);
      if (link) {
        const N = linkForce(j);
        return [{ part: j.name, kind: 'link', axial: N, length: dist(link.chassis, link.upright) }, ...rodEnds(j.name, ['chassis end', 'upright end'], N)];
      }
      return r.parts(j).map((q) => ({ part: q.part, kind: 'other' as const, force: q.force }));
    };
    return (js) => { mounts = mountsOf(js); return js.flatMap(loadsOf); };
  }

  private loadRatingCache: Map<string, number> | null | undefined = undefined;
  /**
   * Round 23: each part's largest load (loadSize, N) over the 1-2-3 cases at the design position, per newton of the
   * corner's static load — the generic estimate's basis, as partRatings is for the tests' part check (× limit ÷ 3 × the
   * static load: the estimate's strength, N). `extra`: other cases' forces per newton (the tie rod's steering case),
   * the tie rod and its ends rated for the larger.
   */
  loadRatings(extra?: ReadonlyMap<string, number>): Map<string, number> | null {
    if (this.loadRatingCache === undefined) {
      const st = this.design();
      const f = st.solve.status === 'converged' ? this.partLoads(st, RATED_CASES) : null;
      let out: Map<string, number> | null = null;
      if (f) {
        out = new Map();
        for (const list of f) for (const l of list) out.set(l.part, Math.max(out.get(l.part) ?? 0, loadSize(l)));
      }
      this.loadRatingCache = out;
    }
    const base = this.loadRatingCache;
    if (!base || !extra?.size) return base;
    const out = new Map(base);
    for (const [part, f] of extra) for (const k of out.keys()) if ((k === part || k.startsWith(`${part}, `)) && f > (out.get(k) ?? 0)) out.set(k, f);
    return out;
  }

  private strengthCache = new Map<string, PartStrength[] | null>();
  /**
   * Round 17, R10: each part's strength at the design position: the tire force direction (within the tire's grip, see
   * worstDirections) that loads it most per newton, and the least tire force that way that breaks it, as a multiple of
   * the corner's static load: its rating (partRatings, × `limit` ÷ 3) ÷ its force per newton that way. Weakest first;
   * parts the rated cases barely load (as the tests' part check) have no rating and are left out. Null: no parts.
   */
  partStrength(limit = 4.5, grip = 2, extra?: ReadonlyMap<string, number>): PartStrength[] | null {
    const key = `${limit}|${grip}|${extra ? [...extra].map(([k, v]) => `${k}=${v}`).join(',') : ''}`;
    if (this.strengthCache.has(key)) return this.strengthCache.get(key)!;
    let out: PartStrength[] | null = null;
    const st = this.design();
    const rated = st.solve.status === 'converged' ? this.partRatings(extra) : null;
    const r = rated && rated.size ? this.partJoints(st, [vec3(1, 0, 0), vec3(0, 1, 0), vec3(0, 0, 1)]) : null;
    if (rated && r) {
      const top = Math.max(...rated.values());
      out = worstDirections(r.all, r.parts, grip).flatMap(({ part, gain, dir }) => {
        const r0 = rated.get(part);
        if (!r0 || r0 < 0.02 * top || !(gain > 0)) return [];
        return [{ part, multiple: (r0 * limit) / 3 / gain, dir, at: this.partPoint(part, st.points) }];
      }).sort((a, b) => a.multiple - b.multiple);
    }
    this.strengthCache.set(key, out);
    return out;
  }

  /** A single arm's pivots' names (its front pivot's first): front and rear when its pivot line runs along the car (a swing arm), else inner and outer. */
  private armEnds(): [string, string] {
    const g = this.geometry, a = sub(g.lca.aft, g.lca.fwd);
    return Math.abs(a.z) >= Math.abs(a.x) ? ['front pivot', 'rear pivot'] : Math.abs(g.lca.fwd.x) <= Math.abs(g.lca.aft.x) ? ['inner pivot', 'outer pivot'] : ['outer pivot', 'inner pivot'];
  }

  /** Round 17, R10: where a part is (for its arrow), at a state's points; null when it isn't known. */
  partPoint(part: string, p: CornerPoints): Vec3 | null {
    const mid = (a?: Vec3, b?: Vec3) => (a && b ? scale(add(a, b), 0.5) : a ?? b ?? null);
    const links: Record<string, [Vec3 | undefined, Vec3 | undefined]> = {
      'upper front link': [p.ucaFwd, p.ucaOut], 'upper rear link': [p.ucaAft, p.ucaOut2 ?? p.ucaOut],
      'lower front link': [p.lcaFwd, p.lcaOut], 'lower rear link': [p.lcaAft, p.lcaOut2 ?? p.lcaOut],
    };
    if (links[part]) return mid(...links[part]!);
    switch (part) {
      case 'upper arm, front leg': return p.ucaFwd;
      case 'upper arm, rear leg': return p.ucaAft;
      case 'lower arm, front leg': return p.lcaFwd;
      case 'lower arm, rear leg': return p.lcaAft;
      case 'upper ball joint': return p.ucaOut;
      case 'lower ball joint': return p.lcaOut;
      case 'strut (side load)': return p.strutTop ?? null;
      case 'strut': case 'coilover and its mounts': return mid(p.damperChassis, p.damperArm);
      case 'tie rod': return mid(p.trInner, p.trOuter);
      case 'pushrod': return mid(p.pushrodLower, p.pushrodUpper);
      case 'rocker pivot': return mid(p.rockerPivot1, p.rockerPivot2);
      case 'kingpin': return mid(p.steerLower, p.steerUpper);
    }
    if (part.startsWith('arm, ')) return part === `arm, ${this.armEnds()[0]}` ? p.lcaFwd : p.lcaAft;
    const j = p.customJoints?.find((c) => c.name === part);
    return j && j.pts.length ? scale(j.pts.reduce((s, q) => add(s, q), vec3(0, 0, 0)), 1 / j.pts.length) : null;
  }

  private ratingCache: Map<string, number> | null | undefined = undefined;
  /**
   * Round 11, M4b: each part's largest force (N) over the 1-2-3 load cases at the design position, per newton of the
   * corner's static load (× limit ÷ 3: its rating). Null: no parts (see partForces). Round 21: `extra`, other cases'
   * forces per newton of static load (the tie rod's steering case, steeringEffort.ts tieRodParkingForce), each part
   * rated for the larger.
   */
  partRatings(extra?: ReadonlyMap<string, number>): Map<string, number> | null {
    const base = this.baseRatings();
    if (!base || !extra?.size) return base;
    const out = new Map(base);
    for (const [part, f] of extra) if (out.has(part) && f > (out.get(part) ?? 0)) out.set(part, f);
    return out;
  }
  private baseRatings(): Map<string, number> | null {
    if (this.ratingCache !== undefined) return this.ratingCache;
    const st = this.design();
    const f = st.solve.status === 'converged' ? this.partForces(st, RATED_CASES) : null;
    let out: Map<string, number> | null = null;
    if (f) {
      out = new Map();
      for (const list of f) for (const { part, force } of list) out.set(part, Math.max(out.get(part) ?? 0, force));
    }
    this.ratingCache = out;
    return out;
  }

  private build(inputs: Required<CornerInputs>) {
    const g = this.geometry;
    const sys = new ConstraintSystem();
    sys.addBody('chassis', { x: 0, y: 0, z: 0 }, { fixed: true });
    sys.addBody('rack', g.tieRod.inner, { fixed: true });
    const uprOrigin = this.originOf('upright');
    if (this.kind === 'doubleWishbone') {
      const ucaOrigin = this.originOf('uca');
      const lcaOrigin = this.originOf('lca');
      sys.addBody('uca', ucaOrigin, { size: Math.max(dist(ucaOrigin, g.uca.out), 1) });
      sys.addBody('lca', lcaOrigin, { size: Math.max(dist(lcaOrigin, g.lca.out), 1) });
      sys.addBody('upright', uprOrigin, { size: Math.max(dist(g.uca.out, g.lca.out) / 2, 1) });
      this.pivot(sys, 'UCA pivot', 'uca', g.uca.fwd, g.uca.aft);
      this.pivot(sys, 'LCA pivot', 'lca', g.lca.fwd, g.lca.aft);
      sys.add(coincident('UCA ball joint', sys.attach('uca', g.uca.out), sys.attach('upright', g.uca.out)));
      sys.add(coincident('LCA ball joint', sys.attach('lca', g.lca.out), sys.attach('upright', g.lca.out)));
    } else if (this.kind === 'macpherson') {
      const st = strutOf(g)!;
      const lcaOrigin = this.originOf('lca');
      sys.addBody('lca', lcaOrigin, { size: Math.max(dist(lcaOrigin, g.lca.out), 1) });
      sys.addBody('upright', uprOrigin, { size: Math.max(dist(st.top, g.lca.out) / 2, 1) });
      this.pivot(sys, 'LCA pivot', 'lca', g.lca.fwd, g.lca.aft);
      sys.add(coincident('LCA ball joint', sys.attach('lca', g.lca.out), sys.attach('upright', g.lca.out)));
      sys.add(pointOnLine(sys, 'strut through the top mount', 'upright', st.lower, st.top, st.top));
    } else if (this.kind === 'custom') {
      sys.addBody('upright', uprOrigin, { size: Math.max(dist(uprOrigin, g.wheel.center), 1) });
      buildCustom(sys, g.custom!, g.wheel.center, this.bushingMode ? this.bushingList : undefined);
    } else if (this.kind === 'twistBeam') {
      // The arm carries the hub: it is the upright here.
      sys.addBody('upright', uprOrigin, { size: Math.max(dist(g.lca.fwd, g.wheel.center) / 2, 1) });
      this.pivot(sys, 'arm pivot (bushing line)', 'upright', g.lca.fwd, add(g.lca.fwd, scale(X_AXIS, 100)));
    } else if (this.kind === 'singleArm') {
      const lcaOrigin = this.originOf('lca');
      sys.addBody('lca', lcaOrigin, { size: Math.max(dist(lcaOrigin, g.lca.out), 1) });
      sys.addBody('upright', uprOrigin, { size: Math.max(dist(g.uca.out, g.lca.out) / 2, 1) });
      this.pivot(sys, 'arm pivot', 'lca', g.lca.fwd, g.lca.aft);
      sys.add(revolute(sys, 'kingpin', 'lca', 'upright', g.lca.out, g.uca.out));
    } else if (this.kind === 'rigid') {
      sys.addBody('carrier', { x: 0, y: 0, z: 0 }, { fixed: true });
      sys.addBody('upright', uprOrigin, { size: Math.max(dist(g.uca.out, g.lca.out) / 2, 1) });
      sys.add(revolute(sys, 'kingpin', 'carrier', 'upright', g.lca.out, g.uca.out));
    } else {
      sys.addBody('upright', uprOrigin, { size: Math.max(dist(g.uca.out, g.lca.out) / 2, 1) });
      for (const l of multiLinks(g)) {
        // Round 17, R9 (compliance): a link's rubber ends, along it.
        if (this.bushingMode) this.bushingList.push({ name: `${l.name} link`, body: 'upright', p1: l.upright, along: sub(l.upright, l.chassis) });
        else sys.add(fixedDistance(`${l.name} link`, sys.attach('chassis', l.chassis), sys.attach('upright', l.upright), dist(l.chassis, l.upright)));
      }
    }
    // Rocker and pushrod (the arm bodies exist by now).
    let pushrodLower: PointRef | undefined, pushrodUpper: PointRef | undefined;
    if (g.rocker) {
      const r = g.rocker;
      const o = this.originOf('rocker');
      sys.addBody('rocker', o, { size: Math.max(dist(o, r.pushrodUpper), 1) });
      sys.add(revolute(sys, 'rocker pivot', 'chassis', 'rocker', r.pivot1, r.pivot2));
      pushrodLower = sys.attach(this.mountBody(r.pushrodBody === 'rocker' ? 'lca' : r.pushrodBody), r.pushrodLower);
      pushrodUpper = sys.attach('rocker', r.pushrodUpper);
      sys.add(fixedDistance('pushrod', pushrodLower, pushrodUpper, dist(r.pushrodLower, r.pushrodUpper)));
    }
    const trInner = sys.attach('rack', g.tieRod.inner);
    const trOuter = sys.attach('upright', g.tieRod.outer);
    // (A twist beam doesn't steer: its arm is fully located by the bushing line.)
    if (this.kind !== 'twistBeam' && this.kind !== 'custom') sys.add(fixedDistance('tie rod', trInner, trOuter, dist(g.tieRod.inner, g.tieRod.outer)));

    const wheelCenter = sys.attach('upright', g.wheel.center);
    const spin = this.spinAxisDesign;
    const radius = g.wheel.radius;
    const damperArm = g.damper ? sys.attach(this.kind === 'custom' ? (g.custom!.damperBody && this.bodies.includes(g.custom!.damperBody as MountBody) ? g.custom!.damperBody : 'upright') : this.mountBody(g.damper.arm), g.damper.armPoint) : undefined;
    // Round 11, M4b: the coilover (a rod of its length now) holds the wheel instead of the travel input.
    if (this.kind !== 'rigid' && this.springHeld !== undefined && g.damper && damperArm) sys.add(fixedDistance('spring / damper', sys.attach('chassis', g.damper.chassis), damperArm, this.springHeld));
    else if (this.kind !== 'rigid') switch (inputs.driver) {
      case 'wheelCenter':
        sys.add(coordinate('travel (wheel center)', wheelCenter, Y_AXIS, g.wheel.center.y + inputs.travel));
        break;
      case 'contactPatch': {
        const designContactY = contactPoint(g.wheel.center, spin, radius).y;
        sys.add(coordinate(
          'travel (contact patch)',
          (ctx) => contactPoint(ctx.world(wheelCenter), normalize(ctx.direction('upright', spin)), radius),
          Y_AXIS, designContactY + inputs.travel,
        ));
        break;
      }
      case 'lowerArmAngle':
        // Axis aft → fwd (+Z-ish) so a positive angle raises the outboard ball joint. Multilink: the lower
        // front link's upright end turning about the two lower chassis points (a virtual arm).
        sys.add(hingeAngle(sys, 'travel (LCA angle)', this.kind === 'multilink' ? 'upright' : 'lca', g.lca.aft, g.lca.fwd, g.lca.out, inputs.armAngle));
        break;
    }

    const refs: CornerRefs = {
      // MacPherson has no upper arm: its "upper ball joint" reads as the strut top (a fixed point).
      ucaOut: sys.attach(this.kind === 'macpherson' ? 'chassis' : 'upright', this.kind === 'macpherson' ? strutOf(g)!.top : g.uca.out),
      lcaOut: sys.attach('upright', g.lca.out),
      trInner, trOuter, wheelCenter,
      damperArm,
      ...(this.kind === 'macpherson' ? { strutLower: sys.attach('upright', strutOf(g)!.lower) } : {}),
      ...(pushrodLower && pushrodUpper ? { pushrodLower, pushrodUpper } : {}),
      ...(this.kind === 'multilink' ? { ucaOut2: sys.attach('upright', g.uca.out2 ?? g.uca.out), lcaOut2: sys.attach('upright', g.lca.out2 ?? g.lca.out) } : {}),
    };
    return { sys, refs };
  }
}

interface CornerRefs {
  ucaOut: PointRef; lcaOut: PointRef; trInner: PointRef; trOuter: PointRef; wheelCenter: PointRef;
  damperArm: PointRef | undefined;
  strutLower?: PointRef; ucaOut2?: PointRef; lcaOut2?: PointRef;
  pushrodLower?: PointRef; pushrodUpper?: PointRef;
}

/** The four arm links of a multilink corner (chassis end → upright end); the tie rod is the fifth. */
export function multiLinks(g: DoubleWishboneGeometry): { name: string; chassis: Vec3; upright: Vec3 }[] {
  return [
    { name: 'upper front', chassis: g.uca.fwd, upright: g.uca.out },
    { name: 'upper rear', chassis: g.uca.aft, upright: g.uca.out2 ?? g.uca.out },
    { name: 'lower front', chassis: g.lca.fwd, upright: g.lca.out },
    { name: 'lower rear', chassis: g.lca.aft, upright: g.lca.out2 ?? g.lca.out },
  ];
}

/**
 * Virtual pivot of two links (a1 → b1, a2 → b2): the midpoint of the shortest segment between their
 * lines, where the pair acts like one ball joint (multilink virtual steering axis). Parallel links: the
 * midpoint of their upright ends.
 */
export function virtualPivot(a1: Vec3, b1: Vec3, a2: Vec3, b2: Vec3): Vec3 {
  const d1 = sub(b1, a1), d2 = sub(b2, a2), r = sub(a1, a2);
  const a = d1.x * d1.x + d1.y * d1.y + d1.z * d1.z, e = d2.x * d2.x + d2.y * d2.y + d2.z * d2.z;
  const b = d1.x * d2.x + d1.y * d2.y + d1.z * d2.z;
  const c = d1.x * r.x + d1.y * r.y + d1.z * r.z, f = d2.x * r.x + d2.y * r.y + d2.z * r.z;
  const den = a * e - b * b;
  if (!(Math.abs(den) > 1e-9 * a * e)) return scale(add(b1, b2), 0.5);
  const s = (b * f - c * e) / den, t = (a * f - b * c) / den;
  return scale(add(add(a1, scale(d1, s)), add(a2, scale(d2, t))), 0.5);
}

/** Convenience: distance helpers used by checks and tests. */
export const linkLengths = (p: CornerPoints) => ({
  ucaFwd: length(sub(p.ucaOut, p.ucaFwd)),
  ucaAft: length(sub(p.ucaOut, p.ucaAft)),
  lcaFwd: length(sub(p.lcaOut, p.lcaFwd)),
  lcaAft: length(sub(p.lcaOut, p.lcaAft)),
  tieRod: length(sub(p.trOuter, p.trInner)),
  ballJoints: length(sub(p.ucaOut, p.lcaOut)),
  damper: p.damperChassis && p.damperArm ? length(sub(p.damperArm, p.damperChassis)) : undefined,
});

/**
 * The solid axle a beam-type design describes (left-side points; the right side mirrors): lower links
 * LCA_Fwd → LCA_Out, upper links UCA_Fwd → UCA_Out (4-link: one per side; 3-link: one in the middle, as
 * given), the Panhard rod (3-link), the spring Dmp_Chs → Dmp_Arm per side, the wheel.
 */
export function solidAxleOf(g: DoubleWishboneGeometry): SolidAxleGeometry {
  const kind = kindOf(g);
  if (kind === 'beamLeaf') return leafAxleOf(g);
  const lower = mirroredLinks([{ name: 'lower', chassis: g.lca.fwd, axle: g.lca.out }]);
  const center = { name: 'upper (center)', chassis: g.uca.fwd, axle: g.uca.out };
  const links = kind === 'beam3'
    ? [...lower, center, ...(g.panhard ? [{ name: 'Panhard rod', chassis: g.panhard.chassis, axle: g.panhard.axle }] : [])]
    : kind === 'beamWatts' ? [...lower, center]
    : [...lower, ...mirroredLinks([{ name: 'upper', chassis: g.uca.fwd, axle: g.uca.out }])];
  return {
    kind: 'solidAxle',
    wheel: { center: g.wheel.center, spinAxis: g.wheel.spinAxis, radius: g.wheel.radius, ...(g.wheel.width ? { width: g.wheel.width } : {}) },
    links,
    ...(g.damper ? { springs: { left: { chassis: g.damper.chassis, axle: g.damper.armPoint } } } : {}),
    ...(kind === 'beamWatts' && g.panhard ? { watts: wattsOf(g.panhard.axle, g.panhard.chassis) } : {}),
    ...(g.steeredAxle ? { steering: steeringOf(g) } : {}),
  };
}

/**
 * A symmetric Watt's linkage from two points: the bar's pivot on the axle (PH_Axle) and the top link's frame
 * end (PH_Chs). The bar stands upright, its ends as far above and below the pivot as the top link's frame end
 * is above it; the bottom link mirrors the top one (to the frame on the other side).
 */
export function wattsOf(pivot: Vec3, topChassis: Vec3): NonNullable<SolidAxleGeometry['watts']> {
  const h = topChassis.y - pivot.y;
  return {
    pivot,
    top: { chassis: topChassis, bar: vec3(pivot.x, pivot.y + h, pivot.z) },
    bottom: { chassis: vec3(2 * pivot.x - topChassis.x, pivot.y - h, topChassis.z), bar: vec3(pivot.x, pivot.y - h, pivot.z) },
  };
}

/** A steered solid axle's kingpin (LCA_Out2 bottom, UCA_Out2 top), knuckle arm (TR_Out) and drag link frame end (TR_In). */
function steeringOf(g: DoubleWishboneGeometry): NonNullable<SolidAxleGeometry['steering']> {
  return { kingpinLower: g.lca.out2 ?? g.lca.out, kingpinUpper: g.uca.out2 ?? g.uca.out, arm: g.tieRod.outer, dragLink: g.tieRod.inner };
}

/**
 * Solid axle on leaf springs (SAE 3-link equivalent; docs/MATH.md § L1): per side the leaf's front half acts
 * like a link from a pivot a quarter of the way from the front eye (LCA_Fwd) to the spring seat (LCA_Out,
 * on the axle), so the seat moves on that ¾-length arc; a stiff virtual link in the middle holds the axle's
 * wind-up (it keeps its pitch, like a parallelogram), and a long virtual lateral link at seat height
 * locates it sideways (the leaves are stiff sideways: roll center ≈ seat height). The leaf's rate is a
 * vertical spring at each seat (its rate = the leaf rate at the seat; as long as the design's coilover was,
 * so its free length, damper stroke and bump stop still fit). Steered, it has the same knuckles, cross tie
 * rod and drag link as a steered link axle.
 */
export function leafAxleOf(g: DoubleWishboneGeometry): SolidAxleGeometry {
  const eye = g.lca.fwd, seat = g.lca.out;
  const L = g.damper ? Math.max(dist(g.damper.chassis, g.damper.armPoint), 1) : 400;
  const piv = add(eye, scale(sub(seat, eye), 0.25));
  return {
    kind: 'solidAxle',
    wheel: { center: g.wheel.center, spinAxis: g.wheel.spinAxis, radius: g.wheel.radius, ...(g.wheel.width ? { width: g.wheel.width } : {}) },
    links: [
      ...mirroredLinks([{ name: 'lower', chassis: piv, axle: seat }]),
      { name: 'upper (center)', chassis: vec3(0, piv.y + 150, piv.z), axle: vec3(0, seat.y + 150, seat.z) },
      { name: 'leaf lateral (virtual)', chassis: vec3(-seat.x - 1500, seat.y, seat.z), axle: seat },
    ],
    springs: { left: { chassis: add(seat, vec3(0, L, 0)), axle: seat } },
    // Steered (a leaf-sprung front axle): knuckles on kingpins at the axle ends, as for the link axles.
    ...(g.steeredAxle ? { steering: steeringOf(g) } : {}),
  };
}

/** The twist-beam axle a twistBeam design describes (bushing LCA_Fwd, shear center LCA_Aft, coilover on the arm). */
export function twistBeamOf(g: DoubleWishboneGeometry): TwistBeamGeometry {
  return {
    kind: 'twistBeam',
    wheel: { center: g.wheel.center, spinAxis: g.wheel.spinAxis, radius: g.wheel.radius, ...(g.wheel.width ? { width: g.wheel.width } : {}) },
    bushing: g.lca.fwd, shearCenter: g.lca.aft,
    ...(g.damper ? { spring: { chassis: g.damper.chassis, arm: g.damper.armPoint } } : {}),
  };
}
