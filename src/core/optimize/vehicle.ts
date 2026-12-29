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
import type { Vec3 } from '../math/vec3';
import type { SteeringSpec } from '../tests/steer';
import type { SignalNodeSpec } from '../tests/signals';
import type { AeroModel } from '../vehicle/aero';
import type { Powertrain } from '../vehicle/powertrain';
import { DoubleWishbone, type CornerState, type DoubleWishboneGeometry, type MountBody } from '../suspension/doubleWishbone';
import type { TrailerSpec } from '../vehicle/towing';
import type { TorqueReaction } from '../vehicle/torqueReaction';
import type { DropEnergy } from '../vehicle/dropEnergy';
import type { Characteristics } from '../suspension/characteristics';
import type { BumpStopKind } from '../suspension/spring';
import type { TireCompound } from '../tire/thermal';
import type { StrengthSettings } from '../suspension/strength';
import type { TireProfile } from '../tire/geometry';
import type { TireForceModel } from '../tire/model';
import type { GripModel, PatchGrip } from '../tire/grip';
import { DEFAULT_MF, type TireGrip } from '../tire/magicFormula';
import { CornerTable } from '../vehicle/cornerTable';
import { AxleTable, AxleCornerTable } from '../vehicle/axleTable';
import type { SolidAxleGeometry } from '../suspension/solidAxle';
import type { BrakeThermal } from '../vehicle/brakeThermal';
import type { FrameRail } from '../vehicle/frame';
import { call, engine, engineAsking, Kept, sentAs } from '../../sim/engine';
import { CORNER_IDS, isFront, type AxleShared, type CornerLink, type BrakeMount, type CornerId, type DriveMount, type VehicleCorner, type VehicleResult, type ChassisPose, type DiffType, type VehicleInput, type DamperSpec } from '../vehicle/vehicle';
import type { LsqResult } from './leastSquares';
import type { Sensitivity } from './search';
import type { RoadState } from '../tests/segments';
import type { EffortSpec } from '../suspension/steeringEffort';
import type { BrakeSystem, BrakeDetail, BiasCurve } from '../vehicle/brakes';
import type { ShimmySpec } from './shimmyOf';
import type { SteerSystem } from '../tests/steerTorque';
import { sampleCorner, type Variable, type Hold, type ProgressInfo, type Goal } from './corner';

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
  shimmy: { short: 'Shimmy margin', label: 'Shimmy margin with worn parts (least damping ratio)', unit: '', target: 0.05, tolerance: 0.005, atLeast: true, uses: 'geometry', hint: 'The least damping of the front wheels’ oscillation about their steering axes (4–25 Hz) at any speed up to the shimmy check’s fastest, with worn parts (free play, softer steering, a weaker damper). Below 0 the wheels shimmy (death wobble on a solid axle). Only a value below the target counts. Inputs: Whole car → Shimmy.' },
  recentering: { short: 'Recentering', label: 'Recentering at speed, at least (steered designs)', unit: 'N·m', target: 1, tolerance: 0.05, atLeast: true, uses: 'geometry', hint: 'The torque at the steering wheel that turns both front wheels back to center at speed: the side force at the Effort check g (Steering panel) on the mechanical trail alone — caster makes it; the tire’s pneumatic trail adds to it. Slow, the weight lift must turn them back too (steered a quarter turn of the steering wheel, the front of the car rises — KPI, with caster and scrub — and its weight pushes the wheels back): it only has to be more than 0, being small on a light car (with the check g at 0 the target is for it). Only a value below the target counts. A caster of 0 with no trail is fine in theory but leaves the steering with no return at speed. Reported: the weakest steered design.' },
  rollover: { short: 'Rollover', label: 'Rollover: lift-off g, at least', unit: 'g', target: 1.2, tolerance: 0.01, atLeast: true, uses: 'liftOff', hint: 'The steady lateral g at which the inside wheels lift (the whole car solved: body roll, tire squash and the CG moving out; tires assumed to hold, so it is the margin against tipping, as in Vehicle results → Rollover). Only a value below the target counts. Several solves an evaluation.' },
  drop: { short: 'Drop', label: 'Survives a drop of, at least', unit: 'm', target: 0.5, tolerance: 0.01, atLeast: true, uses: 'drop', hint: 'The flat drop (level, from a standstill) the car takes before its suspension runs out of travel: the energy the springs, bump stops and tires store from ride height to full bump against the car\'s weight falling the drop plus how far the body sinks (the dampers\' share left out: on the safe side). Ride height, the motion ratios and the bump travel move it. After a run the real drop from the target is driven (parts and the driver judged as in Vehicle results → Drop height); if it fails, the target goes up 10 % and the run continues (at most twice). Only a value below the target counts.' },
  returnTime: { short: 'Back to center', label: 'Back to center within (steering let go mid-turn)', unit: 's', target: 1.5, tolerance: 0.02, limit: true, uses: 'geometry', hint: 'Round 21: the steering wheel let go mid-turn (Steering → Power steering and the driver: the speed and lateral g of the check), hands off: the time until the wheels are back within 10 % of where they were — the trail (caster and the tire\u2019s pneumatic trail) turns them back against the steering\u2019s friction and inertia. Too little trail and it is slow or stops short (the friction holds it); only above the limit counts. With Overshoot at most and Effort at speed, caster comes from these instead of a target.' },
  returnOvershoot: { short: 'Overshoot', label: 'Overshoot past center at most (steering let go mid-turn)', unit: '%', target: 15, tolerance: 0.5, limit: true, uses: 'geometry', hint: 'Round 21: in the same check, how far the wheels swing past center after coming back, as a share of where they started: too much trail (or too little damping) and the steering overshoots and oscillates. Only above the limit counts.' },
  partStrength: { short: 'Part strength', label: 'Parts with their own strength within their safety factor (load cases)', unit: '%', target: 100, tolerance: 1, limit: true, uses: 'all', hint: 'Round 23: in every load case (a test\u2019s steady states when one is selected), each part with a strength or a safety factor of its own (Strength window: your figures, a tube, a catalog rating) \u2014 its load \u00d7 the factor it needs, as a share of its strength. 100 % = right at its factor; only above the limit counts. Reported: the nearest part. Parts left on the estimate aren\u2019t judged: the estimate is rated for what the part\u2019s own geometry puts on it, so moving points moves it too (as the tests\u2019 *Part under its safety factor*). The tests\u2019 own drives can load parts harder than these steady states (bumps, landings): check *Weakest parts* in the results.' },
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

