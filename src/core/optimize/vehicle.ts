/**
 * Whole-vehicle optimizer (L7): the same bounded least squares, but every evaluation rebuilds the
 * corners from the candidate hardpoints and runs the whole-car solve (L6) for each load case
 * (cornering, braking, accelerating). Goals are vehicle results: total grip and contact area of all
 * four tires, loaded-tire inclination, roll, lateral load-transfer split, braking pitch, anti-dive /
 * anti-squat, plus bump steer of every corner design so steering stays clean.
 *
 * Variables belong to a corner design (its root corner): with front and rear linked, moving a point
 * moves it on all four corners.
 */
import { vec3, Y_AXIS, type Vec3 } from '../math/vec3';
import type { SteeringSpec } from '../tests/steer';
import type { SignalNodeSpec } from '../tests/signals';
import type { AeroModel } from '../vehicle/aero';
import type { Powertrain } from '../vehicle/powertrain';
import { DoubleWishbone, isBeam, solidAxleOf, twistBeamOf, type DoubleWishboneGeometry, type MountBody } from '../suspension/doubleWishbone';
import type { TrailerSpec } from '../vehicle/towing';
import type { TorqueReaction } from '../vehicle/torqueReaction';
import { insideMargin } from '../vehicle/rollover';
import { dropEnergy, type DropEnergy } from '../vehicle/dropEnergy';
import { characteristics, deg, type Characteristics } from '../suspension/characteristics';
import { fitFreeLength, type BumpStopKind } from '../suspension/spring';
import type { TireCompound } from '../tire/thermal';
import type { StrengthSettings } from '../suspension/strength';
import { partUseTracker, steerRatingOf } from '../tests/partUse';
import type { TireProfile } from '../tire/geometry';
import type { TireForceModel } from '../tire/model';
import { patchGrip, DEFAULT_GRIP, type GripModel, type PatchGrip } from '../tire/grip';
import { DEFAULT_MF, type TireGrip } from '../tire/magicFormula';
import { CornerTable } from '../vehicle/cornerTable';
import { AxleTable, AxleCornerTable } from '../vehicle/axleTable';
import { SolidAxle, axleCharacteristics, type SolidAxleGeometry, type AxleState, type TwoTravelAxle } from '../suspension/solidAxle';
import { TwistBeam } from '../suspension/twistBeam';
import type { BrakeThermal } from '../vehicle/brakeThermal';
import { lineThrough } from '../math/geom';
import { frameRail, frameBottomY, frameMounts, type FrameRail } from '../vehicle/frame';
import { keyDimOf, framePointsOf } from './keyDims';
import {
  CORNER_IDS, isFront, isLeft, placement, poseFns, solveVehicle, staticCornerLoads, designGroundY, brakeOnChassis, driveBand,
  type AxleShared, type CornerLink, type BrakeMount, type CornerId, type DriveMount, type VehicleCorner, type VehicleResult, type ChassisPose, type DiffType, type VehicleInput, type DamperSpec,
} from '../vehicle/vehicle';
import { runStepsSync, type LsqResult } from './leastSquares';
import { multiStartSteps, latinHypercube, rng, sensitivity, type Sensitivity } from './search';
import type { RoadState } from '../tests/segments';
import { checkResiduals } from '../tests/checks';
import type { EffortSpec } from '../suspension/steeringEffort';
import type { BrakeSystem, BrakeDetail, BiasCurve } from '../vehicle/brakes';
import { shimmyReport, steerReturnOf, type ShimmySpec } from './shimmyOf';
import { returnTimeValue } from '../vehicle/steerReturn';
import type { SteerSystem } from '../tests/steerTorque';
import {
  withVariables, variableValue, sampleCorner, cornerGoalResiduals, goalValue, holdValue, holdTarget, getPoint, goalMiss, limitMiss,
  type Variable, type Hold, type ProgressInfo, type Goal, type CornerSamples,
} from './corner';

const G = 9.80665;

export type VehicleGoalKind =
  | 'grip' | 'lateralLimit' | 'brakingLimit' | 'contactArea' | 'inclination' | 'roll' | 'lltd' | 'rollStiffness' | 'pitch' | 'antiDive' | 'antiSquat' | 'bumpSteer' | 'testPass' | 'testReserve' | 'testTime'
  | 'steeringEffort' | 'parkingEffort' | 'scrubLimit' | 'shimmy' | 'recentering' | 'rollover' | 'drop' | 'returnTime' | 'returnOvershoot'
  | 'partStrength';

export interface VehicleGoalMeta {
  short: string; label: string; unit: string; target: number; tolerance: number; hint: string; maximize?: boolean;
  /** Made as small as possible (no target; shown as “min”). */
  minimize?: boolean;
  /** A limit (the target is a maximum): only a value above it counts. */
  limit?: boolean;
  /** A floor (the target is a minimum): only a value below it counts. */
  atLeast?: boolean;
  /**
   * Load case the goal is evaluated in ('limit': its own steady cornering cases up to the grip limit; 'brakeLimit': the
   * same while braking; 'liftOff': its own up to where the inside wheels lift).
   */
  uses: 'all' | 'lateral' | 'braking' | 'accel' | 'geometry' | 'limit' | 'brakeLimit' | 'liftOff' | 'drop';
}

export const VEHICLE_GOAL_META: Record<VehicleGoalKind, VehicleGoalMeta> = {
  grip: { short: 'Total grip', label: 'Total grip (largest)', unit: 'g', target: 0, tolerance: 0.01, maximize: true, uses: 'all', hint: 'Sum of the four tires\' peak force in the direction each must push ÷ vehicle weight, averaged over the load cases. Uses the tire grip model (Magic Formula): load sensitivity rewards even loads, and a wheel leaning into the turn gains camber thrust.' },
  lateralLimit: { short: 'Cornering limit', label: 'Cornering limit (largest)', unit: 'g', target: 0, tolerance: 0.01, maximize: true, uses: 'limit', hint: 'The steady lateral g at which the first axle runs out of grip (front first = the car pushes wide, rear first = it spins), found by solving the whole car at rising g. Load transfer, camber, roll and the tires\' load sensitivity all count. Independent of the load cases above.' },
  brakingLimit: { short: 'Limit braking', label: 'Cornering limit while braking (largest)', unit: 'g', target: 0, tolerance: 0.01, maximize: true, uses: 'brakeLimit', hint: 'The steady lateral g at which the first axle runs out of grip while the car brakes at the braking g of *Braking in a turn* (0.5 g when that is 0): the edge of the g-g diagram on the way into a turn (trail braking). The brake balance decides which axle goes first. Independent of the load cases above.' },
  contactArea: { short: 'Total area', label: 'Total contact area (largest)', unit: 'cm²', target: 0, tolerance: 0.01, maximize: true, uses: 'all', hint: 'Sum of the four patch areas, averaged over the load cases. With the air-spring tire model the area is set mostly by load ÷ pressure; the stiffness model responds to inclination much more.' },
  inclination: { short: 'Outside incl.', label: 'Outside-tire inclination (cornering)', unit: '°', target: -1, tolerance: 0.05, uses: 'lateral', hint: 'Inclination to the ground of the two outside (loaded) tires in the cornering case. + = top outboard.' },
  roll: { short: 'Roll gradient', label: 'Roll gradient (cornering)', unit: '°/g', target: 1, tolerance: 0.02, uses: 'lateral', hint: 'Body roll per g of lateral acceleration.' },
  lltd: { short: 'LLTD front', label: 'Front share of lateral load transfer', unit: '%', target: 50, tolerance: 0.5, uses: 'lateral', hint: 'Above ~50% the car tends to understeer.' },
  rollStiffness: { short: 'Roll stiff. front', label: 'Front share of roll stiffness', unit: '%', target: 50, tolerance: 0.5, uses: 'lateral', hint: 'Front axle\'s share of the load moved through the springs and anti-roll bars (the body-roll part of the transfer; roll centers from each design). More front = more understeer.' },
  pitch: { short: 'Brake pitch', label: 'Pitch under braking', unit: '°', target: 0.5, tolerance: 0.02, uses: 'braking', hint: 'Nose-down pitch in the braking case.' },
  antiDive: { short: 'Anti-dive', label: 'Anti-dive (front, braking)', unit: '%', target: 20, tolerance: 1, uses: 'geometry', hint: 'Classic geometric anti-dive at static height from the side-view IC, brake mount and bias.' },
  antiSquat: { short: 'Anti-squat', label: 'Anti-squat (rear, accelerating)', unit: '%', target: 30, tolerance: 1, uses: 'geometry', hint: 'Classic geometric anti-squat of the powered rear corners (needs powered rear corners).' },
  testReserve: { short: 'Test reserve', label: 'More grip reserve in the tests (largest)', unit: '%', target: 0, tolerance: 1, maximize: true, uses: 'all', hint: 'Lowers every state\'s worst tire grip use, weighted by test priority and segment weight (the worst states count most). Use it to improve a test that already passes. Placeholder grip model.' },
  testTime: { short: 'Test time', label: 'Fastest test time (speeds as maximums)', unit: '', target: 0, tolerance: 1, minimize: true, uses: 'all', hint: 'The tests whose speeds are maximums are scored on their time (the driver planning to its push, the ladder included) in the Tests optimize loop: its weight is how much time counts against the grip reserve and the ride (0: not at all; 1: 1 % faster ≈ 1 point of score; a Fail still costs 100, a warning nothing). Within each round the geometry is moved toward less grip use at the planned speeds (the same push then plans them faster). Shown in the optimize log as the time before → after.' },
  testPass: { short: 'Test passes', label: 'Every tire within its grip (test must pass)', unit: '%', target: 90, tolerance: 1, uses: 'all', hint: 'No tire in any load case may use more than this share of its grip (100% = sliding). With a test selected as the load cases, this makes the test pass with margin. Grip model is a placeholder until real tire data.' },
  steeringEffort: { short: 'Effort at speed', label: 'Steering effort at speed (steered designs)', unit: 'N·m', target: 8, tolerance: 0.2, limit: true, uses: 'geometry', hint: 'Steering-wheel torque to hold both front wheels at the lateral g set in the Steering panel (Effort check at), from the side force on the mechanical + pneumatic trail, through the steering ratio. Only above the limit counts. Reported: the heaviest steered design.' },
  parkingEffort: { short: 'Parking effort', label: 'Steering effort when parking (steered designs)', unit: 'N·m', target: 20, tolerance: 0.5, limit: true, uses: 'geometry', hint: 'Steering-wheel torque to turn both front wheels at standstill (patch twisted about the steering axis’s ground point). Grows with the scrub radius. Only above the limit counts.' },
  scrubLimit: { short: 'Scrub limit', label: 'Scrub radius limit (steered designs)', unit: 'mm', target: 50, tolerance: 1, limit: true, uses: 'geometry', hint: 'Keeps each steered design’s scrub radius (+ or −) under this size: a large one lets braking and bump forces kick the steering. Only above the limit counts.' },
  shimmy: { short: 'Shimmy margin', label: 'Shimmy margin with worn parts (least damping ratio)', unit: '', target: 0.05, tolerance: 0.005, atLeast: true, uses: 'geometry', hint: 'The least damping of the front wheels’ oscillation about their steering axes (4–25 Hz) at any speed up to the shimmy check’s fastest, with worn parts (free play, softer steering, a weaker damper). Below 0 the wheels shimmy (death wobble on a solid axle). Only a value below the target counts. Inputs: Vehicle → Inputs → Shimmy.' },
  recentering: { short: 'Recentering', label: 'Recentering at speed, at least (steered designs)', unit: 'N·m', target: 1, tolerance: 0.05, atLeast: true, uses: 'geometry', hint: 'The torque at the steering wheel that turns both front wheels back to center at speed: the side force at the Effort check g (Steering panel) on the mechanical trail alone — caster makes it; the tire’s pneumatic trail adds to it. Slow, the weight lift must turn them back too (steered a quarter turn of the steering wheel, the front of the car rises — KPI, with caster and scrub — and its weight pushes the wheels back): it only has to be more than 0, being small on a light car (with the check g at 0 the target is for it). Only a value below the target counts. A caster of 0 with no trail is fine in theory but leaves the steering with no return at speed. Reported: the weakest steered design.' },
  rollover: { short: 'Rollover', label: 'Rollover: lift-off g, at least', unit: 'g', target: 1.2, tolerance: 0.01, atLeast: true, uses: 'liftOff', hint: 'The steady lateral g at which the inside wheels lift (the whole car solved: body roll, tire squash and the CG moving out; tires assumed to hold, so it is the margin against tipping, as in Vehicle results → Rollover). Only a value below the target counts. Several solves an evaluation.' },
  drop: { short: 'Drop', label: 'Survives a drop of, at least', unit: 'm', target: 0.5, tolerance: 0.01, atLeast: true, uses: 'drop', hint: 'The flat drop (level, from a standstill) the car takes before its suspension runs out of travel: the energy the springs, bump stops and tires store from ride height to full bump against the car\'s weight falling the drop plus how far the body sinks (the dampers\' share left out: on the safe side). Ride height, the motion ratios and the bump travel move it. After a run the real drop from the target is driven (parts and the driver judged as in Vehicle results → Drop height); if it fails, the target goes up 10 % and the run continues (at most twice). Only a value below the target counts.' },
  returnTime: { short: 'Back to center', label: 'Back to center within (steering let go mid-turn)', unit: 's', target: 1.5, tolerance: 0.02, limit: true, uses: 'geometry', hint: 'Round 21: the steering wheel let go mid-turn (Steering → Power steering and the driver: the speed and lateral g of the check), hands off: the time until the wheels are back within 10 % of where they were — the trail (caster and the tire\u2019s pneumatic trail) turns them back against the steering\u2019s friction and inertia. Too little trail and it is slow or stops short (the friction holds it); only above the limit counts. With Overshoot at most and Effort at speed, caster comes from these instead of a target.' },
  returnOvershoot: { short: 'Overshoot', label: 'Overshoot past center at most (steering let go mid-turn)', unit: '%', target: 15, tolerance: 0.5, limit: true, uses: 'geometry', hint: 'Round 21: in the same check, how far the wheels swing past center after coming back, as a share of where they started: too much trail (or too little damping) and the steering overshoots and oscillates. Only above the limit counts.' },
  partStrength: { short: 'Part strength', label: 'Parts with their own strength within their safety factor (load cases)', unit: '%', target: 100, tolerance: 1, limit: true, uses: 'all', hint: 'Round 23: in every load case (a test\u2019s steady states when one is selected), each part with a strength or a safety factor of its own (Strength menu: your figures, a tube, a catalog rating) \u2014 its load \u00d7 the factor it needs, as a share of its strength. 100 % = right at its factor; only above the limit counts. Reported: the nearest part. Parts left on the estimate aren\u2019t judged: the estimate is rated for what the part\u2019s own geometry puts on it, so moving points moves it too (as the tests\u2019 *Part under its safety factor*). The tests\u2019 own drives can load parts harder than these steady states (bumps, landings): check *Weakest parts* in the results.' },
  bumpSteer: { short: 'Bump steer', label: 'Bump steer (every design)', unit: '°', target: 0, tolerance: 0.01, uses: 'geometry', hint: 'Keeps every corner design free of bump steer over the travel range while the rest is optimized. Reported: worst deviation, °.' },
};
export const VEHICLE_GOAL_KINDS = Object.keys(VEHICLE_GOAL_META) as VehicleGoalKind[];

