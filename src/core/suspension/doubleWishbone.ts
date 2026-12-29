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
import { type Vec3, vec3, add, sub, scale, length, normalize, rejectFrom, Y_AXIS } from '../math/vec3';
import { mulVec, transpose } from '../math/mat3';
import { call, engine, Kept, type Sent } from '../../sim/engine';
import { TwistBeam, type TwistBeamGeometry } from './twistBeam';
import type { CenterLinkGeometry } from './steering';
import type { BushingStiffness, ComplianceResult } from './compliance';
import type { PartForce } from './partForces';
import type { DamperSpec } from '../vehicle/vehicle';
import type { PartLoad } from './strength';
import { customOrigin, type CustomLinkage, type CustomJoint } from './customLinkage';
import { SolidAxle, type SolidAxleGeometry, type AxleState, type AxleCharacteristics } from './solidAxle';
import type { Poses, SolveResult } from '../solver/system';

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
  /** Round 38, step 6: a second spring, damper or both beside the coilover, on its own mounts. */
  readonly second?: SecondUnit;
}

/**
 * A second spring, damper or both at a corner. `arm`: the body its lower mount is on (in a custom linkage, the body's id;
 * on a solid axle or a twist beam always the axle or the arm). No `springRate`: a damper alone; no `damping`: a spring alone.
 */
export interface SecondUnit {
  readonly chassis: Vec3;
  readonly arm: string;
  readonly armPoint: Vec3;
  /** N/mm and mm. */
  readonly springRate?: number;
  readonly freeLength?: number;
  readonly damping?: DamperSpec;
  /** The corner's own spring's rate: how a load is shared between the two (for the parts' strength). */
  readonly mainRate?: number;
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
  /** The second spring / damper's mounts. */
  secondChassis?: Vec3;
  secondArm?: Vec3;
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

/** Rigid-tire contact point: lowest point of the circle of `radius` in the wheel plane. */
export function contactPoint(center: Vec3, spinAxisUnit: Vec3, radius: number): Vec3 {
  const down = normalize(rejectFrom(Y_AXIS, spinAxisUnit));
  return sub(center, scale(down, radius));
}

/** What the engine says of a corner it built. */
export interface CornerMade { id: number; rackAxis: Vec3; kind: SuspensionKind; bodies: MountBody[]; /** Its number when it is made again (the engine started anew). */ again?: () => number }

/** A corner's linkage, solved in the engine (sim/src/suspension/wishbone.rs), which keeps it between calls. */
export class DoubleWishbone {
  readonly rackAxis: Vec3;
  readonly kind: SuspensionKind;
  /** Moving bodies of this type (a mount on a body it doesn't have goes on the upright). */
  readonly bodies: MountBody[];
  private readonly kept: Kept;
  private designed: CornerState | undefined;
  private axles: { solid: SolidAxle | null; twist: TwistBeam | null } | undefined;

  /** `made`: already built in the engine (an assembled car's). What the geometry can't be is thrown. */
  constructor(readonly geometry: DoubleWishboneGeometry, made?: CornerMade, design?: CornerState) {
    const make = () => call<CornerMade>('corner', [geometry]);
    const m = made ?? make();
    this.rackAxis = m.rackAxis; this.kind = m.kind; this.bodies = m.bodies;
    this.designed = design;
    this.kept = new Kept(m.id, made?.again ?? (() => make().id));
  }
  /** As an argument of the engine's. */
  toJSON(): Sent { return this.kept.toJSON(); }

  private get axle() { return (this.axles ??= { solid: isBeam(this.kind) ? new SolidAxle(solidAxleOf(this.geometry)) : null, twist: this.kind === 'twistBeam' ? new TwistBeam(twistBeamOf(this.geometry)) : null }); }
  /** Solid axle types: the axle itself. */
  get solidAxle(): SolidAxle | null { return this.axle.solid; }
  /** Twist beam: the whole axle (two travels). */
  get twistBeam(): TwistBeam | null { return this.axle.twist; }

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
   * state — e.g. an anti-roll-bar drop-link mount on the lower arm. (Here, not in the engine: the views place many.)
   */
  pointOn(state: CornerState, body: MountBody, designPoint: Vec3): Vec3 {
    const b = this.mountBody(body), pose = state.poses[b]!;
    return add(pose.position, mulVec(pose.rotation, sub(designPoint, this.originOf(b))));
  }

  /** Inverse of pointOn: the design position of the body point that is at `worldPoint` in `state`. */
  designPointOf(state: CornerState, body: MountBody, worldPoint: Vec3): Vec3 {
    const b = this.mountBody(body);
    const pose = state.poses[b]!;
    return add(this.originOf(b), mulVec(transpose(pose.rotation), sub(worldPoint, pose.position)));
  }

  /** Design (static) state: all inputs zero. */
  design(): CornerState { return (this.designed ??= call<CornerState>('cornerDesign', [this])); }

  solve(inputs: CornerInputs, initial?: Poses): CornerState { return call('cornerSolve', [this, inputs, initial]); }

  /**
   * A solid axle or twist beam: both of its corners from ONE solve of the whole axle at the two wheels'
   * travels (and the rack, for a steered axle), so both wheels sit on the same axle. The right corner is
   * given in its own frame (mirrored in X), like any right corner; `axle` is the solved axle itself.
   */
  solveAxle(inputs: { left?: number; right?: number; rack?: number }, initial?: Poses): { left: CornerState; right: CornerState; axle: AxleState } { return call('cornerSolveAxle', [this, inputs, initial]); }

  /**
   * Solve a list of inputs, continuing from neighbouring solutions so large ranges converge.
   * Results are returned in the same order as `values`.
   */
  sweep(values: number[], make: (v: number) => CornerInputs): CornerState[] { return call('cornerSweep', [this, values, values.map(make)]); }