/** What the car has with one of a Switch's inputs passed on (the pick: nothing, the car as described; no `aero`: none). */
export interface AutoSwitchSet {
  steering?: SteeringSpec;
  brake?: { bias: number; curve?: BiasCurve; abs: Record<CornerId, boolean>; absLow: Record<CornerId, boolean> };
  aero?: { model: AeroModel; rho: number; wind?: [number, number, number] };
}
export interface AutoSwitchSpec {
  kind: 'steer' | 'brake' | 'air';
  /** The signal node it goes by (absent: 0, the first input). */
  signal?: string;
  /** Where each input after the first takes over: the signal at or above it, lowest first. */
  at: number[];
  /** How long a change takes, s. */
  blend: number;
  /** The input the car itself is described with. */
  pick: number;
  sets: AutoSwitchSet[];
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
  /** Round 38, step 5: the Switches that work by themselves: during a run each follows a signal, changing over `blend` s. */
  switches?: AutoSwitchSpec[];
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
export const problemAt = (p: VehicleProblem, x: number[]): VehicleProblem => ({ ...p, ...call<Partial<VehicleProblem>>('problemAt', [p, x]) });

/** A variable's value in the problem as it is (points, camber / toe from the geometry; pressure, ride height). */
export const vehicleVariableValue: (p: VehicleProblem, v: VehicleVariable, designRide?: { front: number; rear: number }) => number = engine('vehicleVariableValue');

/**
 * The design ride height per axle (mm: the frame bottom above the ground with the car at its design position,
 * −ground Y + the frame bottom's Y) — what a ride-height variable starts from when none is set.
 */
export const designRideHeight: (p: VehicleProblem) => { front: number; rear: number } = engine('designRideHeight');

/** Each design's geometry at x (the point, camber / toe and dimension variables applied). */
export const geometriesAt: (p: VehicleProblem, x: number[]) => Partial<Record<CornerId, DoubleWishboneGeometry>> = engine('geometriesAt');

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

/** What the engine says of a car it built: its parts are kept there, by number. */
/** A movement table as the engine names it. */
type SentTable = { id: number; lo: number; hi: number; side?: 'L' | 'R'; hasExtra?: boolean };
interface CarMade {
  id: number;
  data: Pick<AssembledVehicle, 'groundY' | 'cg' | 'chars' | 'frame' | 'frameAxisY'> & {
    corners: (Omit<VehicleCorner, 'table' | 'axle' | 'second'> & { table: SentTable; second?: Omit<NonNullable<VehicleCorner['second']>, 'table'> & { table: SentTable } | null })[];
    built: (Pick<DoubleWishbone, 'rackAxis' | 'kind' | 'bodies'> & { root: CornerId; id: number; design: CornerState })[];
    shared: VehicleProblem['shared'] | null;
  };
}
const said = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null)) as T;