/**
 * A goal (N3: a range — `lo` and `hi` both given — or a limit with a lower limit `lo`; see corner.ts' Goal).
 * Round 16, R3: `corners` — the corners it is about (absent: all four), for the goals about tires and corners
 * (SCOPED_GOALS); a kind may be given more than once, each with its own scope and target.
 */
export interface VehicleGoal { kind: VehicleGoalKind; target: number; weight: number; lo?: number; hi?: number; corners?: CornerId[] }
/** R3: the whole-car goals about tires and corners, which take a scope (the rest are the car's own). */
export const SCOPED_GOALS: readonly VehicleGoalKind[] = ['grip', 'contactArea', 'inclination', 'bumpSteer', 'steeringEffort', 'parkingEffort', 'scrubLimit', 'recentering', 'partStrength'];
/**
 * R3: a Corner goal (kinematic: camber gain, roll center, KPI, caster…) kept by the whole-car optimizer for one
 * design (its root corner), its value from that design's own travel sweep as the Corner optimizer works it out.
 */
export interface DesignGoal { root: CornerId; goal: Goal }
/** R3: the corners a scoped goal looks at (all four when it has none). */
const scopeOf = (corners?: CornerId[]): readonly CornerId[] => (corners?.length ? corners : CORNER_IDS);
/** N3: the goals that can be a range instead of a target. */
export const VEHICLE_RANGE_GOALS: readonly VehicleGoalKind[] = ['inclination', 'roll', 'lltd', 'rollStiffness', 'pitch', 'antiDive', 'antiSquat'];
export type VehicleVariable = Variable & { root: CornerId };
export type VehicleHold = Hold & { root: CornerId };

export interface RideSpec {
  /** Sprung-body inertia about the sprung CG, kg·m²: roll (about the car's long axis) and pitch. */
  rollInertia: number;
  pitchInertia: number;
  /** Tire vertical damping, N·s/m. */
  tireDamping: number;
  /** Whole-car yaw inertia about the CG, kg·m² (handling; default ≈ mass × (0.45 × wheelbase)²). */
  yawInertia?: number;
  /** Tire relaxation length, mm: the side force builds up over this distance rolled (handling; 0 = at once). */
  relaxation?: number;
}

/** A design's bump stop as the spring's fields. */
const bumpStopSpec = (b: NonNullable<VehicleDesignIn['bumpStop']>) => ({
  bumpStopLength: b.length, bumpStopRate: b.rate,
  ...(b.kind && b.kind !== 'elastic' ? { bumpStopKind: b.kind, ...(b.kind === 'hydraulic' ? { bumpStopDamping: b.damping ?? 0 } : {}) } : {}),
});

export interface VehicleDesignIn {
  geometry: DoubleWishboneGeometry;
  profile: TireProfile;
  model: TireForceModel;
  springRate: number;
  freeLength: number;
  /** (Round 18, S7: kind and a hydraulic one's damping, N·s/m: see SpringSpec.) */
  bumpStop?: { length: number; rate: number; kind?: BumpStopKind; damping?: number };
  unsprungMass: number;
  /** Damper at the damper (ride model). */
  damping?: DamperSpec;
}

/**
 * F28 (round 5): bounds on the characteristics — generic, wide, the same for every car — so optimizing for lap
 * time can't wander into what no one would build (F12: bump steer 9.5 °/100 mm, negative trail, 88 mm scrub).
 * Inside a bound nothing changes; past it the excess costs heavily (a wall). Per design (the steering ones for
 * steered designs only); anti-dive / anti-squat for the car.
 */
export type BoundKind = 'camberGain' | 'rollCenter' | 'bumpSteer' | 'trackChange' | 'kpi' | 'caster' | 'scrubRadius' | 'trail' | 'antiDive' | 'antiSquat';
export interface Bound { kind: BoundKind; min?: number; max?: number }
export const BOUND_META: Record<BoundKind, { label: string; unit: string; min: number; max: number; steered?: boolean; car?: boolean; hint: string }> = {
  camberGain: { label: 'Camber gain', unit: '°/100 mm', min: -6, max: 1, hint: 'Camber change per 100 mm of bump (− = top in).' },
  rollCenter: { label: 'Roll center height', unit: 'mm', min: -50, max: 250, hint: 'Static, above the ground.' },
  bumpSteer: { label: 'Bump steer', unit: '°/100 mm', min: -2, max: 2, hint: 'Toe change per 100 mm of travel: the wheel steering itself over bumps and in roll.' },
  trackChange: { label: 'Track change', unit: 'mm/100 mm', min: -20, max: 20, hint: 'The tire sliding sideways as the suspension moves (scrub).' },
  kpi: { label: 'KPI', unit: '°', min: 0, max: 20, steered: true, hint: 'Kingpin inclination (steered designs).' },
  caster: { label: 'Caster', unit: '°', min: -1, max: 12, steered: true, hint: 'Steered designs.' },
  scrubRadius: { label: 'Scrub radius', unit: 'mm', min: -40, max: 80, steered: true, hint: 'At the ground (steered designs): large values kick the steering.' },
  trail: { label: 'Mechanical trail', unit: 'mm', min: -10, max: 60, steered: true, hint: 'Steered designs: negative trail makes the steering want to turn further by itself.' },
  antiDive: { label: 'Anti-dive', unit: '%', min: -20, max: 100, car: true, hint: 'Front, braking.' },
  antiSquat: { label: 'Anti-squat', unit: '%', min: -20, max: 120, car: true, hint: 'Rear, accelerating.' },
};
export const BOUND_KINDS = Object.keys(BOUND_META) as BoundKind[];
/** A bound a design (or the car: root null) is at or past. */
export interface ActiveBound {
  root: CornerId | null; kind: BoundKind; side: 'min' | 'max'; value: number;
  /** The bound it is held at: the set one, or the start's value when the design started past it (`held`). */
  bound: number;
  /** Past the set bound from the start: held to no worse than its start value (`bound`), the set one being `set`. */
  held?: boolean; set?: number;
}

