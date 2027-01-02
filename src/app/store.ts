/**
 * UI state. Geometry fields keep the text the user typed (e.g. "5in") alongside the parsed
 * base-unit value (mm / deg), per GOALS.md § Units.
 */
import type { CornerTopic, VehicleTopic } from './topics';
import { create } from 'zustand';
import { parseValue, formatValue, type Quantity } from '../core/units/units';
import { vec3, type Vec3 } from '../core/math/vec3';
import type { Want } from '../core/optimize/corner';
import { customFromWishbone, type CustomLinkage } from '../core/suspension/customLinkage';
import { customOf } from '../core/suspension/asCustom';
import { parseSteerCurve } from '../core/tests/steer';
import { DoubleWishbone, spinAxisFromCamberToe, SUSPENSION_LABELS, virtualPivot, isBeam, isOneAxle, type DoubleWishboneGeometry, type TravelDriver, type SuspensionKind } from '../core/suspension/doubleWishbone';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING, PRESET_LAYOUTS } from '../examples/sampleLayouts';
// (Round 47, B10: the default car is built from the FSAE profile; profileDesign.ts uses the store's functions only when
// called, so it is ready before the store's own code below runs.)
import { profileDesign, scaleGeometry } from './profileDesign';
import { CAR_PROFILES } from './carProfileData';
import { fitFreeLength, type BumpStopKind } from '../core/suspension/spring';
export type { BumpStopKind } from '../core/suspension/spring';
import { rockerFromCoilover } from '../core/suspension/coilover';
import { DEFAULT_STRENGTH, type StrengthSettings } from '../core/suspension/strength';
import { CORNER_IDS, isFront, staticCornerLoads, type CornerId, type BrakeMount, type ChassisPose } from '../core/vehicle/vehicle';
import { setArmLength, setPivotInclination, setPivotPlanAngle, setArmFrontViewAngle, transferArmPoint } from '../core/suspension/armGeometry';
import { add, sub } from '../core/math/vec3';
import type { TireProfile } from '../core/tire/geometry';
import type { TireForceModel } from '../core/tire/model';
import { parseTireSize } from '../core/tire/size';
import { tireWheelMass } from '../core/tire/scale';
import type { FixedCaseKind } from '../core/optimize/vehicle';
import type { HeldLearning } from '../core/optimize/heldLearning';
import { starterGoals, type GoalRow } from './goalList';
import { starterLimits, type LimitRow } from './limitList';
import { DEFAULT_GRIP } from '../core/tire/grip';
import { DEFAULT_MF, type MFCoeffs } from '../core/tire/magicFormula';
import type { TirModel } from '../core/tire/tir';
import type { AeroModel } from '../core/vehicle/aero';
import type { DimMeasure } from '../core/suspension/dimensions';
import type { TestDesign } from './tests';
import type { TireCompound } from '../core/tire/thermal';
import { driveSettings, matchesSettings, reconcileDrive, keepMotors, MAIN_MOTOR, type Driveline } from './driveline';
import { wireSteerTo, tidySteerNodes, isRackId, isAssistId, MAIN_RACK, MAIN_ASSIST, type SteerNodes } from './steerNodes';
import type { SignalNodeSpec } from './signalNodes';
import type { SwitchSpec } from './nodes/switches';
import type { PartVersions } from './nodes/versions';
import type { NodeGroupSpec } from './nodes/nodeGroups';
import { isDefaultFrame, type MeasureFrame } from './measureFrame';
import { SECOND_META, SECOND_POINTS, newSecond, secondAllowed, secondArm, secondArms, secondGeometry, secondOf, type EditableSecond, type SecondKey, type SecondWhat } from './second';
import { isDefaultPlacement, type Placement, type PlaceTarget } from './placement';
import { changeTiresOn, oneTireForAll, wireTire, unwireTire, addTire, removeTire, MAIN_TIRE, type TireSpec } from './tireNodes';
import {
  mcMode, settleBrakes, wireBrakeLines, compactLines, wireHandbrake, wireLever, brakeSource, sourceMc, parseSource, mcOn, mcOf, mcsOf, valveOf, valveModeOf,
  putMc, putValve, putAbs, newBrakeId, dropDangling, dualOf, brakeWired, kneeOf, slopeOf, isAbsId, MAIN_MC, MAIN_HANDBRAKE, MAIN_VALVE, MAIN_ABS,
  chainOf, absModeOf, absOf, absInput, channelsOf, defaultCh, sourceExists, feedRefusal, putAbsInput, feedCorner, absTickLines,
  type BrakeLines, type BrakeSource, type McType,
} from './brakeLines';

export interface Field {
  text: string;
  /** Base units (mm or deg). */
  value: number;
  error?: string;
}

/** Hardpoints of every suspension type (each type uses some of them: activePointKeys). */
export const POINT_KEYS = ['ucaFwd', 'ucaAft', 'ucaOut', 'lcaFwd', 'lcaAft', 'lcaOut', 'trInner', 'trOuter', 'wheelCenter', 'dmpChassis', 'dmpArm', 'ucaOut2', 'lcaOut2', 'rkrPiv1', 'rkrPiv2', 'prArm', 'prRkr', 'strPiv1', 'strPiv2', 'phChs', 'phAxle', 'pitEnd', 'idlPiv1', 'idlPiv2', 'idlEnd', 'secChassis', 'secArm'] as const;
/**
 * Steering mechanism: a rack (input = rack travel, mm), a steering arm / plate on a pivot (input = its angle, °),
 * or a pitman arm, idler arm and center link (input = the pitman's angle, °; the inner tie-rod joint is on the link).
 */
export type SteerMechanism = 'rack' | 'arm' | 'centerLink';
/** The steering input is an angle (°), not rack travel (mm). */
export const angleInput = (m: SteerMechanism | undefined) => m === 'arm' || m === 'centerLink';
const CENTER_LINK_KEYS = ['pitEnd', 'idlPiv1', 'idlPiv2', 'idlEnd'] as const;
/** Spring layout: a coilover between the frame and an arm / the knuckle, or a pushrod / pullrod and rocker. */
export type SpringLayout = 'coilover' | 'rocker';
const ROCKER_KEYS = ['rkrPiv1', 'rkrPiv2', 'prArm', 'prRkr'] as const;
export type PointKey = (typeof POINT_KEYS)[number];

/** Parameter names follow GOALS.md § Parameter Naming. */
export const POINT_NAMES: Record<PointKey, string> = {
  ucaFwd: 'FL_UCA_Fwd', ucaAft: 'FL_UCA_Aft', ucaOut: 'FL_UCA_Out',
  lcaFwd: 'FL_LCA_Fwd', lcaAft: 'FL_LCA_Aft', lcaOut: 'FL_LCA_Out',
  trInner: 'FL_TR_In', trOuter: 'FL_TR_Out', wheelCenter: 'FL_Hub_Ctr',
  dmpChassis: 'FL_Dmp_Chs', dmpArm: 'FL_Dmp_Arm',
  ucaOut2: 'FL_UCA_Out2', lcaOut2: 'FL_LCA_Out2',
  rkrPiv1: 'FL_Rkr_Piv1', rkrPiv2: 'FL_Rkr_Piv2', prArm: 'FL_PR_Arm', prRkr: 'FL_PR_Rkr',
  strPiv1: 'FL_Str_Piv1', strPiv2: 'FL_Str_Piv2',
  pitEnd: 'FL_Pitman_End', idlPiv1: 'FL_Idler_Piv1', idlPiv2: 'FL_Idler_Piv2', idlEnd: 'FL_Idler_End',
  phChs: 'FL_PH_Chs', phAxle: 'FL_PH_Axle',
  // (Round 38, step 6: the second spring / damper's mounts.)
  secChassis: 'FL_Dmp2_Chs', secArm: 'FL_Dmp2_Arm',
};

/** Parameter name of a hardpoint or scalar for a corner (FL_UCA_Fwd → RR_UCA_Fwd). */
export const forCorner = (corner: string, flName: string) => flName.replace(/^FL_/, `${corner}_`);
/** Hook-free helper for components: the active corner's parameter name. */
export const activeParam = (flName: string) => forCorner(useApp.getState().activeCorner, flName);

export const SCALAR_KEYS = ['staticCamber', 'staticToe', 'tireDiameter', 'tireWidth', 'rimDiameter', 'shoulderRadius', 'wheelOffset', 'rimWidth'] as const;
export type ScalarKey = (typeof SCALAR_KEYS)[number];
export const SCALAR_META: Record<ScalarKey, { name: string; quantity: Quantity; label: string }> = {
  staticCamber: { name: 'FL_Whl_Camber', quantity: 'angle', label: 'Static camber' },
  staticToe: { name: 'FL_Whl_Toe', quantity: 'angle', label: 'Static toe (+ in)' },
  tireDiameter: { name: 'FL_Tire_Dia', quantity: 'length', label: 'Outer diameter' },
  tireWidth: { name: 'FL_Tire_Wid', quantity: 'length', label: 'Section width' },
  rimDiameter: { name: 'FL_Rim_Dia', quantity: 'length', label: 'Rim diameter' },
  shoulderRadius: { name: 'FL_Tire_Shldr', quantity: 'length', label: 'Shoulder radius' },
  wheelOffset: { name: 'FL_Whl_Offset', quantity: 'length', label: 'Wheel offset (ET)' },
  rimWidth: { name: 'FL_Rim_Wid', quantity: 'length', label: 'Rim width (blank = the tire\'s measuring rim)' },
};

/** Measuring rim the tire's section width refers to, mm (≈ 0.8 × section width, to the nearest ½"). */
export const measuringRim = (sectionWidth: number) => Math.round((0.8 * sectionWidth) / 12.7) * 12.7;

/**
 * Tire section width on the rim it is mounted on, mm: about 5 mm wider per ½" (12.7 mm) of rim width over
 * the measuring rim (and narrower under it). A blank rim width = the measuring rim.
 */
export function mountedTireWidth(s: Record<ScalarKey, Field>): number {
  const w = s.tireWidth.value;
  const rim = s.rimWidth.value;
  return Number.isFinite(rim) && rim > 0 ? Math.max(0.5 * w, w + 0.4 * (rim - measuringRim(w))) : w;
}

/** Tire load / force-model inputs (docs/MATH.md § L4). */
export const TIRE_KEYS = ['rate', 'pressure', 'setAltitude', 'setTemperature', 'opAltitude', 'opTemperature', 'volumeFactor', 'maxPressure', 'loadRating'] as const;
export type TireKey = (typeof TIRE_KEYS)[number];
export const TIRE_META: Record<TireKey, { label: string; quantity: Quantity; unit: string; initial: number; models: TireModelKind[] }> = {
  rate: { label: 'Vertical stiffness', quantity: 'rate', unit: 'N/mm', initial: 120, models: ['stiffness'] },
  pressure: { label: 'Set pressure (gauge)', quantity: 'pressure', unit: 'kPa', initial: 82.737, models: ['gas'] },
  setAltitude: { label: 'Set at altitude', quantity: 'altitude', unit: 'm', initial: 0, models: ['gas'] },
  setTemperature: { label: 'Set at temperature', quantity: 'temperature', unit: '°C', initial: 20, models: ['gas'] },
  opAltitude: { label: 'Driving altitude', quantity: 'altitude', unit: 'm', initial: 0, models: ['gas'] },
  opTemperature: { label: 'Driving temperature', quantity: 'temperature', unit: '°C', initial: 20, models: ['gas'] },
  volumeFactor: { label: 'Volume-loss factor', quantity: 'ratio', unit: '×', initial: 1, models: ['gas'] },
  // Round 5, the landing checks (0 = not given: a share over the cold pressure / an estimate from the tire).
  maxPressure: { label: 'Max pressure (sidewall; 0 = not given)', quantity: 'pressure', unit: 'kPa', initial: 0, models: ['gas'] },
  loadRating: { label: 'Load rating (sidewall; 0 = estimate)', quantity: 'mass', unit: 'kg', initial: 0, models: ['gas', 'stiffness'] },
};
export type TireModelKind = 'rigid' | 'stiffness' | 'gas';

/** Spring and corner load inputs (docs/MATH.md § L5). */
export const SPRING_KEYS = ['cornerLoad', 'unsprungMass', 'springRate', 'freeLength'] as const;
export type SpringKey = (typeof SPRING_KEYS)[number];
export const SPRING_META: Record<SpringKey, { label: string; name: string; quantity: Quantity; unit: string }> = {
  cornerLoad: { label: 'Corner load (static, at tire)', name: 'FL_Load', quantity: 'force', unit: 'N' },
  unsprungMass: { label: 'Unsprung mass', name: 'FL_Mass_Unsprung', quantity: 'mass', unit: 'kg' },
  springRate: { label: 'Spring rate', name: 'FL_Sprg_Rate', quantity: 'rate', unit: 'N/mm' },
  freeLength: { label: 'Spring free length', name: 'FL_Sprg_FreeLen', quantity: 'length', unit: 'mm' },
};
/** Where a double wishbone's coilover lower mount is: an arm or the upright (knuckle). */
export type ArmChoice = 'lca' | 'uca' | 'upright';
export type CornerMode = 'kinematic' | 'loaded';
const G = 9.80665;
/** Load the spring carries: (corner load − unsprung weight) × load factor. */
export const sprungLoad = (f: Record<SpringKey, Field>, loadFactor: number) =>
  Math.max(0, (f.cornerLoad.value - f.unsprungMass.value * G) * loadFactor);

/** Damper stroke and bump stop (docs/MATH.md § L5). */
export const DAMPER_KEYS = ['maxLength', 'minLength', 'bumpStopLength', 'bumpStopRate', 'bumpStopDamping', 'bumpDamping', 'reboundDamping', 'bumpDampingHigh', 'reboundDampingHigh', 'bumpKnee', 'reboundKnee'] as const;
/** Damper inputs only the two-stage damper uses. */
export const DAMPER_TWO_STAGE_KEYS = ['bumpDampingHigh', 'reboundDampingHigh', 'bumpKnee', 'reboundKnee'] as const;
/** Damper force curve: one rate per direction (linear), or two-stage (low-speed rate up to a knee, then a high-speed rate). */
export type DamperMode = 'linear' | 'twoStage' | 'curve';
/** Dyno curves ('shaft speed mm/s, force N' per line): full soft, and optionally full firm with a clicker between. */
export interface DamperCurveText { softBump: string; softRebound: string; firmBump: string; firmRebound: string; clicks: number; click: number }
export const DEFAULT_DAMPER_CURVE: DamperCurveText = {
  softBump: '25, 120\n50, 220\n100, 330\n200, 450\n400, 640', softRebound: '25, 200\n50, 380\n100, 560\n200, 760\n400, 1050',
  firmBump: '', firmRebound: '', clicks: 0, click: 0,
};
export type DamperKey = (typeof DAMPER_KEYS)[number];
export const DAMPER_META: Record<DamperKey, { label: string; quantity: Quantity; unit: string }> = {
  maxLength: { label: 'Damper fully extended', quantity: 'length', unit: 'mm' },
  minLength: { label: 'Damper fully compressed', quantity: 'length', unit: 'mm' },
  bumpStopLength: { label: 'Bump stop engages at', quantity: 'length', unit: 'mm' },
  bumpStopRate: { label: 'Bump stop rate', quantity: 'rate', unit: 'N/mm' },
  bumpStopDamping: { label: 'Hydraulic stop damping', quantity: 'damping', unit: 'N·s/m' },
  bumpDamping: { label: 'Damping, bump (compression)', quantity: 'damping', unit: 'N·s/m' },
  reboundDamping: { label: 'Damping, rebound (extension)', quantity: 'damping', unit: 'N·s/m' },
  bumpDampingHigh: { label: 'Bump, high speed (past the knee)', quantity: 'damping', unit: 'N·s/m' },
  reboundDampingHigh: { label: 'Rebound, high speed (past the knee)', quantity: 'damping', unit: 'N·s/m' },
  bumpKnee: { label: 'Bump knee (shaft speed)', quantity: 'ratio', unit: 'm/s' },
  reboundKnee: { label: 'Rebound knee (shaft speed)', quantity: 'ratio', unit: 'm/s' },
};

/** Steering system and tire-force inputs (docs/MATH.md § Steering). */
export const STEER_KEYS = ['cFactor', 'cFactorLock', 'rackLimit', 'lateral', 'longitudinal', 'pneumaticTrail', 'mu', 'effortG',
  'assistPower', 'assistFeel', 'assistTaper', 'assistSpeed', 'steerFriction', 'driverTorque', 'handSpeed', 'returnSpeed', 'returnG'] as const;
/** Round 21, V1 + V2: power steering and the driver's hands (format 75; older files: the defaults, quietly). */
export const STEER_SYSTEM_KEYS = ['assistPower', 'assistFeel', 'assistTaper', 'assistSpeed', 'steerFriction', 'driverTorque', 'handSpeed', 'returnSpeed', 'returnG'] as const;
/** Steering values that belong to a mechanism (their units change with it): each mechanism keeps its own. */
export const MECH_STEER_KEYS = ['cFactor', 'cFactorLock', 'rackLimit'] as const;
export type MechSteerKey = (typeof MECH_STEER_KEYS)[number];
export type SteerKey = (typeof STEER_KEYS)[number];
export const STEER_META: Record<SteerKey, { label: string; quantity: Quantity; unit: string; initial: number; hint?: string }> = {
  cFactor: { label: 'Rack travel per steering-wheel rev', quantity: 'length', unit: 'mm/rev', initial: 75 },
  cFactorLock: { label: 'Same at full lock (variable ratio; 0 = constant)', quantity: 'length', unit: 'mm/rev', initial: 0, hint: 'A variable-ratio rack or geared cam: the steering gets quicker (larger) or slower toward lock; in between it changes linearly with the travel.' },
  rackLimit: { label: 'Rack travel limit (±)', quantity: 'length', unit: 'mm', initial: 30 },
  lateral: { label: 'Lateral tire force (+ outboard)', quantity: 'force', unit: 'N', initial: 0 },
  longitudinal: { label: 'Longitudinal tire force (+ drive, − brake)', quantity: 'force', unit: 'N', initial: 0 },
  pneumaticTrail: { label: 'Pneumatic trail', quantity: 'length', unit: 'mm', initial: 0 },
  mu: { label: 'Tire friction μ (parking)', quantity: 'ratio', unit: '×', initial: 1 },
  effortG: { label: 'Effort check at (lateral g)', quantity: 'ratio', unit: 'g', initial: 0.5, hint: 'The steering-effort-at-speed goal holds the front wheels at this lateral acceleration (side force = g × tire load on each wheel).' },
  assistPower: { label: 'Power steering power', quantity: 'ratio', unit: 'W', initial: 400, hint: 'The assist\u2019s power. It adds at most power ÷ the steering-wheel speed (so it can\u2019t keep up with fast steering), and no more than at its rated speed below when turning slowly — the most torque it gives. Typical: ATV / UTV electric kits 220–600 W, a small car\u2019s column assist about 400 W, a big car\u2019s rack motor or hydraulic pump about a kilowatt. On or off per corner: Vehicle → corner → *Power steering* (ticked with *Steers*). Default 400 W.' },
  assistFeel: { label: 'Effort the driver still feels', quantity: 'percent', unit: '%', initial: 25, hint: 'With the assist working, the share of the effort left in the driver\u2019s hands (the steering\u2019s feel).' },
  assistTaper: { label: 'Assist taken away at 100 km/h', quantity: 'percent', unit: '%', initial: 50, hint: 'Speed-sensitive assist: this share of it is gone at 100 km/h (less below, linearly), so the steering firms up at speed.' },
  assistSpeed: { label: 'Assist rated at (steering-wheel speed)', quantity: 'ratio', unit: '°/s', initial: 360, hint: 'The steering-wheel speed its power is rated at: the most torque it adds is the power ÷ this speed. Slower than this, it adds no more; faster, less (power ÷ speed).' },
  steerFriction: { label: 'Steering friction (at the wheel)', quantity: 'torque', unit: 'N·m', initial: 1, hint: 'Friction in the column, rack and joints, felt at the steering wheel. It works against every motion: it helps hold the wheel, and at low speed it decides whether the wheels come back to center by themselves.' },
  driverTorque: { label: 'Driver\u2019s strength (at the wheel)', quantity: 'torque', unit: 'N·m', initial: 40, hint: 'The most torque the driver puts into the steering wheel (an estimate: a firm two-handed push). Less the faster the hands move.' },
  handSpeed: { label: 'Driver\u2019s fastest hand speed', quantity: 'ratio', unit: '°/s', initial: 900, hint: 'The fastest the driver turns the steering wheel with no load on it (an estimate for a quick, practised driver). With load the hands are slower: their strength falls off linearly to nothing at this speed.' },
  returnSpeed: { label: 'Return check: let go at', quantity: 'speed', unit: 'km/h', initial: 80 / 3.6, hint: 'Round 21: the return-to-center check lets go of the steering wheel mid-turn at this speed (and the lateral g below), hands off: how long the wheels take to come back and how far past center they swing (the goals Back to center within and Overshoot at most).' },
  returnG: { label: 'Return check: from a turn at', quantity: 'ratio', unit: 'g', initial: 0.4, hint: 'The lateral acceleration of the turn the return-to-center check lets go in.' },
};

export const ARM_DERIVED = ['length', 'inclination', 'planAngle', 'frontViewAngle'] as const;
export type ArmDerived = (typeof ARM_DERIVED)[number];

export type ComponentId = 'chassis' | 'uca' | 'lca' | 'upright' | 'tieRod' | 'rack' | 'spring' | 'second' | 'wheel';
export type Selection =
  | { kind: 'component'; id: ComponentId }
  | { kind: 'point'; id: PointKey }
  | { kind: 'points'; ids: PointKey[] }
  /** Round 39, L1: the line between two points (edges.ts). */
  | { kind: 'edge'; a: PointKey; b: PointKey }
  | null;

/** Hardpoints covered by a selection (for moving / highlighting). */
export const selectedPoints = (sel: Selection, partPoints: (id: ComponentId) => PointKey[]): PointKey[] =>
  !sel ? [] : sel.kind === 'point' ? [sel.id] : sel.kind === 'points' ? sel.ids : sel.kind === 'edge' ? [sel.a, sel.b] : partPoints(sel.id);
/** Where the first measure pick was (to refuse picking the same place again). */
let firstMeasurePos: Vec3 | null = null;

/** Anything the measure tool can snap to: a hardpoint or a derived point. */
export type AnchorId = PointKey | 'contact' | 'patchCentroid' | 'axisGround' | 'rollCenter' | 'frontViewIC';

export interface EditableGeometry {
  points: Record<PointKey, [Field, Field, Field]>;
  /** Suspension type (default double wishbone). */
  kind: SuspensionKind;
  /** Coilover, or pushrod / pullrod + rocker (then dmpArm is the spring's end on the rocker). */
  springLayout?: SpringLayout;
  /** Rocker layout: what the pushrod's lower end is on. */
  pushrodOn?: ArmChoice;
  /** Steering mechanism (the same for every design: the input's units are shared). */
  steerMechanism?: SteerMechanism;
  scalars: Record<ScalarKey, Field>;
  /** Which arm the coilover's lower mount is attached to. */
  damperArm: ArmChoice;
  /** Arm pivot bushings (compliance steer / camber), radial and axial N/mm; absent = typical rubber (5000 / 1500). */
  bushing?: { radial: Field; axial: Field };
  /** Solid axle: steered (kingpins UCA_Out2 / LCA_Out2 on the axle, knuckle arm TR_Out, drag link from TR_In). */
  steeredAxle?: boolean;
  /** Custom linkage: its bodies and joints (mm; kept when switching to another type and back). */
  custom?: CustomLinkage;
  /** Round 38, step 6: a second spring, damper or both on its own mounts (secChassis, secArm). */
  second?: EditableSecond;
  /** Round 39, L3: a dually, two of the tire side by side on the hub; `spacing` between their middles. */
  dual?: { spacing: Field };
}

/** The tire's middle inboard of the hub's face: the wheel offset (a dually's two sit either side of the face). */
export const wheelEt = (e: Pick<EditableGeometry, 'scalars' | 'dual'>): number => (e.dual || !Number.isFinite(e.scalars.wheelOffset.value) ? 0 : e.scalars.wheelOffset.value);
/** The width over the tire, or over a dually's two. */
export const overallTireWidth = (e: Pick<EditableGeometry, 'scalars' | 'dual'>): number => mountedTireWidth(e.scalars) + (e.dual ? e.dual.spacing.value : 0);
/** The usual distance between a dually's tires for their width: a gap of about 15 % (so the sidewalls don't touch when loaded). */
export const usualDualSpacing = (width: number): number => Math.round((width * 1.15) / 5) * 5;

export const VIS_KEYS = [
  'chassis', 'uca', 'lca', 'upright', 'tieRod', 'wheel',
  'spring', 'patch', 'steeringAxis', 'icConstruction', 'rollCenter', 'ground', 'datum', 'labels', 'dimensions', 'ackermann',
  'cg', 'arb', 'strength',
] as const;
export type VisKey = (typeof VIS_KEYS)[number];

export type ViewName = 'front' | 'rear' | 'outboard' | 'inboard' | 'top' | 'bottom' | 'iso';
export type FocusKey = ComponentId | 'corner' | 'contact';

const field = (value: number, quantity: Quantity = 'length'): Field => ({ text: formatValue(value, quantity), value });
const fields = (v: Vec3): [Field, Field, Field] => [field(v.x), field(v.y), field(v.z)];

export function editableFromLayout(id: string): EditableGeometry {
  return editableFromGeometry((PRESET_LAYOUTS.find((l) => l.id === id) ?? SAMPLE_LAYOUTS[0]!).geometry);
}

/** Editable fields for a geometry (static camber / toe 0, a 13 in rim: set the scalars after if needed). */
export function editableFromGeometry(g: DoubleWishboneGeometry): EditableGeometry {
  return {
    points: {
      ucaFwd: fields(g.uca.fwd), ucaAft: fields(g.uca.aft), ucaOut: fields(g.uca.out),
      lcaFwd: fields(g.lca.fwd), lcaAft: fields(g.lca.aft), lcaOut: fields(g.lca.out),
      trInner: fields(g.tieRod.inner), trOuter: fields(g.tieRod.outer),
      wheelCenter: fields(g.wheel.center),
      dmpChassis: fields(g.damper?.chassis ?? vec3(300, 380, 30)),
      dmpArm: fields(g.damper?.armPoint ?? vec3(480, 45, 30)),
      ucaOut2: fields(g.uca.out2 ?? g.uca.out),
      lcaOut2: fields(g.lca.out2 ?? g.lca.out),
      ...rockerDefaults(g.damper?.chassis ?? vec3(300, 380, 30), g.damper?.armPoint ?? vec3(480, 45, 30), g.rocker),
      ...steerArmDefaults(g),
      ...centerLinkDefaults(g.tieRod.inner, g.steering?.kind === 'centerLink' ? g.steering : undefined),
      phChs: fields(g.panhard?.chassis ?? vec3(-(g.wheel.center.x - 250), g.wheel.center.y + 60, g.wheel.center.z - 80)),
      phAxle: fields(g.panhard?.axle ?? vec3(g.wheel.center.x - 200, g.wheel.center.y + 60, g.wheel.center.z - 80)),
      ...secondPointDefaults(g),
    },
    steerMechanism: g.steering?.kind === 'arm' ? 'arm' : g.steering?.kind === 'centerLink' ? 'centerLink' : 'rack',
    springLayout: g.rocker ? 'rocker' : 'coilover',
    pushrodOn: g.rocker?.pushrodBody === 'uca' || g.rocker?.pushrodBody === 'upright' ? g.rocker.pushrodBody : 'lca',
    kind: g.kind ?? 'doubleWishbone',
    ...(g.steeredAxle ? { steeredAxle: true } : {}),
    damperArm: g.damper?.arm === 'uca' || g.damper?.arm === 'upright' ? g.damper.arm : 'lca',
    scalars: {
      staticCamber: field(0, 'angle'),
      staticToe: field(0, 'angle'),
      tireDiameter: field(2 * g.wheel.radius),
      tireWidth: field(g.wheel.width ?? 200),
      rimDiameter: { text: '13in', value: 13 * 25.4 },
      shoulderRadius: field(25),
      wheelOffset: field(0),
      rimWidth: { text: '', value: NaN },
    },
  };
}

/** A second spring / damper's mounts: given, or beside the coilover (only used once one is added, which places them again). */
function secondPointDefaults(g: DoubleWishboneGeometry): Record<'secChassis' | 'secArm', [Field, Field, Field]> {
  const c = g.second?.chassis, a = g.second?.armPoint, dc = g.damper?.chassis ?? vec3(300, 380, 30), da = g.damper?.armPoint ?? vec3(480, 45, 30);
  return { secChassis: fields(c ?? vec3(dc.x, dc.y, dc.z - 85)), secArm: fields(a ?? vec3(da.x, da.y, da.z - 85)) };
}

/** Rocker points: the given rocker, or a working one built from the coilover (rockerFromCoilover). */
function rockerDefaults(chassis: Vec3, lower: Vec3, r?: DoubleWishboneGeometry['rocker']): Record<(typeof ROCKER_KEYS)[number], [Field, Field, Field]> {
  const lay = r ?? rockerFromCoilover(chassis, lower, 'lca').rocker;
  return { rkrPiv1: fields(lay.pivot1), rkrPiv2: fields(lay.pivot2), prArm: fields(lay.pushrodLower), prRkr: fields(lay.pushrodUpper) };
}

/**
 * Steering-arm pivot: given, or an upright axis 120 mm ahead of the inner tie-rod joint (the arm points back
 * from it, so the joint swings across the car much like on a rack).
 */
export function steerArmDefaults(g: DoubleWishboneGeometry): Record<'strPiv1' | 'strPiv2', [Field, Field, Field]> {
  if (g.steering?.kind === 'arm') return { strPiv1: fields(g.steering.pivot1), strPiv2: fields(g.steering.pivot2) };
  const i = g.tieRod.inner;
  return { strPiv1: fields(vec3(i.x, i.y - 60, i.z + 120)), strPiv2: fields(vec3(i.x, i.y + 90, i.z + 120)) };
}

/**
 * Center-link steering points: given, or a parallelogram around the inner tie-rod joint: the pitman's ball end
 * 60 mm inboard of it on the center link, the pitman 150 mm long pointing back from an upright pivot axis
 * ahead; the idler arm the mirror image on the other side, so the link slides across the car as the pitman turns.
 */