/**
 * Build the car from these geometries (sim/src/assemble.rs): each corner's movement tabulated, the ground at the design
 * position, the springs preloaded to the ride height. The engine keeps it; here is what the app reads of it. Null: it
 * can't be put together.
 */
export function assembleVehicle(p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>): AssembledVehicle | null {
  const make = () => call<CarMade | null>('assembleVehicle', [p, geometries]);
  const m = make();
  if (!m) return null;
  const { corners: list, built: solvers, shared, ...rest } = m.data;
  const range: [number, number] = [-Math.abs(p.droop), Math.abs(p.bump)];
  const built = new Map(solvers.map((b, k) => [b.root, new DoubleWishbone(geometries[b.root]!, { ...b, again: () => make()!.data.built[k]!.id }, b.design)]));
  const axles = new Map<number, AxleTable>(), tables = new Map<number, CornerTable>();
  const axleTable = (t: SentTable, again: () => number) => {
    const table = axles.get(t.id) ?? new AxleTable(null, range, undefined, 0, undefined, { id: t.id, lo: t.lo, hi: t.hi, hasExtra: !!t.hasExtra, again });
    axles.set(t.id, table);
    return table;
  };
  const cornerTable = (t: SentTable, again: () => number) => {
    const table = tables.get(t.id) ?? new CornerTable(null, 0, range, undefined, undefined, { id: t.id, lo: t.lo, hi: t.hi, again });
    tables.set(t.id, table);
    return table;
  };
  const corners = list.map(({ table: t, second: u, ...rest }, k): VehicleCorner => {
    // (Round 38, step 6: a second spring's own table, following its lower mount.)
    const twice = () => make()!.data.corners[k]!.second!.table.id;
    const second = u ? { second: { ...said(u), table: u.table.side ? new AxleCornerTable(axleTable(u.table, twice), u.table.side) : cornerTable(u.table, twice) } } : {};
    const again = () => make()!.data.corners[k]!.table.id;
    if (t.side) {
      const table = axleTable(t, again);
      return { ...said(rest), table: new AxleCornerTable(table, t.side), axle: { table, side: t.side }, ...second };
    }
    return { ...said(rest), table: cornerTable(t, again), ...second };
  });
  const asm: AssembledVehicle = { ...rest, corners, built, designState: new Map(solvers.map((b) => [b.root, b.design])), ...(shared ? { shared } : {}) };
  return sentAs(asm, new Kept(m.id, () => make()!.id));
}

/**
 * Round 17, R11b: the axles' shared parts with each monoshock's preload (N at each wheel at travel 0) fitted to carry its
 * axle at its ride height — with auto preload, or when none is set: the wheel's sprung load (`sprung`, N) through the
 * contact's motion per mm of travel, less the shock's rate over the travel at rest (one shock: the mean of the two
 * sides). The same object back when there's nothing to fit.
 */