export interface VehicleProblem {
  /** Corner designs keyed by root corner. */
  designs: Partial<Record<CornerId, VehicleDesignIn>>;
  /** Root (design) of each corner. */
  roots: Record<CornerId, CornerId>;
  /** Steered designs (by root) and their steering-effort inputs, for the steering goals. */
  effort?: Partial<Record<CornerId, EffortSpec>>;
  settings: Record<CornerId, { brake: BrakeMount; drive: DriveMount; abs?: boolean; absLow?: boolean }>;
  /** Differential per axle (chassis-driven axles). */
  diff?: { front?: DiffType; rear?: DiffType };
  /**
   * Round 24, W4: the differential between the front and the rear, when both are driven through differentials
   * (`driveBand`). Absent or open: shared by the drive split, as before.
   */
  centerDiff?: DiffType;
  /**
   * Round 24, W5: the corners the handbrake holds (wired to it in the node view; empty: no handbrake). Absent: the
   * rear wheels with a brake, as before.
   */
  handbrake?: CornerId[];
  /**
   * Round 24, W10: the steering brakes (master cylinders of the Steering brake type, On, with corners wired). Each brakes
   * the corner of its own on the inside of the turn, once the steering is past `from` of its travel to the lock (0–1),
   * in proportion up to its grip at full lock. Absent: none.
   */
  steerBrakes?: { corners: CornerId[]; from: number; /** W11: the signal node wired to its Pull (its value, 0–1, how hard; in place of `from`'s rule). */ pull?: string }[];
  /** Round 24, W11: the signal and logic nodes (worked out each step of a run; `core/tests/signals.ts`). */
  signals?: SignalNodeSpec[];
  /** Brake-based traction control on open differentials (round 5; off by default). */
  brakeTC?: boolean;
  /** R3: Corner goals kept for each design (absent: none). */
  designGoals?: DesignGoal[];
  /** Test states: when given, they replace the fixed load cases. */
  states?: RoadState[];
  /** Steered corners and the rack (tests: the rack travel a turn needs). */
  steering?: SteeringSpec;
  /** Ride model (Phase B): body inertias about the sprung CG (kg·m²) and tire damping (N·s/m). */
  ride?: RideSpec;
  /** Aerodynamics (applied at each test state's speed). Omit = none. */
  /** `wind` (round 18, S6c): the air's own motion, world frame (m/s; x, y the course's top view, z 0) — over time only. */
  aero?: { model: AeroModel; rho: number; wind?: [number, number, number] };
  /** Motor / engine through one gear (round 4, F5): limits the drive at each speed. Omit = none (only the tires limit it). */
  powertrain?: Powertrain;
  /**
   * Round 24, W6: the motors added beyond the first (hub motors, an electric front and a gas rear…): each drives these
   * corners through its own gear (no powertrain: only the tires limit it), with its own center differential when it
   * drives both ends through differentials (absent or open: by the drive split). `powertrain` and `centerDiff` are then
   * the first motor's, driving the driven corners no other motor drives. Absent: one motor drives every driven corner.
   */
  motors?: { powertrain?: Powertrain; corners: CornerId[]; centerDiff?: DiffType }[];
  /**
   * Round 31, R1: the driveshafts' torque reaction per driven axle (absent: none — a frame-mounted differential, a hub
   * motor, a crosswise motor beside its axle, or turned off: the runs' keys unchanged).
   */
  torqueReaction?: TorqueReaction;
  /**
   * Round 31, R2: the frame twists between its front and rear halves (absent: rigid): its torsional stiffness (N·m/rad),
   * damping ratio, and the twist axis' height above the ground (mm; absent: the frame mounts' average height).
   */
  frameTwist?: { stiffness: number; damping?: number; axisHeight?: number };
  /**
   * Static ride height (round 4, F21; round 9, K1: of the frame bottom), mm: the frame bottom's height above the
   * ground at the front / rear axle at rest (frame.ts: the axle's lowest frame mount less `frameOffset`). The
   * spring preload is fitted so the car rests there (the suspension at some travel). Omit = at the design position.
   */
  rideHeight?: { front?: number; rear?: number; corners?: Partial<Record<CornerId, number>> };
  /** Round 9, K1: how far the frame reaches below its lowest mount, mm (0 = the mounts are its bottom). */
  frameOffset?: number;
  mass: number;
  /** CG: x (+ left), height above ground, z (from the front axle, + forward). */
  cg: { x: number; height: number; z: number };
  /** Round 11, M4c: the driver's seat (where the spine meets it) from the CG, mm: ahead (+ forward) and above. Omit = at the CG. */
  seat?: { ahead: number; above: number };
  wheelbase: number;
  /** Front shares, 0–1. */
  brakeBias: number;
  /** Round 24, W9: the brake bias as the braking force rises (a valve's knee); absent: `brakeBias` throughout. */
  brakeBiasCurve?: BiasCurve;
  driveSplit: number;
  autoPreload: boolean;
  shared: { front: AxleShared; rear: AxleShared };
  /** Round 17, R11c: links between corners on different axles. */
  links?: CornerLink[];
  dropLinks: { front: Vec3 | null; rear: Vec3 | null };
  /** R5b: the braking g of the *Cornering limit while braking* goal (omit: LIMIT_BRAKING_G). */
  limitBrakingG?: number;
  /** R4: the Survives-a-drop goal's calibration (× the stored energy: dropEnergy.ts), set before a run from the starting design's real drop. Omit = 1. */
  dropCalibration?: number;
  /** What each axle's drop links are fixed to (default the lower arm). */
  dropLinkOn?: { front?: MountBody; rear?: MountBody };
  droop: number;
  bump: number;
  /** Load cases (0 = off). Lateral is a left turn. */
  cases: {
    lateralG: number; brakingG: number; accelG: number;
    /** Braking in a turn: both at once (off when either is 0). */
    combined?: { lateralG: number; brakingG: number };
    /** R5b: the power-on exit: cornering and accelerating at once (off when either is 0). */
    exit?: { lateralG: number; accelG: number };
    /** Weight of each fixed case in the averaged goals (grip, contact area, test reserve) and in Test passes (default 1). */
    weights?: Partial<Record<FixedCaseKind, number>>;
  };
  goals: VehicleGoal[];
  /** F28: bounds on the characteristics (absent = none). */
  bounds?: Bound[];
  variables: VehicleVariable[];
  holds?: VehicleHold[];
  /**
   * Round 9, K4: dimensions kept within a range (a measured key dimension set to Find): nothing inside it, a stiff
   * wall outside (as the corner problem's ranges). They don't move points on their own.
   */
  ranges?: { root: CornerId; hold: Hold; lo: number; hi: number }[];
  /** Contact-patch pressure model (contact-area goal). */
  grip?: GripModel;
  /** Tire grip model (Magic Formula): grip, slip and pass / fail. */
  tireGrip?: TireGrip;
  /** Round 18, S8: each axle's tires' grip against their tread temperature (a generic curve per kind; absent or 'none': the grip as given). */
  tireCompound?: { front: TireCompound; rear: TireCompound };
  /** Round 24, W13: a corner's own, where its tire (its Tire model node) isn't its axle's (default: its axle's). */
  tireCompoundCorners?: Partial<Record<CornerId, TireCompound>>;
  /**
   * Round 23, step 3: the parts' own strengths and safety factors (suspension/strength.ts; absent: every part on the
   * estimate at 1.5×). The tests record each part's worst load against it (tests/partUse.ts).
   */
  strength?: StrengthSettings;
  /** The rear tires' grip model when they differ from the front (default: the same). */
  tireGripRear?: TireGrip;
  /** Round 16, R6: a corner's own grip model (default: its axle's). */
  tireGripCorners?: Partial<Record<CornerId, TireGrip>>;
  /** Brake hydraulics: the most braking force per axle (N, at the tires) at the most pedal force (N). */
  brakeLimit?: { front: number; rear: number; maxPedal: number };
  /** Brake fade (with brakeLimit): the rotors heat through a test and the pads lose grip when hot. */
  brakeThermal?: BrakeThermal;
  /** Rolling resistance coefficient (force ÷ load, ≈ 0.012); 0 / omitted = none. */
  rollingResistance?: number;
  /** Pneumatic trail of the front tires, mm (steering kickback over time; 0 = estimated where needed). */
  pneumaticTrail?: number;
  /** Round 21, V1 + V2: power steering and the driver's hands (steerTorque.ts); omitted = the steering's forces aren't felt in the drive (the fixed hand rate only). */
  steerSystem?: SteerSystem;
  /** Shimmy inputs (steering stiffness, damper, wear…); omitted = no shimmy model. */
  shimmy?: ShimmySpec;
  /** Detailed brake hydraulics (with brakeLimit): the system and its fluid volumes, for pedal travel in tests. */
  brakeDetail?: { system: BrakeSystem; detail: BrakeDetail };
  /** Towing a trailer (static). */
  trailer?: TrailerSpec;
  /**
   * Solid (beam) axles: the axle's two corners are its wheels (their designs give the tires, springs and
   * unsprung masses; their own linkage geometry is not used).
   */
  axles?: { front?: SolidAxleGeometry; rear?: SolidAxleGeometry };
  keepClose?: number;
  maxIterations?: number;
  /** Gradient runs: 1 = from the current design only; more = also from the best DOE samples (wider search). */
  starts?: number;
  /** Corner-table samples per evaluation (fewer = faster). */
  tableSamples?: number;
}

export type FixedCaseKind = 'lateral' | 'braking' | 'accel' | 'combined' | 'exit';

export interface CaseEval {
  /** 'lateral' | 'braking' | 'accel' | 'combined' | 'exit' for the fixed cases, or the test state's name. */
  name: string;
  kind: FixedCaseKind | 'state';
  g: number;
  /** Cornering and braking g of the case. */
  lateralG: number;
  brakingG: number;
  /** Weight in the averaged goals (test states: priority × segment weight). */
  weight: number;
  /** The road state solved (test states only). */
  state?: RoadState;
  result: VehicleResult;
  grip: Record<CornerId, PatchGrip>;
}

export interface VehicleEval {
  geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>;
  cases: CaseEval[];
  /** Static (design) characteristics of each corner. */
  chars: Record<CornerId, Characteristics>;
  /** The cornering limit (only when a goal needs it). null = not found. */
  limit?: LateralLimit | null;
  /** R5b: the cornering limit while braking (only when a goal needs it). */
  brakeLimit?: LateralLimit | null;
  /** R4: the lift-off g (only when a goal needs it). null = not found. */
  liftOff?: LiftOff | null;
  /** R4: the drop the suspension takes by energy (only when a goal needs it). null = the car at rest didn't solve. */
  drop?: DropEnergy | null;
  /**
   * Round 23, step 5: each part's worst over the load cases, as its load × the safety factor it needs ÷ its strength
   * (only when a goal needs it). null = the car at rest didn't solve (no static loads for the estimates).
   */
  parts?: PartShare[] | null;
}
/**
 * A part's worst share in the load cases (1 = at its safety factor). `own`: it has a strength or a factor of its own,
 * so the goal judges it (an estimate is rated for what its own geometry puts on it: moving points moves it too).
 */
export interface PartShare { id: CornerId; part: string; share: number; case: string; own: boolean }

/** R5c: a torsion bar's rate variable is in N·m/° (the app's unit); the problem's bar is N·mm/rad. */
export const BAR_UNIT = 1000 * (180 / Math.PI);

/**
 * The vehicle optimizer's variables beyond the points (round 5): a design's tire set pressure, an axle's static ride
 * height. The problem at x with them set (static camber / toe are in the geometry: geometriesFor).
 */
export function problemAt(p: VehicleProblem, x: number[]): VehicleProblem {
  let q = p;
  p.variables.forEach((v, i) => {
    const val = x[i]!;
    if (v.point === 'tirePressure') {
      const d = q.designs[v.root];
      if (!d || d.model.kind !== 'gas') return;
      q = { ...q, designs: { ...q.designs, [v.root]: { ...d, model: { ...d.model, conditions: { ...d.model.conditions, setPressure: val } } } } };
    } else if (v.point === 'rideHeight') {
      q = { ...q, rideHeight: { ...q.rideHeight, [isFront(v.root) ? 'front' : 'rear']: val } };
    } else if (v.point === 'springRate' && val > 0) {
      // R5c: the spring (its preload refitted to the ride height as any spring change, when autoPreload).
      const d = q.designs[v.root];
      if (d) q = { ...q, designs: { ...q.designs, [v.root]: { ...d, springRate: val } } };
    } else if (v.point === 'barRate') {
      // R5c: the axle's anti-roll bar (a torsion bar's in N·m/° here, N·mm/rad in the problem).
      const axle = isFront(v.root) ? 'front' : 'rear';
      const a = q.shared[axle].antiRollBar;
      const bar = a.kind === 'wheelRate' ? { ...a, rate: Math.max(0, val) } : a.kind === 'torsionBar' ? { ...a, barRate: Math.max(0, val) * BAR_UNIT } : a;
      q = { ...q, shared: { ...q.shared, [axle]: { ...q.shared[axle], antiRollBar: bar } } };
    } else if (v.point === 'dim:wheelbase' && val > 0) {
      // Round 9, K2: the CG stays at the same share of the wheelbase (the weight split doesn't change).
      q = { ...q, wheelbase: val, cg: { ...q.cg, z: p.wheelbase > 0 ? (q.cg.z * val) / p.wheelbase : q.cg.z } };
    } else if (v.point === 'dim:groundClearance' && v.ref) {
      // The lower axle's ride height, the rake kept.
      const m = Math.min(v.ref.front, v.ref.rear);
      q = { ...q, rideHeight: { ...q.rideHeight, front: val + v.ref.front - m, rear: val + v.ref.rear - m } };
    }
  });
  return q;
}

/** A variable's value in the problem as it is (points, camber / toe from the geometry; pressure, ride height). */
export function vehicleVariableValue(p: VehicleProblem, v: VehicleVariable, designRide?: { front: number; rear: number }): number {
  if (v.point === 'tirePressure') { const m = p.designs[v.root]?.model; return m && m.kind === 'gas' ? m.conditions.setPressure : NaN; }
  if (v.point === 'rideHeight') return (isFront(v.root) ? p.rideHeight?.front ?? designRide?.front : p.rideHeight?.rear ?? designRide?.rear) ?? NaN;
  if (v.point === 'springRate') return p.designs[v.root]?.springRate ?? NaN;
  if (v.point === 'barRate') {
    const a = p.shared[isFront(v.root) ? 'front' : 'rear'].antiRollBar;
    return a.kind === 'wheelRate' ? a.rate : a.kind === 'torsionBar' ? a.barRate / BAR_UNIT : NaN;
  }
  if (v.point === 'dim:wheelbase') return p.wheelbase;
  if (v.point === 'dim:groundClearance') return v.ref ? Math.min(v.ref.front, v.ref.rear) : NaN;
  return variableValue(p.designs[v.root]!.geometry, v);
}

/**
 * The design ride height per axle (mm: the frame bottom above the ground with the car at its design position,
 * −ground Y + the frame bottom's Y) — what a ride-height variable starts from when none is set.
 */
export function designRideHeight(p: VehicleProblem): { front: number; rear: number } {
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry])) as Partial<Record<CornerId, DoubleWishboneGeometry>>;
  const asm = assembleVehicle({ ...p, rideHeight: undefined }, geoms);
  if (!asm) return { front: NaN, rear: NaN };
  return { front: -asm.groundY + frameBottomY(asm.frame, 'front'), rear: -asm.groundY + frameBottomY(asm.frame, 'rear') };
}

/** Each design's geometry at x (the point, camber / toe and dimension variables applied). */
export const geometriesAt = (p: VehicleProblem, x: number[]) => geometriesFor(p, x);
const geometriesFor = (p: VehicleProblem, x: number[]) => {
  const out: Partial<Record<CornerId, DoubleWishboneGeometry>> = {};
  for (const root of Object.keys(p.designs) as CornerId[]) {
    const idx = p.variables.map((v, i) => (v.root === root ? i : -1)).filter((i) => i >= 0);
    out[root] = withVariables(p.designs[root]!.geometry, idx.map((i) => p.variables[i]!), idx.map((i) => x[i]!));
  }
  return out;
};

/** The car built from these geometries: corners, ground, CG. */
export interface AssembledVehicle {
  corners: VehicleCorner[];
  groundY: number;
  cg: Vec3;
  chars: Record<CornerId, Characteristics>;
  built: Map<CornerId, DoubleWishbone>;
  designState: Map<CornerId, ReturnType<DoubleWishbone['design']>>;
  /** Round 9, K1: the frame's bottom rail (vehicle frame, design position); null when no frame mount is known. */
  frame: FrameRail | null;
  /** Round 17, R11b: the axles' shared parts as assembled (a monoshock's preload fitted); absent: the problem's. */
  shared?: VehicleProblem['shared'];
  /** Round 31, R2: the frame mounts' average height (vehicle frame, mm): a frame twist's axis unless set. */
  frameAxisY: number;
}