  /**
   * Compliance steer and camber at a solved state: toe and camber change (deg) per kN of side force pushing
   * the tire inboard (an outside wheel in a turn) and per kN of braking force, with the arms' frame pivots as
   * rubber bushings (radial / axial N/mm). Round 17, R9: a multilink's and a solid axle's links by their end bushings, a
   * custom linkage's joints to the frame (hinges, rods, ball mounts). The rigid corner and the twist beam's: null.
   */
  compliance(state: CornerState, stiff?: BushingStiffness): { lateral: ComplianceResult; braking: ComplianceResult } | null { return call('cornerCompliance', [this, state, stiff]); }

  /**
   * Round 11, M4b: each part's force (N) under each force at the contact point (the corner's frame: x outboard, y up,
   * z forward; N) at a solved state, the coilover (spring and damper together) holding the wheel at its travel. Null:
   * a type that isn't one linkage of its own (solid axles, the twist beam), or a linkage that can't hold the force.
   */
  partForces(state: CornerState, forces: Vec3[]): PartForce[][] | null { return call('cornerPartForces', [this, state, forces]); }

  /**
   * Round 23, step 2: the parts' loads under each force at the contact point, as partForces, with their directions:
   *   arms       — each leg (pivot → ball joint), each pivot's bushing, the ball joint (axis: the steering axis);
   *   tie rod, pushrod, multilink links — the rod, and the joint at each end (its force across it: radial);
   *   coilover (or strut) and its mounts; rocker pivot; kingpin; the strut's side load at its top mount;
   *   a custom linkage's joints — by their force's size only.
   */
  partLoads(state: CornerState, forces: Vec3[]): PartLoad[][] | null { return call('cornerPartLoads', [this, state, forces]); }

  /** Round 23, step 3: the parts' loads at a state for any force at the contact point. Null as partLoads. */
  partLoadBasis(state: CornerState): ((F: Vec3) => PartLoad[]) | null {
    const at = (F: Vec3) => call<PartLoad[] | null>('cornerPartLoadsBasis', [this, state, F]);
    return at(vec3(0, 1, 0)) && ((F) => at(F)!);
  }

  /**
   * Round 23: each part's largest load (loadSize, N) over the 1-2-3 cases at the design position, per newton of the
   * corner's static load — the generic estimate's basis, as partRatings is for the tests' part check (× limit ÷ 3 × the
   * static load: the estimate's strength, N). `extra`: other cases' forces per newton (the tie rod's steering case),
   * the tie rod and its ends rated for the larger.
   */
  loadRatings(extra?: ReadonlyMap<string, number>): Map<string, number> | null { return byPart(call('cornerLoadRatings', [this, extra && Object.fromEntries(extra)])); }

  /**
   * Round 17, R10: each part's strength at the design position: the tire force direction (within the tire's grip, see
   * the engine's worst_directions) that loads it most per newton, and the least tire force that way that breaks it, as a
   * multiple of the corner's static load: its rating (partRatings, × `limit` ÷ 3) ÷ its force per newton that way.
   * Weakest first; parts the rated cases barely load (as the tests' part check) have no rating and are left out. Null: no parts.
   */
  partStrength(limit = 4.5, grip = 2, extra?: ReadonlyMap<string, number>): PartStrength[] | null { return call('cornerPartStrength', [this, limit, grip, extra && Object.fromEntries(extra)]); }

  /** Round 17, R10: where a part is (for its arrow), at a state's points; null when it isn't known. */
  partPoint(part: string, p: CornerPoints): Vec3 | null { return call('cornerPartPoint', [this, part, p]); }

  /**
   * Round 11, M4b: each part's largest force (N) over the 1-2-3 load cases at the design position, per newton of the
   * corner's static load (× limit ÷ 3: its rating). Null: no parts (see partForces). Round 21: `extra`, other cases'
   * forces per newton of static load (the tie rod's steering case, steeringEffort.ts tieRodParkingForce), each part
   * rated for the larger.
   */
  partRatings(extra?: ReadonlyMap<string, number>): Map<string, number> | null { return byPart(call('cornerPartRatings', [this, extra && Object.fromEntries(extra)])); }
}
const byPart = (r: [string, number][] | null) => r && new Map(r);

/** The four arm links of a multilink corner (chassis end → upright end); the tie rod is the fifth. */
export const multiLinks: (g: DoubleWishboneGeometry) => { name: string; chassis: Vec3; upright: Vec3 }[] = engine('multiLinks');

/**
 * Virtual pivot of two links (a1 → b1, a2 → b2): the midpoint of the shortest segment between their
 * lines, where the pair acts like one ball joint (multilink virtual steering axis). Parallel links: the
 * midpoint of their upright ends.
 */
export const virtualPivot: (a1: Vec3, b1: Vec3, a2: Vec3, b2: Vec3) => Vec3 = engine('virtualPivot');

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
export const solidAxleOf: (g: DoubleWishboneGeometry) => SolidAxleGeometry = engine('solidAxleOf');

/**
 * A symmetric Watt's linkage from two points: the bar's pivot on the axle (PH_Axle) and the top link's frame
 * end (PH_Chs). The bar stands upright, its ends as far above and below the pivot as the top link's frame end
 * is above it; the bottom link mirrors the top one (to the frame on the other side).
 */
export const wattsOf: (pivot: Vec3, topChassis: Vec3) => NonNullable<SolidAxleGeometry['watts']> = engine('wattsOf');

/** The twist-beam axle a twistBeam design describes (bushing LCA_Fwd, shear center LCA_Aft, coilover on the arm). */
export const twistBeamOf: (g: DoubleWishboneGeometry) => TwistBeamGeometry = engine('twistBeamOf');