export function fitMonoshocks(shared: VehicleProblem['shared'], corners: VehicleCorner[], sprung: (id: CornerId) => number, restTravel: (id: CornerId) => number, autoPreload: boolean): VehicleProblem['shared'] {
  if (shared.front.heaveSpring.kind !== 'monoshock' && shared.rear.heaveSpring.kind !== 'monoshock') return shared;
  const each = (f: (id: CornerId) => number) => Object.fromEntries(CORNER_IDS.map((id) => [id, f(id)]));
  return call<VehicleProblem['shared'] | null>('fitMonoshocks', [shared, corners, each(sprung), each(restTravel), autoPreload]) ?? shared;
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
export const staticTravelFor: (groundY: number, target: number | undefined, droop: number, bump: number, frameY?: number) => { travel: number; clamped: boolean; design: number } = engine('staticTravelFor');

export interface CaseSpec {
  name: string; kind: CaseEval['kind']; g: number;
  lateralG: number; brakingG: number; accelG: number; gravityScale?: number; groundOffset?: Partial<Record<CornerId, number>>;
  state?: RoadState;
  weight?: number;
}

/** The load cases of a problem: its test states, or the fixed cornering / braking / accelerating cases. */
export const caseList: (p: VehicleProblem) => CaseSpec[] = engine('caseList');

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
export const solveCase: (p: VehicleProblem, asm: AssembledVehicle, c: CaseSpec, guess?: ChassisPose) => CaseEval | null = engine('solveCase');

/** Where the car runs out of cornering grip: the lateral g, the axle that goes first and the other axle's grip use then. */
export interface LateralLimit { g: number; axle: 'front' | 'rear'; other: number; pose: ChassisPose; solves: number }

/** R5b: the braking g of the cornering limit while braking, when the problem gives none. */
export const LIMIT_BRAKING_G = 0.5;

/**
 * The steady cornering limit (left turn): the lateral g at which the front or rear axle's grip use reaches 1. Secant
 * steps on the worst axle's use from a first guess of 1 g, kept inside a bracket. R5b: `brakingG` — the same while
 * braking at that g (0 when the braking alone takes an axle's grip).
 */
export const lateralLimit: (p: VehicleProblem, asm: AssembledVehicle, warm?: { g: number; pose?: ChassisPose }, brakingG?: number) => LateralLimit | null = engine('lateralLimit');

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
export const liftOffG: (p: VehicleProblem, asm: AssembledVehicle, warm?: { g: number; pose?: ChassisPose }) => LiftOff | null = engine('liftOffG');
/**
 * Build the corners and run every load case for the given geometries. null = can't be assembled/solved.
 */
export const evaluateVehicle = (p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>): VehicleEval | null => {
  const make = () => call<{ data: VehicleEval; id: number } | null>('evaluateVehicle', [p, geometries]);
  const m = make();
  return m && sentAs(m.data, new Kept(m.id, () => make()!.id));
};

/**
 * Reported value of a vehicle goal. R3: `corners`, a scoped goal's corners — the tires summed (grip, area), the
 * outside tire of the axles they are on (inclination: the cornering case turns one way), the designs they use (bump
 * steer, the steering goals).
 */
export const vehicleGoalValue: (kind: VehicleGoalKind, p: VehicleProblem, e: VehicleEval, corners?: CornerId[]) => number | null = engine('vehicleGoalValue');

/** The bounded characteristics' values now: per design (one travel sweep each), and the car's anti-dive / anti-squat. */
export const boundValues: (p: VehicleProblem, e: VehicleEval) => { root: CornerId | null; kind: BoundKind; value: number | null }[] = engine('boundValues');

/** The bounds a result is at (within 2 % of the span) or past. */
export const activeBounds = (p: VehicleProblem, e: VehicleEval, start?: Map<string, number>): ActiveBound[] =>
  call('activeBounds', [p, e, start && [...start].map(([k, value]) => { const [root, kind] = k.split('.'); return { root: root === 'null' ? null : root, kind, value }; })]);

/**
 * Round 10, L4i: a check whether a design (x) keeps within the characteristic limits, as the optimizer holds them: a
 * limit already passed at the start (x0) is held to no worse than it was. False when it can't be assembled.
 */
export const boundsGuard = (p: VehicleProblem, x0: number[]): ((x: number[]) => boolean) =>
  p.bounds?.length ? (x) => call<boolean[]>('withinBounds', [p, x0, [x]])[0]! : () => true;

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

export const reportVehicle: (p: VehicleProblem, x: number[]) => VehicleReport = engine('reportVehicle');

/** R3: a design's sweep for its Corner goals (the travel range, the wheelbase for Ackermann); the Optimize tab's Now too. */
export const designSamples = (p: VehicleProblem, g: DoubleWishboneGeometry, goals: Goal[]) =>
  sampleCorner(g, { droop: -Math.abs(p.droop), bump: Math.abs(p.bump), samples: 9, wheelbase: p.wheelbase, goals });

/** The vehicle optimizer's objective: residuals of the goals, holds, keep-close and packaging at x. */
export function vehicleObjective(p: VehicleProblem) {
  const make = () => call<{ goals: VehicleGoal[]; x0: number[]; lo: number[]; hi: number[]; id: number }>('vehicleObjective', [p]);
  const { id, ...o } = make();
  const kept = new Kept(id, () => make().id);
  return { ...o, residuals: (x: number[]): number[] | null => call('objectiveResiduals', [kept, x]) };
}

export const optimizeVehicle: (p: VehicleProblem, onIteration?: (info: ProgressInfo) => boolean | void) => VehicleOptimizeResult = engineAsking('optimizeVehicle');

/** The free variables' start and range (without evaluating anything). */
export const vehicleBounds: (p: VehicleProblem) => { x0: number[]; lo: number[]; hi: number[] } = engine('vehicleBounds');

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
export const vehicleSensitivity: (p: VehicleProblem, samples: number) => VehicleSensitivity | null = engine('vehicleSensitivity');