/** A solid-axle wheel's characteristics in its corner's frame (right wheel mirrored), for the rest of the car. */
function axleWheelChars(s: AxleState, c: ReturnType<typeof axleCharacteristics>, side: 'L' | 'R'): Characteristics {
  const m = (v: Vec3) => (side === 'R' ? vec3(-v.x, v.y, v.z) : v);
  const w = side === 'L' ? s.left : s.right;
  const wc = m(w.center), cp = m(w.contact);
  const sv = c.sideViewIC;
  const angle = (ref: Vec3) => (sv && Math.abs(ref.z - sv.z) > 1e-9 ? Math.atan((sv.y - ref.y) / (ref.z - sv.z)) : 0);
  return {
    camber: side === 'L' ? c.camber.left : c.camber.right, toe: side === 'L' ? c.toe.left : c.toe.right, caster: 0, kpi: 0,
    scrubRadius: NaN, mechanicalTrail: NaN, kingpinOffsetAtWheelCenter: NaN, casterOffsetAtWheelCenter: NaN,
    wheelCenter: wc, contactPoint: cp, groundY: cp.y, halfTrack: Math.abs(cp.x),
    steeringAxis: lineThrough(cp, vec3(cp.x, cp.y + 1, cp.z)), steeringAxisAtGround: null,
    instantAxis: null, frontViewIC: null, fvsa: Infinity,
    sideViewIC: sv ? vec3(wc.x, sv.y, sv.z) : null, svsa: sv ? cp.z - sv.z : Infinity,
    rollCenterHeight: c.rollCenterHeight, antiAngleContact: angle(cp), antiAngleWheelCenter: angle(wc),
  };
}

export function assembleVehicle(p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>): AssembledVehicle | null {
  const range: [number, number] = [-Math.abs(p.droop), Math.abs(p.bump)];
  const n = p.tableSamples ?? 21;
  const built = new Map<CornerId, DoubleWishbone>();
  try {
    for (const root of Object.keys(geometries) as CornerId[]) built.set(root, new DoubleWishbone(geometries[root]!));
  } catch { return null; }
  const designState = new Map<CornerId, ReturnType<DoubleWishbone['design']>>();
  for (const [root, c] of built) {
    const d = c.design();
    if (d.solve.status !== 'converged') return null;
    designState.set(root, d);
  }
  const chars = {} as Record<CornerId, Characteristics>;
  const contactX = {} as Record<CornerId, number>;
  for (const id of CORNER_IDS) {
    chars[id] = characteristics(designState.get(p.roots[id])!);
    contactX[id] = chars[id].contactPoint.x;
  }
  // Solid axles: build them, and give their wheels the characteristics the rest of the car reads. A drop-link
  // anti-roll bar's mount is tracked on the axle (or each twist-beam arm).
  const axles: Partial<Record<'front' | 'rear', { axle: TwoTravelAxle; table: AxleTable; design: AxleState }>> = {};
  for (const which of ['front', 'rear'] as const) {
    // A beam-type design on this axle (the corner's root) makes it a solid axle too.
    const rootG = geometries[p.roots[which === 'front' ? 'FL' : 'RL']];
    const g = p.axles?.[which] ?? (rootG && isBeam(rootG.kind) ? solidAxleOf(rootG) : undefined);
    // A twist beam couples the two wheels too (its corners' characteristics already describe it).
    if (!g && rootG?.kind === 'twistBeam') {
      try {
        const axle = new TwistBeam(twistBeamOf(rootG));
        const design = axle.design();
        if (design.solve.status !== 'converged') return null;
        axles[which] = { axle, table: new AxleTable(axle, range, Math.max(9, Math.min(21, n - 4)), 0, p.dropLinks[which] ?? undefined), design };
      } catch { return null; }
      continue;
    }
    if (!g) continue;
    try {
      const axle = new SolidAxle(g);
      const design = axle.design();
      if (design.solve.status !== 'converged') return null;
      axles[which] = { axle, table: new AxleTable(axle, range, Math.max(9, Math.min(21, n - 4)), 0, p.dropLinks[which] ?? undefined), design };
      const ac = axleCharacteristics(axle, design);
      for (const id of (which === 'front' ? ['FL', 'FR'] : ['RL', 'RR']) as CornerId[]) {
        chars[id] = axleWheelChars(design, ac, isLeft(id) ? 'L' : 'R');
        contactX[id] = chars[id].contactPoint.x;
      }
    } catch { return null; }
  }
  const cgRel = vec3(p.cg.x, p.cg.height, p.cg.z);
  const loads = staticCornerLoads(p.mass, cgRel, p.wheelbase, contactX);
  // The ground at the design position (it depends only on the design and the static loads), and each axle's
  // travel at rest for a set ride height.
  const groundY = designGroundY(CORNER_IDS.map((id) => {
    const d = p.designs[p.roots[id]]!;
    const ax = axles[isFront(id) ? 'front' : 'rear'];
    if (ax) {
      const w = isLeft(id) ? ax.design.left : ax.design.right;
      return { contactY: w.contact.y, profile: d.profile, model: d.model, staticLoad: loads[id], tilt: w.spinAxis.y };
    }
    const ds = designState.get(p.roots[id])!;
    return { contactY: ds.points.contact.y, profile: d.profile, model: d.model, staticLoad: loads[id], tilt: ds.spinAxis.y };
  }));
  const frame = frameRail(p, geometries);
  const restTravel = (id: CornerId) => staticTravelFor(groundY, cornerRideHeight(p.rideHeight, id), p.droop, p.bump, frameBottomY(frame, isFront(id) ? 'front' : 'rear')).travel;
  const tables = new Map<string, CornerTable>();
  const corners: VehicleCorner[] = [];
  // A corner's own grip model, else the rear's when it differs (else the problem's, through `tireGrip`).
  const gripOf = (id: CornerId) => { const g = p.tireGripCorners?.[id] ?? (!isFront(id) ? p.tireGripRear : undefined); return g ? { grip: g } : {}; };
  // Round 17, R11b: on a monoshock axle the corners' own springs and dampers aren't there (their bump stops are).
  const mono = (id: CornerId) => p.shared[isFront(id) ? 'front' : 'rear'].heaveSpring.kind === 'monoshock';
  for (const id of CORNER_IDS) {
    const root = p.roots[id];
    const d0 = p.designs[root]!;
    const d = mono(id) ? { ...d0, springRate: 0, freeLength: 0, damping: undefined } : d0;
    const ax = axles[isFront(id) ? 'front' : 'rear'];
    if (ax) {
      // A wheel of a solid axle: preload from the axle's heave motion ratio (both sides move together).
      const side = isLeft(id) ? 'L' : 'R';
      const tr = restTravel(id);
      const s0 = ax.table.at(side, tr, tr);
      const mr = -(s0.dL + s0.dLX);
      const freeLength = p.autoPreload && !mono(id) && Number.isFinite(s0.L) && mr > 1e-6 ? s0.L + Math.max(0, loads[id] - d.unsprungMass * G) / mr / d.springRate : d.freeLength;
      corners.push({
        id, table: new AxleCornerTable(ax.table, side), axle: { table: ax.table, side }, unsprungMass: d.unsprungMass,
        tire: { profile: d.profile, model: d.model, ...gripOf(id) },
        brake: p.settings[id].brake, drive: p.settings[id].drive, abs: p.settings[id].abs ?? true, ...(p.settings[id].absLow ? { absLow: true } : {}),
        spring: { rate: d.springRate, freeLength, ...(d.bumpStop ? bumpStopSpec(d.bumpStop) : {}) },
        ...(d.damping ? { damper: d.damping } : {}),
      });
      continue;
    }
    const dl = isFront(id) ? p.dropLinks.front : p.dropLinks.rear;
    const dlOn = (isFront(id) ? p.dropLinkOn?.front : p.dropLinkOn?.rear) ?? 'lca';
    const key = `${root}|${dl ? `${dl.x},${dl.y},${dl.z},${dlOn}` : '-'}`;
    let table = tables.get(key);
    if (!table) {
      try { table = new CornerTable(built.get(root)!, 0, range, n, dl ? { body: dlOn, point: dl } : undefined); } catch { return null; }
      tables.set(key, table);
    }
    const freeLength = p.autoPreload && !mono(id) && d.geometry.kind !== 'rigid' ? fitFreeLength(built.get(root)!, d.springRate, Math.max(0, loads[id] - d.unsprungMass * G), restTravel(id)) : d.freeLength;
    corners.push({
      id, table, unsprungMass: d.unsprungMass, ...(d.geometry.kind === 'rigid' ? { rigid: true } : {}), tire: { profile: d.profile, model: d.model, ...gripOf(id) },
      brake: p.settings[id].brake, drive: p.settings[id].drive, abs: p.settings[id].abs ?? true, ...(p.settings[id].absLow ? { absLow: true } : {}),
      spring: { rate: d.springRate, freeLength, ...(d.bumpStop ? bumpStopSpec(d.bumpStop) : {}) },
      ...(d.damping ? { damper: d.damping } : {}),
    });
  }
  // Round 17, R11b: a monoshock's preload (N at each wheel at travel 0): with auto preload (or none set) what carries the
  // axle at its ride height — the tire's static load less the wheel's weight, through the contact's motion per mm of
  // travel, less the shock's rate over the travel at rest (one shock: the mean of the two sides).
  const fitted = fitMonoshocks(p.shared, corners, (id) => Math.max(0, loads[id] - p.designs[p.roots[id]]!.unsprungMass * G), restTravel, p.autoPreload);
  const shared = fitted === p.shared ? undefined : fitted;
  // Round 31, R2: where a frame twists unless set: the frame mounts' average height.
  const mounts = CORNER_IDS.flatMap((id) => { const g = geometries[p.roots[id]]; return g ? frameMounts(g).map((m) => m.p.y) : []; });
  const frameAxisY = mounts.length ? mounts.reduce((a, b) => a + b, 0) / mounts.length : groundY + p.cg.height / 2;
  return { corners, groundY, cg: vec3(p.cg.x, groundY + p.cg.height, p.cg.z), chars, built, designState, frame, frameAxisY, ...(shared ? { shared } : {}) };
}

/**
 * Round 17, R11b: the axles' shared parts with each monoshock's preload (N at each wheel at travel 0) fitted to carry its
 * axle at its ride height — with auto preload, or when none is set: the wheel's sprung load (`sprung`, N) through the
 * contact's motion per mm of travel, less the shock's rate over the travel at rest (one shock: the mean of the two
 * sides). The same object back when there's nothing to fit.
 */
export function fitMonoshocks(shared: VehicleProblem['shared'], corners: Pick<VehicleCorner, 'id' | 'table'>[], sprung: (id: CornerId) => number, restTravel: (id: CornerId) => number, autoPreload: boolean): VehicleProblem['shared'] {
  let out = shared;
  for (const which of ['front', 'rear'] as const) {
    const hs = shared[which].heaveSpring;
    if (hs.kind !== 'monoshock' || (!autoPreload && hs.preload !== undefined)) continue;
    const ids: CornerId[] = which === 'front' ? ['FL', 'FR'] : ['RL', 'RR'];
    const need = ids.map((id) => {
      const c = corners.find((x) => x.id === id);
      const tr = restTravel(id);
      const m = c ? c.table.at(tr).dcpm.y : 1;
      return sprung(id) * (Number.isFinite(m) && m > 0.2 ? m : 1) - hs.rate * tr;
    });
    out = { ...out, [which]: { ...shared[which], heaveSpring: { ...hs, preload: (need[0]! + need[1]!) / 2 } } };
  }
  return out;
}

/**
 * Round 16, R6b: a corner's ride height target — its axle's, plus the corner's own offset (mm; cross weight: a corner
 * set higher or lower than its axle makes the springs on that diagonal carry more or less). No axle value: none.
 */
export function cornerRideHeight(r: VehicleProblem['rideHeight'], id: CornerId): number | undefined {
  const a = isFront(id) ? r?.front : r?.rear;
  return a === undefined ? undefined : a + (r?.corners?.[id] ?? 0);
}

/**
 * The suspension's travel at rest (mm, + bump) for a set ride height (the frame bottom above the ground at that
 * axle; `frameY` the frame bottom's height in the chassis frame, 0 = the chassis reference): the design ride
 * height is −groundY + frameY, so the car sits (design − target) into its travel; kept 2 mm inside the droop /
 * bump limits (`clamped` says so). No target: 0 (the design position).
 */
export function staticTravelFor(groundY: number, target: number | undefined, droop: number, bump: number, frameY = 0): { travel: number; clamped: boolean; design: number } {
  const design = -groundY + frameY;
  if (target === undefined || !Number.isFinite(target)) return { travel: 0, clamped: false, design };
  const want = design - target;
  const lo = -Math.abs(droop) + 2, hi = Math.abs(bump) - 2;
  const travel = Math.min(hi, Math.max(lo, want));
  return { travel, clamped: travel !== want, design };
}

export interface CaseSpec {
  name: string; kind: CaseEval['kind']; g: number;
  lateralG: number; brakingG: number; accelG: number; gravityScale?: number; groundOffset?: Partial<Record<CornerId, number>>;
  state?: RoadState;
  weight?: number;
}