export function centerLinkDefaults(i: Vec3, given?: { pivot1: Vec3; pivot2: Vec3; pitmanEnd: Vec3; idlerPivot1: Vec3; idlerPivot2: Vec3; idlerEnd: Vec3 }): Record<'strPiv1' | 'strPiv2' | 'pitEnd' | 'idlPiv1' | 'idlPiv2' | 'idlEnd', [Field, Field, Field]> | Record<'pitEnd' | 'idlPiv1' | 'idlPiv2' | 'idlEnd', [Field, Field, Field]> {
  if (given) return { strPiv1: fields(given.pivot1), strPiv2: fields(given.pivot2), pitEnd: fields(given.pitmanEnd), idlPiv1: fields(given.idlerPivot1), idlPiv2: fields(given.idlerPivot2), idlEnd: fields(given.idlerEnd) };
  const ax = i.x - 60;
  return {
    pitEnd: fields(vec3(ax, i.y, i.z)),
    idlEnd: fields(vec3(-ax, i.y, i.z)), idlPiv1: fields(vec3(-ax, i.y - 60, i.z + 150)), idlPiv2: fields(vec3(-ax, i.y + 90, i.z + 150)),
  };
}

const isSecondPoint = (k: PointKey) => (SECOND_POINTS as readonly string[]).includes(k);
/** Rocker layouts are for types with an arm or knuckle to push from. */
export const rockerAllowed = (kind: SuspensionKind) => kind !== 'macpherson' && kind !== 'rigid' && !isBeam(kind);
export const layoutOf = (e: Pick<EditableGeometry, 'kind' | 'springLayout'>): SpringLayout => (e.springLayout === 'rocker' && rockerAllowed(e.kind ?? 'doubleWishbone') ? 'rocker' : 'coilover');

/** `mainRate` (N/mm): the corner's own spring's, for sharing a load with a second spring (the parts' strength). */
export function toGeometry(e: EditableGeometry, mainRate?: number): DoubleWishboneGeometry {
  const p = (k: PointKey) => vec3(e.points[k][0].value, e.points[k][1].value, e.points[k][2].value);
  const s = e.scalars;
  const spinAxis = spinAxisFromCamberToe((s.staticCamber.value * Math.PI) / 180, (s.staticToe.value * Math.PI) / 180);
  // The stored point is the hub's mounting face; the tire's centerline sits the wheel offset (ET) inboard of it.
  const et = wheelEt(e);
  const hub = p('wheelCenter');
  const kind = e.kind ?? 'doubleWishbone';
  // Second upright points: the multilink's rear links, or a steered solid axle's kingpin (top / bottom).
  const ml = kind === 'multilink' || (isBeam(kind) && !!e.steeredAxle);
  const second = secondGeometry(e, mainRate);
  return {
    kind,
    ...(second ? { second } : {}),
    uca: { fwd: p('ucaFwd'), aft: p('ucaAft'), out: p('ucaOut'), ...(ml ? { out2: p('ucaOut2') } : {}) },
    lca: { fwd: p('lcaFwd'), aft: p('lcaAft'), out: p('lcaOut'), ...(ml ? { out2: p('lcaOut2') } : {}) },
    tieRod: { inner: p('trInner'), outer: p('trOuter') },
    ...(e.steerMechanism === 'arm' ? { steering: { kind: 'arm' as const, pivot1: p('strPiv1'), pivot2: p('strPiv2') } } : {}),
    ...(e.steerMechanism === 'centerLink' ? { steering: { kind: 'centerLink' as const, pivot1: p('strPiv1'), pivot2: p('strPiv2'), pitmanEnd: p('pitEnd'), idlerPivot1: p('idlPiv1'), idlerPivot2: p('idlPiv2'), idlerEnd: p('idlEnd') } } : {}),
    ...(kind === 'beam3' || kind === 'beamWatts' ? { panhard: { chassis: p('phChs'), axle: p('phAxle') } } : {}),
    ...(isBeam(kind) && e.steeredAxle ? { steeredAxle: true } : {}),
    ...(kind === 'custom' && e.custom ? { custom: e.custom } : {}),
    wheel: {
      center: vec3(hub.x - et * spinAxis.x, hub.y - et * spinAxis.y, hub.z - et * spinAxis.z),
      spinAxis,
      radius: s.tireDiameter.value / 2,
      width: overallTireWidth(e),
    },
    // MacPherson: the damper is the strut (its lower point is on the upright); multilink: on the upright;
    // no suspension: no spring or damper.
    // Single arm: on the arm (lca) or the knuckle.
    ...(kind === 'rigid' ? {} : layoutOf(e) === 'rocker'
      ? {
        damper: { chassis: p('dmpChassis'), arm: 'rocker' as const, armPoint: p('dmpArm') },
        rocker: { pivot1: p('rkrPiv1'), pivot2: p('rkrPiv2'), pushrodBody: e.pushrodOn ?? 'lca', pushrodLower: p('prArm'), pushrodUpper: p('prRkr') },
      }
      : { damper: { chassis: p('dmpChassis'), arm: kind === 'doubleWishbone' ? e.damperArm : kind === 'singleArm' ? (e.damperArm === 'upright' ? 'upright' : 'lca') : 'upright', armPoint: p('dmpArm') } }),
  };
}

/** Is the rack (tie-rod inner joint) ahead of the axle (wheel center)? */
export const rackAhead = (e: EditableGeometry) => e.points.trInner[2].value > e.points.wheelCenter[2].value;

/**
 * The steering rack moved to the other side of the axle. The steering arm (steering axis → tie-rod outer
 * joint) is reflected through the steering axis in top view, so it lies on the same line: the classic
 * Ackermann lines keep pointing where they did. The tie rod keeps its length and direction (the inner
 * joint moves with the outer one).
 */
export function flipRackSide(e: EditableGeometry): EditableGeometry {
  const s = new DoubleWishbone(toGeometry(e)).design();
  const p = (k: PointKey) => vec3(e.points[k][0].value, e.points[k][1].value, e.points[k][2].value);
  const out = p('trOuter'), inn = p('trInner');
  const lo = s.points.steerLower, up = s.points.steerUpper;
  const t = Math.abs(up.y - lo.y) > 1e-9 ? (out.y - lo.y) / (up.y - lo.y) : 0;
  const K = vec3(lo.x + t * (up.x - lo.x), out.y, lo.z + t * (up.z - lo.z));
  const out2 = vec3(2 * K.x - out.x, out.y, 2 * K.z - out.z);
  const in2 = vec3(out2.x - (out.x - inn.x), inn.y, out2.z - (out.z - inn.z));
  return { ...e, points: { ...e.points, trOuter: fields(out2), trInner: fields(in2) } };
}

/** Hardpoints a suspension type (and spring layout) uses, in table order. */
/**
 * Default points for a steered solid axle around the hub: the kingpin 125 mm inboard with ~7° of KPI and
 * 4° of caster; the knuckle arm 150 mm behind it, angled in toward the rear axle's center (Ackermann);
 * the drag link's steering end near the centerline at the arm's height.
 */
export function steeredAxlePoints(e: EditableGeometry, wheelbase: number): Partial<EditableGeometry['points']> {
  const v = (k: PointKey) => vec3(e.points[k][0].value, e.points[k][1].value, e.points[k][2].value);
  const c = v('wheelCenter');
  const kx = c.x - 125, lo = vec3(kx + 15, c.y - 120, c.z + 8), up = vec3(kx - 15, c.y + 120, c.z - 8);
  const armZ = c.z - 150, armX = kx - (kx * 150) / Math.max(wheelbase, 500);
  return {
    lcaOut2: fields(lo), ucaOut2: fields(up),
    trOuter: fields(vec3(armX, c.y - 20, armZ)),
    trInner: fields(vec3(60, c.y + 10, armZ)),
  };
}

/** The steering ratio as the core reads it: c-factors, the limit, and the measured curve when there is one. */
export function ratioSpecOf(s: Pick<DesignState, 'steer' | 'steerCurve'>) {
  const parsed = s.steerCurve ? parseSteerCurve(s.steerCurve) : null;
  return {
    cFactor: s.steer.cFactor.value, cFactorLock: s.steer.cFactorLock.value, rackLimit: s.steer.rackLimit.value,
    ...(parsed?.ok ? { curve: parsed.curve } : {}),
  };
}

export function activePointKeys(kind: SuspensionKind, layout: SpringLayout = 'coilover', steer: SteerMechanism = 'rack', steeredAxle = false, second?: unknown): PointKey[] {
  // A steered solid axle: its kingpins (UCA_Out2 top, LCA_Out2 bottom), knuckle arm and drag link.
  const base = isBeam(kind) && steeredAxle ? [...kindPointKeys(kind), 'ucaOut2', 'lcaOut2', 'trInner', 'trOuter'] as PointKey[] : kindPointKeys(kind);
  const springs = layout === 'rocker' && rockerAllowed(kind) ? [...base, ...ROCKER_KEYS] : base;
  const withRocker = second && secondAllowed(kind) ? [...springs, ...SECOND_POINTS] : springs;
  return steer === 'arm' ? [...withRocker, 'strPiv1', 'strPiv2'] : steer === 'centerLink' ? [...withRocker, 'strPiv1', 'strPiv2', ...CENTER_LINK_KEYS] : withRocker;
}
function kindPointKeys(kind: SuspensionKind): PointKey[] {
  if (kind === 'macpherson') return ['lcaFwd', 'lcaAft', 'lcaOut', 'dmpChassis', 'dmpArm', 'trInner', 'trOuter', 'wheelCenter'];
  if (kind === 'rigid') return ['ucaOut', 'lcaOut', 'trInner', 'trOuter', 'wheelCenter'];
  if (kind === 'beam4') return ['lcaFwd', 'lcaOut', 'ucaFwd', 'ucaOut', 'wheelCenter', 'dmpChassis', 'dmpArm'];
  if (kind === 'beamLeaf') return ['lcaFwd', 'lcaOut', 'lcaAft', 'wheelCenter'];
  if (kind === 'custom') return ['wheelCenter', 'dmpChassis', 'dmpArm'];
  if (kind === 'twistBeam') return ['lcaFwd', 'lcaAft', 'lcaOut', 'wheelCenter', 'dmpChassis', 'dmpArm'];
  if (kind === 'beam3' || kind === 'beamWatts') return ['lcaFwd', 'lcaOut', 'ucaFwd', 'ucaOut', 'phChs', 'phAxle', 'wheelCenter', 'dmpChassis', 'dmpArm'];
  if (kind === 'singleArm') return ['lcaFwd', 'lcaAft', 'lcaOut', 'ucaOut', 'trInner', 'trOuter', 'wheelCenter', 'dmpChassis', 'dmpArm'];
  if (kind === 'multilink') return ['ucaFwd', 'ucaOut', 'ucaAft', 'ucaOut2', 'lcaFwd', 'lcaOut', 'lcaAft', 'lcaOut2', 'trInner', 'trOuter', 'wheelCenter', 'dmpChassis', 'dmpArm'];
  return ['ucaFwd', 'ucaAft', 'ucaOut', 'lcaFwd', 'lcaAft', 'lcaOut', 'trInner', 'trOuter', 'wheelCenter', 'dmpChassis', 'dmpArm'];
}

/**
 * The same corner as another suspension type, keeping what carries over: the lower arm, tie rod, hub and
 * tire always; a MacPherson strut is placed from the upright (lower point inboard of the tire, top mount
 * above the upper ball joint); a multilink starts as the double wishbone with each link's upright end slid
 * 35 mm inboard along the link (same virtual pivots: the same motion at ride height, close through travel); back to a double wishbone the links rejoin and a strut becomes a coilover on the lower arm.
 */
export function convertGeometry(e: EditableGeometry, kind: SuspensionKind): EditableGeometry {
  const from = e.kind ?? 'doubleWishbone';
  if (from === kind) return e;
  const p = (k: PointKey) => vec3(e.points[k][0].value, e.points[k][1].value, e.points[k][2].value);
  const pts = { ...e.points };
  const put = (k: PointKey, v: Vec3) => { pts[k] = fields(v); };
  const ubj = p('ucaOut'), lbj = p('lcaOut'), hub = p('wheelCenter');
  // New coilovers keep the old one's installed length (so its damper stroke and bump stop still fit).
  const coil = sub(p('dmpChassis'), p('dmpArm'));
  const coilLen = Math.hypot(coil.x, coil.y, coil.z) || 350;
  if (kind === 'custom') {
    // Start from the linkage kept from before, or (round 28, C2) one that moves exactly as the corner does: its
    // arms, links, strut and rocker as bodies and joints, the coilover on the same body.
    if (!e.custom) {
      const own = customOf(toGeometry(e));
      if (!('refused' in own)) return { ...e, kind, points: pts, springLayout: 'coilover', custom: own };
    }
    // (A solid axle, a twist beam or no suspension: from its points as a double wishbone, as before.)
    const c = e.custom ?? customFromWishbone(toGeometry({ ...e, kind: 'doubleWishbone', springLayout: 'coilover' }));
    const damperBody = e.damperArm === 'uca' || e.damperArm === 'lca' ? e.damperArm : 'upright';
    return { ...e, kind, points: pts, springLayout: 'coilover', custom: e.custom ? c : { ...c, damperBody } };
  }
  if (kind === 'twistBeam') {
    // Trailing arms from a bushing ahead of the wheel, joined by a beam whose shear center sits on the
    // centerline a little behind the bushings (roll camber / roll steer come from where it is).
    const c = hub;
    put('lcaFwd', vec3(c.x - 120, c.y - 40, c.z + 450)); put('lcaOut', vec3(c.x - 120, c.y - 40, c.z));
    put('lcaAft', vec3(0, c.y - 40, c.z + 300));
    put('dmpArm', vec3(c.x - 170, c.y - 40, c.z - 60)); put('dmpChassis', vec3(c.x - 170, c.y - 40 + coilLen, c.z - 80));
    return { ...e, kind, points: pts, springLayout: 'coilover', damperArm: 'upright' };
  }
  if (kind === 'beamLeaf') {
    // Leaf springs on a solid axle: spring seat on top of the axle, front eye and rear shackle 650 mm away.
    const c = hub;
    put('lcaOut', vec3(c.x - 150, c.y + 40, c.z)); put('lcaFwd', vec3(c.x - 150, c.y + 90, c.z + 650)); put('lcaAft', vec3(c.x - 150, c.y + 120, c.z - 650));
    return { ...e, kind, points: pts, springLayout: 'coilover', damperArm: 'upright' };
  }
  if (isBeam(kind)) {
    // A solid axle from the hub: lower trailing links ahead of the axle, upper links (4-link: angled in;
    // 3-link: one in the middle) and, for the 3-link, a Panhard rod; coilovers on the axle.
    const c = hub;
    put('lcaOut', vec3(c.x - 150, c.y - 120, c.z)); put('lcaFwd', vec3(c.x - 150, c.y - 100, c.z + 550));
    if (kind === 'beam4') { put('ucaOut', vec3(c.x - 350, c.y + 120, c.z + 20)); put('ucaFwd', vec3(120, c.y + 150, c.z + 420)); }
    else { put('ucaOut', vec3(0, c.y + 130, c.z)); put('ucaFwd', vec3(0, c.y + 170, c.z + 400)); }
    if (kind === 'beamWatts') {
      // Watt's linkage: the bar's pivot on the axle's center behind it, the top link to the frame on the left.
      put('phAxle', vec3(0, c.y + 40, c.z - 120)); put('phChs', vec3(c.x - 250, c.y + 130, c.z - 120));
    } else { put('phAxle', vec3(c.x - 200, c.y + 60, c.z - 80)); put('phChs', vec3(-(c.x - 250), c.y + 60, c.z - 80)); }
    put('dmpArm', vec3(c.x - 200, c.y + 30, c.z - 30)); put('dmpChassis', vec3(c.x - 200, c.y + 30 + coilLen, c.z - 30));
    put('ucaAft', p('ucaFwd')); put('lcaAft', p('lcaFwd'));
    return { ...e, kind, points: pts, springLayout: 'coilover', damperArm: 'upright' };
  }
  if (isBeam(from) || from === 'twistBeam') {
    // Back to a corner type: arms from the sample layout's proportions around the hub.
    const c = hub;
    put('lcaOut', vec3(c.x - 40, c.y - 120, c.z)); put('ucaOut', vec3(c.x - 70, c.y + 160, c.z));
    put('lcaFwd', vec3(c.x - 400, c.y - 115, c.z + 150)); put('lcaAft', vec3(c.x - 400, c.y - 115, c.z - 150));
    put('ucaFwd', vec3(c.x - 350, c.y + 123, c.z + 150)); put('ucaAft', vec3(c.x - 350, c.y + 123, c.z - 150));
    put('dmpArm', vec3(c.x - 112, c.y - 117, c.z + 30));
    const up = vec3(-188, 337, 0), ul = Math.hypot(up.x, up.y);
    put('dmpChassis', vec3(c.x - 112 + (up.x / ul) * coilLen, c.y - 117 + (up.y / ul) * coilLen, c.z + 30));
  }
  if (kind === 'macpherson') {
    const w = overallTireWidth(e);
    const lowerX = Math.min(ubj.x, hub.x - (Number.isFinite(w) ? w : 200) / 2 - 25);
    put('dmpArm', vec3(lowerX, (lbj.y + ubj.y) / 2 + 60, (lbj.z + ubj.z) / 2));
    put('dmpChassis', vec3(ubj.x - 60, ubj.y + 330, ubj.z - 20));
  } else if (kind === 'multilink') {
    // Each link's upright end slides 35 mm inboard along its own line: both links of a pair still pass
    // through the old ball joint (their virtual pivot), so the motion starts out the same.
    const along = (bj: Vec3, piv: Vec3) => {
      const d = vec3(bj.x - piv.x, bj.y - piv.y, bj.z - piv.z);
      const t = Math.min(0.4, 35 / Math.max(Math.hypot(d.x, d.y, d.z), 1e-9));
      return vec3(bj.x - t * d.x, bj.y - t * d.y, bj.z - t * d.z);
    };
    const a = p('ucaOut'), b = p('lcaOut');
    put('ucaOut', along(a, p('ucaFwd'))); put('ucaOut2', along(a, p('ucaAft')));
    put('lcaOut', along(b, p('lcaFwd'))); put('lcaOut2', along(b, p('lcaAft')));
    if (from === 'macpherson') { put('dmpArm', vec3(lbj.x - 70, lbj.y + 25, lbj.z)); put('dmpChassis', vec3(lbj.x - 250, lbj.y + 350, lbj.z)); }
  } else {
    if (from === 'multilink') {
      // The links rejoin at their virtual pivot (where each pair passes closest).
      put('ucaOut', virtualPivot(p('ucaFwd'), p('ucaOut'), p('ucaAft'), p('ucaOut2')));
      put('lcaOut', virtualPivot(p('lcaFwd'), p('lcaOut'), p('lcaAft'), p('lcaOut2')));
    }
    if (from === 'macpherson' || from === 'multilink') {
      // A coilover on the lower arm, 80 % of the way out, its top inboard and up.
      const fwd = p('lcaFwd'), aft = p('lcaAft'), out = p('lcaOut');
      const piv = vec3((fwd.x + aft.x) / 2, (fwd.y + aft.y) / 2, (fwd.z + aft.z) / 2);
      const arm = vec3(piv.x + 0.8 * (out.x - piv.x), piv.y + 0.8 * (out.y - piv.y) + 5, piv.z + 0.8 * (out.z - piv.z) + 30);
      put('dmpArm', arm); put('dmpChassis', vec3(arm.x - 180, arm.y + 335, arm.z));
    }
  }
  if (kind === 'singleArm' && from === 'doubleWishbone' && e.damperArm === 'uca') {
    // The upper arm goes away: its coilover moves to the same spot on the lower arm (with its top).
    const g = toGeometry(e);
    const moved = transferArmPoint(g.damper!.armPoint, g.uca, g.lca);
    const d = sub(moved, g.damper!.armPoint);
    put('dmpArm', moved); put('dmpChassis', add(g.damper!.chassis, d));
  }
  return { ...e, kind, points: pts, damperArm: kind === 'doubleWishbone' ? e.damperArm : kind === 'singleArm' ? (e.damperArm === 'upright' ? 'upright' : 'lca') : 'lca' };
}

export function toProfile(e: EditableGeometry): TireProfile {
  const s = e.scalars;
  return {
    radius: s.tireDiameter.value / 2,
    width: mountedTireWidth(s),
    shoulderRadius: s.shoulderRadius.value,
    rimRadius: s.rimDiameter.value / 2,
    ...(e.dual ? { dualSpacing: e.dual.spacing.value } : {}),
  };
}

export function toForceModel(kind: TireModelKind, f: Record<TireKey, Field>, volumeChange: boolean): TireForceModel | null {
  const rated = f.loadRating && f.loadRating.value > 0 ? { ratedLoad: f.loadRating.value * 9.80665 } : {};
  if (kind === 'stiffness') return { kind: 'stiffness', rate: f.rate.value, ...rated };
  if (kind === 'gas') {
    return {
      kind: 'gas', volumeChange, volumeFactor: f.volumeFactor.value, ...rated,
      ...(f.maxPressure && f.maxPressure.value > 0 ? { maxPressure: f.maxPressure.value } : {}),
      conditions: {
        setPressure: f.pressure.value, setAltitude: f.setAltitude.value, setTemperature: f.setTemperature.value,
        operatingAltitude: f.opAltitude.value, operatingTemperature: f.opTemperature.value,
      },
    };
  }
  return null;
}

export function parseField(text: string, quantity: Quantity, prev: Field): Field {
  const r = parseValue(text, quantity);
  return r.ok ? { text, value: r.value } : { text, value: prev.value, error: r.error };
}

/** What is picked shows in the Inspector; the strengths stay open instead, as they mark its rows (T9). */
const inspect = (s: { workspace: Workspace; leftTab: CornerTopic; vehicleTab: VehicleTopic }) => (s.workspace === 'vehicle'
  ? (s.vehicleTab === 'strength' ? {} : { vehicleTab: 'inspector' as const })
  : s.workspace === 'corner' && s.leftTab === 'strength' ? {} : { leftTab: 'inspector' as const });

export interface AppState extends DesignState {
  presetId: string;
  geom: EditableGeometry;
  travel: number;
  rack: number;
  driver: Extract<TravelDriver, 'wheelCenter' | 'contactPatch'>;
  droop: number;
  bump: number;
  playing: boolean;
  playingSteer: boolean;
  trails: boolean;
  /** Draw the tire as a plain cylinder (the math still uses the shoulder radius). */
  simpleTire: boolean;
  /** Shade the tires by their grip use (round 10, L2; View menu). */
  gripColors: boolean;
  /** The wheels turn in playback, with spokes and tread marks (round 10, L5; View menu). */
  wheelSpin: boolean;
  /** What the tire colours show (round 10, L2): grip use, or load against the tire's load at rest. */
  tireColorBy: 'grip' | 'load';
  ghosts: boolean;
  visibility: Record<VisKey, boolean>;
  projection: 'orthographic' | 'perspective';
  focus: FocusKey;
  followFocus: boolean;
  /** Incremented to ask the camera to move; `view` null = refocus only. */
  cameraRequest: { view: ViewName | null; nonce: number };

  tireModel: TireModelKind;
  tire: Record<TireKey, Field>;
  volumeChange: boolean;
  tireSizeText: string;
  tireSizeError: string | null;

  mode: CornerMode;
  /** Multiplier on the static corner load in loaded mode (1 = static, >1 = bump / load transfer). */
  loadFactor: number;
  spring: Record<SpringKey, Field>;
  damper: Record<DamperKey, Field>;
  bumpStop: boolean;
  /** Round 18, S7: what the bump stop is (none: elastic). */
  bumpStopKind?: BumpStopKind;
  /** Damper force curve (linear, two-stage, or dyno curves). */
  damperMode: DamperMode;
  /** Dyno curves and clicker (damperMode 'curve'). */
  damperCurve?: DamperCurveText;
  steer: Record<SteerKey, Field>;

  selection: Selection;
  /** The topic shown in the inputs (round 38: one at a time), for one corner and for the whole car. */
  leftTab: CornerTopic;
  vehicleTab: VehicleTopic;
  /** Round 9, K3: the key dimension drawn in the Vehicle view (its range key; null: none). */
  keyDimShown: string | null;
  /** Road under the Vehicle view: grade (%, + uphill), bank (deg, + left side lower), bumps per wheel (mm). */
  roadGrade: number;
  /** Tests workspace: the test being edited, and the selected result state (segment, sample). */
  activeTestId: string | null;
  testView: { segment: number; sample: number } | null;
  /** The car posed from the ride over time (playback): body pose and travels, no equilibrium solve. */
  /** (Round 30, A4: with the frame's speed, m/s, and sideslip, rad, for the aero drawn.) */
  rideView: { pose: ChassisPose; travel: Record<CornerId, number>; air?: { speed: number; sideslip: number }; /** With a Switch between steerings: each corner's rack (as the first rack's travel). */ racks?: Record<CornerId, number> } | null;
  /** The playback frame's grip use per tire (round 10, L2: the tires' colours in playback match its numbers); null = the solved car's. */
  gripView: Record<CornerId, number> | null;
  /** The playback frame's tire loads (N) for the load colours; null when the frame has none. */
  loadView: Record<CornerId, number> | null;
  /** The playback frame's wheel angles (rad, + rolling forward; round 10, L5: the wheels turn); null = not turned. */
  spinView: Record<CornerId, number> | null;
  /** Vehicle view: the car's speed, m/s (for aero). */
  vehicleSpeed: number;
  updateTests(fn: (t: TestDesign[]) => TestDesign[]): void;
  roadBank: number;
  wheelBumps: Record<CornerId, number>;
  nudgeStep: number;
  /** Round dragged joint coordinates to the grid. */
  snapToGrid: boolean;
  gridSize: number;
  /** A joint is being dragged: heavy sweeps pause until release. */
  interacting: boolean;
  measureMode: boolean;
  /** Point editor: move this joint along the line toward another one (also drives an extra drag arrow). */
  lineMove: { id: PointKey; toward: PointKey } | null;
  measure: AnchorId[];
  /** Vehicle view measure: two picks like 'FL.wheelCenter', 'RR.contact', 'cg', 'rcF', 'rcR'. */
  vehicleMeasure: string[];
  addVehicleMeasure(a: string): void;

  /** Name of the open layout in the in-app library (null = untitled). */
  fileName: string | null;
  /** Snapshot of the design when it was last saved/opened, for the unsaved-changes marker. */
  /** Snapshots of the model and tests parts at the last save / export (unsaved-change tracking). */
  savedSnapshot: string | null;
  savedTests: string | null;
  /**
   * Round 10, L4l: the car this work started from — the Results tab's "Base vehicle": the page's starting car, a new
   * one (File → New), or a file's saved base; opening a file without one keeps it (L4n). A save doesn't change it.
   */
  opened: { design: DesignState; name: string | null; at: string } | null;
  /** A short message; `action` adds a button to it (e.g. "Add steering back"). */
  notice: { text: string; kind: 'info' | 'warn' | 'error'; action?: NoticeAction } | null;
  /** Corners whose steering was turned off because their type can't steer (offered back when it can again). */
  steerRemoved: CornerId[];
  /** Save-as dialog open. */
  saveAsOpen: boolean;

  workspace: Workspace;
  forceVis: Record<ForceKey, boolean>;
  /** Arrow length per newton, mm/N. */
  forceScale: number;
  forceValues: boolean;
  /** Briefly hides 3D labels while the 3D view is swapped (see SafeHtml). */
  suspendHtml: boolean;
  /** Vehicle lateral acceleration, g (+ = left turn). */
  lateralG: number;
  playingLateral: boolean;
  /** Vehicle longitudinal acceleration, g: negative = braking, positive = accelerating (powered corners). */
  longitudinalG: number;
  playingLongitudinal: boolean;