/** The load cases of a problem: its test states, or the fixed cornering / braking / accelerating cases. */
export function caseList(p: VehicleProblem): CaseSpec[] {
  if (p.states?.length) {
    return p.states.map((st) => ({
      name: st.name, kind: 'state' as const, g: Math.hypot(st.ay, st.ax),
      lateralG: st.lateralG, brakingG: st.brakingG, accelG: st.accelG, gravityScale: st.gravityScale, groundOffset: st.groundOffset, state: st,
    }));
  }
  const out: CaseSpec[] = [];
  const w = (k: FixedCaseKind) => Math.max(0, p.cases.weights?.[k] ?? 1);
  if (p.cases.lateralG) out.push({ name: 'lateral', kind: 'lateral', g: p.cases.lateralG, lateralG: p.cases.lateralG, brakingG: 0, accelG: 0, weight: w('lateral') });
  if (p.cases.brakingG) out.push({ name: 'braking', kind: 'braking', g: p.cases.brakingG, lateralG: 0, brakingG: p.cases.brakingG, accelG: 0, weight: w('braking') });
  if (p.cases.accelG) out.push({ name: 'accel', kind: 'accel', g: p.cases.accelG, lateralG: 0, brakingG: 0, accelG: p.cases.accelG, weight: w('accel') });
  const cb = p.cases.combined;
  if (cb && cb.lateralG && cb.brakingG) out.push({ name: 'combined', kind: 'combined', g: Math.hypot(cb.lateralG, cb.brakingG), lateralG: cb.lateralG, brakingG: cb.brakingG, accelG: 0, weight: w('combined') });
  const ex = p.cases.exit;
  if (ex && ex.lateralG && ex.accelG) out.push({ name: 'exit', kind: 'exit', g: Math.hypot(ex.lateralG, ex.accelG), lateralG: ex.lateralG, brakingG: 0, accelG: ex.accelG, weight: w('exit') });
  return out;
}

/** The whole-car solver's input for a load case on an assembled car. */
export const vehicleInputOf = (p: VehicleProblem, asm: AssembledVehicle, c: Omit<CaseSpec, 'name' | 'kind' | 'g'> & { speed?: number }): VehicleInput => ({
  ...(p.aero && (c.speed ?? c.state?.speed ?? 0) > 0 ? { aero: { model: p.aero.model, rho: p.aero.rho, speed: c.speed ?? c.state?.speed ?? 0 } } : {}),
  corners: asm.corners, totalMass: p.mass, cg: asm.cg, wheelbase: p.wheelbase, groundY: asm.groundY,
  lateralG: c.lateralG, brakingG: c.brakingG, brakeBias: p.brakeBias, ...(p.brakeBiasCurve ? { brakeBiasCurve: p.brakeBiasCurve } : {}), accelG: c.accelG, driveSplit: p.driveSplit, shared: asm.shared ?? p.shared,
  ...(p.links?.length ? { links: p.links } : {}),
  gravityScale: c.gravityScale, groundOffset: c.groundOffset, tireGrip: p.tireGrip ?? DEFAULT_MF, diff: p.diff,
  ...(p.centerDiff && p.centerDiff !== 'open' ? { centerDiff: p.centerDiff } : {}),
  ...(p.brakeLimit ? { brakeLimit: p.brakeLimit } : {}),
  ...(p.trailer ? { trailer: p.trailer } : {}),
  ...(p.rollingResistance && (c.speed ?? c.state?.speed ?? 0) > 0 ? { rollingResistance: p.rollingResistance } : {}),
  ...((c.speed ?? c.state?.speed ?? 0) > 0 ? { speed: c.speed ?? c.state?.speed ?? 0 } : {}),
  ...(p.brakeTC ? { brakeTC: true } : {}),
  ...(p.torqueReaction ? { torqueReaction: p.torqueReaction } : {}),
  ...(p.frameTwist && p.frameTwist.stiffness > 0 ? { frameTwist: {
    stiffness: p.frameTwist.stiffness, ...(p.frameTwist.damping !== undefined ? { damping: p.frameTwist.damping } : {}),
    axisY: p.frameTwist.axisHeight !== undefined ? asm.groundY + p.frameTwist.axisHeight : asm.frameAxisY,
  } } : {}),
});

/** Solve one load case on an assembled car. null = didn't converge. */
export function solveCase(p: VehicleProblem, asm: AssembledVehicle, c: CaseSpec, guess?: ChassisPose): CaseEval | null {
  const grip = p.grip ?? DEFAULT_GRIP;
  const result = solveVehicle(vehicleInputOf(p, asm, c), { guess });
  if (!result.converged) return null;
  const P = poseFns(result.pose);
  const g = {} as Record<CornerId, PatchGrip>;
  for (const id of CORNER_IDS) {
    const root = p.roots[id];
    // The solved wheel (world): wheel center and spin axis.
    const wc = result.corners[id].wheelCenter;
    const axis = result.corners[id].axisWorld;
    g[id] = patchGrip(wc, axis, { point: vec3(0, result.corners[id].groundY, 0), normal: Y_AXIS }, p.designs[root]!.profile, result.corners[id].tireLoad, grip);
  }
  return { name: c.name, kind: c.kind, g: c.g, lateralG: c.lateralG, brakingG: c.brakingG, weight: c.state?.weight ?? c.weight ?? 1, state: c.state, result, grip: g };
}

/** Where the car runs out of cornering grip: the lateral g, the axle that goes first and the other axle's grip use then. */
export interface LateralLimit { g: number; axle: 'front' | 'rear'; other: number; pose: ChassisPose; solves: number }

/** R5b: the braking g of the cornering limit while braking, when the problem gives none. */
export const LIMIT_BRAKING_G = 0.5;

/**
 * The steady cornering limit (left turn): the lateral g at which the front or rear axle's grip use reaches 1. Secant
 * steps on the worst axle's use from a first guess of 1 g, kept inside a bracket. R5b: `brakingG` — the same while
 * braking at that g (0 when the braking alone takes an axle's grip).
 */
export function lateralLimit(p: VehicleProblem, asm: AssembledVehicle, warm?: { g: number; pose?: ChassisPose }, brakingG = 0): LateralLimit | null {
  let guess = warm?.pose, solves = 0;
  const use = (g: number) => {
    solves++;
    const e = solveCase(p, asm, { name: 'limit', kind: 'lateral', g, lateralG: g, brakingG, accelG: 0 }, guess);
    if (!e?.result.grip) return null;
    guess = e.result.pose;
    const a = e.result.grip.axles;
    return { u: Math.max(a.front, a.rear), a };
  };
  if (brakingG > 0) {
    const r = use(0.01);
    if (r && r.u >= 1) return { g: 0, axle: r.a.front >= r.a.rear ? 'front' : 'rear', other: Math.min(r.a.front, r.a.rear), pose: guess!, solves };
  }
  let lo = 0, hi = 5;
  let g0 = warm && warm.g > 0.05 && warm.g < hi ? warm.g : 1, r0 = use(g0);
  if (!r0) return null;
  let g1 = Math.min(hi, Math.max(0.05, g0 / Math.max(r0.u, 1e-3)));
  for (let i = 0; i < 10; i++) {
    if (r0.u < 1) lo = Math.max(lo, g0); else hi = Math.min(hi, g0);
    const r1 = use(g1);
    if (!r1) return null;
    if (Math.abs(r1.u - 1) < 1e-7 || hi - lo < 1e-7) return { g: g1, axle: r1.a.front >= r1.a.rear ? 'front' : 'rear', other: Math.min(r1.a.front, r1.a.rear), pose: guess!, solves };
    if (r1.u < 1) lo = Math.max(lo, g1); else hi = Math.min(hi, g1);
    const slope = (r1.u - r0.u) / (g1 - g0);
    let g2 = slope > 1e-6 ? g1 + (1 - r1.u) / slope : (lo + hi) / 2;
    if (!(g2 > lo && g2 < hi)) g2 = (lo + hi) / 2;
    g0 = g1; r0 = r1; g1 = g2;
  }
  return null;
}

/** The last cornering limit found per guesses object (warm start); R5b: the one while braking. */
const lastLimit = new WeakMap<object, { g: number; pose: ChassisPose }>();
const lastBrakeLimit = new WeakMap<object, { g: number; pose: ChassisPose }>();

/** R4: where the inside wheels lift: the lateral g, and the pose just below it (a warm start). */
export interface LiftOff { g: number; pose?: ChassisPose; solves: number }
/** Past this the car is taken as not tipping in a steady turn (the value is capped here). */
export const LIFT_OFF_MAX = 4;
/**
 * R4: the steady lateral g (left turn) at which an inside tire carries no more than its own wheel and 1 % of the car's
 * weight (`insideMargin`), the whole car solved (as rolloverStats in Vehicle results; tires assumed to hold). A bracket from the first guess (1 g, or
 * the last one found), then regula falsi (Illinois) on the inside load share; a solve past the tipping point (no
 * equilibrium) counts as past it. LIFT_OFF_MAX when it holds beyond that.
 */
export function liftOffG(p: VehicleProblem, asm: AssembledVehicle, warm?: { g: number; pose?: ChassisPose }): LiftOff | null {
  let solves = 0;
  let loPose = warm?.pose;
  const at = (g: number): { f: number; pose: ChassisPose } | null => {
    solves++;
    const input = vehicleInputOf(p, asm, { lateralG: g, brakingG: 0, accelG: 0 });
    const r = solveVehicle(input, { guess: loPose });
    if (!r.converged) return null;
    return { f: insideMargin(input, r), pose: r.pose };
  };
  let lo = 0, flo = 0, hi = NaN, fhi: number | null = null;
  const rest = at(0);
  if (!rest) return null;
  flo = rest.f; loPose = rest.pose;
  if (flo <= 0) return { g: 0, pose: loPose, solves };
  // The bracket: from the first guess up (× 1.25) or down (× 0.8).
  let g = warm && warm.g > 0.05 && warm.g < LIFT_OFF_MAX ? warm.g : 1;
  for (let k = 0; k < 24; k++) {
    const r = at(g);
    if (r && r.f > 0) {
      lo = g; flo = r.f; loPose = r.pose;
      if (!Number.isNaN(hi)) break;
      if (g >= LIFT_OFF_MAX) return { g: LIFT_OFF_MAX, pose: loPose, solves };
      g = Math.min(LIFT_OFF_MAX, g * 1.25);
    } else {
      hi = g; fhi = r ? r.f : null;
      if (lo > 0 || g <= 0.05) break;
      g = Math.max(0.05, g * 0.8);
    }
  }
  if (Number.isNaN(hi)) return { g: lo, pose: loPose, solves };
  let side = 0;
  for (let k = 0; k < 40 && hi - lo > 1e-6; k++) {
    let t = fhi !== null && flo - fhi > 0 ? lo + ((hi - lo) * flo) / (flo - fhi) : (lo + hi) / 2;
    if (!(t > lo + 1e-9 && t < hi - 1e-9)) t = (lo + hi) / 2;
    const r = at(t);
    if (r && Math.abs(r.f) < 1e-9) return { g: t, pose: r.pose, solves };
    if (r && r.f > 0) {
      lo = t; flo = r.f; loPose = r.pose;
      if (side === 1 && fhi !== null) fhi /= 2;
      side = 1;
    } else {
      hi = t; fhi = r ? r.f : null;
      if (side === -1) flo /= 2;
      side = -1;
    }
  }
  return { g: fhi !== null && flo - fhi > 0 ? lo + ((hi - lo) * flo) / (flo - fhi) : (lo + hi) / 2, pose: loPose, solves };
}
/** The last lift-off found per guesses object (warm start). */
const lastLiftOff = new WeakMap<object, { g: number; pose?: ChassisPose }>();

/**
 * Build the corners and run every load case for the given geometries. null = can't be assembled/solved.
 * `guesses`: warm starts per case (and the cornering limit's); updated with the solved poses unless `frozen`.
 */
export function evaluateVehicle(p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, guesses?: Partial<Record<string, ChassisPose>>, frozen = false): VehicleEval | null {
  const asm = assembleVehicle(p, geometries);
  if (!asm) return null;
  const cases: CaseEval[] = [];
  for (const c of caseList(p)) {
    const e = solveCase(p, asm, c, guesses?.[c.name]);
    if (!e) return null;
    if (guesses && !frozen) guesses[c.name] = e.result.pose;
    cases.push(e);
  }
  // The cornering limit, only when a goal asks for it (several solves).
  let limit: LateralLimit | null | undefined;
  if (p.goals.some((g) => VEHICLE_GOAL_META[g.kind].uses === 'limit')) {
    // Warm start from the last limit found with these guesses (an optimizer step moves it only a little).
    const last = guesses ? lastLimit.get(guesses) : undefined;
    limit = lateralLimit(p, asm, last ?? { g: 1, pose: guesses?.lateral });
    if (guesses && limit && !frozen) lastLimit.set(guesses, { g: limit.g, pose: limit.pose });
  }
  // R5b: the cornering limit while braking, likewise.
  let brakeLimit: LateralLimit | null | undefined;
  if (p.goals.some((g) => VEHICLE_GOAL_META[g.kind].uses === 'brakeLimit')) {
    const last = guesses ? lastBrakeLimit.get(guesses) : undefined;
    brakeLimit = lateralLimit(p, asm, last ?? { g: 0.8, pose: guesses?.combined ?? guesses?.lateral }, p.limitBrakingG ?? LIMIT_BRAKING_G);
    if (guesses && brakeLimit && !frozen) lastBrakeLimit.set(guesses, { g: brakeLimit.g, pose: brakeLimit.pose });
  }
  // R4: the lift-off g, only when a goal asks for it.
  let liftOff: LiftOff | null | undefined;
  if (p.goals.some((g) => VEHICLE_GOAL_META[g.kind].uses === 'liftOff')) {
    const last = guesses ? lastLiftOff.get(guesses) : undefined;
    liftOff = liftOffG(p, asm, last);
    if (guesses && liftOff && !frozen) lastLiftOff.set(guesses, { g: liftOff.g, pose: liftOff.pose });
  }
  // R4: the drop by energy, only when a goal asks for it (one solve at rest).
  let drop: DropEnergy | null | undefined;
  if (p.goals.some((g) => VEHICLE_GOAL_META[g.kind].uses === 'drop')) {
    const input = vehicleInputOf(p, asm, { lateralG: 0, brakingG: 0, accelG: 0 });
    const rest = solveVehicle(input, { guess: guesses?.dropRest });
    if (guesses && rest.converged && !frozen) guesses.dropRest = rest.pose;
    drop = dropEnergy(input, rest, p.dropCalibration ?? 1);
  }
  // Round 23, step 5: each part's worst in the load cases, only when a goal asks for it.
  const parts = p.goals.some((g) => g.kind === 'partStrength') ? partShares(p, asm, cases, guesses, frozen) : undefined;
  return { geometries, cases, chars: asm.chars, ...(limit !== undefined ? { limit } : {}), ...(brakeLimit !== undefined ? { brakeLimit } : {}), ...(liftOff !== undefined ? { liftOff } : {}), ...(drop !== undefined ? { drop } : {}), ...(parts !== undefined ? { parts } : {}) };
}

/**
 * Round 23, step 5: each part's worst share in the load cases (its load × the safety factor it needs ÷ its strength),
 * judged as the tests judge it (partUse.ts: the same strengths, estimates and positions). Each case's tire forces
 * (world) are turned into the chassis, then each corner's frame (x outboard), at the corner's solved travel and the
 * case's rack.
 */
function partShares(p: VehicleProblem, asm: AssembledVehicle, cases: CaseEval[], guesses?: Partial<Record<string, ChassisPose>>, frozen = false): PartShare[] | null {
  const rest = solveVehicle(vehicleInputOf(p, asm, { lateralG: 0, brakingG: 0, accelG: 0 }), { guess: guesses?.partRest });
  if (!rest.converged) return null;
  if (guesses && !frozen) guesses.partRest = rest.pose;
  const staticLoad = Object.fromEntries(CORNER_IDS.map((id) => [id, rest.corners[id].tireLoad])) as Record<CornerId, number>;
  const uses = partUseTracker(p, asm, staticLoad, PART_LIMIT, (id, c) => c.loadRatings(steerRatingOf(p, asm, id, staticLoad[id])));
  const caseOf = new Map<string, string>();
  cases.forEach((c, i) => {
    const { roll, pitch } = c.result.pose;
    const cr = Math.cos(roll), sr = Math.sin(roll), cp = Math.cos(pitch), sp = Math.sin(pitch);
    CORNER_IDS.forEach((id, k) => {
      const r = c.result.corners[id];
      // World → chassis (the inverse of poseFns: un-roll, then un-pitch), then the corner's frame (x outboard).
      const x = r.lateralForce, y = r.tireLoad, z = r.longitudinalForce;
      const x1 = x * cr + y * sr, y1 = -x * sr + y * cr;
      const force = vec3(isLeft(id) ? x1 : -x1, y1 * cp + z * sp, -y1 * sp + z * cp);
      uses.step(k, { fx: 0, fy: 0, load: r.tireLoad, travel: r.travel, rack: c.state?.rack ?? 0, force }, i, i);
    });
    caseOf.set(String(i), c.name);
  });
  return CORNER_IDS.flatMap((id) => Object.entries(uses.run[id] ?? {}).map(([part, w]) => {
    const s = uses.specOf(id, part);
    return { id, part, share: w.use * s.factor, case: caseOf.get(String(w.segment)) ?? '', own: s.own };
  }));
}
/** The estimate's basis (as the tests' Part overloaded rates parts). */
const PART_LIMIT = 4.5;

const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);

function lltdOf(c: CaseEval): number | null {
  const r = c.result.corners;
  const tf = (r.FR.tireLoad - r.FL.tireLoad) / 2;
  const tr = (r.RR.tireLoad - r.RL.tireLoad) / 2;
  return tf + tr !== 0 ? (100 * tf) / (tf + tr) : null;
}

/** Front share of the spring-path (elastic) transfer: total minus the roll-center part, per axle. */
function rollStiffnessShareOf(c: CaseEval, chars: Record<CornerId, { rollCenterHeight: number | null }>): number | null {
  const r = c.result.corners;
  const part = (l: CornerId, rr: CornerId) => {
    const total = Math.abs(r[rr].tireLoad - r[l].tireLoad) / 2;
    const track = Math.abs(r[l].contact.x - r[rr].contact.x);
    const h = chars[l].rollCenterHeight ?? 0;
    return total - (track > 0 ? (Math.abs(r[l].lateralForce + r[rr].lateralForce) * h) / track : 0);
  };
  const f = part('FL', 'FR'), b = part('RL', 'RR');
  return f + b > 0 ? (100 * f) / (f + b) : null;
}

/** Outside corners: a left turn (lateral > 0) loads the right side. */
const outsideOf = (c: CaseEval): CornerId[] => (c.result.corners.FR.tireLoad >= c.result.corners.FL.tireLoad ? ['FR', 'RR'] : ['FL', 'RL']);
/** The most-cornering and the hardest-braking case (fixed or test states). */
const latGOf = (c: CaseEval) => c.lateralG;
const brakeGOf = (c: CaseEval) => c.brakingG;
/** Weighted mean over the load cases. */
const wmean = (e: VehicleEval, f: (c: CaseEval) => number) => {
  const tw = e.cases.reduce((a, c) => a + c.weight, 0);
  return tw > 0 ? e.cases.reduce((a, c) => a + c.weight * f(c), 0) / tw : mean(e.cases.map(f));
};
const latCase = (e: VehicleEval) => e.cases.filter((c) => Math.abs(latGOf(c)) > 0.05).sort((a, b) => Math.abs(latGOf(b)) - Math.abs(latGOf(a)))[0];
const brakeCase = (e: VehicleEval) => e.cases.filter((c) => brakeGOf(c) > 0.05).sort((a, b) => brakeGOf(b) - brakeGOf(a))[0];

function antiOf(p: VehicleProblem, e: VehicleEval, kind: 'antiDive' | 'antiSquat'): number | null {
  const h = p.cg.height;
  if (kind === 'antiDive') {
    const ids = (['FL', 'FR'] as CornerId[]).filter((id) => p.settings[id].brake !== 'none');
    if (!ids.length) return null;
    return mean(ids.map((id) => {
      const ch = e.chars[id];
      const th = brakeOnChassis(p.settings[id].brake) ? ch.antiAngleWheelCenter : ch.antiAngleContact;
      return Math.tan(th) * (p.wheelbase / h) * p.brakeBias * 100;
    }));
  }
  const rear = (['RL', 'RR'] as CornerId[]).filter((id) => p.settings[id].drive !== 'none');
  const front = (['FL', 'FR'] as CornerId[]).filter((id) => p.settings[id].drive !== 'none');
  if (!rear.length) return null;
  // (Round 24, W4: through a center differential that isn't open, the static loads' split within its band, as the
  // steady solver takes it.)
  const [blo, bhi] = driveBand(p.centerDiff, p.driveSplit);
  const staticFront = p.wheelbase > 0 ? Math.min(1, Math.max(0, (p.wheelbase + p.cg.z) / p.wheelbase)) : 0.5;
  const share = front.length ? 1 - (bhi - blo > 1e-9 ? Math.min(bhi, Math.max(blo, staticFront)) : blo) : 1;
  return mean(rear.map((id) => {
    const ch = e.chars[id];
    const th = p.settings[id].drive === 'hub' ? ch.antiAngleContact : ch.antiAngleWheelCenter;
    return -Math.tan(th) * (p.wheelbase / h) * share * 100;
  }));
}

const bumpOpts = (p: VehicleProblem) => ({ droop: -Math.abs(p.droop), bump: Math.abs(p.bump), samples: 9, goals: [{ kind: 'bumpSteer' as const, target: 0, weight: 1 }] });

const STEER_GOALS = { steeringEffort: 'steeringEffort', parkingEffort: 'parkingEffort', scrubLimit: 'scrubLimit', recentering: 'recentering' } as const;
/** Each steered design's sweep for a steering goal (at ride height), or null for a design that can't be solved. */
function steeredSamples(kind: keyof typeof STEER_GOALS, p: VehicleProblem, e: VehicleEval, roots?: Set<CornerId>): (CornerSamples | null)[] {
  return Object.entries(p.effort ?? {}).filter(([root]) => !roots || roots.has(root as CornerId)).flatMap(([root, spec]) => {
    const g = e.geometries[root as CornerId];
    const d = p.designs[root as CornerId];
    if (!g || !spec || !d) return [];
    return [sampleCorner(g, { droop: 0, bump: 0, samples: 3, goals: [{ kind: STEER_GOALS[kind], target: 0, weight: 1 }], steering: { ...spec, tire: spec.tire ?? { profile: d.profile, model: d.model } } })];
  });
}
/** Each steered design's value of a steering goal (at ride height), or null for a design that can't be solved. */
const steeredValues = (kind: keyof typeof STEER_GOALS, p: VehicleProblem, e: VehicleEval, roots?: Set<CornerId>): (number | null)[] =>
  steeredSamples(kind, p, e, roots).map((s) => (s ? goalValue(STEER_GOALS[kind], s) : null));

/**
 * Reported value of a vehicle goal. R3: `corners`, a scoped goal's corners — the tires summed (grip, area), the
 * outside tire of the axles they are on (inclination: the cornering case turns one way), the designs they use (bump
 * steer, the steering goals).
 */
export function vehicleGoalValue(kind: VehicleGoalKind, p: VehicleProblem, e: VehicleEval, corners?: CornerId[]): number | null {
  const lat = latCase(e);
  const brk = brakeCase(e);
  const ids = scopeOf(corners);
  const roots = corners?.length ? new Set(ids.map((id) => p.roots[id])) : undefined;
  switch (kind) {
    // Peak force each tire can carry in the direction it must push (Magic Formula, camber thrust included).
    case 'grip': return e.cases.length ? wmean(e, (c) => ids.reduce((a, id) => a + (c.result.grip?.corners[id].capacity ?? 0), 0)) / (p.mass * G) : null;
    case 'lateralLimit': return e.limit?.g ?? null;
    case 'brakingLimit': return e.brakeLimit?.g ?? null;
    case 'contactArea': return e.cases.length ? wmean(e, (c) => ids.reduce((a, id) => a + c.grip[id].area, 0)) / 100 : null;
    case 'inclination': {
      if (!lat) return null;
      const out = outsideOf(lat).filter((id) => ids.some((x) => isFront(x) === isFront(id)));
      return out.length ? mean(out.map((id) => deg(lat.result.corners[id].inclination))) : null;
    }
    case 'roll': return lat ? Math.abs(deg(lat.result.pose.roll)) / Math.abs(latGOf(lat)) : null;
    case 'testPass': return e.cases.length ? 100 * Math.max(...e.cases.map((c) => c.result.grip?.maxUtilization ?? 0)) : null;
    case 'testReserve': return e.cases.length ? 100 * wmean(e, (c) => 1 - (c.result.grip?.maxUtilization ?? 1)) : null;
    case 'testTime': return null; // measured by the test runs (the optimize loop), not here
    case 'lltd': return lat ? lltdOf(lat) : null;
    case 'rollStiffness': return lat ? rollStiffnessShareOf(lat, e.chars) : null;
    case 'pitch': return brk ? deg(brk.result.pose.pitch) : null;
    case 'antiDive': case 'antiSquat': return antiOf(p, e, kind);
    case 'shimmy': return shimmyReport(p, e.geometries, 15)?.worn.minZeta ?? null;
    // Round 21, V3: the steering let go mid-turn (not within the check's 5 s: 5 s + where it stopped, so it still points the way).
    case 'returnTime': { const r = steerReturnOf(p, e.geometries); return r ? returnTimeValue(r) : null; }
    case 'returnOvershoot': return steerReturnOf(p, e.geometries)?.overshoot ?? null;
    case 'steeringEffort': case 'parkingEffort': case 'scrubLimit': case 'recentering': {
      const v = steeredValues(kind, p, e, roots);
      if (!v.length) return null;
      // The heaviest steered design (R4: recentering, the weakest).
      return v.some((x) => x === null) ? NaN : kind === 'recentering' ? Math.min(...(v as number[])) : Math.max(...(v as number[]));
    }
    // Round 23, step 5: the nearest part with a strength or factor of its own (in scope), as a share of what it may
    // take (100 % = at its safety factor); none of its own: nothing to judge.
    case 'partStrength': {
      if (e.parts === null) return NaN;
      const list = (e.parts ?? []).filter((x) => x.own && ids.includes(x.id));
      return list.length ? 100 * Math.max(...list.map((x) => x.share)) : null;
    }
    case 'rollover': return e.liftOff ? e.liftOff.g : e.liftOff === null ? NaN : null;
    case 'drop': return e.drop ? e.drop.height : e.drop === null ? NaN : null;
    case 'bumpSteer': {
      let worst = 0;
      for (const [root, g] of Object.entries(e.geometries)) {
        if (roots && !roots.has(root as CornerId)) continue;
        const s = sampleCorner(g!, bumpOpts(p));
        if (!s) return null;
        worst = Math.max(worst, goalValue('bumpSteer', s) ?? 0);
      }
      return worst;
    }
  }
}