  setActiveCorner(id: CornerId): void;
  setLink(key: keyof CornerLinks, value: boolean): void;
  setCornerSetting<K extends keyof CornerSettings>(id: CornerId, key: K, value: CornerSettings[K]): void;
  /**
   * Round 24, W3 (wiring in the node view): what feeds a corner's steering — straight from the steering, through the
   * power steering, or nothing (the corner doesn't steer). Behind a power steering that is Off, the corner stays
   * wired but doesn't steer.
   */
  wireSteer(id: CornerId, via: 'direct' | 'assist' | null): void;
  /** Round 24, W7: a corner wired from any Steering or Power steering node (`steerNodes.ts`; null: unwired). */
  wireSteerNode(id: CornerId, node: string | null): void;
  /** W7: a Power steering node wired from a Steering node. */
  wireAssistFrom(assist: string, rack: string): void;
  /** W7: the Steering and Power steering nodes added (one edit). */
  setSteerNodes(sn: SteerNodes | undefined): void;
  /** W7: a Steering node added: its travel per turn or its limit; a Power steering node added: its power. */
  setSteerRackField(id: string, key: 'cFactor' | 'rackLimit', text: string): void;
  setAssistField(id: string, text: string): void;
  /** W7: a Power steering node added On, Off or Bypassed (the first: `setPowerSteeringMode`). */
  setAssistMode(id: string, mode: NodeMode): void;
  /** Round 24, W3: the power steering node On (assisting), Bypass (by hand) or Off (the corners behind it don't steer). */
  setPowerSteeringMode(mode: NodeMode): void;
  /**
   * Round 24, W4: the drive as wired in the node view (the motor's wires, the differentials); the corners' Powered,
   * hub or chassis and each axle's differential worked out from it. One edit (one Undo step).
   */
  setDriveline(dl: Driveline): void;
  /** W4–W5: the master cylinder On or Off (no brakes: the corners wired keep their wires). */
  setBrakesMode(mode: 'on' | 'off'): void;
  /** W5: the proportioning valve On (to the bias set), Bypass (the pressure straight through) or Off (its corners don't brake). */
  setValveMode(mode: NodeMode): void;
  /** W5: the handbrake On or Off. */
  setHandbrakeMode(mode: 'on' | 'off'): void;
  /** W4: a node's own name (`level/node id`; empty: its usual name back). */
  renameNode(key: string, name: string): void;
  /** Round 25, Z2: what the points are measured from (the tool's frame drops it). */
  setMeasureFrame(mf: MeasureFrame): void;
  setPlacement(target: PlaceTarget, p: Placement): void;
  /**
   * W3–W5: a brake wire to a corner from the master cylinder or the valve (its brake kept, else outboard), or taken
   * away. The other corner of the axle moves with it (one circuit); where the pressure doesn't reach, remembered.
   */
  wireBrake(id: CornerId, from: BrakeSource | null): void;
  /** W5: the handbrake wired to a corner, or taken off it. */
  wireHandbrake(id: CornerId, on: boolean): void;
  /** W5: every braked corner wired from the master cylinder (the hydraulics' own split) or through the valve (the bias set). */
  setBrakeSplit(fromHydraulics: boolean): void;
  /** W8: a Handbrake or Steering brake master cylinder wired to a corner, or taken off it. */
  wireLever(id: CornerId, mc: string, on: boolean): void;
  /** W8: a valve wired from a Pedal master cylinder (W14: or an ABS channel; a line has one valve and one ABS module). */
  wireValveFrom(valve: string, from: BrakeSource): void;
  /** W14: an ABS channel's line in, from a Pedal master cylinder or a valve's output (null: none). */
  wireAbsInput(module: string, ch: number, from: BrakeSource | null): void;
  /** W14: an ABS module's number of channels (what was on a channel gone goes on the last). */
  setAbsChannels(module: string, n: 1 | 2 | 3 | 4): void;
  /** W8: a master cylinder On or Off (the first two: as setBrakesMode / setHandbrakeMode). */
  setMcMode(id: string, mode: 'on' | 'off'): void;
  /** W8: a valve On, Off or Bypass (the first: as setValveMode). */
  setValveNodeMode(id: string, mode: NodeMode): void;
  /** W8: a master cylinder's type: what was wired to it that it no longer gives is taken off (those corners don't brake). */
  setMcType(id: string, type: McType): void;
  /** W8: a valve's number of outputs (the shares equal again; corners on an output gone are taken off). */
  setValveOutputs(id: string, outputs: 1 | 2 | 4): void;
  /** W8: a valve output's share (%): with two outputs, the other's is the rest; the first valve's is the Brake bias. */
  setValveShare(id: string, out: number, text: string): void;
  /** W9: a valve's kind: Fixed % or Knee and slope. */
  setValveKind(id: string, kind: 'fixed' | 'knee'): void;
  /** W9: a Knee-and-slope valve output's knee (bar) or slope (%). */
  setValveKnee(id: string, out: number, key: 'knee' | 'slope', text: string): void;
  /** W10: where a Steering brake master cylinder starts, % of the steering's travel to the lock (0–99). */
  setSteerBrakeFrom(mc: string, text: string): void;
  /** W11: the signal and logic nodes (empty: none; a steering brake's Pull wired from one taken out goes). */
  setSignals(list: SignalNodeSpec[]): void;
  /** W11: a Steering brake master cylinder's Pull wired from a signal node (null: its own rule). */
  wirePull(mc: string, from: string | null): void;
  /** W9: an ABS module On or Off (W14: no pressure) or Bypass (the pressure passes, no anti-lock). */
  setAbsMode(module: string, mode: NodeMode): void;
  /** W8: a master cylinder or valve added (a Pedal one, unwired; a valve from the first Pedal one, two outputs at 50 %); W9: an ABS module. */
  addBrakePart(kind: 'mc' | 'valve' | 'abs'): string;
  /** W8: a master cylinder or valve added taken out (the corners wired from it don't brake). */
  removeBrakePart(id: string): void;
  /**
   * W8: two master cylinders on the pedal (the Brakes panel's tick): the rears from a second Pedal one (added if there's
   * none), on a balance bar; or every corner back on the first.
   */
  setDualMc(on: boolean): void;
  /** Round 17, R11c: the links between corners on different axles (empty: none). */
  setCornerLinks(links: CornerLinkDesign[]): void;
  setShared(axle: Axle, patch: Partial<Pick<SharedDesign, 'antiRollBar' | 'heaveSpring' | 'dropLinkOn'>>): void;
  setSharedField(axle: Axle, key: SharedFieldKey, text: string): void;
  setDropLink(axle: Axle, axis: 0 | 1 | 2, text: string): void;
  /** Round 17, R11a: a coordinate of the bar's pivot or arm tip (geometry on); `on`: turn the geometry on (from the lever model's: a level arm and a vertical drop link 150 mm long) or off. */
  setBarEnd(axle: Axle, which: 'pivot' | 'tip', axis: 0 | 1 | 2, text: string): void;
  setBarGeometry(axle: Axle, on: boolean): void;
  setVehicleField(key: VehicleKey, text: string): void;
  /** Set coordinates of any design's points (one step; e.g. a key dimension's value or link). */
  setDesignPoints(root: CornerId, updates: { key: PointKey; axis: 0 | 1 | 2; value: number }[]): void;
  toggleLock(key: string): void;
  /** Lock or unlock several keys at once (e.g. all three coordinates of a point). */
  setLocks(keys: string[], locked: boolean): void;
  clearLocks(): void;
  /**
   * Lock values the setup wizard's step wrote (the user's own values), tagged with the step so "Use an
   * estimate" on that step frees them again. Keys the user had already locked stay plain locks.
   */
  lockFromWizard(step: SetupStep, keys: string[]): void;
  /** Change the optimizer setup of the active corner's design. */
  updateOptimizer(fn: (o: OptimizerSetup) => OptimizerSetup): void;
  /** Write optimized coordinates into the design, keeping the previous geometry for Undo. */
  applyOptimized(updates: { key: PointKey; axis: 0 | 1 | 2; value: number }[]): void;
  undoOptimized(): void;
  updateVehicleOptimizer(fn: (o: VehicleOptimizerSetup) => VehicleOptimizerSetup): void;
  setGripField(key: GripKey, text: string): void;
  /** Round 24, W13: a Tire model node's simple coefficient (`tire`: its id). */
  setTireGripField(tire: string, key: MFKey, text: string): void;
  /**
   * Use a tire model from a `.tir` file (null = the simple coefficients) on every tire ('both': one Tire model node for
   * all four), an axle's or one corner's (W13: the nodes on them change, split from the other corners' when shared).
   */
  setTireFile(m: TirModel | null, axle?: TireAxle | CornerId): void;
  /** W13: one Tire model node's file (null: its simple coefficients) or its grip against temperature. */
  setTireNode(tire: string, patch: Partial<Pick<TireSpec, 'file' | 'compound' | 'grip'>>): void;
  /** W13: a corner wired to a Tire model node (null: unwired — it has the first node's tire). */
  wireTireCorner(corner: CornerId, tire: string | null): void;
  /** W13: a Tire model node added (a copy of `from`'s tire, wired to no corner); its id. */
  addTireNode(from?: string): string;
  /** W13: a Tire model node taken out (not the last one): its corners have the first node's tire. */
  removeTireNode(tire: string): void;
  /** Change every design used on an axle ('both' = every design). One undo step. */
  updateDesigns(axle: TireAxle, fn: (d: CornerDesign) => CornerDesign): void;
  setSetupStatus(step: SetupStep, status: 'entered' | 'estimated' | null): void;
  setAeroField(key: AeroKey, text: string): void;
  setAero(patch: Partial<Pick<AeroSettings, 'on' | 'file'>>): void;
  setPowertrainField(key: PtKey, text: string): void;
  setPowertrain(patch: Partial<PowertrainSettings>): void;
  /** Round 24, W6: the aero parts added in the node view (none: absent), one edit. */
  setAeroParts(parts: AeroPart[]): void;
  /** Round 24, W6: a motor added in the node view: one of its values, or its engine's kind (the first: the Powertrain's). */
  setMotorField(id: string, key: PtKey, text: string): void;
  setMotor(id: string, patch: Partial<PowertrainSettings>): void;
  setBrakeField(key: BrakeKey, text: string): void;
  setBrakes(patch: Partial<BrakeSettings>): void;
  setFadeField(key: FadeKey, text: string): void;
  setBrakeMoreField(key: BrakeMoreKey, text: string): void;
  setShimmyField(key: ShimmyKey, text: string): void;
  setShimmy(patch: Partial<ShimmySettings>): void;
  setTowField(key: TowKey, text: string): void;
  setTow(patch: Partial<Pick<TowSettings, 'on'>>): void;
  /** Grip scale of a Tire model node's loaded file (λμ): side (LMUY) or braking / drive (LMUX). */
  setTireScale(key: 'LMUY' | 'LMUX', value: number, tire: string): void;
  /** Set the tire size (mm) of the designs used on an axle (both = every design). */
  applyTireDims(axle: TireAxle, dims: { outerDiameter?: number; width?: number; rimDiameter?: number }): void;
  /** A Tire model node's simple coefficients back to the generic ones. */
  resetTireGrip(tire: string): void;
  /**
   * Write vehicle-optimized values into each corner design (Undo keeps what they replaced): points, and since round
   * 5 a design's static camber / toe (deg) and tire set pressure (kPa), and an axle's static ride height (mm; root
   * 'FL' = front, 'RL' = rear — the ride height is set then).
   */
  applyVehicleOptimized(updates: { root: CornerId; key: VehUpdateKey; axis: 0 | 1 | 2; value: number }[]): void;
  /** Set spring / damper rates of designs and anti-roll bar rates of axles (rate tuning). One undo step. */
  applyRateValues(updates: RateUpdate[]): void;
  undoVehicleOptimized(): void;
  vehOptUndo: VehOptUndo | null;
  /** Hold a dimension (replaces one with the same points and measure). */
  holdDimension(d: Omit<HeldDimension, 'id'>): void;
  removeDimension(id: string): void;
  /** Round 9, K4: change a measured dimension (its role, range, value or whether it's a key dimension). */
  updateDimension(id: string, patch: Partial<Omit<HeldDimension, 'id'>>): void;
  /** Held dimensions that couldn't be met after the last edit (ids). */
  dimViolations: string[];
  /** Geometry before the last applied optimization (for Undo), with the corner it belongs to. */
  optUndo: { root: CornerId; geom: EditableGeometry } | null;

  /** Replace the whole design (File → New / Open / Import). */
  /** `base`: the base vehicle saved in the file (format 59); without one the design itself is the base. */
  /**
   * Put a design in place. `base` (Results' Base vehicle): the file's own (its car before it was changed); 'keep' — a
   * file without one — keeps the session's base (the car it started from); none — a new car — is its own base.
   */
  applyDesign(design: DesignState, fileName: string | null, savedModel: string | null, savedTests?: string | null, base?: { design: DesignState; at: string } | 'keep'): void;
  /** Mark parts saved (undefined = leave that part as it is). */
  markSaved(fileName: string | null, model?: string, tests?: string): void;
  notify(text: string, kind?: 'info' | 'warn' | 'error', action?: NoticeAction): void;
  /** Change the type of the design a corner uses (as the Inspector does for the corner being edited). */
  setSuspensionKindFor(id: CornerId, kind: SuspensionKind): void;
  loadPreset(id: string): void;
  select(sel: Selection): void;
  /** Optimizer result shown as a ghost in the Corner view before applying (not saved). */
  previewGeometry: DoubleWishboneGeometry | null;
  /** Custom linkage: the joint point picked in the view (moved with the arrows), or null. */
  customPick: { joint: string; which: 'p' | 'q' } | null;
  movePoint(key: PointKey, delta: Vec3): void;
  /** Move several hardpoints by the same amount. */
  movePoints(keys: PointKey[], delta: Vec3): void;
  /** Set one coordinate of several hardpoints at once (used by dragging). */
  setPointsAxis(updates: { key: PointKey; axis: 0 | 1 | 2; value: number }[]): void;
  /** Points put at new places, and the wheel's camber and toe with them (edges.ts: a turn, an angle set). */
  place(to: import('./edges').Placement, /** The design they are placed in (a drag: as it was when it began). */ from?: EditableGeometry): void;
  /** Shift/Ctrl-click: add or remove points from a multi-selection. */
  toggleSelectPoints(keys: PointKey[]): void;
  /** Set one coordinate of a hardpoint to a base-unit value (used by dragging). */
  setPointAxis(key: PointKey, axis: 0 | 1 | 2, value: number): void;
  setArmDerived(arm: 'uca' | 'lca', which: ArmDerived, text: string): void;
  setDamperField(key: DamperKey, text: string): void;
  setSteerField(key: SteerKey, text: string): void;
  toggleMeasure(): void;
  /** Open the measure tool with these points already picked. */
  startMeasure(ids: AnchorId[]): void;
  /** Add a point to the measurement (`at` = where it is, to refuse a second pick at the first one's place). */
  addMeasureAnchor(a: AnchorId, at?: Vec3): void;
  setSpringField(key: SpringKey, text: string): void;
  setDamperArm(arm: ArmChoice): void;
  /** Rack or steering arm / plate, for every design (units of the steering input change with it). */
  setSteerMechanism(m: SteerMechanism): void;
  /** Put the steering rack ahead of or behind the axle (flipRackSide). */
  setRackSide(ahead: boolean): void;
  /** Coilover or pushrod / pullrod + rocker for the active design. */
  setSpringLayout(layout: SpringLayout): void;
  /** Rocker layout: move the pushrod's lower end to an arm or the knuckle. */
  setPushrodOn(on: ArmChoice): void;
  /** Round 38, step 6: a second spring, damper or both added to the active design, or what it is changed; null: taken out. */
  /** Round 39, L3: two tires side by side on this corner's hub, or one. */
  setDual(on: boolean): void;
  setDualSpacing(text: string): void;
  setSecond(what: SecondWhat | null): void;
  setSecondField(key: SecondKey, text: string): void;
  /** What its lower end is on (its point stays where it is). */
  setSecondArm(arm: string): void;
  /** Set a point of any corner's design (the active one or another), mm in that corner's own frame. */
  setCornerPoint(id: CornerId, key: PointKey, v: Vec3): void;
  /** Arm pivot bushing stiffness (N/mm). */
  setBushing(which: 'radial' | 'axial', text: string): void;
  /** Solid axle: steered or not (turning it on places kingpins, a knuckle arm and a drag link from the hub). */
  setSteeredAxle(on: boolean): void;
  /** Custom linkage: replace its bodies and joints (one undo step). */
  setCustom(c: CustomLinkage): void;
  /** Change the active design's suspension type (convertGeometry). */
  setSuspensionKind(kind: SuspensionKind): void;
  /** Set the free length so the static corner load sits at the design position (travel 0). */
  fitSpring(): void;
  setTireField(key: TireKey, text: string): void;
  applyTireSize(text: string): void;
  setPoint(key: PointKey, axis: 0 | 1 | 2, text: string): void;
  setScalar(key: ScalarKey, text: string): void;
  set<K extends keyof AppState>(key: K, value: AppState[K]): void;
  toggleVisibility(key: VisKey): void;
  requestView(view: ViewName | null): void;
  focusOn(key: FocusKey): void;
}

/** Spring fields with the free length fitted so the static load sits at travel 0 (if solvable). */
export function fittedSpring(geom: EditableGeometry, f: Record<SpringKey, Field>, cornerLoad?: number): Record<SpringKey, Field> {
  try {
    const corner = new DoubleWishbone(toGeometry(geom));
    const load = cornerLoad === undefined ? sprungLoad(f, 1) : Math.max(0, cornerLoad - f.unsprungMass.value * G);
    const fl = fitFreeLength(corner, f.springRate.value, load);
    if (!Number.isFinite(fl)) return f;
    return { ...f, freeLength: field(Math.round(fl * 10) / 10) };
  } catch {
    return f;
  }
}

/** Everything a saved layout holds (docs: project files). */
/** Everything that defines one corner (shared between linked corners). */
export interface CornerDesign {
  geom: EditableGeometry;
  spring: Record<SpringKey, Field>;
  damper: Record<DamperKey, Field>;
  bumpStop: boolean;
  /** Round 18, S7: what the bump stop is (none: elastic). */
  bumpStopKind?: BumpStopKind;
  /** Damper force curve (linear, two-stage, or dyno curves). */
  damperMode: DamperMode;
  /** Dyno curves and clicker (damperMode 'curve'). */
  damperCurve?: DamperCurveText;
  tireModel: TireModelKind;
  tire: Record<TireKey, Field>;
  volumeChange: boolean;
  tireSizeText: string;
}

/** Per-corner settings that are never linked. */
export interface CornerSettings {
  steered: boolean;
  /**
   * Round 21: the steering on this corner is power assisted (Steering → Power steering: its watts). Ticked with *Steers*
   * (one system per axle: both sides take it). Absent: as *Steers* (files from before format 77 read it as off: manual).
   */
  powerSteering?: boolean;
  powered: boolean;
  /** Brake mounting: outboard (torque into the upright) or inboard (into the chassis), or none. */
  brake: BrakeMount;
  /** How a powered corner is driven: chassis diff + halfshaft, or hub motor. */
  drive: 'chassis' | 'hub';
  /** Anti-lock brakes on this corner (default on). Without ABS a tire braked past its grip locks and slides. */
  abs: boolean;
  /** Differential for a chassis-driven corner (the axle uses its left corner's setting). */
  diff: DiffType;
}
export type DiffType = 'open' | 'locked' | 'lsd';

/** Shared (left–right) components per axle; each can be absent or one of several types. */
export interface SharedDesign {
  antiRollBar: 'none' | 'wheelRate' | 'torsionBar';
  /** Rate at the wheel (N/mm of left/right travel difference). */
  arbRate: Field;
  /** Torsion bar rate (N·m/deg of twist). */
  barRate: Field;
  /** Bar arm (lever) length, mm. */
  lever: Field;
  /** Drop-link mount (corner frame; mirrored for the right side), on `dropLinkOn`. */
  dropLink: [Field, Field, Field];
  /** What the drop link is fixed to: the lower arm (default), upper arm, knuckle or the rocker (pushrod layouts). */
  dropLinkOn?: 'lca' | 'uca' | 'upright' | 'rocker';
  /**
   * Round 17, R11a: the torsion bar's own geometry (corner frame, mirrored on the right; absent: the lever model): where
   * the bar runs through its bushing on the chassis (it turns about the car's lateral axis there) and its arm's tip, the
   * drop link from the tip to the mount.
   */
  barEnds?: { pivot: [Field, Field, Field]; tip: [Field, Field, Field] };
  /** Round 17, R11b: `monoshock` — one spring and damper for both wheels (the corners' own aren't used; their bump stops are). */
  heaveSpring: 'none' | 'wheelRate' | 'monoshock';
  /** Heave spring rate at the wheel, N/mm (the monoshock's too). */
  heaveRate: Field;
  /** Round 17, R11b: the monoshock's damping at the wheel on the average travel's speed, N·s/m. */
  monoBump: Field;
  monoRebound: Field;
}
export type Axle = 'front' | 'rear';
/** Round 17, R11c: a link between two corners on different axles: a spring (N/mm at the wheel) on their travels' sum or difference, and its damping (N·s/m at the wheel). */
export interface CornerLinkDesign { id: string; a: CornerId; b: CornerId; mode: 'sum' | 'difference'; rate: Field; bump: Field; rebound: Field }

export type SharedFieldKey = 'arbRate' | 'barRate' | 'lever' | 'heaveRate' | 'monoBump' | 'monoRebound';
export const SHARED_META: Record<SharedFieldKey, { label: string; quantity: Quantity; unit: string; hint?: string }> = {
  arbRate: { label: 'Bar rate at the wheel', quantity: 'rate', unit: 'N/mm', hint: 'Force per mm of left/right travel difference' },
  barRate: { label: 'Torsion bar rate', quantity: 'torsion', unit: 'Nm/deg' },
  lever: { label: 'Bar arm length', quantity: 'length', unit: 'mm' },
  heaveRate: { label: 'Heave spring rate at the wheel', quantity: 'rate', unit: 'N/mm', hint: 'Acts on the average travel of the two corners (no roll stiffness)' },
  monoBump: { label: 'Monoshock damping, bump', quantity: 'damping', unit: 'N·s/m', hint: 'At each wheel, on the average of the two wheels’ travel speeds (heave only: none in roll)' },
  monoRebound: { label: 'Monoshock damping, rebound', quantity: 'damping', unit: 'N·s/m', hint: 'At each wheel, on the average of the two wheels’ travel speeds' },
};

/** Which corners share dimensions. */
export interface CornerLinks {
  /** FR uses FL's dimensions. */
  frontPair: boolean;
  /** RR uses RL's dimensions. */
  rearPair: boolean;
  /** The rear corners use the front corners' dimensions. */
  rearFromFront: boolean;
}

/** The corner whose design a corner actually uses, following the links. */
/** A button on a notice. */
export interface NoticeAction { label: string; run: () => void }

/** Whether a type can steer (a twist beam's hub is fixed to its arm). */
export const canSteer = (kind: SuspensionKind | undefined) => kind !== 'twistBeam';

export function rootOf(id: CornerId, links: CornerLinks): CornerId {
  switch (id) {
    case 'FL': return 'FL';
    case 'FR': return links.frontPair ? 'FL' : 'FR';
    case 'RL': return links.rearFromFront ? 'FL' : 'RL';
    case 'RR': return links.rearPair ? rootOf('RL', links) : links.rearFromFront ? rootOf('FR', links) : 'RR';
  }
}

export const CORNER_NAMES: Record<CornerId, string> = { FL: 'Front left', FR: 'Front right', RL: 'Rear left', RR: 'Rear right' };

/** Vehicle inputs (L6). */
export const VEHICLE_KEYS = ['mass', 'cgX', 'cgY', 'cgZ', 'wheelbase', 'brakeBias', 'driveSplit', 'rollInertia', 'pitchInertia', 'yawInertia', 'tireDamping', 'relaxation', 'rollingResistance', 'seatAhead', 'seatAbove', 'frameStiffness', 'frameAxis', 'frameDamping'] as const;
/** Vehicle inputs only the ride over time (Phase B) and handling (Phase C) use. */
export const RIDE_KEYS = ['rollInertia', 'pitchInertia', 'yawInertia', 'tireDamping', 'relaxation'] as const;
export type VehicleKey = (typeof VEHICLE_KEYS)[number];
export const VEHICLE_META: Record<VehicleKey, { label: string; quantity: Quantity; unit: string; hint?: string }> = {
  mass: { label: 'Total mass (incl. unsprung)', quantity: 'mass', unit: 'kg' },
  cgX: { label: 'CG X (+ left of centerline)', quantity: 'length', unit: 'mm' },
  cgY: { label: 'CG height above ground (static)', quantity: 'length', unit: 'mm' },
  cgZ: { label: 'CG Z from front axle (+ forward)', quantity: 'length', unit: 'mm', hint: 'Negative = behind the front axle' },
  wheelbase: { label: 'Wheelbase', quantity: 'length', unit: 'mm' },
  brakeBias: { label: 'Brake bias (front share)', quantity: 'percent', unit: '%', hint: 'Share of the braking force on the front axle' },
  driveSplit: { label: 'Drive split (front share)', quantity: 'percent', unit: '%', hint: 'Only used when both axles have powered corners; within an axle the drive is shared equally (open differential)' },
  rollInertia: { label: 'Body roll inertia', quantity: 'ratio', unit: 'kg·m²', hint: 'Sprung body about its CG, around the car\'s long axis (ride over time). About sprung mass × (0.3–0.4 × track)².' },
  pitchInertia: { label: 'Body pitch inertia', quantity: 'ratio', unit: 'kg·m²', hint: 'Sprung body about its CG, around the side-to-side axis (ride over time). About sprung mass × (0.35–0.45 × wheelbase)².' },
  yawInertia: { label: 'Yaw inertia (whole car)', quantity: 'ratio', unit: 'kg·m²', hint: 'About the CG, around the vertical axis (handling over time). About total mass × (0.45 × wheelbase)².' },
  tireDamping: { label: 'Tire damping', quantity: 'damping', unit: 'N·s/m', hint: 'Vertical damping of each tire (ride over time). Small: rubber and air damp little.' },
  relaxation: { label: 'Tire relaxation length', quantity: 'length', unit: 'mm', hint: 'Handling over time: a tire\'s side force builds up over this distance rolled after its slip angle changes (≈ 0.5–1 × the tire radius for cars; 0 = at once). Slows the car\'s response to quick steering.' },
  seatAhead: { label: 'Driver\u2019s seat ahead of the CG', quantity: 'length', unit: 'mm', hint: 'Where the driver\u2019s spine meets the seat (about the hip point), from the CG (+ forward, \u2212 behind it). Driver injury over time reads the seat\u2019s motion there: ahead of or behind the CG it also feels the body\u2019s pitch. 0 = over the CG.' },
  seatAbove: { label: 'Driver\u2019s seat above the CG', quantity: 'length', unit: 'mm', hint: 'Where the driver\u2019s spine meets the seat, above the CG (\u2212 below it). Above the CG the seat also feels the body\u2019s roll and pitch along and across the car. 0 = at the CG.' },
  // Round 31, R2: the frame twisting between its front and rear halves.
  frameStiffness: { label: 'Frame twist stiffness (0 = rigid)', quantity: 'ratio', unit: 'N·m/°', hint: 'Torsional stiffness of the frame between the axles: the rear half turns against the front by the moment ÷ this. 0: rigid (as before). Rough: Formula SAE spaceframe 1 000–4 000, ladder-frame trucks a few thousand, road-car bodies 10 000–40 000; semi-truck frames are soft by design.' },
  frameAxis: { label: 'Frame twist axis height (0 = automatic)', quantity: 'length', unit: 'mm', hint: 'Above the ground, along the car’s centre line: the line the halves twist about. 0: the frame mounts’ average height.' },
  frameDamping: { label: 'Frame twist damping', quantity: 'percent', unit: '%', hint: 'Damping ratio of the twist over time (a frame’s own: a few %).' },
  rollingResistance: { label: 'Rolling resistance (coefficient)', quantity: 'ratio', unit: '', hint: 'The tires\u2019 own drag ÷ their load while rolling (≈ 0.008–0.015 for road tires, 0.02–0.03 off-road; 0 = none). The powered wheels push against it like the air; with the driver working the pedals a coasting car slows by it.' },
};

/** The tabs. Round 38, U4: Design is two of them (one corner, the chassis held; the whole car), then Tests, Optimize, Aero and Results. */
export type Workspace = 'corner' | 'vehicle' | 'tests' | 'optimize' | 'aero' | 'compare';

/** Forces that can be drawn in the Vehicle view. */
export const FORCE_KEYS = ['tireVertical', 'tireLateral', 'tireLongitudinal', 'springs', 'shared', 'weights', 'inertia', 'aero'] as const;
export type ForceKey = (typeof FORCE_KEYS)[number];
export const FORCE_META: Record<ForceKey, { label: string; color: string; hint: string }> = {
  tireVertical: { label: 'Tire vertical load', color: '#ffd166', hint: 'Ground on tire, at the patch centroid' },
  tireLateral: { label: 'Tire lateral force', color: '#ef476f', hint: 'Ground on tire, sideways' },
  tireLongitudinal: { label: 'Brake / drive force', color: '#06d6a0', hint: 'Ground on tire, fore/aft (− braking, + drive)' },
  springs: { label: 'Spring forces', color: '#ff7eb6', hint: 'Coilover on the body (at the chassis mount) and on the arm (at the arm mount)' },
  shared: { label: 'Anti-roll bar / heave', color: '#c77dff', hint: 'Shared-component force, shown as the equivalent force at each wheel' },
  weights: { label: 'Weights', color: '#e0e0e0', hint: 'Sprung weight at the sprung CG, unsprung weights at the wheel centers' },
  inertia: { label: 'Inertia (d’Alembert)', color: '#8ecae6', hint: '−m·a at the sprung CG: what the body "feels" when cornering, braking or accelerating' },
  aero: { label: 'Aero', color: '#4cc9f0', hint: 'Round 30: each aero force on the body along its line of action (a version 2 file: the car and each part; a moment about its line said in its label). Also in the Tests view, at each moment’s speed and sideslip' },
};

/** One optimizer goal: on/off, target (in the goal's unit) and weight. */
/**
 * A goal's settings. Round 12, N3: `range` — a range (`lo`–`hi`) instead of the target, for the goals that allow it;
 * a limit's lower limit `lo` (steering effort; absent = none).
 */
/** `level` (round 40): met before the usual goals (absent), or after them. */
/**
 * A goal's settings. G1 (round 42): `want` — what it asks (absent: the kind's usual way, as `wantOf` works it out: older
 * files); one value in `target`, two in `lo` / `hi`. G2: `inside` — how far inside a bound to aim, in percent (absent: 5).
 */
export interface GoalSetting { on: boolean; target: Field; weight: Field; lo?: Field; hi?: Field; range?: boolean; level?: 'must' | 'ifPossible'; want?: Want; inside?: Field }
/**
 * Round 40: when what is in a goal's way is looked for after a run — always (any goal missed), for goals past `past` of their
 * tolerances, or only when asked — for the Corner and Whole car runs, and for the Tests' (their runs are long).
 */
export type WayCheck = 'always' | 'past' | 'click';
export interface WayCheckSettings { runs: WayCheck; tests: WayCheck; past: number }
export const DEFAULT_WAY_CHECK: WayCheckSettings = { runs: 'past', tests: 'click', past: 3 };

export { EFFORT_FLOOR } from './goalList';

/** Optimizer setup for one corner design (keyed by its root corner). */
export interface OptimizerSetup {
  /** Free coordinates, key `${PointKey}.${x|y|z}` → allowed range (absolute, mm). */
  ranges: Record<string, { lo: Field; hi: Field }>;
  /** Body roll angle for the roll-camber goal, deg. (Round 16, R3: the goals are the project's one list.) */
  rollAngle: Field;
  /** Also check bump steer at ± this rack travel (mm); 0 = only straight ahead. */
  rackCheck: Field;
  /** Weight of the "prefer small changes" term. */
  keepClose: Field;
  /** Outside-wheel load in roll, × static corner load (contact-area / grip goals). */
  rollLoadFactor: Field;
  /** Gradient runs (1 = local from the current design; more = wide search from the best DOE samples too). */
  starts?: number;
  /** Lengths the optimizer keeps within a range (min / max, mm): the arms (pivot axis to ball joint) and the tie rod. */
  lengthRanges?: Partial<Record<'uca' | 'lca' | 'tieRod', { lo: Field; hi: Field }>>;
}

/** Whole-vehicle optimizer setup. */
/** Brake hydraulics inputs (docs/MATH.md § Brakes). */
export const BRAKE_KEYS = ['maxPedalForce', 'pedalRatio', 'boost', 'balanceFront', 'mcBoreF', 'mcBoreR', 'pistonDiaF', 'pistonsF', 'pistonDiaR', 'pistonsR', 'padMuF', 'padMuR', 'rotorRF', 'rotorRR'] as const;
export type BrakeKey = (typeof BRAKE_KEYS)[number];
export const BRAKE_META: Record<BrakeKey, { label: string; quantity: Quantity; unit: string; initial: number; hint?: string }> = {
  maxPedalForce: { label: 'Most pedal force', quantity: 'force', unit: 'N', initial: 500, hint: 'What the driver pushes in a hard stop (≈ 400–800 N; a race driver up to ~1000 N)' },
  pedalRatio: { label: 'Pedal ratio', quantity: 'ratio', unit: ':1', initial: 4, hint: 'Pedal lever: foot to pivot ÷ master-cylinder pushrod to pivot' },
  boost: { label: 'Booster gain', quantity: 'ratio', unit: '×', initial: 1, hint: '1 = no booster; road cars ≈ 3–6' },
  balanceFront: { label: 'Balance bar, front share', quantity: 'ratio', unit: '%', initial: 50, hint: 'Two master cylinders on a balance bar: the share of the pedal force to the front one' },
  mcBoreF: { label: 'Master cylinder bore, front', quantity: 'length', unit: 'mm', initial: 19.05, hint: '3/4" = 19.05 mm, 5/8" = 15.9 mm, 7/8" = 22.2 mm. Smaller = more pressure, more pedal travel' },
  mcBoreR: { label: 'Master cylinder bore, rear', quantity: 'length', unit: 'mm', initial: 19.05 },
  pistonDiaF: { label: 'Caliper piston diameter, front', quantity: 'length', unit: 'mm', initial: 32 },
  pistonsF: { label: 'Pistons per side, front', quantity: 'ratio', unit: '', initial: 2, hint: 'Opposed caliper: pistons on one side; floating caliper: its pistons' },
  pistonDiaR: { label: 'Caliper piston diameter, rear', quantity: 'length', unit: 'mm', initial: 28 },
  pistonsR: { label: 'Pistons per side, rear', quantity: 'ratio', unit: '', initial: 1 },
  padMuF: { label: 'Pad friction μ, front', quantity: 'ratio', unit: '', initial: 0.45, hint: 'Street pads ≈ 0.35–0.45, race pads ≈ 0.45–0.6 (hot)' },
  padMuR: { label: 'Pad friction μ, rear', quantity: 'ratio', unit: '', initial: 0.45 },
  rotorRF: { label: 'Effective rotor radius, front', quantity: 'length', unit: 'mm', initial: 100, hint: 'Rotor center to the middle of the pad' },
  rotorRR: { label: 'Effective rotor radius, rear', quantity: 'length', unit: 'mm', initial: 90 },
};
/** Brake fade inputs (docs/MATH.md § Brakes, fade): rotors heat through a test, pads lose grip when hot. */
export const FADE_KEYS = ['rotorMassF', 'rotorMassR', 'cooling', 'fadeStart', 'fadeEnd', 'fadeLoss', 'fadeAir', 'fadeStartTemp'] as const;
export type FadeKey = (typeof FADE_KEYS)[number];
export const FADE_META: Record<FadeKey, { label: string; quantity: Quantity; unit: string; initial: number; hint?: string }> = {
  rotorMassF: { label: 'Rotor mass, front (each)', quantity: 'mass', unit: 'kg', initial: 2.5, hint: 'Heavier rotors heat up less per stop (road-car front rotors ≈ 6–10 kg, small race cars ≈ 1.5–3 kg)' },
  rotorMassR: { label: 'Rotor mass, rear (each)', quantity: 'mass', unit: 'kg', initial: 2 },
  cooling: { label: 'Cooling per rotor at 100 km/h', quantity: 'ratio', unit: 'W/K', initial: 25, hint: 'Heat carried away per °C above the air (a fifth of it at a stop). Solid rotor ≈ 15–25, vented ≈ 30–50, more with ducts' },
  fadeStart: { label: 'Pads start to fade at', quantity: 'temperature', unit: '°C', initial: 400, hint: 'Street pads ≈ 300–400 °C, race pads ≈ 550–700 °C' },
  fadeEnd: { label: 'Fully faded at', quantity: 'temperature', unit: '°C', initial: 650 },
  fadeLoss: { label: 'Pad grip lost when fully faded', quantity: 'ratio', unit: '%', initial: 40 },
  fadeAir: { label: 'Air temperature', quantity: 'temperature', unit: '°C', initial: 20 },
  fadeStartTemp: { label: 'Rotor temperature at the start of a test', quantity: 'temperature', unit: '°C', initial: 50 },
};
/**
 * More brake inputs (round 3, R5): drums, the room for the brakes inside the wheel, the detailed
 * hydraulics (fluid and pedal travel) and the reserve the brake ladder sizes to.
 */
export const BRAKE_MORE_KEYS = [
  'wcBoreF', 'wcBoreR', 'drumRF', 'drumRR', 'brakeFactorF', 'brakeFactorR', 'drumFadeK',
  'brakeRoom', 'padHeight',
  'mcStroke', 'maxPedalTravel', 'padClearance', 'shoeClearance', 'complianceF', 'complianceR',
  'ladderReserve',
] as const;
export type BrakeMoreKey = (typeof BRAKE_MORE_KEYS)[number];
export const BRAKE_MORE_META: Record<BrakeMoreKey, { label: string; quantity: Quantity; unit: string; initial: number; hint?: string }> = {
  wcBoreF: { label: 'Wheel-cylinder bore, front', quantity: 'length', unit: 'mm', initial: 22.2, hint: 'Drum: the bore of the cylinder that pushes both shoes (3/4" = 19.05, 7/8" = 22.2 mm)' },
  wcBoreR: { label: 'Wheel-cylinder bore, rear', quantity: 'length', unit: 'mm', initial: 19.05 },
  drumRF: { label: 'Drum radius (inside), front', quantity: 'length', unit: 'mm', initial: 114.3, hint: 'Half the drum’s inside diameter (9" drum = 114 mm)' },
  drumRR: { label: 'Drum radius (inside), rear', quantity: 'length', unit: 'mm', initial: 114.3 },
  brakeFactorF: { label: 'Shoe brake factor, front', quantity: 'ratio', unit: '', initial: 2.2, hint: 'Torque ÷ (wheel-cylinder force × drum radius) for both shoes: leading / trailing ≈ 2–2.5, duo-servo ≈ 3–5 (lining μ ≈ 0.4). A disc’s is 2μ ≈ 0.9' },
  brakeFactorR: { label: 'Shoe brake factor, rear', quantity: 'ratio', unit: '', initial: 2.2 },
  drumFadeK: { label: 'Drum fade sensitivity', quantity: 'ratio', unit: '×', initial: 1.8, hint: 'A drum’s brake factor falls faster than its lining μ when hot: factor ∝ μ^k (leading / trailing ≈ 1.5–2, duo-servo ≈ 2.5–3; a disc is 1)' },
  brakeRoom: { label: 'Room inside the rim for the caliper', quantity: 'length', unit: 'mm', initial: 38, hint: 'Radial room from the rim’s bead seat to the rotor’s outer edge (rim barrel + caliper body). Sets the largest rotor that fits the wheel (a drum gets half of it)' },
  padHeight: { label: 'Pad height', quantity: 'length', unit: 'mm', initial: 36, hint: 'The effective rotor radius sits half the pad height inside the rotor’s edge' },
  mcStroke: { label: 'Master-cylinder stroke', quantity: 'length', unit: 'mm', initial: 32, hint: 'A tandem master cylinder’s two chambers share it' },
  maxPedalTravel: { label: 'Most pedal travel', quantity: 'length', unit: 'mm', initial: 100, hint: 'At the pedal pad, in the hardest stop: more = Long pedal' },
  padClearance: { label: 'Pad clearance (each pad)', quantity: 'length', unit: 'mm', initial: 0.15, hint: 'How far each pad moves before it clamps (knock-back, run-out): ≈ 0.1–0.3 mm' },
  shoeClearance: { label: 'Shoe clearance (drums, each shoe)', quantity: 'length', unit: 'mm', initial: 0.4, hint: 'Shoe travel at the wheel cylinder before the lining touches: ≈ 0.25–0.6 mm' },
  complianceF: { label: 'Circuit swell, front', quantity: 'ratio', unit: 'mm³/MPa', initial: 150, hint: 'Fluid the front circuit takes per MPa (both wheels): hose swell, caliper flex, pad compression. Rubber hoses and floating calipers ≈ 150–300, braided lines and stiff race calipers ≈ 50–100' },
  complianceR: { label: 'Circuit swell, rear', quantity: 'ratio', unit: 'mm³/MPa', initial: 120 },
  ladderReserve: { label: 'Brake reserve to keep', quantity: 'ratio', unit: '%', initial: 25, hint: 'The brake ladder picks the smallest brakes that still have this much to spare in the hardest stop of the tests (fade included)' },
};

export interface BrakeSettings extends Record<BrakeKey, Field>, Record<FadeKey, Field>, Record<BrakeMoreKey, Field> {
  /** Drum brakes on the front / rear axle (else discs). */
  drumF: boolean;
  drumR: boolean;
  /** Detailed hydraulics: fluid volumes and pedal travel (else the simple pressure-only model). */
  detail: boolean;
  /** The brake ladder may switch a drum axle to discs (only with the user's permission). */
  allowDiscF: boolean;
  allowDiscR: boolean;
  /** Model the brake hydraulics (off = the brakes are always strong enough). */
  on: boolean;
  /** Round 5: brake-based traction control — a spinning wheel on an open differential is braked (off by default). */
  tc: boolean;
  /** Model brake fade in tests (with the hydraulics). */
  fade: boolean;
  /** Two master cylinders on a balance bar (else one tandem master cylinder). */
  dualMc: boolean;
}
export const defaultBrakes = (): BrakeSettings => ({
  ...(Object.fromEntries(BRAKE_KEYS.map((k) => [k, field(BRAKE_META[k].initial, BRAKE_META[k].quantity)])) as Record<BrakeKey, Field>),
  ...(Object.fromEntries(FADE_KEYS.map((k) => [k, field(FADE_META[k].initial, FADE_META[k].quantity)])) as Record<FadeKey, Field>),
  ...(Object.fromEntries(BRAKE_MORE_KEYS.map((k) => [k, field(BRAKE_MORE_META[k].initial, BRAKE_MORE_META[k].quantity)])) as Record<BrakeMoreKey, Field>),
  on: false, tc: false, fade: false, dualMc: false, drumF: false, drumR: false, detail: false, allowDiscF: false, allowDiscR: false,
});

/** Shimmy / death wobble inputs (round 3, R8; docs/MATH.md § Shimmy). */
export const SHIMMY_KEYS = ['shimStiffness', 'shimDamper', 'swInertia', 'freePlay', 'wornStiffness', 'wornDamper', 'imbalance', 'shimMaxSpeed'] as const;
export type ShimmyKey = (typeof SHIMMY_KEYS)[number];
export const SHIMMY_META: Record<ShimmyKey, { label: string; quantity: Quantity; unit: string; initial: number; hint?: string }> = {
  shimStiffness: { label: 'Steering-system stiffness (at the wheels)', quantity: 'ratio', unit: 'N·m/rad', initial: 30000, hint: 'Torque per radian between the front wheels and the steering wheel (column, rack or box, tie rods, joints), both wheels together. Cars ≈ 20 000–60 000; a worn or long, soft linkage less' },
  shimDamper: { label: 'Steering damper (at the wheels)', quantity: 'ratio', unit: 'N·m·s/rad', initial: 20, hint: 'A steering damper plus the system\u2019s own friction, as damping of the wheels\u2019 steer. An unassisted rack ≈ 10–30; power steering ≈ 50–100 (its fluid or motor); a truck steering damper ≈ 100–300' },
  swInertia: { label: 'Steering-wheel inertia', quantity: 'ratio', unit: 'kg·m²', initial: 0.04, hint: 'At the steering wheel (≈ 0.03–0.06 for a car\u2019s wheel)' },
  freePlay: { label: 'Free play when worn (at the wheels)', quantity: 'angle', unit: '°', initial: 1, hint: 'Lash in the steering (joints, rack / box) of worn parts, as the wheels\u2019 steer angle before the steering pushes back. The roadworthy limit at the steering wheel\u2019s rim: 13 mm on a 380 mm wheel for a rack (about 4°), 75 mm for a steering box (about 23°); at the wheels, that over the steering ratio (a 15:1 rack: 0.26°)' },
  wornStiffness: { label: 'Worn: stiffness left', quantity: 'ratio', unit: '%', initial: 70, hint: 'Softer bushings and joints of worn parts' },
  wornDamper: { label: 'Worn: damping left', quantity: 'ratio', unit: '%', initial: 50, hint: 'A tired steering damper' },
  imbalance: { label: 'Wheel imbalance (at the rim, worn)', quantity: 'ratio', unit: 'g', initial: 40, hint: 'Out-of-balance mass at the rim: it shakes the wheels at their spin frequency in the kick test' },
  shimMaxSpeed: { label: 'Fastest speed to check', quantity: 'speed', unit: 'm/s', initial: 40 },
};
export interface ShimmySettings extends Record<ShimmyKey, Field> {
  /** Check shimmy in the tests (kick test). */
  check: boolean;
  /** The driver's hands lightly on the wheel (else hands off). */
  handsOn: boolean;
}
export const defaultShimmy = (): ShimmySettings => ({
  ...(Object.fromEntries(SHIMMY_KEYS.map((k) => [k, field(SHIMMY_META[k].initial, SHIMMY_META[k].quantity)])) as Record<ShimmyKey, Field>),
  check: true, handsOn: true,
});

/** Towing inputs (docs/MATH.md § Towing). */
export const TOW_KEYS = ['trailerMass', 'tongueShare', 'hitchHeight', 'hitchBehindRear', 'hitchToAxle', 'trailerCgHeight', 'trailerBrakes', 'trailerYawRadius', 'tongueLimit'] as const;
export type TowKey = (typeof TOW_KEYS)[number];
export const TOW_META: Record<TowKey, { label: string; quantity: Quantity; unit: string; initial: number; hint?: string }> = {
  trailerMass: { label: 'Trailer mass (loaded)', quantity: 'mass', unit: 'kg', initial: 400 },
  tongueShare: { label: 'Tongue weight (share of the trailer)', quantity: 'ratio', unit: '%', initial: 10, hint: 'About 10–15 % keeps a trailer stable; less makes it sway' },
  hitchHeight: { label: 'Hitch ball height', quantity: 'length', unit: 'mm', initial: 450, hint: 'Above the ground' },
  hitchBehindRear: { label: 'Hitch ball behind the rear axle', quantity: 'length', unit: 'mm', initial: 900 },
  hitchToAxle: { label: 'Hitch ball to the trailer axle', quantity: 'length', unit: 'mm', initial: 3000 },
  trailerCgHeight: { label: 'Trailer CG height', quantity: 'length', unit: 'mm', initial: 700, hint: 'Above the ground; above the hitch, braking presses the tongue down more' },
  trailerBrakes: { label: 'Trailer brakes (share of its braking)', quantity: 'ratio', unit: '%', initial: 0, hint: '0 = none: the trailer pushes the car when braking; 100 = it stops itself' },
  tongueLimit: { label: 'Hitch rating (most tongue load)', quantity: 'mass', unit: 'kg', initial: 0, hint: 'The hitch\'s rated tongue weight (0 = no limit). Tests fail Hitch overloaded when braking, accelerating or bumps push the hitch load above it' },
  trailerYawRadius: { label: 'Trailer yaw radius of gyration', quantity: 'length', unit: 'mm', initial: 1350, hint: 'For sway (tests with Ride over time and the driver steering): √(yaw inertia ÷ mass) about its CG. A box trailer ≈ 0.3 × its length; heavy ends make it larger and the trailer sway sooner' },
};
export interface TowSettings extends Record<TowKey, Field> { on: boolean }
export const defaultTow = (): TowSettings => ({
  ...(Object.fromEntries(TOW_KEYS.map((k) => [k, field(TOW_META[k].initial, TOW_META[k].quantity)])) as Record<TowKey, Field>), on: false,
});

export const AERO_KEYS = ['CdA', 'downF', 'downR', 'dragHeight', 'altitude', 'temperature', 'CsA', 'sideCp', 'rollSensF', 'rollSensR', 'yawBalance'] as const;
export type AeroKey = (typeof AERO_KEYS)[number];
export const AERO_META: Record<AeroKey, { label: string; quantity: Quantity; unit: string; hint: string }> = {
  CdA: { label: 'Drag area CdA', quantity: 'ratio', unit: 'm²', hint: 'Drag coefficient × frontal area. Road cars ≈ 0.6–0.8, open-wheel cars with wings ≈ 1–1.5.' },
  downF: { label: 'Downforce area, front (−ClA)', quantity: 'ratio', unit: 'm²', hint: 'Downforce at the front axle per dynamic pressure (½ρV²). 0 = none; negative = lift.' },
  downR: { label: 'Downforce area, rear (−ClA)', quantity: 'ratio', unit: 'm²', hint: 'Downforce at the rear axle per dynamic pressure.' },
  dragHeight: { label: 'Drag acts at height', quantity: 'length', unit: 'mm', hint: 'Above the ground: drag up high moves load to the rear.' },
  altitude: { label: 'Altitude', quantity: 'altitude', unit: 'm', hint: 'For the air density' },
  temperature: { label: 'Air temperature', quantity: 'temperature', unit: '°C', hint: 'For the air density' },
  CsA: { label: 'Side force area per ° of sideslip', quantity: 'ratio', unit: 'm²/°', hint: 'Handling over time: the body pushed back against its sideways motion. 0 = none; a car ≈ 0.01–0.04.' },
  sideCp: { label: 'Side force acts, behind the front axle', quantity: 'length', unit: 'mm', hint: 'Behind the CG it steadies the car in a slide (weathervane); ahead of it, it makes it less stable.' },
  rollSensF: { label: 'Downforce lost per ° of roll, front', quantity: 'ratio', unit: 'm²/°', hint: 'Lift area added per degree of body roll (either way): wings and floors lose downforce as the body rolls. 0 = none.' },
  rollSensR: { label: 'Downforce lost per ° of roll, rear', quantity: 'ratio', unit: 'm²/°', hint: 'As for the front.' },
  yawBalance: { label: 'Balance shift per ° of sideslip', quantity: 'ratio', unit: '/°', hint: 'Front share of the downforce moved per degree of sideslip (+ = forward: the center of pressure moves forward in a slide).' },
};
/** Powertrain (round 4, F5): one gear; none = only the tires limit the drive (as before). */
export const PT_KEYS = ['peakTorque', 'peakPower', 'maxRpm', 'torqueRpm', 'powerRpm', 'idleRpm', 'clutchRpm', 'ratio', 'efficiency'] as const;
export type PtKey = (typeof PT_KEYS)[number];
/** The keys a gas engine uses that an electric motor doesn't. */
export const PT_GAS_ONLY: PtKey[] = ['torqueRpm', 'powerRpm', 'idleRpm', 'clutchRpm'];
export const PT_META: Record<PtKey, { label: string; quantity: Quantity; unit: string; hint: string }> = {
  peakTorque: { label: 'Peak torque', quantity: 'torque', unit: 'N·m', hint: 'At the motor / crankshaft (before the gear).' },
  peakPower: { label: 'Peak power', quantity: 'power', unit: 'kW', hint: 'At the motor / crankshaft.' },
  maxRpm: { label: 'Most rpm (redline)', quantity: 'ratio', unit: 'rpm', hint: 'Electric: the motor\u2019s most speed; gas: the redline (the limiter cuts the power above it). With the gear it sets the top speed.' },
  torqueRpm: { label: 'Peak torque at', quantity: 'ratio', unit: 'rpm', hint: 'Gas: the rpm of the peak torque (the torque rises to it from idle).' },
  powerRpm: { label: 'Peak power at', quantity: 'ratio', unit: 'rpm', hint: 'Gas: the rpm of the peak power (the power eases to 95 % of it at the redline).' },
  idleRpm: { label: 'Idle', quantity: 'ratio', unit: 'rpm', hint: 'Gas: the lowest the engine runs (70 % of the peak torque there).' },
  clutchRpm: { label: 'Clutch engages at', quantity: 'ratio', unit: 'rpm', hint: 'Gas: below this the clutch slips and holds the engine here (a centrifugal clutch, as on a kart, or a launch), so the car pulls from standstill.' },
  ratio: { label: 'Gear ratio (overall)', quantity: 'ratio', unit: ':1', hint: 'Motor / crank turns per wheel turn, all reductions together (one gear for now). Higher pulls harder and tops out sooner.' },
  efficiency: { label: 'Drivetrain efficiency', quantity: 'percent', unit: '%', hint: 'Share of the torque that reaches the wheels (≈ 90 % for gas, 93–95 % for electric).' },
};
export interface PowertrainSettings extends Record<PtKey, Field> {
  kind: 'none' | 'electric' | 'gas';
  /**
   * Round 31, R1 (torqueReaction.ts): the driveshaft's torque reaction (absent: on); how the motor sits — its shaft
   * lengthwise or crosswise, which way it spins seen from the front, the half of the frame it sits in or on the axle
   * (absent: automatic, from what it drives; clockwise).
   */
  reaction?: boolean;
  shaft?: 'auto' | 'lengthwise' | 'crosswise';
  spin?: 'cw' | 'ccw';
  sits?: 'auto' | 'front' | 'rear' | 'axle';
}
export const defaultPowertrain = (): PowertrainSettings => ({
  kind: 'none',
  peakTorque: field(160, 'torque'), peakPower: field(90, 'power'), maxRpm: field(6500, 'ratio'), torqueRpm: field(4000, 'ratio'), powerRpm: field(6000, 'ratio'),
  idleRpm: field(800, 'ratio'), clutchRpm: field(2000, 'ratio'), ratio: field(7.5, 'ratio'), efficiency: field(90, 'percent'),
});
/** Typical electric values (offered when switching to electric from the gas defaults). */
export const ELECTRIC_DEFAULTS: Partial<Record<PtKey, number>> = { peakTorque: 300, peakPower: 150, maxRpm: 14000, ratio: 9, efficiency: 94 };

export interface AeroSettings extends Record<AeroKey, Field> {
  on: boolean;
  /** Characteristics imported from a file (replace the generic values while set). */
  file: AeroModel | null;
  /** Round 18, S6c: an optimize round's wind (world m/s), set only on the state a varied road drives (never saved). */
  wind?: [number, number, number];
}
export const defaultAero = (): AeroSettings => ({
  on: false, file: null,
  CdA: field(0.8, 'ratio'), downF: field(0.3, 'ratio'), downR: field(0.4, 'ratio'), dragHeight: field(400),
  altitude: field(0, 'altitude'), temperature: field(20, 'temperature'), CsA: field(0, 'ratio'), sideCp: field(900), rollSensF: field(0, 'ratio'), rollSensR: field(0, 'ratio'), yawBalance: field(0, 'ratio'),
});

/** Setup wizard steps, easy to hard. */
export const SETUP_STEPS = ['use', 'type', 'drive', 'tires', 'size', 'weight', 'unsprung', 'points', 'springs', 'ride', 'dampers', 'steering', 'grip', 'inertia'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];
export const SETUP_LABELS: Record<SetupStep, string> = {
  use: 'What the car is for', type: 'Suspension type', drive: 'Steering, drive and brakes', tires: 'Wheels and tires', size: 'Track and wheelbase', weight: 'Weight and CG', unsprung: 'Unsprung weight',
  points: 'Suspension points', springs: 'Springs', ride: 'Ride height', dampers: 'Dampers and anti-roll bars', steering: 'Steering', grip: 'Tire grip', inertia: 'Body inertia',
};

/** Which axle a tire setting is for. */
export type TireAxle = 'both' | 'front' | 'rear';

/** One rate change from the rate tuner. */
export interface RateUpdate { root?: CornerId; axle?: Axle; section: 'spring' | 'damper' | 'shared'; key: string; value: number }

export interface VehicleOptimizerSetup {
  /** Free coordinates, key `${root}.${PointKey}.${x|y|z}` → allowed range (absolute, mm). */
  ranges: Record<string, { lo: Field; hi: Field }>;
  /**
   * Round 16, R3: the project's one goal list (goalList.ts) — the Corner optimizer keeps the rows covering its design,
   * the Whole car and Tests optimizers all of them.
   */
  goals: GoalRow[];
  /** Load cases, g (0 = off). */
  lateralG: Field;
  brakingG: Field;
  accelG: Field;
  /** Braking in a turn (both g; off when either is 0). */
  combinedLatG?: Field;
  combinedBrakeG?: Field;
  /** R5b: the power-on exit case (cornering and accelerating; off when either is 0). */
  exitLatG?: Field;
  exitAccelG?: Field;
  /** Weight of each fixed case in the averaged goals (default 1). */
  caseWeights?: Partial<Record<FixedCaseKind, number>>;
  keepClose: Field;
  /** Load cases: the fixed ones above, or a test's segments (test id). */
  caseSource?: string;
  /** Gradient runs (1 = local from the current design; more = wide search from the best DOE samples too). */
  starts?: number;
  /** Round 39: the project's limits (limitList.ts), every optimizer's; none on until a setting or the user turns one on. */
  limits: LimitRow[];
  /** F28: at a bound mid-run, ask whether to go past it (off: stay within). */
  askLimits: boolean;
  /** Round 40: looking for what is in a goal's way after a run (none: the defaults). */
  wayCheck?: WayCheckSettings;
  /**
   * Round 12, N6: the optimize loop's settings (Optimize tab), saved with the project. None (a new project, a file
   * saved before format 62): the settings in use stay, and are what a save writes.
   */
  loop?: LoopSettings;
  /**
   * Round 18, S4: what the driving search learned about the characteristic-held moves (a step and a momentum per
   * characteristic), kept across runs and saved with the project; not an undo step (undo keeps the learning).
   */
  heldLearning?: HeldLearning;
}

/** Springs / dampers / bars tuned on the ride (Bayesian optimization). */
export interface RateSettings {
  springs: boolean;
  dampers: boolean;
  bars: boolean;
  /**
   * R5d: the dampers' knees (with *dampers*): a two-stage damper's knee speeds; a linear one is tried two-stage from
   * its own curve (the high-speed rates = its rates, generic 0.1 m/s knees), kept only if it scores better.
   */
  knees?: boolean;
  /** Search range: current value ÷ spread … × spread. */
  spread: number;
  /** Tests per tuning (each runs every test in scope, steady and over time). */
  budget: number;
  /** Also tune them inside Optimize until it passes / Improve (when geometry alone stops helping). */
  withLoop: boolean;
}
/** Round 12, N6: the optimize loop's settings (see `useLoop`). */
/** Round 14, P12: what the driving search moves — single coordinates, assemblies (rigid moves and twists), or both. */
export type SearchMoves = 'points' | 'assemblies' | 'both' | 'characteristics';
export interface LoopSettings {
  maxWiden: number; minStep: number; driveTries: number; rates: RateSettings; sizeBrakes: boolean; searchMoves: SearchMoves;
  /**
   * Round 19: the search plan — sizes that decide what the optimizer tries, saved with the project so the same project
   * gives the same result on any device (the workers only set how fast). `searchBatch`: the driving search's test runs a
   * batch (its tries = this ÷ the tests, at least 2); `rateBatch`: the spring / damper tuning's rate sets suggested together.
   */
  searchBatch: number; rateBatch: number;
  /**
   * G5 (round 42; the user: "Make it a setting for the user"): `goalRate` — what a goal off by one step (its tolerance) counts
   * as, in percent of the tests' time, when a move is judged (1: a step = 1 %; more: the goals count more); `flatStop` — the points step stops once three
   * passes together took less than this share off (percent; 0: every pass). Both decide the result, so they're saved.
   */
  goalRate: number; flatStop: number;
  /**
   * Round 45: the learned picks — the driving search draws this many times its near tries and drives those the model
   * learned from the run's drives thinks best (each still driven before it is kept); 0: off, every try drawn is driven.
   */
  learnPool: number;
  /**
   * Round 46: the screening drives — the driving search drives its tries with the round's plan and no driver's search
   * (about 3× quicker; for small moves most give the very lap the full drive would), then drives in full only this many,
   * the best screened; only those can be kept. 0: off, every try driven in full.
   */
  screenFull: number;
  /**
   * Round 47, B4: the wide screen — each round, before its batches, the driving search screens many designs around the
   * kept one on the round's plan (each coordinate alone, then mixed moves of those that matter, then a model's picks) and
   * drives this many of the best in full; only those can be kept. 0: off.
   */
  wideFull: number;
  /**
   * Round 48, C1: ranges that grow themselves — after a round, a point coordinate left at an end of its range has that
   * end moved out by this share of its first span (%), up to the Max widening. 0: off.
   */
  growEnds: number;
  /**
   * Round 48, C2: several starts at once — Improve runs this many starts from the same design side by side, each with
   * its own search seed, and keeps the best. 1: one start.
   */
  starts: number;
}
/** G5: the defaults (older files: what they ran with). */
export const DEFAULT_GOAL_RATE = 1;
export const DEFAULT_FLAT_STOP = 0.5;
/** Round 45: the learned picks' pool (3: a third of the near tries drawn are driven). */
export const DEFAULT_LEARN_POOL = 3;
/** Round 46: the screening drives' full drives a batch (0: off). */
export const DEFAULT_SCREEN_FULL = 0;
/** Round 47, B4: the wide screen's full drives a round (0: off). */
export const DEFAULT_WIDE_FULL = 0;
/**
 * Round 48, C1: a range end left at grows by this share of its first span a round; 0: off, the default (C4: on the
 * supercar it moved 20–25 coordinates up to 33 mm past their first ranges and gave no better score on average).
 */
export const DEFAULT_GROW_ENDS = 0;
/** Round 48, C2: the starts Improve runs side by side (C4: 1, the default; more is the user's choice). */
export const DEFAULT_STARTS = 1;
/** Round 19: the search plan's defaults (what a 12-worker computer used before: older files give the same results). */
export const DEFAULT_SEARCH_BATCH = 12;
export const DEFAULT_RATE_BATCH = 12;
/** The loop's settings in use (registered by the loop's module): what a project without its own saves. */
export const loopInUse: { get: () => LoopSettings | undefined } = { get: () => undefined };