/** The bounded characteristics' values now: per design (one travel sweep each), and the car's anti-dive / anti-squat. */
export function boundValues(p: VehicleProblem, e: VehicleEval): { root: CornerId | null; kind: BoundKind; value: number | null }[] {
  const bounds = p.bounds ?? [];
  if (!bounds.length) return [];
  const out: { root: CornerId | null; kind: BoundKind; value: number | null }[] = [];
  const cornerKinds = bounds.filter((b) => !BOUND_META[b.kind].car).map((b) => b.kind as Exclude<BoundKind, 'antiDive' | 'antiSquat'>);
  if (cornerKinds.length) {
    for (const [root, g] of Object.entries(e.geometries) as [CornerId, DoubleWishboneGeometry][]) {
      if (!g) continue;
      const steered = CORNER_IDS.some((id) => p.roots[id] === root && !!p.steering?.steered[id]);
      const kinds = cornerKinds.filter((k) => !BOUND_META[k].steered || steered);
      if (!kinds.length) continue;
      const sm = sampleCorner(g, { droop: -Math.abs(p.droop), bump: Math.abs(p.bump), samples: 5, goals: kinds.map((k) => ({ kind: k, target: 0, weight: 1 })) });
      for (const k of kinds) out.push({ root, kind: k, value: sm ? goalValue(k, sm) : null });
    }
  }
  for (const b of bounds) if (BOUND_META[b.kind].car) out.push({ root: null, kind: b.kind, value: vehicleGoalValue(b.kind as 'antiDive' | 'antiSquat', p, e) });
  return out;
}

/**
 * Past a bound, the excess (scaled to 1 % of the bound's span, × 3): effectively a wall; inside, nothing. A design
 * already past a bound at the start (`start`, by `${root}.${kind}`) is held to no worse than it was, not forced back.
 */
function boundResiduals(p: VehicleProblem, e: VehicleEval, start?: Map<string, number>): number[] {
  const bounds = new Map((p.bounds ?? []).map((b) => [b.kind, b]));
  return boundValues(p, e).map(({ root, kind, value }) => {
    const b = bounds.get(kind)!;
    if (value === null || !Number.isFinite(value)) return 0;
    const span = Math.max(1e-6, (b.max ?? BOUND_META[kind].max) - (b.min ?? BOUND_META[kind].min));
    const s0 = start?.get(`${root}.${kind}`);
    const hi = Math.max(b.max ?? Infinity, s0 ?? -Infinity), lo = Math.min(b.min ?? -Infinity, s0 ?? Infinity);
    const over = Math.max(0, value - hi) + Math.max(0, lo - value);
    return (3 * over) / (0.01 * span);
  });
}

/** The bounds a result is at (within 2 % of the span) or past. */
export function activeBounds(p: VehicleProblem, e: VehicleEval, start?: Map<string, number>): ActiveBound[] {
  const bounds = new Map((p.bounds ?? []).map((b) => [b.kind, b]));
  const out: ActiveBound[] = [];
  for (const { root, kind, value } of boundValues(p, e)) {
    const b = bounds.get(kind);
    if (!b || value === null || !Number.isFinite(value)) continue;
    const setLo = b.min ?? -Infinity, setHi = b.max ?? Infinity;
    // A design past a bound at the start is held at its start value (as the objective does).
    const s0 = start?.get(`${root}.${kind}`);
    const hi = Math.max(setHi, s0 ?? -Infinity), lo = Math.min(setLo, s0 ?? Infinity);
    const tol = 0.02 * (Number.isFinite(setHi - setLo) ? setHi - setLo : 1);
    if (value >= hi - tol) out.push({ root, kind, side: 'max', value, bound: hi, ...(hi > setHi ? { held: true, set: setHi } : {}) });
    else if (value <= lo + tol) out.push({ root, kind, side: 'min', value, bound: lo, ...(lo < setLo ? { held: true, set: setLo } : {}) });
  }
  return out;
}

/**
 * Round 10, L4i: the driving search's guard. A design at x as far as the characteristic limits need it (the
 * geometries and the static characteristics: no load case is solved), or null when it can't be assembled.
 */
function boundsEvalAt(p: VehicleProblem, x: number[]): { q: VehicleProblem; e: VehicleEval } | null {
  const q = problemAt(p, x);
  const geometries = geometriesFor(p, x);
  const asm = assembleVehicle(q, geometries);
  return asm ? { q, e: { geometries, cases: [], chars: asm.chars } } : null;
}

/**
 * Round 10, L4i: a check whether a design (x) keeps within the characteristic limits, as the optimizer holds them: a
 * limit already passed at the start (x0) is held to no worse than it was. False when it can't be assembled.
 */
export function boundsGuard(p: VehicleProblem, x0: number[]): (x: number[]) => boolean {
  if (!p.bounds?.length) return () => true;
  const s = boundsEvalAt(p, x0);
  const start = s ? boundStartValues(p, x0, s.e) : undefined;
  return (x) => {
    const at = boundsEvalAt(p, x);
    return !!at && boundResiduals(at.q, at.e, start).every((r) => !(r > 1e-9));
  };
}

/** The bounded values at the start (x0), by `${root}.${kind}`. */
function boundStartValues(p: VehicleProblem, x0: number[], start: VehicleEval | null): Map<string, number> {
  const m = new Map<string, number>();
  if (p.bounds?.length && start) for (const b of boundValues(problemAt(p, x0), start)) if (b.value !== null && Number.isFinite(b.value)) m.set(`${b.root}.${b.kind}`, b.value);
  return m;
}

const BAD = 1e3;

function vehicleResiduals(goal: VehicleGoal, p: VehicleProblem, e: VehicleEval, ref: number | null | undefined): number[] {
  const c = goal.corners;
  const meta = VEHICLE_GOAL_META[goal.kind];
  if (goal.kind === 'testReserve' || goal.kind === 'testTime') {
    // Lower grip use everywhere; squares make the worst states count most. (Test time: at the planned speeds,
    // less grip use lets the same push plan them faster — the time itself is scored on the test runs.)
    // Before the generic "maximize" goals: as one ratio to the start (ref / value) a 1 % gain weighed less
    // than the keep-close term for a few mm, so rounds stalled after one tiny step.
    return e.cases.map((c) => (Math.sqrt(c.weight) * (c.result.grip?.maxUtilization ?? 1)) / 0.05);
  }
  if (meta.maximize) {
    const v = vehicleGoalValue(goal.kind, p, e, c);
    return [v === null || !(v > 0) || !ref ? BAD : (ref / v) / Math.sqrt(meta.tolerance)];
  }
  if (goal.kind === 'inclination') {
    const lat = latCase(e);
    return lat ? outsideOf(lat).map((id) => goalMiss(deg(lat.result.corners[id].inclination), goal.target, goal.lo, goal.hi) / meta.tolerance) : [];
  }
  if (goal.kind === 'testPass') {
    // Test states: each state's pass rules (Fail = hard, Warning = soft), × √(priority × segment weight).
    // Fixed cases: every tire at or under the allowed grip use.
    return e.cases.flatMap((c) => {
      if (c.state?.checks) return checkResiduals(c.result, c.state.checks).map((v) => v * Math.sqrt(c.state!.weight ?? 1) * 3);
      const limit = goal.target / 100;
      return CORNER_IDS.map((id) => (Math.sqrt(c.weight) * Math.max(0, (c.result.grip?.corners[id].utilization ?? 0) - limit)) / (meta.tolerance / 100));
    });
  }
  const scoped = c?.length ? new Set(scopeOf(c).map((id) => p.roots[id])) : undefined;
  if (meta.limit && (goal.kind === 'steeringEffort' || goal.kind === 'parkingEffort' || goal.kind === 'scrubLimit')) {
    // Every steered design (in scope) under the limit; only the excess counts.
    return steeredValues(goal.kind, p, e, scoped).map((v) => (v === null || !Number.isFinite(v) ? BAD : limitMiss(v, goal.target, goal.lo) / meta.tolerance));
  }
  if (goal.kind === 'recentering') {
    // R4: every steered design (in scope) as the Corner optimizer judges it (at speed, and slow back to center).
    return steeredSamples(goal.kind, p, e, scoped).flatMap((s) => (s ? cornerGoalResiduals({ kind: 'recentering', target: goal.target, weight: 1 }, s) : [BAD]));
  }
  if (goal.kind === 'partStrength') {
    // Round 23, step 5: every part with a strength or factor of its own (in scope) at or under the limit; only each
    // one's excess counts.
    if (e.parts === null) return [BAD];
    const ids = scopeOf(c);
    return (e.parts ?? []).filter((x) => x.own && ids.includes(x.id)).map((x) => limitMiss(100 * x.share, goal.target, goal.lo) / meta.tolerance);
  }
  if (goal.kind === 'returnTime' || goal.kind === 'returnOvershoot') {
    // Round 21, V3: only above the limit counts.
    const v = vehicleGoalValue(goal.kind, p, e);
    if (v === null) return [];
    return [Number.isFinite(v) ? limitMiss(v, goal.target, goal.lo) / meta.tolerance : BAD];
  }
  if (meta.atLeast) {
    const v = vehicleGoalValue(goal.kind, p, e);
    if (v === null) return [];
    return [Number.isFinite(v) ? Math.max(0, goal.target - v) / meta.tolerance : BAD];
  }
  if (goal.kind === 'bumpSteer') {
    const r: number[] = [];
    for (const g of Object.values(e.geometries)) {
      const s = sampleCorner(g!, bumpOpts(p));
      if (!s) return [BAD];
      r.push(...cornerGoalResiduals({ kind: 'bumpSteer', target: goal.target, weight: 1 }, s));
    }
    return r;
  }
  const v = vehicleGoalValue(goal.kind, p, e, c);
  // A goal whose load case is off (or that doesn't apply, e.g. anti-squat with no powered rear) adds nothing.
  if (v === null) return [];
  return [Number.isFinite(v) ? goalMiss(v, goal.target, goal.lo, goal.hi) / meta.tolerance : BAD];
}

export interface VehicleGoalReport { kind: VehicleGoalKind; target: number; before: number | null; after: number | null; lo?: number; hi?: number; corners?: CornerId[] }
/** R3: a Corner goal kept for one design, before and after. */
export interface DesignGoalReport { root: CornerId; kind: Goal['kind']; target: number; before: number | null; after: number | null; lo?: number; hi?: number }
export interface VehicleReport {
  geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>;
  variables: (VehicleVariable & { before: number; after: number; atLimit: boolean })[];
  goals: VehicleGoalReport[];
  /** R3: the Corner goals kept for each design. */
  designGoals?: DesignGoalReport[];
  /** F28: the characteristic bounds the result is at or past. */
  atBounds?: ActiveBound[];
  /** The Shimmy margin goal's kick check sent the run on (how many times). */
  shimmyRecheck?: number;
  /** R4: the Survives-a-drop goal's real drop of the result from the target, and how many times a failed one raised the target and sent the run on. */
  dropCheck?: import('../tests/drop').DropCheck;
  dropRecheck?: number;
  /** R4: the calibration the run used: the starting design's real drop height (m) and the factor on the energy. */
  dropCalibration?: { k: number; real: number };
}
export interface VehicleOptimizeResult extends VehicleReport { lsq: LsqResult }