export function defaultVehicleOptimizerSetup(): VehicleOptimizerSetup {
  return {
    // Round 47, B5: the known bad ideas limited from the start (limitList.ts SAFE_LIMITS).
    limits: starterLimits(),
    askLimits: true,
    ranges: {},
    // Round 21, V4: the steering's limits on by default (goalList.ts STARTER_GOALS).
    goals: starterGoals(),
    lateralG: field(1, 'ratio'),
    brakingG: field(1, 'ratio'),
    accelG: field(0, 'ratio'),
    keepClose: field(0.01, 'ratio'),
  };
}

/** Tire grip model (contact-patch pressure + load-sensitive friction), shared by all tires for now. */
export const GRIP_KEYS = ['muRef', 'pRef', 'sensitivity', 'carcassShare'] as const;
export type GripKey = (typeof GRIP_KEYS)[number];
export const GRIP_META: Record<GripKey, { label: string; quantity: Quantity; unit: string; hint: string }> = {
  muRef: { label: 'Friction coefficient μ', quantity: 'ratio', unit: '', hint: 'Rubber friction at the reference pressure' },
  pRef: { label: 'at reference pressure', quantity: 'pressure', unit: 'kPa', hint: 'Contact pressure where μ applies' },
  sensitivity: { label: 'Load sensitivity n', quantity: 'ratio', unit: '', hint: 'μ ∝ (p / p_ref)^−n. 0 = none; rubber is typically 0.1–0.3' },
  carcassShare: { label: 'Carcass share of load', quantity: 'ratio', unit: '', hint: '0 = even pressure over the patch (pure air spring); 1 = pressure follows the local tire deflection' },
};
export const defaultGrip = (): Record<GripKey, Field> =>
  Object.fromEntries(GRIP_KEYS.map((k) => [k, field(DEFAULT_GRIP[k], GRIP_META[k].quantity)])) as Record<GripKey, Field>;

/**
 * Tire grip model (Magic Formula) coefficients, docs/MATH.md § Tire grip. Basic ones are shown first;
 * the defaults are GENERIC, not fitted to a real tire.
 */
export const MF_KEYS = [
  'fz0', 'p0', 'pDy1', 'pDy2', 'pDy3', 'pVy3', 'pCy1', 'pKy1', 'pDx1', 'pCx1',
  'pEy1', 'pEy2', 'pKy2', 'pKy3', 'ppy1', 'ppy3', 'pDx2', 'pDx3', 'pEx1', 'pKx1', 'ppx3',
] as const satisfies readonly (keyof MFCoeffs)[];
export type MFKey = (typeof MF_KEYS)[number];
export const MF_META: Record<MFKey, { label: string; quantity: Quantity; unit: string; hint: string; basic?: boolean }> = {
  fz0: { label: 'Nominal load Fz0', quantity: 'force', unit: 'N', basic: true, hint: 'Load the coefficients refer to (about the static load of one corner).' },
  p0: { label: 'Nominal pressure p0', quantity: 'pressure', unit: 'kPa', basic: true, hint: 'Inflation pressure the coefficients refer to. The set pressure of the air-spring tire model is compared with it.' },
  pDy1: { label: 'Peak lateral μ at Fz0', quantity: 'ratio', unit: '', basic: true, hint: 'pDy1: peak side force ÷ load at the nominal load, wheel level.' },
  pDy2: { label: 'Lateral μ change with load', quantity: 'ratio', unit: '', basic: true, hint: 'pDy2: change in peak μ per +100 % load (negative = load sensitivity: a more loaded tire grips less per newton).' },
  pDy3: { label: 'Peak loss with camber', quantity: 'ratio', unit: '/rad²', basic: true, hint: 'pDy3: peak μ × (1 − pDy3·γ²). With camber thrust this sets the best lean (≈ pVy3 ÷ (2·pDy1·pDy3) rad).' },
  pVy3: { label: 'Camber thrust', quantity: 'ratio', unit: '×Fz/rad', basic: true, hint: 'pVy3: extra side force per radian of lean toward the turn, × load. Leaning away costs the same.' },
  pCy1: { label: 'Lateral shape C', quantity: 'ratio', unit: '', basic: true, hint: 'pCy1: sets how much grip is left once sliding: sliding ÷ peak = sin(C·π/2) (1.3 → 89 %).' },
  pKy1: { label: 'Cornering stiffness', quantity: 'ratio', unit: '×Fz0/rad', basic: true, hint: 'pKy1: side force per radian of slip angle at small slip (peak of the stiffness vs load curve), × Fz0.' },
  pDx1: { label: 'Peak longitudinal μ at Fz0', quantity: 'ratio', unit: '', basic: true, hint: 'pDx1: peak braking / drive force ÷ load at the nominal load.' },
  pCx1: { label: 'Longitudinal shape C', quantity: 'ratio', unit: '', basic: true, hint: 'pCx1: locked / spinning share of peak = sin(C·π/2) (1.5 → 71 %).' },
  pEy1: { label: 'Lateral curvature E', quantity: 'ratio', unit: '', hint: 'pEy1 (≤ 1): shape near the peak; lower = rounder peak.' },
  pEy2: { label: 'Curvature change with load', quantity: 'ratio', unit: '', hint: 'pEy2: E change per +100 % load.' },
  pKy2: { label: 'Load at max cornering stiffness', quantity: 'ratio', unit: '×Fz0', hint: 'pKy2: load (× Fz0) where cornering stiffness stops growing with load.' },
  pKy3: { label: 'Cornering stiffness loss with camber', quantity: 'ratio', unit: '/rad', hint: 'pKy3: stiffness × (1 − pKy3·|γ|).' },
  ppy1: { label: 'Cornering stiffness change with pressure', quantity: 'ratio', unit: '', hint: 'ppy1: stiffness × (1 + ppy1·dp), dp = (p − p0) / p0.' },
  ppy3: { label: 'Lateral μ change with pressure', quantity: 'ratio', unit: '', hint: 'ppy3: peak μ × (1 + ppy3·dp). Negative = more pressure, less grip.' },
  pDx2: { label: 'Longitudinal μ change with load', quantity: 'ratio', unit: '', hint: 'pDx2: change in peak μ per +100 % load.' },
  pDx3: { label: 'Longitudinal peak loss with camber', quantity: 'ratio', unit: '/rad²', hint: 'pDx3: peak × (1 − pDx3·γ²).' },
  pEx1: { label: 'Longitudinal curvature E', quantity: 'ratio', unit: '', hint: 'pEx1 (≤ 1).' },
  pKx1: { label: 'Slip stiffness', quantity: 'ratio', unit: '×Fz', hint: 'pKx1: braking / drive force per unit slip ratio at small slip, × load.' },
  ppx3: { label: 'Longitudinal μ change with pressure', quantity: 'ratio', unit: '', hint: 'ppx3: peak μ × (1 + ppx3·dp).' },
};
export const defaultTireGrip = (): Record<MFKey, Field> =>
  Object.fromEntries(MF_KEYS.map((k) => [k, field(DEFAULT_MF[k], MF_META[k].quantity)])) as Record<MFKey, Field>;
/** Round 24, W13: a new car's tires — one Tire model node, the generic simple model, on every corner. */
export const defaultTires = (): TireSpec[] => [{ id: MAIN_TIRE, corners: [...CORNER_IDS], grip: defaultTireGrip(), file: null, compound: 'none' }];

export const OPT_DEFAULT_RANGE = 25;

let dimCounter = 0;
export const newDimId = () => `dim-${Date.now().toString(36)}-${(dimCounter++).toString(36)}`;

export function defaultOptimizerSetup(): OptimizerSetup {
  return {
    ranges: {},
    rollAngle: field(2, 'angle'),
    rackCheck: field(0),
    keepClose: field(0.01, 'ratio'),
    rollLoadFactor: field(1.5, 'ratio'),
  };
}

export interface DesignState {
  presetId: string;
  geom: EditableGeometry;
  spring: Record<SpringKey, Field>;
  damper: Record<DamperKey, Field>;
  bumpStop: boolean;
  /** Round 18, S7: what the bump stop is (none: elastic). */
  bumpStopKind?: BumpStopKind;
  /** Damper force curve (linear, two-stage, or dyno curves). */
  damperMode: DamperMode;
  /** Dyno curves and clicker (damperMode 'curve'). */
  damperCurve?: DamperCurveText;
  steer: Record<SteerKey, Field>;
  /** Measured steering ratio: 'steering-wheel °, input' pairs, one per line ('' = none; replaces the c-factors). */
  steerCurve?: string;
  /**
   * Each steering mechanism's own ratio and limit (rack mm, arm degrees), kept while the other one is in
   * use and put back when switching to it again.
   */
  steerSaved: Partial<Record<SteerMechanism, Record<MechSteerKey, Field>>>;
  tireModel: TireModelKind;
  tire: Record<TireKey, Field>;
  volumeChange: boolean;
  tireSizeText: string;
  droop: number;
  bump: number;
  driver: Extract<TravelDriver, 'wheelCenter' | 'contactPatch'>;
  /** All four corners. The active corner's root design lives in the working fields above. */
  corners: Record<CornerId, CornerDesign>;
  links: CornerLinks;
  settings: Record<CornerId, CornerSettings>;
  activeCorner: CornerId;
  vehicle: Record<VehicleKey, Field>;
  /** Fit each corner's spring preload so the static car sits at its design ride height. */
  autoPreload: boolean;
  /** Corner workbench load: the vehicle's static load for that corner, or a manual value. */
  cornerLoadMode: 'vehicle' | 'manual';
  shared: Record<Axle, SharedDesign>;
  /** Round 17, R11c: links between corners on different axles (absent: none). */
  cornerLinks?: CornerLinkDesign[];
  /** Locked values (see locks.ts for the key format). The optimizer must work around them. */
  locks: Record<string, true>;
  /** Locks set by the setup wizard: lock key → the step that set it (a subset of `locks`). */
  /** Where a lock came from: a setup-wizard step, or a car profile (its track and wheelbase). */
  wizardLocks: Record<string, SetupStep | 'profile'>;
  /** What the car is for (useCases.ts): sets the tests, pass rules and optimizer goals when chosen. */
  useCase?: 'track' | 'road' | 'offroad' | 'drift' | 'towing' | 'drag';
  /** Optimizer setup per corner design (keyed by root corner). */
  optimizer: Partial<Record<CornerId, OptimizerSetup>>;
  /** Whole-vehicle optimizer setup. */
  vehicleOptimizer: VehicleOptimizerSetup;
  /** Tire grip model. */
  grip: Record<GripKey, Field>;
  /**
   * Round 24, W13: the tires, as Tire model nodes (tireNodes.ts): each its own grip model (the simple coefficients or
   * a .tir file), its grip against temperature, and the corners that have it (a corner on none: the first's).
   */
  tires: TireSpec[];
  /** Aerodynamics (off = negligible). Generic values, or characteristics imported from a file (e.g. CFD). */
  aero: AeroSettings;
  /** Motor / engine through one gear (none = only the tires limit the drive). */
  powertrain: PowertrainSettings;
  /**
   * Static ride height front / rear (mm, the frame bottom above the ground at each axle — round 9, K1); off = at the
   * design position. `offset`: how far the frame reaches below its lowest mount (mm; 0 = the mounts are its bottom).
   */
  rideHeight: {
    on: boolean; front: Field; rear: Field; offset: Field;
    /** Round 16, R6b: a corner's own ride height, mm above (+) or below its axle's (cross weight); absent = its axle's. */
    corners?: Partial<Record<CornerId, Field>>;
  };
  /**
   * Round 9, K2: each design's upper frame width linked to its lower (keyDims.ts): the same, or an offset from it
   * (mm, upper − lower; per corner, or left-to-right when the design is mirrored). Absent = not linked.
   */
  frameLinks: Partial<Record<CornerId, { kind: 'same' | 'offset'; offset: Field }>>;
  /**
   * Round 9, K3: the key dimensions added on the Key dimensions page (their range keys, `FL.dim.track`), so a Not
   * sure one stays listed. A Known or Find one counts as added anyway; its value and state live in the locks and
   * the free ranges, not here.
   */
  keyDims: string[];
  /** Brake hydraulics (off = the brakes are always strong enough). */
  brakes: BrakeSettings;
  /** Shimmy / death wobble inputs. */
  shimmy: ShimmySettings;
  /**
   * Round 23: the parts' strengths — the overall safety factor, the left / right strength links (apart from the
   * dimension links) and each part's own (core/suspension/strength.ts).
   */
  strength: StrengthSettings;
  /** Towing a trailer (off = no trailer). */
  tow: TowSettings;
  /** Setup wizard: which steps hold the user's own values and which are estimates (results say so). */
  setupStatus: Partial<Record<SetupStep, 'entered' | 'estimated'>>;
  /** Held dimensions between two points (Measure → set, hold). Kept like CAD sketch dimensions. */
  dimensions: HeldDimension[];
  /** Tests (chains of segments) for the Tests workspace. */
  tests: TestDesign[];
  /**
   * Round 24, Y1: where the nodes were dragged in the node view, `level/node id` → [x, y] (absent: each where the
   * layout puts it). Saved with the project; moving a node is an edit like any other (Undo puts it back).
   */
  nodeLayout?: Record<string, [number, number]>;
  /**
   * Round 24, W3: the nodes not On (the user: each node "on/off/or passthrough … changing the values, stops all values,
   * or lets the input go directly to output"). Absent: all On. The power steering: Bypass steers by hand, Off stops
   * the steering of the corners behind it (they keep their wire: `powerSteering` set, `steered` not).
   */
  nodeModes?: NodeModes;
  /**
   * Round 24, W4: the drive as the user wired it (`driveline.ts`): the motor's wires and the differentials. Absent: the
   * one the corners' settings make. Kept while it still makes the corners' settings (changed elsewhere, it gives way).
   */
  driveline?: Driveline;
  /** W4: the names the user gave nodes, `level/node id` → name (absent: each its usual name). */
  nodeNames?: Record<string, string>;
  /** W5: the brakes as wired — the corners straight from the master cylinder, the handbrake's (`brakeLines.ts`). */
  brakeLines?: BrakeLines;
  /** W6: the aero parts added in the node view (a front wing, a rear wing…), added to the Aero's (absent: none). */
  aeroParts?: AeroPart[];
  /** W7: the Steering and Power steering nodes added, and the corners wired to them (`steerNodes.ts`; absent: none). */
  steerNodes?: SteerNodes;
  /** W11: the signal and logic nodes (`signalNodes.ts`; absent: none). */
  signals?: SignalNodeSpec[];
  /** Round 38: the Switch nodes (`nodes/switches.ts`), the nodes' versions (`nodes/versions.ts`), the user's node groups (`nodes/nodeGroups.ts`). */
  switches?: SwitchSpec[];
  versions?: PartVersions[];
  nodeGroups?: NodeGroupSpec[];
  /** The corners expanded in the car's nodes (`nodes/cornerExpand.ts`). */
  openCorners?: CornerId[];
  /** Those of them ungrouped: their parts free among the car's nodes. */
  looseCorners?: CornerId[];
  /** The colors the user gave nodes and groups (`nodes/nodeColors.ts`), by `level/node id`. */
  nodeColors?: Record<string, string>;
  /** Round 25, Z2: what the points are shown and read from (`measureFrame.ts`; absent: the tool's own frame). */
  measureFrame?: MeasureFrame;
  /** Round 27, P1: where the car sits in Fusion and in Blender (`placement.ts`; absent: each one's default). */
  placement?: Partial<Record<PlaceTarget, Placement>>;
}

/** Round 24, W6: an aero part added beside the Aero: its drag and downforce areas, On or Off. */
export interface AeroPart {
  id: string; on: boolean; CdA: Field; downF: Field; downR: Field;
  /** Round 30, A3: a part of the aero file (version 2) by its name: its forces are the file's (the areas aren't counted). */
  filePart?: string;
}

/**
 * Round 30, A3: the Aero nodes for an aero file's parts — each part takes the node already its own, else one the user
 * named as it (any case), else a new one (On). A node of a part the file no longer has goes back to its own areas, or
 * goes if it has none (the file made it).
 */
export function syncFileParts(parts: AeroPart[], names: Record<string, string> | undefined, file: AeroModel | null): AeroPart[] {
  const want = file?.six?.parts.map((p) => p.name) ?? [];
  const low = (t: string) => t.toLowerCase();
  const taken = new Map<string, string>();
  for (const x of parts) {
    const n = x.filePart ? want.find((w) => low(w) === low(x.filePart!)) : undefined;
    if (n && ![...taken.values()].includes(n)) taken.set(x.id, n);
  }
  for (const x of parts) {
    if (taken.has(x.id)) continue;
    const own = names?.[`car/${x.id}`];
    const n = own ? want.find((w) => low(w) === low(own) && ![...taken.values()].includes(w)) : undefined;
    if (n) taken.set(x.id, n);
  }
  const out: AeroPart[] = [];
  for (const x of parts) {
    const n = taken.get(x.id);
    if (n) { out.push({ ...x, filePart: n }); continue; }
    if (!x.filePart) { out.push(x); continue; }
    if (!x.CdA.value && !x.downF.value && !x.downR.value) continue;
    const { filePart: _f, ...own } = x;
    out.push(own);
  }
  const zero = { text: '0', value: 0 };
  let k = 2;
  for (const n of want) {
    if ([...taken.values()].includes(n)) continue;
    while (out.some((x) => x.id === `aero-${k}`)) k++;
    out.push({ id: `aero-${k}`, on: true, CdA: zero, downF: zero, downR: zero, filePart: n });
  }
  return out;
}
/** W6: the values an aero part has. */
export const AERO_PART_KEYS = ['CdA', 'downF', 'downR'] as const;

/** Round 24, W3: a node's mode — On (as set), Off (nothing comes out), Bypass (the input goes straight through). */
export type NodeMode = 'on' | 'off' | 'bypass';
export interface NodeModes {
  powerSteering?: Exclude<NodeMode, 'on'>;
  /**
   * W4: the master cylinder Off (W5; the Brakes before): no corner brakes. W5: the proportioning valve Off (its corners
   * don't brake) or Bypassed; the handbrake Off. `brakesWired`: the brake of each wired corner the pressure doesn't
   * reach now (back when it does).
   */
  brakes?: 'off';
  valve?: 'off' | 'bypass';
  handbrake?: 'off';
  /** W9: the first ABS module Off (W14: no pressure through it) or bypassed (the pressure passes, no anti-lock). */
  abs?: 'off' | 'bypass';
  brakesWired?: Partial<Record<CornerId, BrakeMount>>;
}
/** The power steering node's mode. */
export const powerSteeringMode = (m: NodeModes | undefined): NodeMode => m?.powerSteering ?? 'on';
/** W4: the master cylinder's mode (W5: On or Off; the hydraulics modelled or not is its own setting). */
export const brakesMode = (d: { nodeModes?: NodeModes }): 'on' | 'off' => mcMode(d as never);

/** A held dimension of one corner design. travel null = permanent (part dimension). */
export interface HeldDimension {
  id: string;
  root: CornerId;
  a: PointKey;
  b: PointKey;
  measure: DimMeasure;
  /** mm or degrees. */
  value: number;
  travel: number | null;
  /**
   * Round 9, K4: a measured key dimension's state. Absent = held (Known: the enforcer keeps `value`). 'find' = kept
   * within lo–hi by the optimizers (it doesn't drive points); 'watch' = Not sure (only shown).
   */
  role?: 'find' | 'watch';
  /** Round 9, K4: listed on the Key dimensions page. */
  key?: boolean;
  /** The Find range (mm or degrees). */
  lo?: number;
  hi?: number;
}
/** Held (Known) — the ones the enforcer keeps and the optimizers hold exactly. */
export const isHeld = (d: Pick<HeldDimension, 'role'>) => !d.role;

/** The working (active corner) fields as a CornerDesign. */
export const workingDesign = (s: CornerDesign): CornerDesign => ({
  geom: s.geom, spring: s.spring, damper: s.damper, bumpStop: s.bumpStop, ...(s.bumpStopKind && s.bumpStopKind !== 'elastic' ? { bumpStopKind: s.bumpStopKind } : {}), damperMode: s.damperMode, ...(s.damperCurve ? { damperCurve: s.damperCurve } : {}), tireModel: s.tireModel,
  tire: s.tire, volumeChange: s.volumeChange, tireSizeText: s.tireSizeText,
});

/** All corner designs with the working fields written back into the active corner's root. */
/** What a vehicle-optimizer update writes: a point, or (round 5) a design's static camber / toe / tire pressure, an axle's ride height. */
export type VehScalar = 'staticCamber' | 'staticToe' | 'tirePressure' | 'rideHeight' | 'springRate' | 'barRate';
/** (Round 9, K2: 'wheelbase' — the wheelbase, the CG kept at its share of it.) */
export type VehUpdateKey = PointKey | VehScalar | 'wheelbase';
export const VEH_SCALARS: readonly VehScalar[] = ['staticCamber', 'staticToe', 'tirePressure', 'rideHeight', 'springRate', 'barRate'];
export const isVehScalar = (k: string): k is VehScalar => (VEH_SCALARS as readonly string[]).includes(k);
/** The vehicle optimizer's undo: each design's geometry and tire fields before, and the ride height. */
export type VehOptUndo = {
  geoms: Partial<Record<CornerId, EditableGeometry>>; tires: Partial<Record<CornerId, Record<TireKey, Field>>>; rideHeight: DesignState['rideHeight']; vehicle?: Record<VehicleKey, Field>;
  /** R5c: the springs and the axles' bars the run changed. */
  springs?: Partial<Record<CornerId, Record<SpringKey, Field>>>; shared?: DesignState['shared'];
};

export function mergedCorners(s: DesignState): Record<CornerId, CornerDesign> {
  return { ...s.corners, [rootOf(s.activeCorner, s.links)]: workingDesign(s) };
}

/** The design each corner actually uses (links resolved). */
export function resolvedCorner(s: DesignState, id: CornerId): CornerDesign {
  return mergedCorners(s)[rootOf(id, s.links)];
}

/** Static corner loads (N) from the vehicle mass and CG. */
export function vehicleStaticLoads(
  vehicle: Record<VehicleKey, Field>, corners: Record<CornerId, CornerDesign>, links: CornerLinks,
): Record<CornerId, number> {
  const contactX = Object.fromEntries(CORNER_IDS.map((id) => {
    const g = corners[rootOf(id, links)].geom;
    const radius = g.scalars.tireDiameter.value / 2;
    const camber = (g.scalars.staticCamber.value * Math.PI) / 180;
    return [id, toGeometry(g).wheel.center.x - radius * Math.sin(camber)];
  })) as Record<CornerId, number>;
  const v = vehicle;
  return staticCornerLoads(v.mass.value, vec3(v.cgX.value, v.cgY.value, v.cgZ.value), v.wheelbase.value, contactX);
}

/** The design part of the app state (what a file saves). */
/** The other corner of a corner's axle. */
export const AXLE_PARTNER = { FL: 'FR', FR: 'FL', RL: 'RR', RR: 'RL' } as const satisfies Record<CornerId, CornerId>;

/**
 * Round 12, N2: a corner setting set, with what belongs to the axle set on both of its corners. An axle has one
 * differential (until N2 each corner kept its own and the axle used its left corner's, so the right side could show
 * another), and a brake before the differential is the axle's too: both corners take it — and leave it — together.
 */
export function axleSettings<K extends keyof CornerSettings>(settings: Record<CornerId, CornerSettings>, id: CornerId, key: K, value: CornerSettings[K]): Record<CornerId, CornerSettings> {
  const next = { ...settings, [id]: { ...settings[id], [key]: value } };
  const p = AXLE_PARTNER[id];
  // (Power steering: one system per axle among the corners that steer — a corner that doesn't isn't given it, as
  // that would wire it behind the power steering in the node view.)
  const both = key === 'diff' || (key === 'powerSteering' && settings[p].steered) || (key === 'brake' && (value === 'driveline' || settings[p].brake === 'driveline'));
  return both ? { ...next, [p]: { ...settings[p], [key]: value } } : next;
}

/** N2: settings read from a file with each axle's differential (and a brake before it) as its left corner's — the one the model used. */
export function oneDiffPerAxle(settings: Record<CornerId, CornerSettings>): Record<CornerId, CornerSettings> {
  const out = { ...settings };
  for (const [l, r] of [['FL', 'FR'], ['RL', 'RR']] as const) {
    const L = out[l], R = out[r];
    const brake = L.brake === 'driveline' ? 'driveline' : R.brake === 'driveline' ? L.brake : R.brake;
    if (R.diff !== L.diff || brake !== R.brake) out[r] = { ...R, diff: L.diff, brake };
  }
  return out;
}

export const pickDesign = (s: DesignState): DesignState => ({
  presetId: s.presetId, geom: s.geom, spring: s.spring, damper: s.damper, bumpStop: s.bumpStop, ...(s.bumpStopKind && s.bumpStopKind !== 'elastic' ? { bumpStopKind: s.bumpStopKind } : {}), damperMode: s.damperMode, ...(s.damperCurve ? { damperCurve: s.damperCurve } : {}), steer: s.steer, steerSaved: s.steerSaved,
  tireModel: s.tireModel, tire: s.tire, volumeChange: s.volumeChange, tireSizeText: s.tireSizeText,
  droop: s.droop, bump: s.bump, driver: s.driver,
  corners: s.corners, links: s.links, settings: s.settings, activeCorner: s.activeCorner,
  vehicle: s.vehicle, autoPreload: s.autoPreload, cornerLoadMode: s.cornerLoadMode, shared: s.shared, ...(s.cornerLinks?.length ? { cornerLinks: s.cornerLinks } : {}), locks: s.locks, wizardLocks: s.wizardLocks, useCase: s.useCase,
  optimizer: s.optimizer, vehicleOptimizer: s.vehicleOptimizer, grip: s.grip, tires: s.tires, setupStatus: s.setupStatus, aero: s.aero, powertrain: s.powertrain, rideHeight: s.rideHeight, frameLinks: s.frameLinks, keyDims: s.keyDims, brakes: s.brakes, shimmy: s.shimmy, strength: s.strength, tow: s.tow, dimensions: s.dimensions, tests: s.tests,
  // (Always a key, even when absent, so the history watches it from the start.)
  nodeLayout: s.nodeLayout,
  nodeModes: s.nodeModes,
  driveline: s.driveline,
  nodeNames: s.nodeNames,
  brakeLines: s.brakeLines,
  aeroParts: s.aeroParts,
  steerNodes: s.steerNodes,
  signals: s.signals,
  switches: s.switches,
  versions: s.versions,
  nodeGroups: s.nodeGroups,
  openCorners: s.openCorners,
  looseCorners: s.looseCorners,
  nodeColors: s.nodeColors,
  measureFrame: s.measureFrame,
  placement: s.placement,
});

/** The default layout (File → New). */
export const DEFAULT_LINKS: CornerLinks = { frontPair: true, rearPair: true, rearFromFront: true };
export const DEFAULT_SETTINGS: Record<CornerId, CornerSettings> = {
  FL: { steered: true, powerSteering: true, powered: false, brake: 'outboard', drive: 'chassis', abs: true, diff: 'open' }, FR: { steered: true, powerSteering: true, powered: false, brake: 'outboard', drive: 'chassis', abs: true, diff: 'open' },
  RL: { steered: false, powerSteering: false, powered: true, brake: 'outboard', drive: 'chassis', abs: true, diff: 'open' }, RR: { steered: false, powerSteering: false, powered: true, brake: 'outboard', drive: 'chassis', abs: true, diff: 'open' },
};
export const defaultShared = (): SharedDesign => ({
  antiRollBar: 'none',
  arbRate: field(15, 'rate'),
  // ≈ 15 N/mm at the wheel with the default 100 mm arm and drop-link position.
  barRate: field(5, 'torsion'),
  lever: field(100),
  dropLink: [field(450), field(41.5), field(60)],
  heaveSpring: 'none',
  heaveRate: field(30, 'rate'),
  monoBump: field(1500, 'damping'),
  monoRebound: field(2500, 'damping'),
});
export const defaultVehicle = (): Record<VehicleKey, Field> => ({
  mass: field(300, 'mass'),
  cgX: field(0),
  cgY: field(280),
  cgZ: field(-728.5),
  wheelbase: field(1550),
  brakeBias: field(60, 'percent'),
  driveSplit: field(50, 'percent'),
  rollInertia: field(35, 'ratio'),
  pitchInertia: field(100, 'ratio'),
  yawInertia: field(140, 'ratio'),
  tireDamping: field(100, 'damping'), relaxation: field(0), rollingResistance: field(0.012, 'ratio'),
  seatAhead: field(0), seatAbove: field(0),
  frameStiffness: field(0, 'ratio'), frameAxis: field(0), frameDamping: field(5, 'percent'),
});

/**
 * The generic design every other is built on: one sample layout (`presetId`) on all four corners, the rear as the
 * front, and every input at its field's starting value. Round 47, B10: no longer the default car (that is the FSAE
 * profile's, `defaultDesign`); an older file's missing values still come from here, so it opens as it always did.
 */
export function baseDesign(presetId = 'C'): DesignState {
  const geom = editableFromLayout(presetId);
  const vehicle = defaultVehicle();
  const base: CornerDesign = {
    geom,
    spring: {
      cornerLoad: field(900, 'force'),
      unsprungMass: field(12, 'mass'),
      springRate: field(SAMPLE_SPRING.rate, 'rate'),
      freeLength: field(SAMPLE_SPRING.freeLength),
    },
    damper: {
      maxLength: field(430), minLength: field(330), bumpStopLength: field(345), bumpStopRate: field(400, 'rate'), bumpStopDamping: field(5000, 'damping'),
      bumpDamping: field(1500, 'damping'), reboundDamping: field(2500, 'damping'),
      // Generic two-stage (digressive) curve: half the rate past a 0.1 m/s knee.
      bumpDampingHigh: field(750, 'damping'), reboundDampingHigh: field(1250, 'damping'), bumpKnee: field(0.1, 'ratio'), reboundKnee: field(0.1, 'ratio'),
    },
    bumpStop: true,
    damperMode: 'linear',
    tireModel: 'gas',
    tire: Object.fromEntries(TIRE_KEYS.map((k) => [k, field(TIRE_META[k].initial, TIRE_META[k].quantity)])) as Record<TireKey, Field>,
    volumeChange: true,
    tireSizeText: '',
  };
  // Fit the shared spring to the front-left static load so the corner workbench starts at ride height.
  const fl = Math.round(vehicleStaticLoads(vehicle, { FL: base, FR: base, RL: base, RR: base }, DEFAULT_LINKS).FL);
  const design: CornerDesign = { ...base, spring: fittedSpring(geom, { ...base.spring, cornerLoad: field(fl, 'force') }) };
  return {
    presetId,
    ...design,
    steer: Object.fromEntries(STEER_KEYS.map((k) => [k, field(STEER_META[k].initial, STEER_META[k].quantity)])) as Record<SteerKey, Field>,
    steerSaved: {},
    droop: 50,
    bump: 50,
    driver: 'wheelCenter',
    corners: { FL: design, FR: design, RL: design, RR: design },
    links: { ...DEFAULT_LINKS },
    settings: structuredClone(DEFAULT_SETTINGS),
    activeCorner: 'FL',
    vehicle,
    autoPreload: true,
    cornerLoadMode: 'vehicle',
    shared: { front: defaultShared(), rear: defaultShared() },
    locks: {},
    wizardLocks: {},
    optimizer: {},
    vehicleOptimizer: defaultVehicleOptimizerSetup(),
    grip: defaultGrip(),
    tires: defaultTires(),
    setupStatus: {},
    aero: defaultAero(),
    powertrain: defaultPowertrain(),
    rideHeight: { on: false, front: field(100), rear: field(100), offset: field(0) },
    frameLinks: {},
    keyDims: [],
    brakes: defaultBrakes(),
    shimmy: defaultShimmy(),
    strength: { ...DEFAULT_STRENGTH, links: { ...DEFAULT_STRENGTH.links }, parts: {} },
    tow: defaultTow(),
    dimensions: [],
    tests: [],
  };
}

export { profileDesign, scaleGeometry };
/** Round 47, B10 (the user: "the default car is actually the FSAE without any locks or preconfigs"): the FSAE car, nothing locked. */
export function defaultDesign(): DesignState {
  return profileDesign(CAR_PROFILES.find((c) => c.id === 'fsae')!);
}

/** Optional URL overrides, e.g. ?preset=A&view=iso&travel=30&rack=10&labels=1 */
const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams();
const num = (k: string, d: number) => (params.has(k) && Number.isFinite(Number(params.get(k))) ? Number(params.get(k)) : d);
const VIEW_NAMES: ViewName[] = ['front', 'rear', 'outboard', 'inboard', 'top', 'bottom', 'iso'];
const initialView = (VIEW_NAMES as string[]).includes(params.get('view') ?? '') ? (params.get('view') as ViewName) : 'iso';
const initialPreset = PRESET_LAYOUTS.some((l) => l.id === params.get('preset')) ? params.get('preset')! : null;

// (?preset=: that sample layout on all four corners, as the default car was before round 47.)
const initialDesign = initialPreset ? baseDesign(initialPreset) : defaultDesign();

/**
 * The store change that applies the vehicle optimizer's moves (and keeps what they replaced for its undo) —
 * pure, so the optimize loop can run a step on `{ ...s, ...patch }` without applying it (round 10, L4).
 */
export function vehicleOptimizedPatch(s: AppState, updates: { root: CornerId; key: VehUpdateKey; axis: 0 | 1 | 2; value: number }[]) {
  const merged = mergedCorners(s);
  const activeRoot = rootOf(s.activeCorner, s.links);
  const before: VehOptUndo = { geoms: {}, tires: {}, rideHeight: s.rideHeight, vehicle: s.vehicle };
  const corners = { ...s.corners };
  let working = s.geom, tire = s.tire, rideHeight = s.rideHeight, spring = s.spring, shared = s.shared;
  const roots = new Set(updates.filter((u) => u.key !== 'rideHeight' && u.key !== 'wheelbase' && u.key !== 'barRate').map((u) => u.root));
  for (const root of roots) {
    const isActive = root === activeRoot;
    const g0 = isActive ? s.geom : merged[root].geom;
    const t0 = isActive ? s.tire : merged[root].tire;
    const s0 = isActive ? s.spring : merged[root].spring;
    before.geoms[root] = g0;
    before.tires[root] = t0;
    const points = { ...g0.points };
    const scalars = { ...g0.scalars };
    let t1 = t0, s1 = s0;
    for (const u of updates.filter((x) => x.root === root)) {
      if (u.key === 'staticCamber' || u.key === 'staticToe') scalars[u.key] = field(Number(u.value.toFixed(3)), 'angle');
      else if (u.key === 'tirePressure') t1 = { ...t1, pressure: field(Number(u.value.toFixed(2)), 'pressure') };
      else if (u.key === 'springRate') {
        // R5c: the spring rate (N/mm).
        (before.springs ??= {})[root] = s0;
        s1 = { ...s1, springRate: field(Number(u.value.toFixed(2)), 'rate') };
      } else if (u.key !== 'rideHeight' && u.key !== 'wheelbase' && u.key !== 'barRate') {
        const triple = [...points[u.key]] as [Field, Field, Field];
        triple[u.axis] = field(Number(u.value.toFixed(2)));
        points[u.key] = triple;
      }
    }
    const g1 = { ...g0, points, scalars };
    if (isActive) { working = g1; tire = t1; spring = s1; }
    else corners[root] = { ...merged[root], geom: g1, tire: t1, spring: s1 };
  }
  // R5c: an axle's anti-roll bar (N/mm at the wheel, or a torsion bar's N·m/°).
  for (const u of updates.filter((x) => x.key === 'barRate')) {
    const axle = isFront(u.root) ? 'front' : 'rear';
    before.shared ??= s.shared;
    const torsion = shared[axle].antiRollBar === 'torsionBar';
    shared = { ...shared, [axle]: { ...shared[axle], ...(torsion ? { barRate: field(Number(u.value.toFixed(3)), 'torsion') } : { arbRate: field(Number(u.value.toFixed(2)), 'rate') }) } };
  }
  for (const u of updates.filter((x) => x.key === 'rideHeight')) {
    const axle = isFront(u.root) ? 'front' : 'rear';
    rideHeight = { ...rideHeight, on: true, [axle]: field(Number(u.value.toFixed(1))) };
  }
  // K2: the wheelbase, the CG at the same share of it.
  let vehicle = s.vehicle;
  for (const u of updates.filter((x) => x.key === 'wheelbase')) {
    const wb = Number(u.value.toFixed(1));
    if (!(wb > 0)) continue;
    const share = vehicle.wheelbase.value > 0 ? wb / vehicle.wheelbase.value : 1;
    vehicle = { ...vehicle, wheelbase: field(wb), cgZ: field(Number((vehicle.cgZ.value * share).toFixed(1))) };
  }
  return { corners, geom: working, tire, spring, shared, rideHeight, vehicle, presetId: 'custom', vehOptUndo: before };
}

/** A corner that has just started steering needs a type that steers: a solid axle gets its knuckles (a twist beam can't). */
function fitSteeredAxle(id: CornerId) {
  const s = useApp.getState();
  const root = rootOf(id, s.links);
  const g = mergedCorners(s)[root].geom;
  if (!isBeam(g.kind) || g.steeredAxle) return;
  if (root === rootOf(s.activeCorner, s.links)) s.setSteeredAxle(true);
  else {
    const next: EditableGeometry = { ...g, steeredAxle: true, points: { ...g.points, ...steeredAxlePoints(g, s.vehicle.wheelbase.value) } };
    useApp.setState({ corners: { ...s.corners, [root]: { ...s.corners[root], geom: next } } });
    s.notify(`${CORNER_NAMES[id]}: its solid axle is now a steered axle (knuckles on kingpins at the axle ends, a cross tie rod and a drag link) so it can steer.`, 'info');
  }
}

/** W5: the brake a corner is wired for (braking now, or remembered while the pressure doesn't reach it). */
const brakeWiredOf = (s: Pick<AppState, 'settings' | 'nodeModes'>, id: CornerId) => (s.settings[id].brake !== 'none' ? s.settings[id].brake : s.nodeModes?.brakesWired?.[id]);
/**
 * W5: the brakes' modes and wiring set, and each corner's brake worked out from them (`settleBrakes`): one edit.
 */
function setBrakeState(nodeModes: NodeModes | undefined, lines: BrakeLines | undefined, settings = useApp.getState().settings, unwired: CornerId[] = []) {
  const { brakesWired: _w, ...modes } = nodeModes ?? {};
  // (W8: corners taken off a part gone: no brake, nothing remembered.)
  if (unwired.length) {
    settings = { ...settings };
    for (const c of unwired) settings[c] = { ...settings[c], brake: 'none' };
    if (nodeModes?.brakesWired) nodeModes = { ...nodeModes, brakesWired: Object.fromEntries(Object.entries(nodeModes.brakesWired).filter(([k]) => !unwired.includes(k as CornerId))) };
  }
  // (What's remembered stays remembered until it's settled again from the corners' brakes as wired.)
  const settled = settleBrakes(settings, nodeModes, lines);
  const next: NodeModes = { ...modes, ...(settled.brakesWired ? { brakesWired: settled.brakesWired } : {}) };
  // (W8: the Brakes panel's "two master cylinders" follows the wiring: the axles on two Pedal ones.)
  const s = useApp.getState();
  const dual = dualOf({ settings: settled.settings, nodeModes: next, brakeLines: lines });
  useApp.setState({ settings: settled.settings, nodeModes: Object.keys(next).length ? next : undefined, brakeLines: lines, ...(dual !== s.brakes.dualMc ? { brakes: { ...s.brakes, dualMc: dual } } : {}) });
}
/** W8: the brake lines with the parts' wires that no longer lead anywhere taken off, then settled. */
function settleLines(lines: BrakeLines | undefined, nodeModes = useApp.getState().nodeModes) {
  const s = useApp.getState();
  const r = dropDangling({ ...s, nodeModes, brakeLines: lines }, lines);
  setBrakeState(nodeModes, r.lines, s.settings, r.unwired);
  return r.unwired;
}
/** W8: a brake source from this part (a master cylinder, or a valve's output). */
const sourceGone = (src: BrakeSource, id: string) => { const p = parseSource(src); return 'mc' in p ? p.mc === id : 'valve' in p ? p.valve === id : p.abs === id; };