export function reportVehicle(p: VehicleProblem, x: number[]): VehicleReport {
  const geometries = geometriesFor(p, x);
  const ride0 = p.variables.some((v) => v.point === 'rideHeight') ? designRideHeight(p) : undefined;
  const x0 = p.variables.map((v) => vehicleVariableValue(p, v, ride0));
  const before = evaluateVehicle(problemAt(p, x0), geometriesFor(p, x0));
  const after = evaluateVehicle(problemAt(p, x), geometries);
  return {
    geometries,
    variables: p.variables.map((v, i) => {
      const a = x[i]!;
      const onLimit = a <= Math.min(v.lo, v.hi) + 1e-9 || a >= Math.max(v.lo, v.hi) - 1e-9;
      return { ...v, before: x0[i]!, after: a, atLimit: onLimit && Math.abs(a - x0[i]!) > 1e-6 };
    }),
    goals: p.goals.map((g) => ({
      kind: g.kind, target: g.target, ...(g.lo !== undefined ? { lo: g.lo } : {}), ...(g.hi !== undefined ? { hi: g.hi } : {}), ...(g.corners?.length ? { corners: g.corners } : {}),
      before: before ? vehicleGoalValue(g.kind, p, before, g.corners) : null,
      after: after ? vehicleGoalValue(g.kind, p, after, g.corners) : null,
    })),
    ...(p.designGoals?.length ? { designGoals: designGoalReports(p, geometriesFor(p, x0), geometries) } : {}),
    ...(p.bounds?.length && after ? { atBounds: activeBounds(problemAt(p, x), after, boundStartValues(p, x0, before)) } : {}),
  };
}

/** R3: the Corner goals of each design, grouped by design (one travel sweep a design). */
function designGoalGroups(p: VehicleProblem): Map<CornerId, Goal[]> {
  const out = new Map<CornerId, Goal[]>();
  for (const { root, goal } of p.designGoals ?? []) out.set(root, [...(out.get(root) ?? []), goal]);
  return out;
}
/** R3: a design's sweep for its Corner goals (the travel range, the wheelbase for Ackermann); the Optimize menu's Now too. */
export const designSamples = (p: VehicleProblem, g: DoubleWishboneGeometry, goals: Goal[]) =>
  sampleCorner(g, { droop: -Math.abs(p.droop), bump: Math.abs(p.bump), samples: 9, wheelbase: p.wheelbase, goals });
function designGoalReports(p: VehicleProblem, before: Partial<Record<CornerId, DoubleWishboneGeometry>>, after: Partial<Record<CornerId, DoubleWishboneGeometry>>): DesignGoalReport[] {
  const out: DesignGoalReport[] = [];
  for (const [root, goals] of designGoalGroups(p)) {
    const b = before[root] ? designSamples(p, before[root]!, goals) : null;
    const a = after[root] ? designSamples(p, after[root]!, goals) : null;
    for (const g of goals) {
      out.push({
        root, kind: g.kind, target: g.target, ...(g.lo !== undefined ? { lo: g.lo } : {}), ...(g.hi !== undefined ? { hi: g.hi } : {}),
        before: b ? goalValue(g.kind, b, g.target) : null, after: a ? goalValue(g.kind, a, g.target) : null,
      });
    }
  }
  return out;
}

/** The vehicle optimizer's objective: residuals of the goals, holds, keep-close and packaging at x. */
export function vehicleObjective(p: VehicleProblem) {
  const goals = p.goals.filter((g) => g.weight > 0);
  const ride0 = p.variables.some((v) => v.point === 'rideHeight') ? designRideHeight(p) : undefined;
  const x0 = p.variables.map((v) => vehicleVariableValue(p, v, ride0));
  const lo = p.variables.map((v) => Math.min(v.lo, v.hi));
  const hi = p.variables.map((v) => Math.max(v.lo, v.hi));
  const holds = (p.holds ?? []).map((h) => ({ h, v0: holdTarget(p.designs[h.root]!.geometry, h) }));
  const keep = Math.sqrt(p.keepClose ?? 0.01);
  const guesses: Partial<Record<string, ChassisPose>> = {};
  const start = evaluateVehicle(problemAt(p, x0), geometriesFor(p, x0), guesses);
  // Each goal its own start value (R3: a kind may be given twice, with other corners).
  const refs = goals.map((g) => (VEHICLE_GOAL_META[g.kind].maximize && start ? vehicleGoalValue(g.kind, p, start, g.corners) : null));
  const designGoals = [...designGoalGroups(p)].map(([root, list]) => ({ root, list: list.filter((g) => g.weight > 0) })).filter((d) => d.list.length);
  const boundStart = boundStartValues(p, x0, start);

  // Every evaluation warm-starts from the start's solved poses, never from the last point evaluated (round 5):
  // with a pool of workers each kept its own last poses, so a point's residuals depended on which worker got it
  // (up to 6e-5, ≈ 0.3 % of a slope over the 0.02 mm Jacobian step) and identical runs ended differently
  // (default car, Autocross (simple): 14.01 vs 13.96 s after one round).
  const residuals = (x: number[]): number[] | null => {
    const geoms = geometriesFor(p, x);
    const e = evaluateVehicle(problemAt(p, x), geoms, guesses, true);
    if (!e) return null;
    const r: number[] = [];
    goals.forEach((goal, i) => {
      const w = Math.sqrt(goal.weight);
      for (const v of vehicleResiduals(goal, p, e, refs[i])) r.push(w * v);
    });
    // R3: the Corner goals, each design's from its own sweep.
    for (const { root, list } of designGoals) {
      const g = geoms[root];
      const smp = g ? designSamples(p, g, list) : null;
      for (const goal of list) {
        const w = Math.sqrt(goal.weight);
        if (!smp) { r.push(w * BAD); continue; }
        for (const v of cornerGoalResiduals(goal, smp)) r.push(w * v);
      }
    }
    for (const { h, v0 } of holds) r.push((holdValue(geoms[h.root]!, h) - v0) / 1e-3);
    for (const { root, hold, lo: l, hi: hgh } of p.ranges ?? []) {
      const v = holdValue(geoms[root]!, hold);
      r.push(Number.isFinite(v) ? Math.max(0, Math.min(l, hgh) - v, v - Math.max(l, hgh)) / 1e-2 : 0);
    }
    x.forEach((v, i) => r.push((keep * (v - x0[i]!)) / 10));
    r.push(...packagingResiduals(p, geoms, e));
    // F28: the characteristic bounds (a wall past each).
    if (p.bounds?.length) r.push(...boundResiduals(p, e, boundStart));
    return r;
  };
  return { goals, x0, lo, hi, residuals, guesses };
}

export function optimizeVehicle(p: VehicleProblem, onIteration?: (info: ProgressInfo) => boolean | void): VehicleOptimizeResult {
  const { residuals } = vehicleObjective(p);
  const lsq = runStepsSync(vehicleSteps(p, onIteration), residuals);
  return { lsq, ...reportVehicle(p, lsq.x) };
}

/** The free variables' start and range (without evaluating anything). */
export function vehicleBounds(p: VehicleProblem): { x0: number[]; lo: number[]; hi: number[] } {
  return {
    x0: (() => { const ride0 = p.variables.some((v) => v.point === 'rideHeight') ? designRideHeight(p) : undefined; return p.variables.map((v) => vehicleVariableValue(p, v, ride0)); })(),
    lo: p.variables.map((v) => Math.min(v.lo, v.hi)),
    hi: p.variables.map((v) => Math.max(v.lo, v.hi)),
  };
}

/**
 * The vehicle optimizer's search as batches of points to evaluate (`vehicleObjective(p).residuals` at each),
 * so they can be spread over workers; `parallel` damping trials per batch (leastSquares.ts).
 */
export function vehicleSteps(p: VehicleProblem, onIteration?: (info: ProgressInfo) => boolean | void, parallel = 1) {
  const { x0, lo, hi } = vehicleBounds(p);
  return multiStartSteps(x0, lo, hi, {
    maxIterations: p.maxIterations ?? 40, step: 0.02, relTol: 1e-6, parallel,
    onIteration: onIteration ? (i) => onIteration({ iteration: i.iteration, cost: i.cost, cost0: i.cost0, evaluations: i.evaluations, x: i.x }) : undefined,
  }, { starts: p.starts ?? 1 });
}

export interface VehicleSensitivity {
  /** Effects on the optimizer's total miss (lower = better), and on each goal's value. */
  cost: Sensitivity;
  goals: { kind: VehicleGoalKind; s: Sensitivity }[];
  samples: number;
}

/**
 * What matters most (DOE): Latin-hypercube samples over the free ranges, then a linear fit with the
 * strongest pairwise interactions of the total miss and of each goal's value (search.ts § sensitivity).
 */
export function vehicleSensitivity(p: VehicleProblem, samples: number, onSample?: (k: number, n: number) => boolean | void): VehicleSensitivity | null {
  const obj = vehicleObjective(p);
  const { us, xs } = sensitivityPlan(p, samples);
  const out: SensitivitySample[] = [];
  for (let k = 0; k < xs.length; k++) {
    out.push(sensitivitySample(p, obj, xs[k]!));
    if (onSample?.(k + 1, xs.length) === false) return null;
  }
  return sensitivityResult(p, us, out);
}

/** The DOE points of the sensitivity report (unit samples and the points in the free ranges). */
export function sensitivityPlan(p: VehicleProblem, samples: number): { us: number[][]; xs: number[][] } {
  const { lo, hi } = vehicleBounds(p);
  const us = latinHypercube(Math.max(8, Math.round(samples)), lo.length, rng(23));
  return { us, xs: us.map((u) => u.map((v, i) => lo[i]! + v * (hi[i]! - lo[i]!))) };
}

export interface SensitivitySample { cost: number; values: number[] }

/** One DOE point: the optimizer's total miss and each goal's value (NaN where it can't be evaluated). */
export function sensitivitySample(p: VehicleProblem, obj: ReturnType<typeof vehicleObjective>, x: number[]): SensitivitySample {
  const r = obj.residuals(x);
  const e = r ? evaluateVehicle(problemAt(p, x), geometriesFor(p, x), obj.guesses, true) : null;
  return {
    cost: r ? 0.5 * r.reduce((a, v) => a + v * v, 0) : NaN,
    values: obj.goals.map((g) => (e ? vehicleGoalValue(g.kind, p, e) ?? NaN : NaN)),
  };
}

/** The sensitivity report from the DOE points' samples. */
export function sensitivityResult(p: VehicleProblem, us: number[][], out: SensitivitySample[]): VehicleSensitivity | null {
  const goals = p.goals.filter((g) => g.weight > 0);
  const costs = out.map((o) => o.cost);
  const values = goals.map((_, j) => out.map((o) => o.values[j] ?? NaN));
  const cost = sensitivity(us, costs);
  if (!cost) return null;
  return {
    cost, samples: cost.samples,
    goals: goals.map((g, j) => ({ kind: g.kind, s: sensitivity(us, values[j]!) })).filter((x): x is { kind: VehicleGoalKind; s: Sensitivity } => !!x.s),
  };
}

/**
 * Packaging limits for free points (until real packaging zones exist): a moved point may not sit inside
 * the tire (with 10 mm clearance) or within 20 mm of the ground at ride height. Penalty per mm.
 */
export function packagingResiduals(p: VehicleProblem, geoms: Partial<Record<CornerId, DoubleWishboneGeometry>>, e: VehicleEval): number[] {
  const out: number[] = [];
  const seen = new Set<string>();
  for (const v of p.variables) {
    // A dimension variable (K2): the frame points it moves.
    const dim = keyDimOf(v.point);
    const ids = dim ? framePointsOf(p.designs[v.root]!.geometry, dim) : [v.point];
    for (const id of ids) {
      const key = `${v.root}.${id}`;
      if (seen.has(key) || id === 'wheelCenter') continue;
      seen.add(key);
      const g = geoms[v.root]!;
      const pt = variablePoint(g, id);
      if (!pt) continue;
      const d = p.designs[v.root]!;
      const c = g.wheel.center;
      const a = g.wheel.spinAxis;
      const al = Math.hypot(a.x, a.y, a.z) || 1;
      const rel = { x: pt.x - c.x, y: pt.y - c.y, z: pt.z - c.z };
      const axial = (rel.x * a.x + rel.y * a.y + rel.z * a.z) / al;
      const radial = Math.sqrt(Math.max(0, rel.x ** 2 + rel.y ** 2 + rel.z ** 2 - axial ** 2));
      const inAxial = d.profile.width / 2 + 10 - Math.abs(axial);
      const inRadial = d.profile.radius + 10 - radial;
      // Ball joints and tie-rod ends live inside the rim: only the tread band (outside the rim) is off limits.
      const inTread = radial > d.profile.rimRadius;
      if (inAxial > 0 && inRadial > 0 && inTread) out.push(Math.min(inAxial, inRadial));
      const groundY = e.chars[v.root]?.contactPoint.y ?? -Infinity;
      out.push(Math.max(0, groundY + 20 - pt.y));
    }
  }
  return out;
}

const variablePoint = (g: DoubleWishboneGeometry, id: VehicleVariable['point']) => getPoint(g, id);