export const useApp = create<AppState>((set, get) => ({
  ...initialDesign,
  travel: num('travel', 0),
  rack: num('rack', 0),
  playing: false,
  playingSteer: false,
  trails: true,
  simpleTire: false,
  gripColors: true,
  wheelSpin: true,
  tireColorBy: 'grip',
  ghosts: true,
  visibility: {
    chassis: true, uca: true, lca: true, upright: true, tieRod: true, wheel: true, spring: true,
    patch: true, steeringAxis: true, icConstruction: true, rollCenter: true, ground: true, datum: true, labels: params.get('labels') !== '0',
    dimensions: true, ackermann: true, cg: true, arb: true, strength: false,
  },
  projection: params.get('projection') === 'perspective' ? 'perspective' : 'orthographic',
  focus: 'corner',
  followFocus: false,
  cameraRequest: { view: initialView, nonce: 0 },

  tireModel: (['rigid', 'stiffness', 'gas'] as string[]).includes(params.get('tire') ?? '') ? (params.get('tire') as TireModelKind) : initialDesign.tireModel,
  tireSizeError: null,

  mode: params.get('mode') === 'loaded' ? 'loaded' : 'kinematic',
  loadFactor: num('load', 1),

  fileName: null,
  savedSnapshot: null,
  savedTests: null,
  opened: null,
  notice: null,
  steerRemoved: [],
  saveAsOpen: false,

  workspace: params.get('workspace') === 'vehicle' ? 'vehicle' : 'corner',
  lateralG: num('g', 0),
  playingLateral: false,
  forceVis: { tireVertical: true, tireLateral: true, tireLongitudinal: true, springs: false, shared: false, weights: false, inertia: false, aero: true },
  forceScale: 0.12,
  forceValues: true,
  longitudinalG: params.has('brake') ? -Math.abs(num('brake', 0)) : num('accel', 0),
  playingLongitudinal: false,
  suspendHtml: false,
  setCornerLinks: (links) => set({ cornerLinks: links.length ? links : undefined }),
  setShared: (axle, patch) => set({ shared: { ...get().shared, [axle]: { ...get().shared[axle], ...patch } } }),
  setSharedField: (axle, key, text) => {
    const a = get().shared[axle];
    set({ shared: { ...get().shared, [axle]: { ...a, [key]: parseField(text, SHARED_META[key].quantity, a[key]) } } });
  },
  setDropLink: (axle, axis, text) => {
    const a = get().shared[axle];
    const p = [...a.dropLink] as [Field, Field, Field];
    p[axis] = parseField(text, 'length', p[axis]);
    set({ shared: { ...get().shared, [axle]: { ...a, dropLink: p } } });
  },
  setBarEnd: (axle, which, axis, text) => {
    const a = get().shared[axle];
    if (!a.barEnds) return;
    const p = [...a.barEnds[which]] as [Field, Field, Field];
    p[axis] = parseField(text, 'length', p[axis]);
    set({ shared: { ...get().shared, [axle]: { ...a, barEnds: { ...a.barEnds, [which]: p } } } });
  },
  setBarGeometry: (axle, on) => {
    const a = get().shared[axle];
    if (!on) { const { barEnds: _e, ...rest } = a; void _e; set({ shared: { ...get().shared, [axle]: rest } }); return; }
    if (a.barEnds) return;
    // As the lever model has it: the drop link straight up 150 mm to the arm's tip, the arm level and reaching forward.
    const [x, y, z] = a.dropLink.map((f) => f.value) as [number, number, number];
    const L = a.lever.value > 0 ? a.lever.value : 100;
    set({ shared: { ...get().shared, [axle]: { ...a, barEnds: { pivot: [field(x), field(y + 150), field(z - L)], tip: [field(x), field(y + 150), field(z)] } } } });
  },

  setActiveCorner: (id) => {
    const s = get();
    if (id === s.activeCorner) return;
    const corners = mergedCorners(s);
    const root = rootOf(id, s.links);
    set({
      corners, activeCorner: id, ...corners[root], damperCurve: corners[root].damperCurve, bumpStopKind: corners[root].bumpStopKind,
      selection: null, measure: [], rack: s.settings[id].steered ? s.rack : 0,
    });
  },
  setLink: (key, value) => {
    const s = get();
    const before = mergedCorners(s);
    // A solid axle or twist beam is one part under both wheels: its left and right can't have different designs.
    if (!value && (key === 'frontPair' || key === 'rearPair')) {
      const kind = before[rootOf(key === 'frontPair' ? 'FL' : 'RL', s.links)].geom.kind;
      if (isOneAxle(kind)) {
        s.notify(`The ${key === 'frontPair' ? 'front' : 'rear'} is a ${SUSPENSION_LABELS[kind!].toLowerCase()}: one axle under both wheels, so its left and right share one design. Change the type to separate them.`, 'warn');
        return;
      }
    }
    const links = { ...s.links, [key]: value };
    // A corner that stops following another starts from a copy of the design it was using.
    const corners = { ...before };
    const locks = { ...s.locks };
    const wizardLocks = { ...s.wizardLocks };
    const optimizer = { ...s.optimizer };
    const dimensions = [...s.dimensions];
    for (const id of CORNER_IDS) {
      const oldRoot = rootOf(id, s.links);
      const newRoot = rootOf(id, links);
      if (newRoot === id && oldRoot !== id) {
        corners[id] = before[oldRoot];
        // The new copy starts with the same locks as the design it came from.
        for (const k of Object.keys(s.locks)) {
          if (!k.startsWith(`${oldRoot}.`)) continue;
          const nk = `${id}${k.slice(oldRoot.length)}`;
          locks[nk] = true;
          if (s.wizardLocks[k]) wizardLocks[nk] = s.wizardLocks[k];
        }
        // ...and the same optimizer setup.
        if (s.optimizer[oldRoot]) optimizer[id] = structuredClone(s.optimizer[oldRoot]);
        // ...and the same held dimensions.
        for (const d of s.dimensions) if (d.root === oldRoot) dimensions.push({ ...d, id: newDimId(), root: id });
      }
    }
    set({ links, corners, locks, wizardLocks, optimizer, dimensions, ...corners[rootOf(s.activeCorner, links)], bumpStopKind: corners[rootOf(s.activeCorner, links)].bumpStopKind });
  },
  setDesignPoints: (root, updates) => {
    if (!updates.length) return;
    const s = get();
    const isActive = root === rootOf(s.activeCorner, s.links);
    const g0 = isActive ? s.geom : mergedCorners(s)[root].geom;
    const points = { ...g0.points };
    for (const u of updates) {
      const triple = [...points[u.key]] as [Field, Field, Field];
      triple[u.axis] = field(Number(u.value.toFixed(2)));
      points[u.key] = triple;
    }
    const g1 = { ...g0, points };
    if (isActive) set({ geom: g1, presetId: 'custom' });
    else set({ corners: { ...s.corners, [root]: { ...s.corners[root], geom: g1 } }, presetId: 'custom' });
  },
  toggleLock: (key) => {
    const locks = { ...get().locks };
    const wizardLocks = { ...get().wizardLocks };
    if (locks[key]) { delete locks[key]; delete wizardLocks[key]; } else locks[key] = true;
    set({ locks, wizardLocks });
  },
  setLocks: (keys, locked) => {
    const locks = { ...get().locks };
    const wizardLocks = { ...get().wizardLocks };
    for (const k of keys) { if (locked) locks[k] = true; else { delete locks[k]; delete wizardLocks[k]; } }
    set({ locks, wizardLocks });
  },
  clearLocks: () => set({ locks: {}, wizardLocks: {} }),
  lockFromWizard: (step, keys) => {
    const s = get();
    const locks = { ...s.locks };
    const wizardLocks = { ...s.wizardLocks };
    // Re-applying a step replaces what it locked before (e.g. a bar that is now off).
    for (const [k, st] of Object.entries(s.wizardLocks)) if (st === step) { delete locks[k]; delete wizardLocks[k]; }
    for (const k of keys) {
      if (locks[k] && !wizardLocks[k]) continue; // the user's own lock stays theirs
      locks[k] = true;
      wizardLocks[k] = step;
    }
    set({ locks, wizardLocks });
  },
  updateOptimizer: (fn) => {
    const s = get();
    const root = rootOf(s.activeCorner, s.links);
    set({ optimizer: { ...s.optimizer, [root]: fn(s.optimizer[root] ?? defaultOptimizerSetup()) } });
  },
  optUndo: null,
  applyOptimized: (updates) => {
    const s = get();
    const before = s.geom;
    s.setPointsAxis(updates.map((u) => ({ ...u, value: Number(u.value.toFixed(2)) })));
    set({ optUndo: { root: rootOf(s.activeCorner, s.links), geom: before } });
  },
  undoOptimized: () => {
    const s = get();
    if (!s.optUndo || s.optUndo.root !== rootOf(s.activeCorner, s.links)) return;
    set({ geom: s.optUndo.geom, optUndo: null, presetId: 'custom' });
  },
  updateVehicleOptimizer: (fn) => set({ vehicleOptimizer: fn(get().vehicleOptimizer) }),
  setGripField: (key, text) => {
    const g = get().grip;
    set({ grip: { ...g, [key]: parseField(text, GRIP_META[key].quantity, g[key]) } });
  },
  // Round 24, W13: the tires as Tire model nodes (tireNodes.ts).
  setTireGripField: (tire, key, text) => {
    set({ tires: get().tires.map((t) => (t.id === tire ? { ...t, grip: { ...t.grip, [key]: parseField(text, MF_META[key].quantity, t.grip[key]) } } : t)) });
  },
  resetTireGrip: (tire) => set({ tires: get().tires.map((t) => (t.id === tire ? { ...t, grip: defaultTireGrip() } : t)) }),
  setTireFile: (m, axle = 'both') => {
    const tires = get().tires;
    const put = (t: TireSpec): TireSpec => ({ ...t, file: m });
    if (axle === 'both') return set({ tires: oneTireForAll(tires, put) });
    const corners = axle === 'front' || axle === 'rear' ? CORNER_IDS.filter((id) => isFront(id) === (axle === 'front')) : [axle];
    set({ tires: changeTiresOn(tires, corners, put) });
  },
  setTireNode: (tire, patch) => set({ tires: get().tires.map((t) => (t.id === tire ? { ...t, ...patch } : t)) }),
  wireTireCorner: (corner, tire) => set({ tires: tire === null ? unwireTire(get().tires, corner) : wireTire(get().tires, tire, corner) }),
  addTireNode: (from) => {
    const r = addTire(get().tires, from);
    set({ tires: r.tires });
    return r.id;
  },
  removeTireNode: (tire) => {
    const s = get();
    if (s.tires.length < 2) return s.notify('A car has a tire: the last Tire model node stays.', 'warn');
    set({ tires: removeTire(s.tires, tire) });
  },
  updateDesigns: (axle, fn) => {
    const s = get();
    const merged = mergedCorners(s);
    const activeRoot = rootOf(s.activeCorner, s.links);
    const roots = new Set(CORNER_IDS.filter((id) => axle === 'both' || (axle === 'front') === (id === 'FL' || id === 'FR')).map((id) => rootOf(id, s.links)));
    const corners = { ...s.corners };
    let working: Partial<CornerDesign> = {};
    for (const root of roots) {
      const d1 = fn(root === activeRoot ? workingDesign(s) : merged[root]);
      if (root === activeRoot) working = d1;
      else corners[root] = d1;
    }
    set({ corners, ...working, presetId: 'custom' });
  },
  setAeroField: (key, text) => {
    const a = get().aero;
    set({ aero: { ...a, [key]: parseField(text, AERO_META[key].quantity, a[key]) } });
  },
  setAero: (patch) => {
    const s = get();
    // Round 30, A3: a new aero file brings its parts as Aero nodes (and takes those of the old one away).
    if ('file' in patch && patch.file !== s.aero.file) {
      const parts = syncFileParts(s.aeroParts ?? [], s.nodeNames, patch.file ?? null);
      set({ aero: { ...s.aero, ...patch }, aeroParts: parts.length ? parts : undefined });
      return;
    }
    set({ aero: { ...s.aero, ...patch } });
  },
  setPowertrainField: (key, text) => {
    const a = get().powertrain;
    set({ powertrain: { ...a, [key]: parseField(text, PT_META[key].quantity, a[key]) } });
  },
  setPowertrain: (patch) => set({ powertrain: { ...get().powertrain, ...patch } }),
  setAeroParts: (parts) => set({ aeroParts: parts.length ? parts : undefined }),
  setMotorField: (id, key, text) => {
    if (id === MAIN_MOTOR) return get().setPowertrainField(key, text);
    const dl = get().driveline;
    const m = dl?.motors?.find((x) => x.id === id);
    if (!dl || !m) return;
    set({ driveline: { ...dl, motors: dl.motors!.map((x) => (x.id === id ? { ...x, pt: { ...x.pt, [key]: parseField(text, PT_META[key].quantity, x.pt[key]) } } : x)) } });
  },
  setMotor: (id, patch) => {
    if (id === MAIN_MOTOR) return get().setPowertrain(patch);
    const dl = get().driveline;
    if (!dl?.motors?.some((x) => x.id === id)) return;
    set({ driveline: { ...dl, motors: dl.motors.map((x) => (x.id === id ? { ...x, pt: { ...x.pt, ...patch } } : x)) } });
  },
  setBrakeField: (key, text) => {
    const b = get().brakes;
    set({ brakes: { ...b, [key]: parseField(text, BRAKE_META[key].quantity, b[key]) } });
  },
  setBrakes: (patch) => {
    // (W8: two master cylinders or one is the wiring's: the rears from a second Pedal one, or back on the first.)
    const { dualMc, ...rest } = patch;
    set({ brakes: { ...get().brakes, ...rest } });
    if (dualMc !== undefined) get().setDualMc(dualMc);
  },
  setFadeField: (key, text) => {
    const b = get().brakes;
    set({ brakes: { ...b, [key]: parseField(text, FADE_META[key].quantity, b[key]) } });
  },
  setShimmyField: (key, text) => {
    const m = get().shimmy;
    set({ shimmy: { ...m, [key]: parseField(text, SHIMMY_META[key].quantity, m[key]) } });
  },
  setShimmy: (patch) => set({ shimmy: { ...get().shimmy, ...patch } }),
  setBrakeMoreField: (key, text) => {
    const b = get().brakes;
    set({ brakes: { ...b, [key]: parseField(text, BRAKE_MORE_META[key].quantity, b[key]) } });
  },
  setTowField: (key, text) => {
    const t = get().tow;
    set({ tow: { ...t, [key]: parseField(text, TOW_META[key].quantity, t[key]) } });
  },
  setTow: (patch) => set({ tow: { ...get().tow, ...patch } }),
  setSetupStatus: (step, status) => {
    const cur = { ...get().setupStatus };
    if (status) cur[step] = status; else delete cur[step];
    // An estimate (or clearing the step) frees what the step had locked.
    if (status !== 'entered') {
      const locks = { ...get().locks };
      const wizardLocks = { ...get().wizardLocks };
      for (const [k, st] of Object.entries(wizardLocks)) if (st === step) { delete locks[k]; delete wizardLocks[k]; }
      set({ setupStatus: cur, locks, wizardLocks });
      return;
    }
    set({ setupStatus: cur });
  },
  setTireScale: (key, value, tire) => {
    if (!(value > 0)) return;
    set({ tires: get().tires.map((t) => (t.id === tire && t.file ? { ...t, file: { ...t.file, p: { ...t.file.p, [key]: value } } } : t)) });
  },
  applyTireDims: (axle, dims) => {
    const s = get();
    const merged = mergedCorners(s);
    const activeRoot = rootOf(s.activeCorner, s.links);
    const roots = new Set(CORNER_IDS.filter((id) => axle === 'both' || (axle === 'front') === (id === 'FL' || id === 'FR')).map((id) => rootOf(id, s.links)));
    const corners = { ...s.corners };
    let geom = s.geom;
    const patch = (g: EditableGeometry): EditableGeometry => ({
      ...g,
      scalars: {
        ...g.scalars,
        ...(dims.outerDiameter ? { tireDiameter: field(Number(dims.outerDiameter.toFixed(1))) } : {}),
        ...(dims.width ? { tireWidth: field(Number(dims.width.toFixed(1))) } : {}),
        ...(dims.rimDiameter ? { rimDiameter: field(Number(dims.rimDiameter.toFixed(1))) } : {}),
      },
    });
    for (const root of roots) {
      if (root === activeRoot) geom = patch(geom);
      else corners[root] = { ...merged[root], geom: patch(merged[root].geom) };
    }
    set({ corners, geom, presetId: 'custom' });
  },
  vehOptUndo: null,
  dimViolations: [],
  holdDimension: (d) => {
    const same = (x: HeldDimension) => x.root === d.root && x.measure === d.measure && ((x.a === d.a && x.b === d.b) || (x.a === d.b && x.b === d.a));
    const old = get().dimensions.find(same);
    const rest = get().dimensions.filter((x) => !same(x));
    // (Holding a measured key dimension keeps it on the Key dimensions page, now Known.)
    set({ dimensions: [...rest, { ...d, id: newDimId(), ...(old?.key && d.key === undefined ? { key: true } : {}) }] });
  },
  updateDimension: (id, patch) => set({
    dimensions: get().dimensions.map((d) => {
      if (d.id !== id) return d;
      const next: HeldDimension = { ...d, ...patch };
      for (const k of ['role', 'key', 'lo', 'hi'] as const) if (next[k] === undefined) delete next[k];
      return next;
    }),
    // (A Find / Not sure one is never a violation; the enforcer re-checks held ones.)
    dimViolations: patch.role ? get().dimViolations.filter((v) => v !== id) : get().dimViolations,
  }),
  removeDimension: (id) => set({ dimensions: get().dimensions.filter((d) => d.id !== id), dimViolations: get().dimViolations.filter((v) => v !== id) }),
  applyRateValues: (updates) => {
    const s = get();
    const merged = mergedCorners(s);
    const activeRoot = rootOf(s.activeCorner, s.links);
    const corners = { ...s.corners };
    let spring = s.spring, damper = s.damper, damperMode = s.damperMode;
    const shared = { front: { ...s.shared.front }, rear: { ...s.shared.rear } };
    for (const u of updates) {
      if (u.section === 'shared' && u.axle) {
        const k = u.key as SharedFieldKey;
        shared[u.axle] = { ...shared[u.axle], [k]: field(Number(u.value.toFixed(3)), SHARED_META[k].quantity) };
        continue;
      }
      if (!u.root) continue;
      // R5d: a knee is a shaft speed (m/s, 3 decimals); a two-stage value makes a linear damper two-stage.
      const knee = u.key === 'bumpKnee' || u.key === 'reboundKnee';
      const v = Number(u.value.toFixed(knee ? 3 : 1));
      const f = u.section === 'spring' ? field(v, 'rate') : field(v, knee ? 'ratio' : 'damping');
      const twoStage = u.section === 'damper' && (DAMPER_TWO_STAGE_KEYS as readonly string[]).includes(u.key);
      if (u.root === activeRoot) {
        if (u.section === 'spring') spring = { ...spring, [u.key]: f };
        else { damper = { ...damper, [u.key]: f }; if (twoStage && damperMode === 'linear') damperMode = 'twoStage'; }
      } else {
        const d = corners[u.root] ?? merged[u.root];
        corners[u.root] = u.section === 'spring'
          ? { ...d, spring: { ...d.spring, [u.key]: f } }
          : { ...d, damper: { ...d.damper, [u.key]: f }, ...(twoStage && d.damperMode === 'linear' ? { damperMode: 'twoStage' as const } : {}) };
      }
    }
    set({ corners, spring, damper, damperMode, shared, presetId: 'custom' });
  },
  applyVehicleOptimized: (updates) => set(vehicleOptimizedPatch(get(), updates)),
  undoVehicleOptimized: () => {
    const s = get();
    const snap = s.vehOptUndo;
    if (!snap) return;
    const merged = mergedCorners(s);
    const activeRoot = rootOf(s.activeCorner, s.links);
    const corners = { ...s.corners };
    let working = s.geom, tire = s.tire, spring = s.spring;
    for (const root of Object.keys(snap.geoms) as CornerId[]) {
      const t = snap.tires[root], sp = snap.springs?.[root];
      if (root === activeRoot) { working = snap.geoms[root]!; if (t) tire = t; if (sp) spring = sp; }
      else corners[root] = { ...merged[root], geom: snap.geoms[root]!, ...(t ? { tire: t } : {}), ...(sp ? { spring: sp } : {}) };
    }
    set({ corners, geom: working, tire, spring, ...(snap.shared ? { shared: snap.shared } : {}), rideHeight: snap.rideHeight, ...(snap.vehicle ? { vehicle: snap.vehicle } : {}), presetId: 'custom', vehOptUndo: null });
  },
  setCornerSetting: (id, key, value) => {
    const s = get();
    if (key === 'steered' && value && !canSteer(mergedCorners(s)[rootOf(id, s.links)].geom.kind)) {
      s.notify(`${CORNER_NAMES[id]} is a twist beam, which doesn't steer (the hub is fixed to the trailing arm: no knuckle or tie rod). Choose a type that steers for it first.`, 'warn');
      return;
    }
    // (W4: a brake set while the master cylinder is Off turns it back on, the others' brakes with it; W5, and the valve
    // its corner is wired through.)
    if (key === 'brake' && value !== 'none') {
      // (W8: its master cylinder and valve, whichever they are; a line that leads nowhere: straight from the first
      // Pedal master cylinder instead.)
      const src = brakeSource(get(), id);
      const mc = sourceMc(get(), src);
      if (!mc) {
        const first = mcsOf(get()).find((m) => m.type === 'pedal')?.id;
        if (first) set({ brakeLines: wireBrakeLines({ ...get(), settings: { ...get().settings, [id]: { ...get().settings[id], brake: value as BrakeMount } } }, id, first).lines });
      } else {
        if (!mcOn(get(), mc)) get().setMcMode(mc, 'on');
        // (W14: the valve and the ABS module on its line, wherever they are on it.)
        const c = chainOf(get(), src);
        if (c.valve && valveModeOf(get(), c.valve.id) === 'off') get().setValveNodeMode(c.valve.id, 'on');
        if (c.abs && absModeOf(get(), c.abs.id) === 'off') get().setAbsMode(c.abs.id, 'on');
      }
    }
    const settings = axleSettings(get().settings, id, key, value);
    // (W14: the tick puts the corners it changes through the first ABS module — turning it on — or takes ABS out of
    // their lines.)
    if (key === 'abs') {
      const s1 = get();
      const changed = CORNER_IDS.filter((c) => c === id || settings[c].abs !== s1.settings[c].abs);
      const r = absTickLines(s1, settings, changed, value === true);
      set({ brakeLines: r.lines ? compactLines(r.lines) : undefined });
      for (const a of r.absOn) get().setAbsMode(a, 'on');
      if (r.stuck.length) s1.notify(value === true
        ? `${r.stuck.map((c) => CORNER_NAMES[c]).join(', ')}: the line already goes through a valve fed by an ABS channel, so the first ABS module can’t be put in it here. Wire it in the node view.`
        : `${r.stuck.map((c) => CORNER_NAMES[c]).join(', ')}: the ABS module is before the proportioning valve, so it can’t be taken out for one corner. Bypass it, or rewire it, in the node view.`, 'info');
    }
    // (Round 24, W7: the Power steering tick is the first Power steering node's: a corner it changes leaves a Steering or
    // Power steering node added, for the first ones.)
    const sn0 = get().steerNodes;
    if (key === 'powerSteering' && sn0?.corners) {
      const corners = { ...sn0.corners };
      for (const c of CORNER_IDS) if (corners[c] && (c === id || settings[c].powerSteering !== get().settings[c].powerSteering)) delete corners[c];
      set({ steerNodes: tidySteerNodes({ ...sn0, corners }) });
    }
    // (W5: no brake now: none remembered for those corners either.)
    if (key === 'brake' && value === 'none' && get().nodeModes?.brakesWired) {
      const nm = get().nodeModes!;
      const wired = { ...nm.brakesWired };
      for (const c of CORNER_IDS) if (settings[c].brake === 'none' && (c === id || get().settings[c].brake !== 'none')) delete wired[c];
      const { brakesWired: _w, ...rest } = nm;
      set({ nodeModes: Object.keys(wired).length ? { ...rest, brakesWired: wired } : Object.keys(rest).length ? rest : undefined });
    }
    // (W4: the drive changed here — Powered, hub or chassis, the axle's differential — changes the wired drive to match;
    // one that can't keep it gives way to the one the settings make.)
    const s2 = get();
    const wired = s2.driveline && (key === 'powered' || key === 'drive' || key === 'diff') ? reconcileDrive(s2.driveline, settings, id) : undefined;
    const keepWired = wired && matchesSettings(wired, settings);
    set({
      settings, ...(key === 'steered' && !value && id === s.activeCorner ? { rack: 0 } : {}),
      // (W6: a motor added is kept, unwired, when the wired drive gives way.)
      ...(key === 'powered' || key === 'drive' || key === 'diff' ? { driveline: keepWired ? wired : s2.driveline?.motors?.length ? keepMotors(settings, s2.driveline) : undefined } : {}),
    });
    // (Round 21: power steering comes on with the steering, and goes with it. Round 24, W3: on this corner only — a
    // corner behind the power steering is wired to it, so the other side isn't touched; with the power steering Off,
    // ticking Steers wires the corner straight to the steering.)
    if (key === 'steered') {
      const st = get().settings;
      // (W7: and from the first Steering / Power steering node — a wire to a node added goes.)
      const sn = get().steerNodes;
      const own = sn?.corners?.[id];
      set({
        settings: { ...st, [id]: { ...st[id], powerSteering: value === true && powerSteeringMode(s.nodeModes) !== 'off' } },
        ...(own ? { steerNodes: tidySteerNodes({ ...sn, corners: { ...sn!.corners, [id]: undefined } }) } : {}),
      });
    }
    if (key !== 'steered' || !value) return;
    fitSteeredAxle(id);
  },
  wireSteer: (id, via) => get().wireSteerNode(id, via === 'direct' ? MAIN_RACK : via === 'assist' ? MAIN_ASSIST : null),
  wireSteerNode: (id, node) => {
    const s = get();
    if (node && !canSteer(mergedCorners(s)[rootOf(id, s.links)].geom.kind)) {
      s.notify(`${CORNER_NAMES[id]} is a twist beam, which doesn't steer (the hub is fixed to the trailing arm: no knuckle or tie rod). Choose a type that steers for it first.`, 'warn');
      return;
    }
    // Behind a power steering that's Off: wired, but not steering. (W7: from any Steering or Power steering node.)
    const w = wireSteerTo(s, id, node);
    set({
      settings: { ...s.settings, [id]: { ...s.settings[id], steered: w.steered, powerSteering: w.powerSteering } },
      steerNodes: w.steerNodes,
      ...(!w.steered && id === s.activeCorner ? { rack: 0 } : {}),
    });
    if (w.steered && !s.settings[id].steered) fitSteeredAxle(id);
  },
  wireAssistFrom: (assist, rack) => {
    const s = get();
    if (!isRackId(rack) || !isAssistId(assist)) return;
    const sn = s.steerNodes ?? {};
    if (assist === MAIN_ASSIST) { set({ steerNodes: tidySteerNodes({ ...sn, mainFrom: rack }) }); return; }
    if (!sn.assists?.some((a) => a.id === assist)) return;
    set({ steerNodes: tidySteerNodes({ ...sn, assists: sn.assists.map((a) => (a.id === assist ? { ...a, from: rack } : a)) }) });
  },
  setSteerNodes: (sn) => set({ steerNodes: sn ? tidySteerNodes(sn) : undefined }),
  setSteerRackField: (id, key, text) => {
    const sn = get().steerNodes;
    if (!sn?.racks?.some((r) => r.id === id)) return;
    set({ steerNodes: { ...sn, racks: sn.racks.map((r) => (r.id === id ? { ...r, [key]: parseField(text, STEER_META[key].quantity, r[key]) } : r)) } });
  },
  setAssistField: (id, text) => {
    const sn = get().steerNodes;
    if (!sn?.assists?.some((a) => a.id === id)) return;
    set({ steerNodes: { ...sn, assists: sn.assists.map((a) => (a.id === id ? { ...a, assistPower: parseField(text, STEER_META.assistPower.quantity, a.assistPower) } : a)) } });
  },
  setAssistMode: (id, mode) => {
    if (id === MAIN_ASSIST) return get().setPowerSteeringMode(mode);
    const s = get();
    const sn = s.steerNodes;
    const was = sn?.assists?.find((a) => a.id === id);
    if (!sn || !was || was.mode === mode) return;
    const steerNodes = { ...sn, assists: sn.assists!.map((a) => (a.id === id ? { ...a, mode } : a)) };
    // The corners behind it stop steering when it goes Off (still wired) and steer again when it comes back.
    const settings = { ...s.settings };
    const back: CornerId[] = [];
    for (const c of CORNER_IDS) {
      if (sn.corners?.[c] !== id) continue;
      const steers = mode !== 'off';
      if (steers && !settings[c].steered) back.push(c);
      settings[c] = { ...settings[c], steered: steers, powerSteering: true };
    }
    set({ steerNodes, settings, ...(mode === 'off' && sn.corners?.[s.activeCorner] === id ? { rack: 0 } : {}) });
    for (const c of back) fitSteeredAxle(c);
  },
  setPowerSteeringMode: (mode) => {
    const s = get();
    const was = powerSteeringMode(s.nodeModes);
    if (mode === was) return;
    const { powerSteering: _, ...rest } = s.nodeModes ?? {};
    const nodeModes: NodeModes = mode === 'on' ? rest : { ...rest, powerSteering: mode };
    // The corners behind it stop steering when it goes Off (still wired: `powerSteering` kept) and steer again when it
    // comes back. (Going Off, a corner that doesn't steer loses a `powerSteering` left over from the round 21 axle copy.
    // W7: a corner wired to a node added isn't behind it.)
    const settings = { ...s.settings };
    const behind: CornerId[] = [];
    for (const id of CORNER_IDS) {
      if (s.steerNodes?.corners?.[id]) continue;
      const c = settings[id];
      if (was !== 'off' && mode === 'off') {
        if (c.steered && c.powerSteering !== false) { settings[id] = { ...c, steered: false, powerSteering: true }; behind.push(id); }
        else if (!c.steered && c.powerSteering) settings[id] = { ...c, powerSteering: false };
      } else if (was === 'off' && mode !== 'off' && !c.steered && c.powerSteering === true) {
        settings[id] = { ...c, steered: true };
        behind.push(id);
      }
    }
    set({ nodeModes, settings, ...(mode === 'off' && behind.includes(s.activeCorner) ? { rack: 0 } : {}) });
    if (was === 'off') for (const id of behind) fitSteeredAxle(id);
  },
  setDriveline: (dl) => {
    const s = get();
    set({ driveline: dl, settings: driveSettings(dl, s.settings).settings });
  },
  setBrakesMode: (mode) => {
    const { brakes: _b, ...rest } = get().nodeModes ?? {};
    setBrakeState(mode === 'off' ? { ...rest, brakes: 'off' } : rest, get().brakeLines);
  },
  setValveMode: (mode) => {
    const { valve: _v, ...rest } = get().nodeModes ?? {};
    setBrakeState(mode === 'on' ? rest : { ...rest, valve: mode }, get().brakeLines);
  },
  setHandbrakeMode: (mode) => {
    const { handbrake: _h, ...rest } = get().nodeModes ?? {};
    setBrakeState(mode === 'off' ? { ...rest, handbrake: 'off' } : rest, get().brakeLines);
  },
  wireBrake: (id, from) => {
    const s = get();
    const mount = brakeWiredOf(s, id) ?? 'outboard';
    const { lines, moved } = wireBrakeLines(s, id, from);
    // The corner's brake (wired or not), then the pressure as it reaches it.
    const settings = { ...s.settings, [id]: { ...s.settings[id], brake: from ? mount : 'none' } };
    const nm = s.nodeModes?.brakesWired?.[id] ? { ...s.nodeModes, brakesWired: Object.fromEntries(Object.entries(s.nodeModes.brakesWired).filter(([k]) => k !== id)) } : s.nodeModes;
    setBrakeState(nm, lines, settings);
    if (moved) s.notify(`${CORNER_NAMES[moved]} moved with it: an axle’s two brakes share one circuit, so both are on the same ${from && chainOf(s, from).valve ? 'proportioning valve output' : 'master cylinder'}.`, 'info');
  },
  wireHandbrake: (id, on) => set({ brakeLines: wireHandbrake(get(), id, on) }),
  setBrakeSplit: (fromHydraulics) => {
    const s = get();
    // (W8, on: each corner through a valve straight from that valve's master cylinder instead. Off: those straight from
    // the first back through its usual valve output; the others as they are.)
    // (W14: a corner on an ABS channel keeps it: the channel fed from the master cylinder instead, or back from its usual.)
    const { direct: _d, ...rest } = s.brakeLines ?? {};
    if (!fromHydraulics) {
      // (The first ABS module's channels fed straight from the first master cylinder: back on their usual.)
      const abs = rest.abs?.map((a) => (a.id === MAIN_ABS && a.inputs ? { ...a, inputs: Object.fromEntries(Object.entries(a.inputs).filter(([, x]) => x !== MAIN_MC)) } : a));
      settleLines(compactLines({ ...rest, ...(abs ? { abs } : {}) }));
      return;
    }
    let lines: BrakeLines = { ...(s.brakeLines ?? {}) };
    for (const c of CORNER_IDS) {
      const st = { ...s, brakeLines: lines };
      const src = brakeSource(st, c);
      const chain = chainOf(st, src);
      if (!chain.valve) continue;
      const p = parseSource(src);
      // (Through a valve and then the ABS channel: the channel from the master cylinder; else the corner straight from it.)
      lines = 'abs' in p ? putAbsInput(st, lines, p.abs, p.ch, chain.mc ?? MAIN_MC) : wireBrakeLines(st, c, chain.mc ?? MAIN_MC).lines ?? {};
    }
    settleLines(compactLines(lines));
  },
  wireLever: (id, mc, on) => set({ brakeLines: compactLines(wireLever(get(), id, mc, on)) }),
  wireValveFrom: (valve, from) => {
    const s = get();
    const v = valveOf(s, valve);
    // (W14: from a Pedal master cylinder or an ABS channel; a line has one valve and one ABS module.)
    if (!v || !sourceExists(s, from) || 'valve' in parseSource(from)) return;
    const no = feedRefusal(s, { valve }, from);
    if (no) { s.notify(no, 'warn'); return; }
    setBrakeState(s.nodeModes, { ...(s.brakeLines ?? {}), valves: putValve(s.brakeLines ?? {}, { ...v, from }) });
  },
  wireAbsInput: (module, ch, from) => {
    const s = get();
    const a = absOf(s, module);
    if (!a || ch >= channelsOf(a)) return;
    if (from) {
      if (!sourceExists(s, from) || 'abs' in parseSource(from)) return;
      const no = feedRefusal(s, { abs: module, ch }, from);
      if (no) { s.notify(no, 'warn'); return; }
    }
    const lines = putAbsInput(s, { ...(s.brakeLines ?? {}) }, module, ch, from);
    setBrakeState(s.nodeModes, compactLines(lines));
    // (An axle's two brakes share one circuit: say so when this channel's corners and their partners' no longer do.)
    const t = get();
    const split = (['front', 'rear'] as const).filter((axle) => {
      const [l, r] = axle === 'front' ? (['FL', 'FR'] as const) : (['RL', 'RR'] as const);
      if (!brakeWired(t, l) || !brakeWired(t, r)) return false;
      const cl = chainOf(t, brakeSource(t, l)), cr = chainOf(t, brakeSource(t, r));
      return (cl.mc !== cr.mc || cl.valve?.id !== cr.valve?.id || cl.valve?.out !== cr.valve?.out) && (cl.abs?.id === module || cr.abs?.id === module);
    });
    if (split.length) s.notify(`The ${split.join(' and ')} wheels are now on different circuits: the simulation brakes an axle as one, from its left wheel’s circuit. Feed both wheels’ channels the same way.`, 'warn');
  },
  setMcMode: (id, mode) => {
    if (id === MAIN_MC) return get().setBrakesMode(mode);
    if (id === MAIN_HANDBRAKE) return get().setHandbrakeMode(mode);
    const s = get();
    const m = mcOf(s, id);
    if (!m) return;
    const { off: _o, ...rest } = m;
    setBrakeState(s.nodeModes, { ...(s.brakeLines ?? {}), mcs: putMc(s.brakeLines ?? {}, mode === 'off' ? { ...rest, off: true } : rest) });
  },
  setValveNodeMode: (id, mode) => {
    if (id === MAIN_VALVE) return get().setValveMode(mode);
    const s = get();
    const v = valveOf(s, id);
    if (!v) return;
    const { mode: _m, ...rest } = v;
    setBrakeState(s.nodeModes, { ...(s.brakeLines ?? {}), valves: putValve(s.brakeLines ?? {}, mode === 'on' ? rest : { ...rest, mode }) });
  },
  setMcType: (id, type) => {
    const s = get();
    const m = mcOf(s, id);
    if (!m || m.type === type) return;
    // (Its levers' corners go with the old type; the first handbrake's list too.)
    const { corners: _c, ...rest } = m;
    let lines: BrakeLines = { ...(s.brakeLines ?? {}), mcs: putMc(s.brakeLines ?? {}, { ...rest, type }) };
    if (id === MAIN_HANDBRAKE) { const { handbrake: _h, ...l } = lines; lines = type === 'handbrake' ? l : { ...l, handbrake: [] }; }
    const unwired = settleLines(compactLines(lines));
    if (unwired.length) s.notify(`${unwired.map((c) => CORNER_NAMES[c]).join(', ')} no longer brake${unwired.length === 1 ? 's' : ''} on the pedal: ${unwired.length === 1 ? 'it was' : 'they were'} wired from it. Wire ${unwired.length === 1 ? 'it' : 'them'} from a pedal master cylinder or a valve.`, 'warn');
  },
  setValveOutputs: (id, outputs) => {
    const s = get();
    const v = valveOf(s, id);
    if (!v || v.outputs === outputs) return;
    const { shares: _s, ...rest } = v;
    const unwired = settleLines(compactLines({ ...(s.brakeLines ?? {}), valves: putValve(s.brakeLines ?? {}, { ...rest, outputs }) }));
    if (unwired.length) s.notify(`${unwired.map((c) => CORNER_NAMES[c]).join(', ')} ${unwired.length === 1 ? 'was' : 'were'} on an output the valve no longer has, and no longer brake${unwired.length === 1 ? 's' : ''}.`, 'warn');
  },
  setValveShare: (id, out, text) => {
    const s = get();
    const v = valveOf(s, id);
    const x = Number(text.replace(/%\s*$/, ''));
    if (!v || !Number.isFinite(x) || out >= v.outputs) return;
    const f = Math.max(0, Math.min(100, x));
    // (The first valve's two outputs: its first share is the car's Brake bias, as the one valve's was.)
    if (id === MAIN_VALVE && v.outputs === 2) {
      const bias = out === 0 ? f : 100 - f;
      const { shares: _s, ...rest } = v;
      set({ vehicle: { ...s.vehicle, brakeBias: { text: String(+bias.toFixed(2)), value: bias } }, ...(v.shares ? { brakeLines: { ...(s.brakeLines ?? {}), valves: putValve(s.brakeLines ?? {}, rest) } } : {}) });
      return;
    }
    const shares = [...(v.shares?.length === v.outputs ? v.shares : v.outputs === 1 ? [50] : Array.from({ length: v.outputs }, () => 100 / v.outputs))];
    shares[out] = f;
    if (v.outputs === 2) shares[1 - out] = 100 - f;
    set({ brakeLines: { ...(s.brakeLines ?? {}), valves: putValve(s.brakeLines ?? {}, { ...v, shares }) } });
  },
  setValveKind: (id, kind) => {
    const s = get();
    const v = valveOf(s, id);
    if (!v || (v.kind === 'knee') === (kind === 'knee')) return;
    const { kind: _k, ...rest } = v;
    setBrakeState(s.nodeModes, { ...(s.brakeLines ?? {}), valves: putValve(s.brakeLines ?? {}, kind === 'knee' ? { ...rest, kind: 'knee' } : rest) });
  },
  setValveKnee: (id, out, key, text) => {
    const s = get();
    const v = valveOf(s, id);
    const x = Number(text.replace(/\s*(bar|%)\s*$/, ''));
    if (!v || !Number.isFinite(x) || out >= v.outputs) return;
    const list = Array.from({ length: v.outputs }, (_, k) => (key === 'knee' ? kneeOf(v, k) : slopeOf(v, k)));
    list[out] = key === 'knee' ? Math.max(0, x) : Math.max(0, Math.min(100, x));
    set({ brakeLines: { ...(s.brakeLines ?? {}), valves: putValve(s.brakeLines ?? {}, { ...v, [key === 'knee' ? 'knees' : 'slopes']: list }) } });
  },
  setSteerBrakeFrom: (mc, text) => {
    const s = get();
    const m = mcOf(s, mc);
    const x = Number(text.replace(/%\s*$/, ''));
    if (!m || m.type !== 'steer' || !Number.isFinite(x)) return;
    const lines = s.brakeLines ?? {};
    set({ brakeLines: { ...lines, mcs: putMc(lines, { ...m, from: Math.max(0, Math.min(99, x)) }) } });
  },
  setSignals: (list) => {
    const s = get();
    const ids = new Set(list.map((n) => n.id));
    const lines = s.brakeLines;
    const gone = lines?.mcs?.some((m) => m.pull && !ids.has(m.pull));
    set({
      signals: list.length ? list : undefined,
      ...(gone ? { brakeLines: { ...lines, mcs: lines!.mcs!.map((m) => (m.pull && !ids.has(m.pull) ? (({ pull: _p, ...rest }) => rest)(m) : m)) } } : {}),
    });
  },
  wirePull: (mc, from) => {
    const s = get();
    const m = mcOf(s, mc);
    if (!m || m.type !== 'steer') return;
    const { pull: _p, ...rest } = m;
    const lines = s.brakeLines ?? {};
    set({ brakeLines: { ...lines, mcs: putMc(lines, from ? { ...rest, pull: from } : rest) } });
  },
  setAbsMode: (module, mode) => {
    const s = get();
    // (W14: On, Off — no pressure through it — or Bypass — the pressure passes, no anti-lock.)
    if (module === MAIN_ABS) {
      const { abs: _a, ...rest } = s.nodeModes ?? {};
      setBrakeState(mode === 'on' ? rest : { ...rest, abs: mode }, s.brakeLines);
      return;
    }
    const lines = s.brakeLines ?? {};
    const a = lines.abs?.find((x) => x.id === module);
    if (!a) return;
    const { mode: _o, ...rest } = a;
    setBrakeState(s.nodeModes, { ...lines, abs: putAbs(lines, mode === 'on' ? rest : { ...rest, mode }) });
  },
  setAbsChannels: (module, n) => {
    const s = get();
    const a = absOf(s, module);
    if (!a || channelsOf(a) === n) return;
    // (W14: the corners and valves on a channel no longer there go on the last one kept — 4 → 3: both rears on one,
    // select-low.)
    let lines: BrakeLines = { ...(s.brakeLines ?? {}) };
    const last = `${module}:${n - 1}`;
    const gone = (src: string) => { const p = parseSource(src); return 'abs' in p && p.abs === module && p.ch >= n; };
    const moved: CornerId[] = [];
    for (const c of CORNER_IDS) {
      const src = brakeSource({ ...s, brakeLines: lines }, c);
      if (gone(src)) { lines = { ...lines, pedal: { ...(lines.pedal ?? {}), [c]: last } }; moved.push(c); }
    }
    if (lines.valves) lines = { ...lines, valves: lines.valves.map((v) => (gone(v.from) ? { ...v, from: last } : v)) };
    const { mode: _m, ...spec } = a;
    const own = lines.abs?.find((x) => x.id === module);
    const inputs = spec.inputs ? Object.fromEntries(Object.entries(spec.inputs).filter(([k]) => Number(k) < n)) : undefined;
    // (The first's usual channels with n: its corners' lines back on them.)
    if (module === MAIN_ABS && lines.pedal) {
      const pedal = { ...lines.pedal };
      for (const c of CORNER_IDS) if (pedal[c] === `${MAIN_ABS}:${defaultCh(n, c)}`) delete pedal[c];
      lines = { ...lines, pedal };
    }
    lines = { ...lines, abs: putAbs(lines, { ...spec, ...(own?.mode ? { mode: own.mode } : {}), channels: n, ...(inputs ? { inputs } : {}) }) };
    settleLines(compactLines(lines));
    if (moved.length) s.notify(`${moved.map((c) => CORNER_NAMES[c]).join(', ')} moved onto channel ${n}: ${moved.length === 1 ? 'its' : 'their'} channel is gone.`, 'info');
  },
  addBrakePart: (kind) => {
    const s = get();
    const id = newBrakeId(s.brakeLines, kind);
    const lines = s.brakeLines ?? {};
    if (kind === 'mc') set({ brakeLines: { ...lines, mcs: putMc(lines, { id, type: 'pedal' }) } });
    else if (kind === 'abs') set({ brakeLines: { ...lines, abs: putAbs(lines, { id, channels: 1 }) } });
    else set({ brakeLines: { ...lines, valves: putValve(lines, { id, from: mcsOf(s).find((m) => m.type === 'pedal')?.id ?? MAIN_MC, outputs: 2 }) } });
    return id;
  },
  removeBrakePart: (id) => {
    const s = get();
    if (id === MAIN_MC || id === MAIN_HANDBRAKE || id === MAIN_VALVE || id === MAIN_ABS) return;
    const lines = s.brakeLines ?? {};
    // (W14: an ABS module added taken out of the lines: what its channels fed, fed from what fed them.)
    if (isAbsId(id)) {
      const a = absOf(s, id);
      const inOf = (src: string) => { const p = parseSource(src); return 'abs' in p && p.abs === id && a ? absInput(s, a, p.ch) : src; };
      let next: BrakeLines = { ...lines, abs: lines.abs?.filter((x) => x.id !== id) };
      const unwired: CornerId[] = [];
      for (const c of CORNER_IDS) {
        const src = brakeSource(s, c);
        if (inOf(src) === src) continue;
        const up = inOf(src);
        if (up) next = wireBrakeLines({ ...s, brakeLines: next }, c, up).lines ?? {}; else if (brakeWired(s, c)) unwired.push(c);
      }
      if (next.valves) next = { ...next, valves: next.valves.map((v) => ({ ...v, from: inOf(v.from) ?? MAIN_MC })) };
      const r = dropDangling({ ...s, brakeLines: next }, compactLines(next));
      setBrakeState(s.nodeModes, r.lines, s.settings, [...new Set([...unwired, ...r.unwired])]);
      return;
    }
    const pedal = Object.fromEntries(Object.entries(lines.pedal ?? {}).filter(([, src]) => !sourceGone(src, id)));
    // (The corners wired from it: taken off, no brake.)
    const gone = CORNER_IDS.filter((c) => brakeWired(s, c) && sourceGone(brakeSource(s, c), id));
    const next = compactLines({ ...lines, pedal: Object.keys(pedal).length ? pedal : undefined, mcs: lines.mcs?.filter((m) => m.id !== id), valves: lines.valves?.filter((v) => v.id !== id) });
    const r = dropDangling({ ...s, brakeLines: next }, next);
    setBrakeState(s.nodeModes, r.lines, s.settings, [...new Set([...gone, ...r.unwired])]);
  },
  setDualMc: (on) => {
    const s = get();
    if (on === dualOf(s)) return;
    const first = mcsOf(s).find((m) => m.type === 'pedal')?.id;
    if (!on) {
      // Every corner on another Pedal master cylinder (or a valve from one) back on the first's usual line.
      if (!first) return;
      const lines = { ...(s.brakeLines ?? {}) };
      const pedal = Object.fromEntries(Object.entries(lines.pedal ?? {}).filter(([, src]) => sourceMc(s, src) === first));
      const direct = (lines.direct ?? []).filter((c) => sourceMc(s, brakeSource(s, c)) === first);
      // (W14: an ABS channel fed from another: the first's channels back on their usual, an added one's from the first.)
      const abs = lines.abs?.map((a) => {
        if (!a.inputs) return a;
        const keep: [string, BrakeSource | null][] = [];
        for (const [k, x] of Object.entries(a.inputs)) {
          if (!x || sourceMc(s, x) === first) keep.push([k, x]);
          else if (a.id !== MAIN_ABS && first) keep.push([k, first]);
        }
        return { ...a, inputs: Object.fromEntries(keep) };
      });
      settleLines(compactLines({ ...lines, pedal: Object.keys(pedal).length ? pedal : undefined, direct, ...(abs ? { abs } : {}) }));
      return;
    }
    // A second Pedal one (the first added, or a new one) straight to the rears.
    let lines: BrakeLines = { ...(s.brakeLines ?? {}) };
    let second = mcsOf(s).find((m) => m.type === 'pedal' && m.id !== first)?.id;
    if (!second) { second = newBrakeId(lines, 'mc'); lines = { ...lines, mcs: putMc(lines, { id: second, type: 'pedal' }) }; }
    let st = { ...s, brakeLines: lines };
    for (const c of ['RL', 'RR'] as const) {
      if (!brakeWired(st, c)) continue;
      // (W14: a rear on an ABS channel keeps it, the channel fed from the second.)
      lines = feedCorner(st, lines, c, second);
      st = { ...st, brakeLines: lines };
    }
    settleLines(compactLines(lines));
  },
  setMeasureFrame: (mf) => set({ measureFrame: isDefaultFrame(mf) ? undefined : mf }),
  setPlacement: (target, p) => {
    const next = { ...get().placement };
    if (isDefaultPlacement(p, target, get().measureFrame?.mode)) delete next[target]; else next[target] = p;
    set({ placement: Object.keys(next).length ? next : undefined });
  },
  renameNode: (key, name) => {
    const names = { ...(get().nodeNames ?? {}) };
    const n = name.trim().slice(0, 60);
    if (n) names[key] = n; else delete names[key];
    set({ nodeNames: Object.keys(names).length ? names : undefined });
  },
  setVehicleField: (key, text) => {
    const v = get().vehicle;
    set({ vehicle: { ...v, [key]: parseField(text, VEHICLE_META[key].quantity, v[key]) } });
  },
  applyDesign: (design, fileName, savedModel, savedTests = null, base) => set({
    ...design, ...design.corners[rootOf(design.activeCorner, design.links)], bumpStopKind: design.corners[rootOf(design.activeCorner, design.links)].bumpStopKind, nodeLayout: design.nodeLayout, nodeModes: design.nodeModes, driveline: design.driveline, nodeNames: design.nodeNames, brakeLines: design.brakeLines, aeroParts: design.aeroParts, steerNodes: design.steerNodes, signals: design.signals, switches: design.switches, versions: design.versions, nodeGroups: design.nodeGroups, openCorners: design.openCorners, looseCorners: design.looseCorners, nodeColors: design.nodeColors, measureFrame: design.measureFrame, placement: design.placement, fileName, savedSnapshot: savedModel, savedTests, tireSizeError: null,
    // A kept base takes the opened design's tests (it's compared as a car; the tests are the work's).
    opened: base === 'keep' ? (get().opened ? { ...get().opened!, design: { ...get().opened!.design, tests: design.tests } } : { design, name: fileName, at: new Date().toISOString() })
      : base ? { design: base.design, name: fileName, at: base.at } : { design, name: fileName, at: new Date().toISOString() },
    travel: 0, rack: 0, loadFactor: 1, mode: 'kinematic', playing: false, playingSteer: false, steerRemoved: [],
    selection: null, measure: [], measureMode: false,
  }),
  markSaved: (fileName, model, tests) => set({ fileName, ...(model !== undefined ? { savedSnapshot: model } : {}), ...(tests !== undefined ? { savedTests: tests } : {}) }),
  notify: (text, kind = 'info', action) => set({ notice: { text, kind, ...(action ? { action } : {}) } }),
  setSuspensionKindFor: (id, kind) => {
    const prev = get().activeCorner;
    if (prev !== id) get().setActiveCorner(id);
    get().setSuspensionKind(kind);
    if (get().activeCorner !== prev) get().setActiveCorner(prev);
  },

  selection: null,
  leftTab: 'hardpoints',
  vehicleTab: 'vehicle',
  keyDimShown: null,
  roadGrade: 0,
  activeTestId: null,
  testView: null,
  rideView: null,
  gripView: null,
  spinView: null,
  loadView: null,
  vehicleSpeed: 0,
  updateTests: (fn) => set({ tests: fn(get().tests) }),
  roadBank: 0,
  wheelBumps: { FL: 0, FR: 0, RL: 0, RR: 0 },
  nudgeStep: 1,
  snapToGrid: true,
  gridSize: 1,
  interacting: false,
  measureMode: false,
  measure: [],

  // (The inputs follow what is picked: its Inspector, beside the view it was picked in.)
  select: (selection) => set(selection ? { selection, ...inspect(get()), customPick: null } : { selection, customPick: null }),
  customPick: null,
  previewGeometry: null,
  movePoints: (keys, delta) => {
    const geom = get().geom;
    const points = { ...geom.points };
    for (const k of new Set(keys)) {
      const [fx, fy, fz] = points[k];
      points[k] = fields(add(vec3(fx.value, fy.value, fz.value), delta));
    }
    set({ geom: { ...geom, points }, presetId: 'custom' });
  },
  setPointsAxis: (updates) => {
    const geom = get().geom;
    const points = { ...geom.points };
    for (const u of updates) {
      const triple = [...points[u.key]] as [Field, Field, Field];
      triple[u.axis] = field(u.value);
      points[u.key] = triple;
    }
    set({ geom: { ...geom, points }, presetId: 'custom' });
  },
  place: (to, from) => {
    const geom = from ?? get().geom, points = { ...geom.points }, scalars = { ...geom.scalars };
    for (const u of to.points) {
      const triple = [...points[u.key]] as [Field, Field, Field];
      triple[u.axis] = field(u.value);
      points[u.key] = triple;
    }
    if (to.camber !== undefined) scalars.staticCamber = field(Number(to.camber.toFixed(3)), 'angle');
    if (to.toe !== undefined) scalars.staticToe = field(Number(to.toe.toFixed(3)), 'angle');
    if (from || to.points.length || to.camber !== undefined || to.toe !== undefined) set({ geom: { ...geom, points, scalars }, presetId: 'custom' });
  },
  toggleSelectPoints: (keys) => {
    const sel = get().selection;
    const current = sel?.kind === 'point' ? [sel.id] : sel?.kind === 'points' ? sel.ids : sel?.kind === 'edge' ? [sel.a, sel.b] : [];
    const allIn = keys.every((k) => current.includes(k));
    const next = allIn ? current.filter((k) => !keys.includes(k)) : [...new Set([...current, ...keys])];
    set({
      selection: next.length === 0 ? null : next.length === 1 ? { kind: 'point', id: next[0]! } : { kind: 'points', ids: next },
      ...inspect(get()),
    });
  },
  movePoint: (key, delta) => {
    const geom = get().geom;
    const [fx, fy, fz] = geom.points[key];
    const moved = add(vec3(fx.value, fy.value, fz.value), delta);
    set({ geom: { ...geom, points: { ...geom.points, [key]: fields(moved) } }, presetId: 'custom' });
  },
  setPointAxis: (key, axis, value) => {
    const geom = get().geom;
    const triple = [...geom.points[key]] as [Field, Field, Field];
    triple[axis] = field(value);
    set({ geom: { ...geom, points: { ...geom.points, [key]: triple } }, presetId: 'custom' });
  },
  setArmDerived: (arm, which, text) => {
    const r = parseValue(text, which === 'length' ? 'length' : 'angle');
    if (!r.ok) return;
    const geom = get().geom;
    const g = toGeometry(geom);
    const a = g[arm];
    const next = which === 'length' ? setArmLength(a, r.value)
      : which === 'inclination' ? setPivotInclination(a, (r.value * Math.PI) / 180)
        : which === 'planAngle' ? setPivotPlanAngle(a, (r.value * Math.PI) / 180)
          : setArmFrontViewAngle(a, (r.value * Math.PI) / 180);
    const kF = arm === 'uca' ? 'ucaFwd' : 'lcaFwd';
    const kA = arm === 'uca' ? 'ucaAft' : 'lcaAft';
    set({ geom: { ...geom, points: { ...geom.points, [kF]: fields(next.fwd), [kA]: fields(next.aft) } }, presetId: 'custom' });
  },
  setDamperField: (key, text) => {
    const d = get().damper;
    set({ damper: { ...d, [key]: parseField(text, DAMPER_META[key].quantity, d[key]) } });
  },
  setSteerField: (key, text) => {
    const st = get().steer;
    set({ steer: { ...st, [key]: parseField(text, STEER_META[key].quantity, st[key]) } });
  },
  toggleMeasure: () => set({ measureMode: !get().measureMode, measure: [], vehicleMeasure: [] }),
  vehicleMeasure: [],
  addVehicleMeasure: (a) => {
    const m = get().vehicleMeasure;
    if (m.length === 1 && m[0] === a) { get().notify('That is the point you picked first: pick a different one to measure to.', 'warn'); return; }
    set({ vehicleMeasure: m.length >= 2 ? [a] : [...m, a] });
  },
  startMeasure: (ids) => set({ measureMode: true, measure: ids.slice(0, 2) }),
  lineMove: null,
  addMeasureAnchor: (a, at) => {
    const m = get().measure;
    if (m.length === 1) {
      // A measurement needs two different points: the same point (or another one at the same place) again is refused.
      const same = m[0] === a || (at && firstMeasurePos && Math.hypot(at.x - firstMeasurePos.x, at.y - firstMeasurePos.y, at.z - firstMeasurePos.z) < 0.01);
      if (same) { get().notify('That is the point you picked first: pick a different one to measure to.', 'warn'); return; }
    }
    if (m.length !== 1) firstMeasurePos = at ?? null;
    set({ measure: m.length >= 2 ? [a] : [...m, a] });
  },

  setSpringField: (key, text) => {
    const spring = get().spring;
    set({ spring: { ...spring, [key]: parseField(text, SPRING_META[key].quantity, spring[key]) } });
  },
  setDamperArm: (arm) => {
    const geom = get().geom;
    if (arm === geom.damperArm) return;
    const g = toGeometry(geom);
    // Move the coilover as a unit: the arm mount goes to the same relative spot on the other arm and
    // the chassis mount follows by the same amount, so the installed length and angle (and therefore
    // the damper stroke and bump-stop settings) stay valid. On the knuckle: a quarter of the way up from
    // the lower ball joint, 35 mm inboard; from the knuckle to an arm: 80 % of the way out.
    const from = geom.damperArm, bj = (a: 'uca' | 'lca') => g[a].out;
    const moved = from !== 'upright' && arm !== 'upright'
      ? transferArmPoint(g.damper!.armPoint, g[from], g[arm])
      : arm === 'upright'
        ? add(bj('lca'), vec3(0.25 * (bj('uca').x - bj('lca').x) - 35, 0.25 * (bj('uca').y - bj('lca').y), 0.25 * (bj('uca').z - bj('lca').z)))
        : (() => { const a = g[arm]; const f = vec3((a.fwd.x + a.aft.x) / 2, (a.fwd.y + a.aft.y) / 2, (a.fwd.z + a.aft.z) / 2); return vec3(f.x + 0.8 * (a.out.x - f.x), f.y + 0.8 * (a.out.y - f.y) + 5, f.z + 0.8 * (a.out.z - f.z) + 30); })();
    const shift = sub(moved, g.damper!.armPoint);
    const chassisMount = add(g.damper!.chassis, shift);
    const next: EditableGeometry = {
      ...geom, damperArm: arm,
      points: { ...geom.points, dmpArm: fields(moved), dmpChassis: fields(chassisMount) },
    };
    set({ geom: next, presetId: 'custom', spring: fittedSpring(next, get().spring) });
  },
  setSteerMechanism: (m) => {
    const s = get();
    const from = s.geom.steerMechanism ?? 'rack';
    if (from === m) return;
    s.updateDesigns('both', (d) => {
      const geom = { ...d.geom, steerMechanism: m };
      if (m !== 'centerLink') return { ...d, geom };
      // A center link: lay one out around the inner tie-rod joint the first time (or when its points are far from it).
      const v = (k: PointKey) => vec3(geom.points[k][0].value, geom.points[k][1].value, geom.points[k][2].value);
      const i = v('trInner');
      if (s.steerSaved.centerLink && Math.hypot(v('pitEnd').x - i.x, v('pitEnd').y - i.y, v('pitEnd').z - i.z) < 200) return { ...d, geom };
      const lay = centerLinkDefaults(i) as Record<'pitEnd' | 'idlPiv1' | 'idlPiv2' | 'idlEnd', [Field, Field, Field]>;
      const pe = vec3(lay.pitEnd[0].value, lay.pitEnd[1].value, lay.pitEnd[2].value);
      return { ...d, geom: { ...geom, points: { ...geom.points, ...lay, strPiv1: fields(vec3(pe.x, pe.y - 60, pe.z + 150)), strPiv2: fields(vec3(pe.x, pe.y + 90, pe.z + 150)) } } };
    });
    // The ratio and limit belong to the mechanism (mm vs degrees): keep the current ones with it and put
    // back the other mechanism's own (first time: typical values; arm 1 : 1 like ATV handlebars, ±40°).
    const f = (v: number) => ({ text: String(v), value: v });
    const keep = Object.fromEntries(MECH_STEER_KEYS.map((k) => [k, s.steer[k]])) as Record<MechSteerKey, Field>;
    const saved = s.steerSaved[m];
    const back = saved ?? { cFactor: f(m === 'arm' ? 360 : m === 'centerLink' ? 24 : 75), cFactorLock: f(0), rackLimit: f(m === 'rack' ? 30 : 40) };
    set({ steer: { ...get().steer, ...back }, steerSaved: { ...s.steerSaved, [from]: keep }, rack: 0 });
    const what = `${back.cFactor.value} ${angleInput(m) ? '°' : 'mm'}/rev, ±${back.rackLimit.value} ${angleInput(m) ? '°' : 'mm'}`;
    if (m === 'centerLink') { get().notify(`Pitman arm, idler arm and center link: the steering box turns the pitman arm (FL_Str_Piv1–2, its ball end FL_Pitman_End); the center link runs from it to the idler arm (FL_Idler_Piv1–2, FL_Idler_End) and carries the inner tie-rod joints. The input is the pitman's angle (°): ${saved ? 'your values are back' : 'typical values'} (${what}). Each corner sees the linkage mirrored, so left and right behave alike.`, 'info'); return; }
    get().notify(m === 'arm'
      ? `Steering arm / plate: the inner tie-rod joints swing about the arm's pivot axis (FL_Str_Piv1–2). The steering input is the arm angle (°): ${saved ? 'your arm values are back' : 'typical values'} (${what}). The rack's values are kept for switching back.`
      : `Rack: the steering input is rack travel (mm): ${saved ? 'your rack values are back' : 'typical values'} (${what}). The arm's values are kept for switching back.`, 'info');
  },
  setRackSide: (ahead) => {
    const geom = get().geom;
    if (rackAhead(geom) === ahead) return;
    try {
      const next = flipRackSide(geom);
      new DoubleWishbone(toGeometry(next)).design();
      set({ geom: next, presetId: 'custom' });
      get().notify(`Rack ${ahead ? 'ahead of' : 'behind'} the axle: the steering arm was mirrored through the steering axis (same Ackermann line); the rack now moves the other way for the same turn.`, 'info');
    } catch (err) { get().notify(`Can't move the rack: ${err instanceof Error ? err.message : String(err)}`, 'error'); }
  },
  setSpringLayout: (layout) => {
    const geom = get().geom;
    if (layoutOf(geom) === layout) return;
    if (layout === 'rocker' && !rockerAllowed(geom.kind ?? 'doubleWishbone')) { get().notify('A pushrod and rocker needs an arm or knuckle to push from (not a MacPherson strut or a rigid corner).', 'warn'); return; }
    const p = (k: PointKey) => vec3(geom.points[k][0].value, geom.points[k][1].value, geom.points[k][2].value);
    let next: EditableGeometry;
    if (layout === 'rocker') {
      // Pushrod from where the coilover's lower mount was, to a rocker near its top; the spring on the rocker.
      const body = (geom.kind ?? 'doubleWishbone') === 'doubleWishbone' ? geom.damperArm : geom.damperArm === 'upright' ? 'upright' : 'lca';
      const lay = rockerFromCoilover(p('dmpChassis'), p('dmpArm'), body);
      next = {
        ...geom, springLayout: 'rocker', pushrodOn: body,
        points: { ...geom.points, rkrPiv1: fields(lay.rocker.pivot1), rkrPiv2: fields(lay.rocker.pivot2), prArm: fields(lay.rocker.pushrodLower), prRkr: fields(lay.rocker.pushrodUpper), dmpChassis: fields(lay.damper.chassis), dmpArm: fields(lay.damper.armPoint) },
      };
    } else {
      // Back to a coilover: from the pushrod's lower end up to the rocker pivot.
      const lo = p('prArm'), a = p('rkrPiv1'), b = p('rkrPiv2');
      next = { ...geom, springLayout: 'coilover', damperArm: geom.pushrodOn ?? 'lca', points: { ...geom.points, dmpArm: fields(lo), dmpChassis: fields(vec3((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2)) } };
    }
    try { new DoubleWishbone(toGeometry(next)).design(); } catch (err) { get().notify(`Can't switch the spring layout: ${err instanceof Error ? err.message : String(err)}`, 'error'); return; }
    set({ geom: next, presetId: 'custom', spring: fittedSpring(next, get().spring) });
    get().notify(layout === 'rocker'
      ? 'Pushrod + rocker: the pushrod starts at the old coilover mount and runs to a rocker near its top (levers square to their links, 60 / 50 mm); the spring keeps its length on the rocker. Move the points to shape the motion ratio.'
      : 'Coilover: from the pushrod\'s lower end up to where the rocker pivot was.', 'info');
  },
  setCustom: (c) => set({ geom: { ...get().geom, custom: c }, presetId: 'custom' }),
  setBushing: (which, text) => {
    const g = get().geom;
    const b = g.bushing ?? { radial: field(5000, 'rate'), axial: field(1500, 'rate') };
    const f = parseField(text, 'rate', b[which]);
    if (!(f.value > 0)) { get().notify('Bushing stiffness must be above 0.', 'warn'); return; }
    set({ geom: { ...g, bushing: { ...b, [which]: f } }, presetId: 'custom' });
  },
  setSteeredAxle: (on) => {
    const s = get();
    const geom = s.geom;
    if (!isBeam(geom.kind) || !!geom.steeredAxle === on) return;
    let next: EditableGeometry = { ...geom, steeredAxle: on };
    if (on) next = { ...next, points: { ...geom.points, ...steeredAxlePoints(geom, s.vehicle.wheelbase.value) } };
    try { new DoubleWishbone(toGeometry(next)).design(); } catch (err) {
      get().notify(`Can't steer this axle: ${err instanceof Error ? err.message : String(err)}`, 'error');
      return;
    }
    set({ geom: next, presetId: 'custom' });
    if (on) get().notify('Steered axle: each wheel turns on a kingpin at the axle end (UCA_Out2 top, LCA_Out2 bottom). A cross tie rod joins the knuckle arms (TR_Out and its mirror), set behind the kingpins pointing at the rear axle (Ackermann), and a drag link runs from the steering (TR_In, moved by the rack) to the left arm. Its angle against the axle\'s links sets the bump steer.', 'info');
  },
  setCornerPoint: (id, key, v) => {
    const s = get();
    const root = rootOf(id, s.links);
    if (root === rootOf(s.activeCorner, s.links)) {
      set({ geom: { ...s.geom, points: { ...s.geom.points, [key]: fields(v) } }, presetId: 'custom' });
      return;
    }
    const c = s.corners[root];
    set({ corners: { ...s.corners, [root]: { ...c, geom: { ...c.geom, points: { ...c.geom.points, [key]: fields(v) } } } }, presetId: 'custom' });
  },
  setPushrodOn: (on) => {
    const geom = get().geom;
    if ((geom.pushrodOn ?? 'lca') === on) return;
    const g = toGeometry(geom);
    const lo = g.rocker?.pushrodLower;
    if (!lo) return;
    const from = geom.pushrodOn ?? 'lca';
    const moved = from !== 'upright' && on !== 'upright' ? transferArmPoint(lo, g[from as 'uca' | 'lca'], g[on]) : lo;
    set({ geom: { ...geom, pushrodOn: on, points: { ...geom.points, prArm: fields(moved) } }, presetId: 'custom' });
  },
  setDual: (on) => {
    const s = get(), g = s.geom, sc = g.scalars;
    if (on === !!g.dual) return;
    const w = mountedTireWidth(sc), rim = sc.rimWidth.value;
    // The second wheel and tire are unsprung with the first.
    const kg = tireWheelMass({ outer: sc.tireDiameter.value, width: sc.tireWidth.value, rim: sc.rimDiameter.value }, rim > 0 ? rim : undefined);
    const { dual: _d, ...one } = g;
    const mass = Math.max(1, s.spring.unsprungMass.value + (on ? kg : -kg));
    set({
      geom: on ? { ...g, dual: { spacing: field(usualDualSpacing(w)) } } : one,
      spring: { ...s.spring, unsprungMass: field(Number(mass.toFixed(1)), 'mass') }, presetId: 'custom',
    });
    s.notify(on
      ? `Two tires side by side, ${usualDualSpacing(w)} mm apart, either side of the hub’s face. About ${kg.toFixed(0)} kg for the second wheel and tire is added to the unsprung mass (the car’s own mass is left as you set it).`
      : `One tire. About ${kg.toFixed(0)} kg is taken off the unsprung mass.`, 'info');
  },
  setDualSpacing: (text) => {
    const g = get().geom;
    if (g.dual) set({ geom: { ...g, dual: { spacing: parseField(text, 'length', g.dual.spacing) } }, presetId: 'custom' });
  },
  setSecond: (what) => {
    const s = get();
    const geom = s.geom, had = secondOf(geom);
    if (what === null ? !geom.second : had?.what === what) return;
    if (what !== null && !secondAllowed(geom.kind)) { s.notify('A corner without suspension has nothing for a second spring or damper to work on.', 'warn'); return; }
    let next: EditableGeometry;
    if (what === null) { const { second: _s, ...rest } = geom; next = rest; }
    else if (geom.second) next = { ...geom, second: { ...geom.second, what } };
    else next = newSecond(geom, what, { rate: s.spring.springRate.value, bump: s.damper.bumpDamping.value, rebound: s.damper.reboundDamping.value });
    try { new DoubleWishbone(toGeometry(next)).design(); } catch (err) {
      s.notify(`Can't change it: ${err instanceof Error ? err.message : String(err)}`, 'error');
      return;
    }
    const sel = s.selection;
    const gone = what === null && (sel?.kind === 'component' ? sel.id === 'second' : sel?.kind === 'point' ? isSecondPoint(sel.id) : sel?.kind === 'points' ? sel.ids.some(isSecondPoint) : false);
    set({ geom: next, presetId: 'custom', spring: fittedSpring(next, s.spring), ...(gone ? { selection: null } : {}) });
    if (what !== null && !geom.second) {
      const arm = secondArms(next).find((a) => a.id === secondArm(next))?.label.toLowerCase();
      s.notify(`${what === 'coilover' ? 'A second spring and damper' : `A second ${what}`} added: from the frame to the ${arm}, with 30 % of the corner's own ${what === 'spring' ? 'rate' : what === 'damper' ? 'damping' : 'rate and damping'}${what === 'damper' ? '' : ', just touching at ride height, so the car stands as it did'}.`, 'info', { label: 'Select', run: () => get().select({ kind: 'component', id: 'second' }) });
    }
  },
  setSecondField: (key, text) => {
    const geom = get().geom;
    if (!geom.second) return;
    set({ geom: { ...geom, second: { ...geom.second, [key]: parseField(text, SECOND_META[key].quantity, geom.second[key]) } }, presetId: 'custom' });
  },
  setSecondArm: (arm) => {
    const s = get(), geom = s.geom;
    if (!geom.second || secondArm(geom) === arm || !secondArms(geom).some((a) => a.id === arm)) return;
    const next = { ...geom, second: { ...geom.second, arm } };
    try { new DoubleWishbone(toGeometry(next)).design(); } catch (err) { s.notify(`Can't move it there: ${err instanceof Error ? err.message : String(err)}`, 'error'); return; }
    set({ geom: next, presetId: 'custom', spring: fittedSpring(next, s.spring) });
    s.notify(`The second one's lower end is now on the ${secondArms(geom).find((a) => a.id === arm)!.label.toLowerCase()}, its point where it was: it may sit off that part.`, 'info', { label: 'Select', run: () => get().select({ kind: 'point', id: 'secArm' }) });
  },
  setSuspensionKind: (kind) => {
    if ((get().geom.kind ?? 'doubleWishbone') === kind) return;
    // A solid axle or twist beam belongs to one axle: if the rear shares the front's design, give this axle its own first.
    if ((isBeam(kind) || kind === 'twistBeam') && get().links.rearFromFront) get().setLink('rearFromFront', false);
    const geom = get().geom;
    const next = convertGeometry(geom, kind);
    try { new DoubleWishbone(toGeometry(next)).design(); } catch (err) {
      get().notify(`Can't switch to ${SUSPENSION_LABELS[kind]}: ${err instanceof Error ? err.message : String(err)}`, 'error');
      return;
    }
    set({ geom: next, presetId: 'custom', spring: fittedSpring(next, get().spring), selection: null });
    // A solid axle or twist beam spans the axle: its left and right corners share this design (the left
    // corner takes it first, so it isn't lost when the right one starts following the left).
    if (isOneAxle(kind)) {
      const s = get();
      const front = s.activeCorner === 'FL' || s.activeCorner === 'FR';
      const pair = front ? 'frontPair' : 'rearPair';
      if (!s.links[pair]) {
        const all = mergedCorners(s);
        set({ corners: { ...all, [rootOf(front ? 'FL' : 'RL', s.links)]: all[rootOf(s.activeCorner, s.links)] } });
        get().setLink(pair, true);
      }
    }
    // A steered corner gets a steered axle (a twist beam can't steer: said below).
    if (isBeam(kind) && get().settings[get().activeCorner].steered && !get().geom.steeredAxle) get().setSteeredAxle(true);
    // A twist beam's beam twists like an anti-roll bar: start from a typical stiffness if the axle has none.
    if (kind === 'twistBeam') {
      const axle = get().activeCorner === 'FL' || get().activeCorner === 'FR' ? 'front' : 'rear';
      const sh = get().shared[axle];
      if (sh.antiRollBar === 'none') { get().setShared(axle, { antiRollBar: 'wheelRate' }); get().setSharedField(axle, 'arbRate', '15'); }
    }
    // Steering: a type that can't steer (a twist beam) turns it off on its corners, remembered; choosing a
    // type that steers again offers to add it back.
    const st = get();
    const ids = CORNER_IDS.filter((c) => rootOf(c, st.links) === rootOf(st.activeCorner, st.links));
    let steerNote = '';
    let action: NoticeAction | undefined;
    if (!canSteer(kind)) {
      const off = ids.filter((c) => st.settings[c].steered);
      if (off.length) {
        set({
          settings: { ...st.settings, ...Object.fromEntries(off.map((c) => [c, { ...st.settings[c], steered: false }])) },
          steerRemoved: [...new Set([...st.steerRemoved, ...off])], rack: 0, playingSteer: false,
        });
        steerNote = `

Steering turned off for ${off.join(', ')}: a twist beam doesn't steer. Choosing a type that steers offers to add it back.`;
      }
    } else {
      const back = st.steerRemoved.filter((c) => ids.includes(c));
      if (back.length) {
        set({ steerRemoved: st.steerRemoved.filter((c) => !back.includes(c)) });
        steerNote = `

${back.join(', ')} steered before the twist beam turned it off. This type steers: add steering back?`;
        action = { label: `Add steering back (${back.join(', ')})`, run: () => { for (const c of back) get().setCornerSetting(c, 'steered', true); } };
      }
    }
    get().notify(`${SUSPENSION_LABELS[kind]}: ${kind === 'custom' ? 'edit its bodies and joints in the Linkage editor (Inspector, with nothing selected). It starts as a linkage that moves exactly as the corner did (its arms, links, strut and rocker as bodies and joints, the tie rod a rod from the steering); add bodies, hinges, ball joints and rods to build anything with one free motion.' : kind === 'twistBeam' ? 'each hub is fixed to its trailing arm, which swings about the line from its bushing to the beam\'s shear center (on the centerline); the beam\'s twist stiffness is this axle\'s anti-roll bar (Shared components; started at 15 N/mm at the wheel if there was none). Moving the shear center back adds roll camber and roll steer.' : kind === 'beamLeaf' ? 'a solid axle on leaf springs (left and right now share this design): set the front eye, the spring seat on the axle and the rear shackle; the spring rate is the leaf rate at the seat. Roll center ≈ the seat height.' : isBeam(kind) ? `one axle carries both wheels (left and right now share this design). Lower links run forward from the axle, ${kind === 'beam4' ? 'the upper links angle in to locate it sideways' : kind === 'beamWatts' ? 'one upper link in the middle and a Watt\'s linkage locate it (its pivot on the axle moves straight up and down: no sideways shift)' : 'one upper link in the middle and a Panhard rod locate it'}; coilovers sit on the axle. Move the link ends to shape it. Steered (Inspector → Steered axle): knuckles on kingpins at the axle ends.` : kind === 'singleArm' ? 'the knuckle now rides on the lower arm, turning on a kingpin from the lower to the upper ball joint\'s position (both on the arm); the arm swings on its frame pivots. Move the pivots along the car for a swing arm, across it for a trailing arm.' : kind === 'rigid' ? 'the wheel turns on a fixed kingpin through the ball joints\' positions; no spring or travel (only the tire gives).' : kind === 'macpherson' ? 'a strut was placed from the upright (top mount above the upper ball joint); adjust its points.' : kind === 'multilink' ? `each link now ends at its own point on the upright (moved 35 mm along the link: the same motion at ride height, nearly the same through travel); move them to shape the motion.${geom.kind === 'doubleWishbone' || !geom.kind ? ' The coilover now mounts on the upright (a multilink has no arm body), so check its motion ratio.' : ''}` : 'the links rejoin at one ball joint per arm.'}${steerNote}`, 'info', action);
  },
  fitSpring: () => {
    const s = get();
    const load = s.cornerLoadMode === 'vehicle' ? vehicleStaticLoads(s.vehicle, mergedCorners(s), s.links)[s.activeCorner] : undefined;
    set({ spring: fittedSpring(s.geom, s.spring, load) });
  },

  setTireField: (key, text) => {
    const tire = get().tire;
    set({ tire: { ...tire, [key]: parseField(text, TIRE_META[key].quantity, tire[key]) } });
  },
  applyTireSize: (text) => {
    const size = parseTireSize(text);
    if (!size) { set({ tireSizeText: text, tireSizeError: 'Unrecognized size (try 225/45R17, 31x10.50R15 or 20.5x7.0-13)' }); return; }
    const geom = get().geom;
    set({
      tireSizeText: text, tireSizeError: null, presetId: 'custom',
      geom: {
        ...geom,
        scalars: {
          ...geom.scalars,
          tireDiameter: field(size.outerDiameter), tireWidth: field(size.sectionWidth), rimDiameter: field(size.rimDiameter),
        },
      },
    });
  },
  loadPreset: (id) => {
    const geom = editableFromLayout(id);
    set({ presetId: id, geom, travel: 0, rack: 0, spring: fittedSpring(geom, get().spring) });
  },
  setPoint: (key, axis, text) => {
    const geom = get().geom;
    const triple = [...geom.points[key]] as [Field, Field, Field];
    triple[axis] = parseField(text, 'length', triple[axis]);
    set({ geom: { ...geom, points: { ...geom.points, [key]: triple } }, presetId: 'custom' });
  },
  setScalar: (key, text) => {
    const geom = get().geom;
    // (No rim width: the tire's measuring rim.)
    const f = key === 'rimWidth' && !text.trim() ? { text: '', value: NaN } : parseField(text, SCALAR_META[key].quantity, geom.scalars[key]);
    set({ geom: { ...geom, scalars: { ...geom.scalars, [key]: f } }, presetId: 'custom' });
  },
  set: (key, value) => set({ [key]: value } as Partial<AppState>),
  toggleVisibility: (key) => set({ visibility: { ...get().visibility, [key]: !get().visibility[key] } }),
  requestView: (view) => set({ cameraRequest: { view, nonce: get().cameraRequest.nonce + 1 } }),
  focusOn: (focus) => set({ focus, cameraRequest: { view: null, nonce: get().cameraRequest.nonce + 1 } }),
}));
