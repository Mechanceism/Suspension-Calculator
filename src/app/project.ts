/**
 * Project files: save / open / import / export a layout.
 *
 * Every file records `formatVersion` (the file layout) and `appVersion` (the app that wrote it).
 * On import, older files are upgraded step by step through MIGRATIONS; unknown or missing values
 * fall back to defaults and are reported as warnings, so files keep opening as variables change.
 *
 * Hardpoints and wheel scalars are keyed by their parameter names (FL_UCA_Fwd, RR_Whl_Camber…), the
 * same names planned for CAD parameters. Each value keeps the text the user typed ("5in") and its
 * base-unit value.
 *
 * Format history
 *   1  single corner (FL)
 *   2  four corners + links + per-corner settings + vehicle inputs (L6)
 *   3  brakes per corner, brake bias, shared components per axle (anti-roll bar, heave spring)
 *   4  drive mount per corner, drive split, locks
 *   5  optimizer setup per corner design (free coordinates + ranges, goals)
 *   6  vehicle optimizer setup, tire grip model, roll load factor (corner optimizer)
 *   7  held dimensions (Measure → set, hold at a travel or permanently)
 *   8  damping rates, ABS and differential per corner, test definitions, road inputs
 *   9  tire grip model = Magic Formula coefficients (the contact-patch model keeps its fields for the
 *      contact-area goal); a format-8 friction coefficient μ ≠ 1 scales the peak μ's
 *  10  ride over time (Phase B): body roll and pitch inertia, tire damping (vehicle inputs)
 *  11  two-stage dampers (mode, high-speed rates, knees), optimizer search settings
 *  12  tire model from a .tir file (its coefficients), when one is loaded
 *  13  rear tires: same as the front, simple, or their own .tir model
 *  14  setup wizard status (which values are the user's and which are estimates)
 *  15  wheel offset (ET: the hub point is the mounting face) and rim width per corner design
 *  16  aerodynamics (on / off, generic values, an imported aero model)
 *  17  handling over time: yaw inertia (vehicle input), "steered by a driver" per test
 *  18  suspension type per corner design (double wishbone, MacPherson, multilink) and the multilink's
 *      rear-link upright ends (FL_UCA_Out2, FL_LCA_Out2)
 *  19  spring layout per design (coilover, or pushrod / pullrod + rocker) and the rocker points
 *      (FL_Rkr_Piv1, FL_Rkr_Piv2, FL_PR_Arm, FL_PR_Rkr); the single-arm suspension type
 *  20  steering mechanism (rack, or steering arm / plate with its pivot FL_Str_Piv1–2) and the variable ratio
 *  21  brake hydraulics (pedal, master cylinders, calipers, pads, rotors; off by default)
 *  22  towing a trailer (static hitch forces; off by default)
 *  23  each steering mechanism keeps its own ratio and limit (the unused one is saved too)
 *  24  solid axle types (4-link, 3-link + Panhard rod: FL_PH_Chs, FL_PH_Axle)
 */
import pkg from '../../package.json';
import { readResults, type SavedResult } from './savedResults';
import { designFrameRail } from './frame';
import { rockerFromCoilover } from '../core/suspension/coilover';
import { SUSPENSION_KINDS, SUSPENSION_LABELS, isOneAxle, type SuspensionKind } from '../core/suspension/doubleWishbone';
import type { CustomLinkage, CustomJoint } from '../core/suspension/customLinkage';
import type { BumpStopKind } from '../core/suspension/spring';
import { TIRE_COMPOUNDS, type TireCompound } from '../core/tire/thermal';
import { parseValue, type Quantity } from '../core/units/units';
import { CORNER_IDS, isFront, type CornerId, type BrakeMount } from '../core/vehicle/vehicle';
import { DIM_MEASURES } from '../core/suspension/dimensions';
import { newSegment, newTestId, newFeature, OFF, defaultChecks, SLOW_BACK_MAX, ROUNDINGS, BROKEN_KINDS, type TestDesign, type TestSegment, type Rounding } from './tests';
import { CHECK_IDS, CHECK_META, laneShare, type CheckProfile } from '../core/tests/checks';
import { COURSE_KIND_IDS, type CourseKind } from '../core/tests/track';
import type { TirModel } from '../core/tire/tir';
import { parseAero, aeroV2Json, type AeroModel } from '../core/vehicle/aero';
import { DEFAULT_STYLE_VALUES, DRIFT_ENTRIES, type BrokenKind, type DriftEntry } from '../core/tests/segments';
import {
  baseDesign, mergedCorners, layoutOf, rootOf, POINT_KEYS, POINT_NAMES, SCALAR_KEYS, SCALAR_META, SPRING_KEYS, SPRING_META,
  DAMPER_KEYS, DAMPER_META, STEER_KEYS, STEER_META, MECH_STEER_KEYS, STEER_SYSTEM_KEYS, TIRE_KEYS, TIRE_META, VEHICLE_KEYS, VEHICLE_META,
  DEFAULT_LINKS, DEFAULT_SETTINGS, oneDiffPerAxle, SHARED_META, defaultShared, defaultOptimizerSetup, defaultVehicleOptimizerSetup, defaultGrip, GRIP_KEYS, GRIP_META,
  defaultTireGrip, defaultTires, MF_KEYS, MF_META, RIDE_KEYS, DAMPER_TWO_STAGE_KEYS, SETUP_STEPS, AERO_KEYS, AERO_META, defaultAero, AERO_PART_KEYS, type AeroPart, PT_KEYS, PT_META, defaultPowertrain, type PowertrainSettings, BRAKE_KEYS, BRAKE_META, FADE_KEYS, FADE_META, BRAKE_MORE_KEYS, BRAKE_MORE_META, SHIMMY_KEYS, SHIMMY_META, defaultShimmy, defaultBrakes, TOW_KEYS, TOW_META, defaultTow,
  type VehicleOptimizerSetup, DEFAULT_WAY_CHECK, type WayCheck, type WayCheckSettings, type HeldDimension, newDimId, loopInUse, type LoopSettings, DEFAULT_SEARCH_BATCH, DEFAULT_RATE_BATCH, DEFAULT_GOAL_RATE, DEFAULT_FLAT_STOP, DEFAULT_LEARN_POOL, DEFAULT_SCREEN_FULL, DEFAULT_WIDE_FULL, DEFAULT_STARTS,
  type OptimizerSetup, type GoalSetting,
  type DesignState, type CornerDesign, type Field, type CornerLinks, type CornerSettings, type SharedDesign, type Axle, centerLinkDefaults, type DamperCurveText,
  type NodeModes, type NodeMode,
} from './store';

import { KEY_DIMS } from '../core/optimize/keyDims';
import { strengthToJson, readStrength } from '../core/suspension/strength';
import { readLearning } from '../core/optimize/heldLearning';
import { LOWER_LIMIT_GOALS, GOAL_KINDS, WANTS, type GoalKind, type Want } from '../core/optimize/corner';
import { VEHICLE_GOAL_KINDS } from '../core/optimize/vehicle';
import { LIST_KINDS, newRow, listKindOfCorner, isScoped, withEveryGoal, TEST_KINDS, type GoalRow, type ListKind } from './goalList';
import { LIMIT_KINDS, newLimit, defaultLimits, withEveryLimit, USUAL_KINDS, type LimitRow } from './limitList';
import { checkDriveline, matchesSettings, type Driveline, type MotorSpec } from './driveline';
import { torqueReactionOf, DEFAULT_FINAL_DRIVE } from './torqueReaction';
import { mcsOf, valvesOf, isMcId, isValveId, isAbsId, dualOf, MC_TYPES, MAIN_MC, MAIN_HANDBRAKE, type BrakeLines, type McSpec, type ValveSpec, type AbsSpec } from './brakeLines';
import { tidySteerNodes, MAIN_RACK, type SteerNodes, type SteerRackSpec, type AssistSpec } from './steerNodes';
import { readSignals, isSignalId, type SignalNodeSpec } from './signalNodes';
import { readSwitches, type SwitchSpec } from './nodes/switches';
import { readVersions, type PartVersions } from './nodes/versions';
import { readGroups, type NodeGroupSpec } from './nodes/nodeGroups';
import { readOpenCorners } from './nodes/cornerExpand';
import { readNodeColors } from './nodes/nodeColors';
import { readMeasureFrame, isDefaultFrame, type MeasureFrame } from './measureFrame';
import { readPlacement, type Placement, type PlaceTarget } from './placement';
import { SECOND_KEYS, SECOND_META, newSecond, type EditableSecond } from './second';
import { isTireId, tidyTires, type TireSpec } from './tireNodes';

export const FILE_FORMAT = 'suspension-calculator-project';
export const FORMAT_VERSION = 100;
export const APP_VERSION: string = pkg.version;

type FieldJson = { text: string; value: number };
/** A .tir model in a file: its coefficients by name. */
type TirJson = { name: string; fittyp: number; version: '6.1' | '5.2'; fnomin: number; nompres: number; p: Record<string, number> };
type Json = Record<string, unknown>;

/** Parameter name for a corner: FL_UCA_Fwd → RR_UCA_Fwd. */
export const cornerParam = (id: CornerId, flName: string) => flName.replace(/^FL_/, `${id}_`);

export interface CornerJson {
  type: SuspensionKind;
  points: Record<string, { x: FieldJson; y: FieldJson; z: FieldJson }>;
  scalars: Record<string, FieldJson>;
  damperArm: 'lca' | 'uca' | 'upright';
  springLayout?: 'coilover' | 'rocker';
  pushrodOn?: 'lca' | 'uca' | 'upright';
  steerMechanism?: 'rack' | 'arm' | 'centerLink';
  /** Arm pivot bushings (format 32), N/mm. */
  bushing?: { radial: FieldJson; axial: FieldJson };
  /** Solid axle: steered (format 28). */
  steeredAxle?: boolean;
  /** Custom linkage (format 27; mm). */
  custom?: unknown;
  spring: Record<string, FieldJson>;
  damper: { fields: Record<string, FieldJson>; bumpStop: boolean; bumpStopKind?: BumpStopKind; mode?: 'linear' | 'twoStage' | 'curve'; curve?: DamperCurveText };
  tire: { model: DesignState['tireModel']; volumeChange: boolean; sizeText: string; fields: Record<string, FieldJson> };
}

export interface ProjectFile {
  format: typeof FILE_FORMAT;
  formatVersion: number;
  appVersion: string;
  name: string;
  savedAt: string;
  /** Base units the `value`s are stored in. */
  units: Record<'length' | 'angle' | 'force' | 'pressure' | 'mass' | 'rate', string>;
  corners: Record<CornerId, CornerJson>;
  links: CornerLinks;
  settings: Record<CornerId, CornerSettings>;
  activeCorner: CornerId;
  vehicle: { fields: Record<string, FieldJson>; autoPreload: boolean; cornerLoadMode: 'vehicle' | 'manual' };
  steering: Record<string, FieldJson>;
  /** The other steering mechanism's own ratio and limit (format 23). */
  steeringSaved?: Record<string, Record<string, FieldJson>>;
  /** Format 30: a measured steering ratio ('steering-wheel °, input' per line). */
  steeringCurve?: string;
  motion: { droop: number; bump: number; driver: DesignState['driver'] };
  shared: Record<Axle, {
    antiRollBar: SharedDesign['antiRollBar']; heaveSpring: SharedDesign['heaveSpring'];
    fields: Record<string, FieldJson>; dropLink: { x: FieldJson; y: FieldJson; z: FieldJson };
    /** Format 29: what the drop link is fixed to. */
    dropLinkOn?: 'lca' | 'uca' | 'upright' | 'rocker';
    /** Round 17, R11a: the bar's geometry (its pivot on the chassis and its arm's tip). */
    barEnds?: { pivot: { x: FieldJson; y: FieldJson; z: FieldJson }; tip: { x: FieldJson; y: FieldJson; z: FieldJson } };
  }>;
  /** Round 17, R11c: links between corners on different axles. */
  cornerLinks?: { id: string; a: CornerId; b: CornerId; mode: 'sum' | 'difference'; rate: FieldJson; bump: FieldJson; rebound: FieldJson }[];
  /** Locked values (keys as in locks.ts). */
  locks: string[];
  /** Format 37: which locks the setup wizard set (lock key → wizard step). */
  wizardLocks?: Record<string, string>;
  /** Optimizer setup per corner design (root corner). */
  optimizer: Partial<Record<CornerId, OptimizerJson>>;
  vehicleOptimizer: {
    ranges: Record<string, { lo: FieldJson; hi: FieldJson }>;
    /** Format 67: the one goal list (before: a record of the whole-car goals by kind). */
    goals: GoalRowJson[] | Record<string, GoalJson>;
    lateralG: FieldJson; brakingG: FieldJson; accelG: FieldJson; keepClose: FieldJson; caseSource?: string; starts?: number;
    combinedLatG?: FieldJson; combinedBrakeG?: FieldJson; exitLatG?: FieldJson; exitAccelG?: FieldJson; caseWeights?: Record<string, number>;
    /** The limits (format 96; before it `bounds`, one a characteristic) and asking at them. */
    limits?: LimitRowJson[]; askLimits?: boolean; wayCheck?: WayCheckSettings;
    /** Round 12, N6 (format 62): the optimize loop's settings. */
    loop?: LoopSettings;
  };
  /** Contact-patch pressure model (contact-area goal). */
  grip: Record<string, FieldJson>;
  /**
   * Format 89 (round 24, W13): the tires as Tire model nodes — each its corners, its simple coefficients, its .tir
   * model (null: the simple one) and its grip against temperature. (Before: `tireGrip`, `tireFile`, `tireFileRear`,
   * `tireFileCorners` and `tireCompound`, made into nodes on reading.)
   */
  tires?: { id: string; corners: string[]; grip?: Record<string, FieldJson>; file: TirJson | null; compound?: TireCompound }[];
  /** Tire grip model: Magic Formula coefficients (format 9; before format 89). */
  tireGrip?: Record<string, FieldJson>;
  /** Tire model loaded from a .tir file (format 12; before format 89): its coefficients, by name. */
  tireFile?: TirJson | null;
  /** Aerodynamics (format 16). */
  aero?: { on: boolean; fields: Record<string, FieldJson>; file: AeroModel | null };
  /** Static ride height (format 48): set or not, front / rear (mm). */
  rideHeight?: { on: boolean; front: FieldJson; rear: FieldJson; offset?: FieldJson; corners?: Record<string, FieldJson> };
  /** Format 56 (round 9, K2): each design's upper frame width linked to its lower (same / offset). */
  frameLinks?: Record<string, { kind: 'same' | 'offset'; offset: FieldJson }>;
  /** Format 57 (round 9, K3): the key dimensions added on the Key dimensions page (range keys). */
  keyDims?: string[];
  /** Powertrain (format 45): none / electric / gas and its values; format 92 (round 31, R1): its torque reaction and how it sits. */
  powertrain?: { kind: 'none' | 'electric' | 'gas'; fields: Record<string, FieldJson>; layout?: PtLayoutJson };
  brakes?: {
    /** `useBias` (before format 82): the bias from the hydraulics — now the brakes wired straight from the master cylinder (`brakeLines`). */
    on: boolean; dualMc: boolean; useBias?: boolean; fields: Record<string, FieldJson>; fade?: { on: boolean; fields: Record<string, FieldJson> };
    /** Format 53: brake-based traction control. */
    tc?: boolean;
    /** Format 39: drums, wheel room, detailed hydraulics, the ladder's reserve and permissions. */
    more?: { drumF: boolean; drumR: boolean; detail: boolean; allowDiscF: boolean; allowDiscR: boolean; fields: Record<string, FieldJson> };
  };
  tow?: { on: boolean; fields: Record<string, FieldJson> };
  /** Format 41: shimmy inputs. */
  shimmy?: { check: boolean; handsOn: boolean; fields: Record<string, FieldJson> };
  /** Format 72 (before format 89): each axle's tires' grip against temperature (absent: 'none', the grip as given). */
  tireCompound?: { front: TireCompound; rear: TireCompound };
  /** Format 78: the parts' strengths (absent: the estimates, at a factor of 1.5, left and right linked). */
  strength?: Record<string, unknown>;
  /** Format 79 (round 24): where nodes were dragged in the node view, `level/node id` → [x, y] (absent: the layout's). */
  nodeLayout?: Record<string, [number, number]>;
  /** Format 80 (round 24, W3): the nodes not On, e.g. `{ powerSteering: 'bypass' }` (absent: all On). */
  nodeModes?: NodeModes;
  /**
   * Format 81 (round 24, W4): the drive as wired (absent: as the corners' settings make it). Format 83 (W6): the motors
   * added, each its wires and engine.
   */
  driveline?: Omit<Driveline, 'motors'> & { motors?: { id: string; to: string[]; pt: { kind: 'none' | 'electric' | 'gas'; fields: Record<string, FieldJson>; layout?: PtLayoutJson } }[] };
  /** Format 81: the names given nodes, `level/node id` → name. */
  nodeNames?: Record<string, string>;
  /** Format 83 (round 24, W6): the aero parts added in the node view, each On or Off with its areas. */
  aeroParts?: { id: string; on: boolean; fields: Record<string, FieldJson>; filePart?: string }[];
  /**
   * Format 84 (round 24, W7): the Steering nodes added (each its ratio and limit), the Power steering nodes added (each
   * the Steering node it's wired from, its mode and power), the corners wired to them, and the Steering node the first
   * Power steering node is wired from.
   */
  steerNodes?: {
    racks?: { id: string; fields: Record<string, FieldJson> }[];
    assists?: { id: string; from: string; mode: string; fields: Record<string, FieldJson> }[];
    corners?: Partial<Record<CornerId, string>>;
    mainFrom?: string;
  };
  /** Format 82 (round 24, W5): the brakes as wired — the corners straight from the master cylinder, the handbrake's. */
  brakeLines?: BrakeLines;
  /** W11: the signal and logic nodes (format 88). */
  signals?: SignalNodeSpec[];
  /** Format 93 (round 38): the Switch nodes, the nodes' versions and the user's node groups (absent: none). */
  switches?: SwitchSpec[];
  versions?: PartVersions[];
  nodeGroups?: NodeGroupSpec[];
  /** The corners expanded in the car's nodes (absent: none). */
  openCorners?: CornerId[];
  /** Those of them ungrouped, and the colors given to nodes (absent: none). */
  looseCorners?: CornerId[];
  nodeColors?: Record<string, string>;
  /** Round 25, Z2: what the points are measured from (absent: the tool's own frame). */
  measureFrame?: MeasureFrame;
  /** Round 27, P1: where the car sits in Fusion and Blender (absent: each one's default). */
  placement?: Partial<Record<PlaceTarget, Placement>>;
  /** Setup wizard status per step (format 14). */
  setupStatus?: Record<string, 'entered' | 'estimated'>;
  /** What the car is for (format 47). */
  useCase?: string;
  /** Rear tires (format 13; before format 89): null = same as the front, 'simple', or their own .tir model. */
  tireFileRear?: TirJson | 'simple' | null;
  /** A corner's own grip model (format 68; before format 89): its own .tir model or 'simple'; a corner not listed uses its axle's. */
  tireFileCorners?: Record<string, TirJson | 'simple'>;
  /** Tests (chains of segments). */
  tests?: unknown[];
  /** Held dimensions (points named per corner, e.g. FL_UCA_Fwd). */
  /** Format 58 (round 9, K4): role (find / watch; absent = held), key (on the Key dimensions page), lo / hi (Find). */
  dimensions: { root: CornerId; a: string; b: string; measure: string; value: number; travel: number | null; role?: 'find' | 'watch'; key?: boolean; lo?: number; hi?: number }[];
  presetId?: string;
  /** A model-and-tests file: its tests' last results (scores only; savedResults.ts), by test id. */
  results?: Record<string, SavedResult>;
  /**
   * Format 59 (round 10, L4l fix): the base vehicle — the model the project started from (as first opened, started
   * or imported), a model-only project file of its own; its savedAt is when that was. Absent when it is the model
   * itself (nothing changed yet) or for files from before format 59.
   */
  base?: Record<string, unknown>;
}

interface OptimizerJson {
  ranges: Record<string, { lo: FieldJson; hi: FieldJson }>;
  /** Before format 67: the design's Corner goals (now rows of the one list). */
  goals?: Record<string, GoalJson>;
  rollAngle: FieldJson; rackCheck: FieldJson; keepClose: FieldJson; rollLoadFactor: FieldJson; starts?: number;
  lengthRanges?: Record<string, { lo: FieldJson; hi: FieldJson }>;
}

const fj = (f: Field): FieldJson => ({ text: f.text, value: f.value });
const mapFields = <K extends string>(keys: readonly K[], rec: Record<K, Field>) =>
  Object.fromEntries(keys.map((k) => [k, fj(rec[k])])) as Record<string, FieldJson>;

function cornerToJson(id: CornerId, c: CornerDesign): CornerJson {
  return {
    type: c.geom.kind ?? 'doubleWishbone',
    points: Object.fromEntries(POINT_KEYS.map((k) => {
      const [x, y, z] = c.geom.points[k];
      return [cornerParam(id, POINT_NAMES[k]), { x: fj(x), y: fj(y), z: fj(z) }];
    })),
    scalars: Object.fromEntries(SCALAR_KEYS.map((k) => [cornerParam(id, SCALAR_META[k].name), fj(c.geom.scalars[k])])),
    damperArm: c.geom.damperArm,
    springLayout: layoutOf(c.geom), pushrodOn: c.geom.pushrodOn ?? 'lca', steerMechanism: c.geom.steerMechanism ?? 'rack',
    ...(c.geom.steeredAxle ? { steeredAxle: true } : {}),
    ...(c.geom.bushing ? { bushing: { radial: fj(c.geom.bushing.radial), axial: fj(c.geom.bushing.axial) } } : {}),
    ...(c.geom.custom ? { custom: JSON.parse(JSON.stringify(c.geom.custom)) as unknown } : {}),
    ...(c.geom.second ? { second: { what: c.geom.second.what, arm: c.geom.second.arm, fields: mapFields(SECOND_KEYS, c.geom.second) } } : {}),
    ...(c.geom.dual ? { dual: { spacing: fj(c.geom.dual.spacing) } } : {}),
    spring: mapFields(SPRING_KEYS, c.spring),
    damper: { fields: mapFields(DAMPER_KEYS, c.damper), bumpStop: c.bumpStop, ...(c.bumpStopKind && c.bumpStopKind !== 'elastic' ? { bumpStopKind: c.bumpStopKind } : {}), mode: c.damperMode, ...(c.damperCurve ? { curve: c.damperCurve } : {}) },
    tire: { model: c.tireModel, volumeChange: c.volumeChange, sizeText: c.tireSizeText, fields: mapFields(TIRE_KEYS, c.tire) },
  };
}

export function serializeProject(d: DesignState, name: string, include: { tests: boolean; results?: Record<string, SavedResult>; base?: { design: DesignState; at: string } | null } = { tests: true }): ProjectFile {
  const corners = mergedCorners(d);
  const base = include.base && modelSnapshot(include.base.design) !== modelSnapshot(d)
    ? { ...(serializeProject(include.base.design, name, { tests: false }) as unknown as Record<string, unknown>), savedAt: include.base.at }
    : null;
  return {
    format: FILE_FORMAT,
    formatVersion: FORMAT_VERSION,
    appVersion: APP_VERSION,
    name,
    savedAt: new Date().toISOString(),
    units: { length: 'mm', angle: 'deg', force: 'N', pressure: 'kPa', mass: 'kg', rate: 'N/mm' },
    corners: Object.fromEntries(CORNER_IDS.map((id) => [id, cornerToJson(id, corners[id])])) as Record<CornerId, CornerJson>,
    links: { ...d.links },
    settings: structuredClone(d.settings),
    activeCorner: d.activeCorner,
    vehicle: { fields: mapFields(VEHICLE_KEYS, d.vehicle), autoPreload: d.autoPreload, cornerLoadMode: d.cornerLoadMode },
    steering: mapFields(STEER_KEYS, d.steer),
    steeringSaved: Object.fromEntries(Object.entries(d.steerSaved).map(([m, rec]) => [m, mapFields(MECH_STEER_KEYS, rec!)])),
    ...(d.steerCurve ? { steeringCurve: d.steerCurve } : {}),
    motion: { droop: d.droop, bump: d.bump, driver: d.driver },
    shared: Object.fromEntries((['front', 'rear'] as const).map((a) => {
      const sh = d.shared[a];
      return [a, {
        antiRollBar: sh.antiRollBar, heaveSpring: sh.heaveSpring,
        fields: { arbRate: fj(sh.arbRate), barRate: fj(sh.barRate), lever: fj(sh.lever), heaveRate: fj(sh.heaveRate), monoBump: fj(sh.monoBump), monoRebound: fj(sh.monoRebound) },
        dropLink: { x: fj(sh.dropLink[0]), y: fj(sh.dropLink[1]), z: fj(sh.dropLink[2]) },
        ...(sh.dropLinkOn && sh.dropLinkOn !== 'lca' ? { dropLinkOn: sh.dropLinkOn } : {}),
        ...(sh.barEnds ? { barEnds: {
          pivot: { x: fj(sh.barEnds.pivot[0]), y: fj(sh.barEnds.pivot[1]), z: fj(sh.barEnds.pivot[2]) },
          tip: { x: fj(sh.barEnds.tip[0]), y: fj(sh.barEnds.tip[1]), z: fj(sh.barEnds.tip[2]) },
        } } : {}),
      }];
    })) as unknown as ProjectFile['shared'],
    ...(d.cornerLinks?.length ? { cornerLinks: d.cornerLinks.map((l) => ({ id: l.id, a: l.a, b: l.b, mode: l.mode, rate: fj(l.rate), bump: fj(l.bump), rebound: fj(l.rebound) })) } : {}),
    locks: Object.keys(d.locks).sort(),
    wizardLocks: Object.fromEntries(Object.entries(d.wizardLocks).filter(([k]) => d.locks[k]).sort(([a], [b]) => a.localeCompare(b))),
    optimizer: Object.fromEntries(Object.entries(d.optimizer).filter(([, o]) => o).map(([id, o]) => [id, {
      ranges: Object.fromEntries(Object.entries(o!.ranges).map(([k, r]) => [k, { lo: fj(r.lo), hi: fj(r.hi) }])),
      rollAngle: fj(o!.rollAngle), rackCheck: fj(o!.rackCheck), keepClose: fj(o!.keepClose), rollLoadFactor: fj(o!.rollLoadFactor),
      ...(o!.starts && o!.starts > 1 ? { starts: o!.starts } : {}),
      ...(o!.lengthRanges ? { lengthRanges: Object.fromEntries(Object.entries(o!.lengthRanges).map(([k, r]) => [k, { lo: fj(r!.lo), hi: fj(r!.hi) }])) } : {}),
    }])),
    vehicleOptimizer: {
      ranges: Object.fromEntries(Object.entries(d.vehicleOptimizer.ranges).map(([k, r]) => [k, { lo: fj(r.lo), hi: fj(r.hi) }])),
      goals: d.vehicleOptimizer.goals.map(rowJson),
      lateralG: fj(d.vehicleOptimizer.lateralG), brakingG: fj(d.vehicleOptimizer.brakingG),
      accelG: fj(d.vehicleOptimizer.accelG), keepClose: fj(d.vehicleOptimizer.keepClose),
      ...(d.vehicleOptimizer.caseSource ? { caseSource: d.vehicleOptimizer.caseSource } : {}),
      ...(d.vehicleOptimizer.starts && d.vehicleOptimizer.starts > 1 ? { starts: d.vehicleOptimizer.starts } : {}),
      ...(d.vehicleOptimizer.combinedLatG ? { combinedLatG: fj(d.vehicleOptimizer.combinedLatG) } : {}),
      ...(d.vehicleOptimizer.combinedBrakeG ? { combinedBrakeG: fj(d.vehicleOptimizer.combinedBrakeG) } : {}),
      ...(d.vehicleOptimizer.exitLatG ? { exitLatG: fj(d.vehicleOptimizer.exitLatG) } : {}),
      ...(d.vehicleOptimizer.exitAccelG ? { exitAccelG: fj(d.vehicleOptimizer.exitAccelG) } : {}),
      ...(d.vehicleOptimizer.caseWeights ? { caseWeights: { ...d.vehicleOptimizer.caseWeights } } : {}),
      limits: d.vehicleOptimizer.limits.map(limitJson),
      askLimits: d.vehicleOptimizer.askLimits !== false,
      ...(d.vehicleOptimizer.wayCheck ? { wayCheck: { ...d.vehicleOptimizer.wayCheck } } : {}),
      ...loopJson(d.vehicleOptimizer.loop ?? loopInUse.get()),
      ...(d.vehicleOptimizer.heldLearning ? { heldLearning: JSON.parse(JSON.stringify(d.vehicleOptimizer.heldLearning)) as unknown } : {}),
    },
    grip: mapFields(GRIP_KEYS, d.grip),
    // (Format 89, W13: the Tire model nodes.)
    tires: d.tires.map((t) => ({ id: t.id, corners: [...t.corners], grip: mapFields(MF_KEYS, t.grip), file: t.file ? tirJson(t.file) : null, ...(t.compound !== 'none' ? { compound: t.compound } : {}) })),
    setupStatus: { ...d.setupStatus },
    ...(d.useCase ? { useCase: d.useCase } : {}),
    // (Round 30, A3: a version 2 model as its file, which the importer reads back.)
    aero: { on: d.aero.on, fields: mapFields(AERO_KEYS, d.aero), file: d.aero.file ? (aeroV2Json(d.aero.file) ?? JSON.parse(JSON.stringify(d.aero.file))) as AeroModel : null },
    powertrain: { kind: d.powertrain.kind, fields: mapFields(PT_KEYS, d.powertrain), ...ptLayoutJson(d.powertrain) },
    rideHeight: { on: d.rideHeight.on, front: { ...d.rideHeight.front }, rear: { ...d.rideHeight.rear }, offset: { ...d.rideHeight.offset }, ...(Object.keys(d.rideHeight.corners ?? {}).length ? { corners: Object.fromEntries(Object.entries(d.rideHeight.corners!).map(([k, f]) => [k, { ...f! }])) } : {}) },
    frameLinks: Object.fromEntries(Object.entries(d.frameLinks).filter(([, l]) => l).map(([k, l]) => [k, { kind: l!.kind, offset: { ...l!.offset } }])),
    keyDims: [...d.keyDims],
    brakes: { on: d.brakes.on, ...(d.brakes.tc ? { tc: true } : {}), dualMc: d.brakes.dualMc, fields: mapFields(BRAKE_KEYS, d.brakes), fade: { on: d.brakes.fade, fields: mapFields(FADE_KEYS, d.brakes) },
      more: { drumF: d.brakes.drumF, drumR: d.brakes.drumR, detail: d.brakes.detail, allowDiscF: d.brakes.allowDiscF, allowDiscR: d.brakes.allowDiscR, fields: mapFields(BRAKE_MORE_KEYS, d.brakes) } },
    tow: { on: d.tow.on, fields: mapFields(TOW_KEYS, d.tow) },
    shimmy: { check: d.shimmy.check, handsOn: d.shimmy.handsOn, fields: mapFields(SHIMMY_KEYS, d.shimmy) },
    ...((() => { const j = strengthToJson(d.strength); return j ? { strength: j } : {}; })()),
    ...(d.nodeLayout && Object.keys(d.nodeLayout).length ? { nodeLayout: Object.fromEntries(Object.entries(d.nodeLayout).map(([k, [x, y]]) => [k, [Math.round(x), Math.round(y)]])) } : {}),
    ...(d.nodeModes && Object.keys(d.nodeModes).length ? { nodeModes: d.nodeModes } : {}),
    // (W4: the wired drive while it's the one in use: one its settings no longer make isn't.)
    ...(d.driveline && matchesSettings(d.driveline, d.settings) ? { driveline: (() => {
      const { motors, ...rest } = d.driveline!;
      return {
        ...(JSON.parse(JSON.stringify(rest)) as Omit<Driveline, 'motors'>),
        ...(motors?.length ? { motors: motors.map((m) => ({ id: m.id, to: [...m.to], pt: { kind: m.pt.kind, fields: mapFields(PT_KEYS, m.pt), ...ptLayoutJson(m.pt) } })) } : {}),
      };
    })() } : {}),
    ...(d.nodeNames && Object.keys(d.nodeNames).length ? { nodeNames: { ...d.nodeNames } } : {}),
    ...(d.aeroParts?.length ? { aeroParts: d.aeroParts.map((x) => ({ id: x.id, on: x.on, fields: mapFields(AERO_PART_KEYS, x), ...(x.filePart ? { filePart: x.filePart } : {}) })) } : {}),
    ...(d.steerNodes ? {
      steerNodes: {
        ...(d.steerNodes.racks?.length ? { racks: d.steerNodes.racks.map((r) => ({ id: r.id, fields: mapFields(RACK_KEYS, r) })) } : {}),
        ...(d.steerNodes.assists?.length ? { assists: d.steerNodes.assists.map((a) => ({ id: a.id, from: a.from, mode: a.mode, fields: mapFields(['assistPower'] as const, a) })) } : {}),
        ...(d.steerNodes.corners && Object.keys(d.steerNodes.corners).length ? { corners: { ...d.steerNodes.corners } } : {}),
        ...(d.steerNodes.mainFrom ? { mainFrom: d.steerNodes.mainFrom } : {}),
      },
    } : {}),
    ...(d.brakeLines && Object.keys(d.brakeLines).length ? { brakeLines: JSON.parse(JSON.stringify(d.brakeLines)) as BrakeLines } : {}),
    // (Format 88, W11: the signal and logic nodes.)
    ...(d.signals?.length ? { signals: JSON.parse(JSON.stringify(d.signals)) as SignalNodeSpec[] } : {}),
    ...(d.switches?.length ? { switches: JSON.parse(JSON.stringify(d.switches)) as SwitchSpec[] } : {}),
    // (The picked version's values are the design's own: not written twice.)
    ...(d.versions?.length ? { versions: JSON.parse(JSON.stringify(d.versions.map((v) => ({ ...v, values: v.values.map((x, i) => (i === v.pick ? null : x)) })))) as PartVersions[] } : {}),
    ...(d.nodeGroups?.length ? { nodeGroups: JSON.parse(JSON.stringify(d.nodeGroups)) as NodeGroupSpec[] } : {}),
    ...(d.openCorners?.length ? { openCorners: [...d.openCorners] } : {}),
    ...(d.looseCorners?.length ? { looseCorners: [...d.looseCorners] } : {}),
    ...(d.nodeColors && Object.keys(d.nodeColors).length ? { nodeColors: { ...d.nodeColors } } : {}),
    ...(!isDefaultFrame(d.measureFrame) ? { measureFrame: JSON.parse(JSON.stringify(d.measureFrame)) as MeasureFrame } : {}),
    ...(d.placement && Object.keys(d.placement).length ? { placement: JSON.parse(JSON.stringify(d.placement)) as Partial<Record<PlaceTarget, Placement>> } : {}),
    ...(include.tests ? { tests: JSON.parse(JSON.stringify(d.tests)) as unknown[] } : {}),
    dimensions: d.dimensions.map((x) => ({
      root: x.root, a: cornerParam(x.root, POINT_NAMES[x.a]), b: cornerParam(x.root, POINT_NAMES[x.b]),
      measure: x.measure, value: x.value, travel: x.travel,
      ...(x.role ? { role: x.role } : {}), ...(x.key ? { key: true } : {}),
      ...(x.lo !== undefined && x.hi !== undefined ? { lo: x.lo, hi: x.hi } : {}),
    })),
    presetId: d.presetId,
    ...(include.tests && include.results && Object.keys(include.results).length ? { results: include.results } : {}),
    ...(base ? { base } : {}),
  };
}

/** The design part of a file, for "unsaved changes" comparison (no name or timestamp). */
export function designSnapshot(d: DesignState): string {
  const f = serializeProject(d, '');
  return JSON.stringify({ ...f, name: undefined, savedAt: undefined, appVersion: undefined, activeCorner: undefined });
}

/** The model part (everything but the tests), for unsaved-change tracking. */
export function modelSnapshot(d: DesignState): string {
  const f = serializeProject(d, '', { tests: false });
  return JSON.stringify({ ...f, name: undefined, savedAt: undefined, appVersion: undefined, activeCorner: undefined });
}

/** The tests part, for unsaved-change tracking. */
export const testsSnapshot = (d: Pick<DesignState, 'tests'>): string => JSON.stringify(d.tests);

export const TESTS_FORMAT = 'suspension-calculator-tests';

/** A tests-only file. */
export function serializeTests(d: Pick<DesignState, 'tests'>, name: string) {
  return { format: TESTS_FORMAT, formatVersion: FORMAT_VERSION, appVersion: APP_VERSION, name, savedAt: new Date().toISOString(), tests: JSON.parse(JSON.stringify(d.tests)) as unknown[] };
}

/** A number ≥ 0, else the fallback. */
const nonNeg = (x: unknown, fb: number) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : fb);

/** Tests from a tests-only file or from a project file. */
export function importTests(data: unknown): { tests: TestDesign[]; warnings: string[] } {
  if (!isObj(data) || (data.format !== TESTS_FORMAT && data.format !== FILE_FORMAT)) throw new Error('Not a Suspension Calculator tests or project file');
  const warnings: string[] = [];
  // Round 16, R7: tests from before format 69 weren't rounded (open with None).
  const old = typeof data.formatVersion !== 'number' || data.formatVersion < 69;
  const raw = old && Array.isArray(data.tests) ? data.tests.map((t) => (isObj(t) && t.rounding === undefined ? { ...t, rounding: 'none' } : t)) : data.tests;
  return { tests: readTests(raw, warnings), warnings };
}

/** Tests to add after the current ones: a name already taken gets a number (“Drop Test (2)”). */
export function addedTests<T extends { name: string }>(current: readonly { name: string }[], incoming: readonly T[]): T[] {
  const taken = new Set(current.map((t) => t.name));
  return incoming.map((t) => {
    let name = t.name;
    for (let n = 2; taken.has(name); n++) name = `${t.name} (${n})`;
    taken.add(name);
    return { ...t, name };
  });
}

/**
 * Upgrades from formatVersion N to N + 1. Add one entry whenever the file layout changes.
 */
const MIGRATIONS: Record<number, (f: Json) => Json> = {
  // 1 → 2: the single corner becomes all four corners (linked, as before), plus default
  // per-corner settings and vehicle inputs.
  1: (f) => {
    const corner = isObj(f.corner) ? f.corner : {};
    const cornerFor = (id: CornerId) => {
      const rename = (rec: unknown) => Object.fromEntries(Object.entries(isObj(rec) ? rec : {}).map(([k, v]) => [cornerParam(id, k), v]));
      const damper = isObj(f.damper) ? f.damper : {};
      return {
        type: 'doubleWishbone',
        points: rename(corner.points),
        scalars: rename(corner.scalars),
        damperArm: corner.damperArm,
        spring: f.spring,
        damper: { fields: damper.fields, bumpStop: damper.bumpStop },
        tire: f.tire,
      };
    };
    return {
      ...f,
      formatVersion: 2,
      corners: Object.fromEntries(CORNER_IDS.map((id) => [id, cornerFor(id)])),
      links: { ...DEFAULT_LINKS },
      settings: structuredClone(DEFAULT_SETTINGS),
      activeCorner: 'FL',
    };
  },
  // 2 → 3: brakes (outboard on every corner), no shared components. Missing values take defaults on read.
  2: (f) => ({ ...f, formatVersion: 3 }),
  // 3 → 4: drive mount (chassis diff), drive split and locks (none). Missing values take defaults.
  3: (f) => ({ ...f, formatVersion: 4 }),
  // 4 → 5: optimizer setups (none).
  4: (f) => ({ ...f, formatVersion: 5 }),
  // 5 → 6: vehicle optimizer (none), default tire grip model, roll load factor default.
  5: (f) => ({ ...f, formatVersion: 6 }),
  // 6 → 7: held dimensions (none).
  6: (f) => ({ ...f, formatVersion: 7 }),
  // 7 → 8: damping rates, ABS (on) and open differentials per corner, tests (none). Defaults apply.
  7: (f) => ({ ...f, formatVersion: 8 }),
  // 8 → 9: the Magic Formula becomes the tire grip model. A friction coefficient μ the user changed in the
  // old contact-patch model scales the generic peak μ's, so grip stays about where it was.
  8: (f) => {
    const g = isObj(f.grip) ? f.grip : {};
    const mu = isObj(g.muRef) && typeof g.muRef.value === 'number' ? g.muRef.value : 1;
    if (isObj(f.tireGrip) || !(mu > 0) || Math.abs(mu - 1) < 1e-9) return { ...f, formatVersion: 9 };
    const d = defaultTireGrip();
    const scaled = (k: 'pDy1' | 'pDx1') => { const v = Number((d[k].value * mu).toFixed(4)); return { text: String(v), value: v }; };
    return { ...f, formatVersion: 9, tireGrip: { pDy1: scaled('pDy1'), pDx1: scaled('pDx1') } };
  },
  // 9 → 10: ride inputs (body inertias, tire damping) take their defaults.
  9: (f) => ({ ...f, formatVersion: 10 }),
  // 10 → 11: linear dampers (two-stage inputs take the generic defaults), local search.
  10: (f) => ({ ...f, formatVersion: 11 }),
  // 11 → 12: no tire file (the simple tire model).
  11: (f) => ({ ...f, formatVersion: 12 }),
  // 12 → 13: rear tires the same as the front.
  12: (f) => ({ ...f, formatVersion: 13 }),
  // 13 → 14: no setup wizard status yet.
  13: (f) => ({ ...f, formatVersion: 14 }),
  // 14 → 15: wheel offset 0 (the hub point is the tire's centerline) and the measuring rim.
  14: (f) => ({ ...f, formatVersion: 15 }),
  // 15 → 16: no aero (negligible), as before.
  15: (f) => ({ ...f, formatVersion: 16 }),
  // 16 → 17: default yaw inertia; tests steered by a driver.
  16: (f) => ({ ...f, formatVersion: 17 }),
  // 17 → 18: every corner was a double wishbone; the multilink points start at the ball joints.
  17: (f) => ({ ...f, formatVersion: 18 }),
  // 18 → 19: every spring was a coilover; rocker points are built from it.
  18: (f) => ({ ...f, formatVersion: 19 }),
  // 19 → 20: every car steered with a rack at a constant ratio.
  19: (f) => ({ ...f, formatVersion: 20 }),
  // 20 → 21: brakes always strong enough (hydraulics off).
  20: (f) => ({ ...f, formatVersion: 21 }),
  // 21 → 22: no trailer.
  21: (f) => ({ ...f, formatVersion: 22 }),
  // 22 → 23: no saved values for the other steering mechanism.
  22: (f) => ({ ...f, formatVersion: 23 }),
  // 23 → 24: no solid axles.
  23: (f) => ({ ...f, formatVersion: 24 }),
  // 24 → 25: no brake fade.
  24: (f) => ({ ...f, formatVersion: 25 }),
  // 25 → 26: a trailer gets the default yaw radius of gyration (for sway).
  25: (f) => ({ ...f, formatVersion: 26, ...(isObj(f.tow) && isObj(f.tow.fields) ? { tow: { ...f.tow, fields: { ...f.tow.fields, trailerYawRadius: { text: '1350', value: 1350 } } } } : {}) }),
  // 26 → 27: no custom linkages (nothing to change).
  26: (f) => ({ ...f, formatVersion: 27 }),
  // 27 → 28: no steered solid axles, no Watt's linkage (nothing to change).
  27: (f) => ({ ...f, formatVersion: 28 }),
  // 28 → 29: drop links on the lower arm (the only choice before).
  28: (f) => ({ ...f, formatVersion: 29 }),
  // 29 → 30: no measured steering ratio.
  29: (f) => ({ ...f, formatVersion: 30 }),
  // 30 → 31: center-link steering points (filled in on read).
  30: (f) => ({ ...f, formatVersion: 31 }),
  // 31 → 32: arm bushings at their typical stiffness (absent = typical).
  31: (f) => ({ ...f, formatVersion: 32 }),
  // 32 → 33: a trailer gets no hitch rating (no limit).
  32: (f) => ({ ...f, formatVersion: 33, ...(isObj(f.tow) && isObj(f.tow.fields) ? { tow: { ...f.tow, fields: { ...f.tow.fields, tongueLimit: { text: '0', value: 0 } } } } : {}) }),
  // 33 → 34: tire relaxation off (0).
  33: (f) => ({ ...f, formatVersion: 34 }),
  // 35 → 36: no damper dyno curves.
  35: (f) => ({ ...f, formatVersion: 36 }),
  // 36 → 37: no locks from the setup wizard (older locks are the user's own).
  36: (f) => ({ ...f, formatVersion: 37 }),
  // 37 → 38: the steering-effort check at 0.5 g (new steering input).
  37: (f) => ({ ...f, formatVersion: 38, ...(isObj(f.steering) ? { steering: { ...f.steering, effortG: { text: '0.5', value: 0.5 } } } : {}) }),
  // 38 → 39: disc brakes, the simple hydraulics (drums, wheel room, detailed hydraulics and the ladder take defaults).
  38: (f) => ({ ...f, formatVersion: 39 }),
  // 39 → 40: no rolling resistance (results stay as they were); segments don't coast.
  // 40 → 41: shimmy inputs take their defaults (on read).
  40: (f) => ({ ...f, formatVersion: 41 }),
  // 41 → 42: tests from before hold their set speeds exactly (speeds as maximums is new; read below).
  41: (f) => ({ ...f, formatVersion: 42 }),
  // 42 → 43: an optional results section (a model-and-tests file's test scores; R9 snapshots).
  42: (f) => ({ ...f, formatVersion: 43 }),
  // 43 → 44: a test's speeds can be grip only (with an optional top speed); wheel lift is noted, not scored.
  43: (f) => ({ ...f, formatVersion: 44 }),
  // 44 → 45: a powertrain (none in older files: only the tires limit the drive, as before).
  44: (f) => ({ ...f, formatVersion: 45 }),
  // 45 → 46: the off-the-line limit is a lane as a share of the car's width (was metres; read as such below 30).
  45: (f) => ({ ...f, formatVersion: 46 }),
  // 46 → 47: what the car is for (none in older files: the tests and goals as they are).
  46: (f) => ({ ...f, formatVersion: 47 }),
  // 47 → 48: a set static ride height (off in older files: the car rests at the design position).
  47: (f) => ({ ...f, formatVersion: 48 }),
  // 48 → 49: a brake can be 'driveline' (one brake for the axle, through its differential); older files have none.
  48: (f) => ({ ...f, formatVersion: 49 }),
  // 49 → 50: transition segments (a segment's grade rounding from the one before's to the one after's); older files have none.
  49: (f) => ({ ...f, formatVersion: 50 }),
  // 50 → 51: a tire's max pressure and load rating (sidewall; 0 = not given): older files have neither.
  50: (f) => ({ ...f, formatVersion: 51 }),
  // 51 → 52: the vehicle optimizer's characteristic bounds (F28; generic, on) and asking at them — older files get the defaults.
  51: (f) => ({ ...f, formatVersion: 52 }),
  // 52 → 53: driving styles (each test's, Auto: by its pass rules) and brake-based traction control (off).
  52: (f) => ({ ...f, formatVersion: 53 }),
  // 53 → 54: a pass rule can be ignored for now (round 8, J5) — older files have none ignored.
  53: (f) => ({ ...f, formatVersion: 54 }),
  // 54 → 55: the ride height is the frame bottom's (round 9, K1), not the chassis reference's: a set one is
  // converted after reading (importProject), so no car moves; the frame offset (new) is 0.
  54: (f) => ({ ...f, formatVersion: 55 }),
  // 55 → 56: key dimensions (round 9, K2) — upper frame width links (none) and dimension ranges (none).
  55: (f) => ({ ...f, formatVersion: 56 }),
  56: (f) => ({ ...f, formatVersion: 57 }),
  57: (f) => ({ ...f, formatVersion: 58 }),
  // 58 → 59: the base vehicle saved with the project (older files: none, the file's own model is the base).
  58: (f) => ({ ...f, formatVersion: 59 }),
  // 59 → 60: the driver's seat (round 11, M4c), at the CG.
  59: (f) => ({ ...f, formatVersion: 60, ...(isObj(f.vehicle) && isObj(f.vehicle.fields) ? { vehicle: { ...f.vehicle, fields: { ...f.vehicle.fields, seatAhead: { text: '0', value: 0 }, seatAbove: { text: '0', value: 0 } } } } : {}) }),
  // 60 → 61: goal ranges and lower limits (round 12, N3). Older files: targets as they were; the steering effort at
  // speed gets its default lower limit (no `lo` in the file — the reader's default).
  60: (f) => ({ ...f, formatVersion: 61 }),
  // 61 → 62: the optimize loop's settings saved with the project (round 12, N6). Older files have none: the settings in
  // use stay.
  61: (f) => ({ ...f, formatVersion: 62 }),
  // 62 → 63: a test's "slow down before" (round 12, N7). Older files: the default, 2 segments.
  62: (f) => ({ ...f, formatVersion: 63 }),
  // 63 → 64: a test's course type (round 13, O1). Older files: none (each segment's width, else the Off the line lane).
  63: (f) => ({ ...f, formatVersion: 64 }),
  // 64 → 65: the planned line (round 13, O4) is driven by default with planned speeds; a test's "racing line" tick (one
  // turn at a time on a wider arc) is gone — the planned line replaces it. Older files: on the line (not kept to the center).
  64: (f) => ({ ...f, formatVersion: 65 }),
  // 65 → 66: grip only has no top speed for a car without a powertrain (round 13, O5b): a test's top speed is dropped
  // (its grip and drag limit the straights).
  65: (f) => ({ ...f, formatVersion: 66 }),
  // 66 → 67: one goal list (round 16, R3): the whole-car goals (a record by kind) and each design's Corner goals become
  // rows — converted on reading (`legacyGoalRows`), where the links are known.
  66: (f) => ({ ...f, formatVersion: 67 }),
  // 67 → 68: a tire grip model and a ride height per corner (round 16, R6). Older files: each corner uses its axle's.
  67: (f) => ({ ...f, formatVersion: 68 }),
  // 68 → 69: crests and dips rounded (round 16, R7; new tests: Slight). Older files weren't: their tests open with None.
  68: (f) => ({ ...f, formatVersion: 69, ...(Array.isArray(f.tests) ? { tests: f.tests.map((t) => (isObj(t) && t.rounding === undefined ? { ...t, rounding: 'none' } : t)) } : {}) }),
  // 69 → 70: the driving search's characteristic learning (round 18, S4; `vehicleOptimizer.heldLearning`) and its
  // *Characteristics* search moves (S3). Older files have neither: a fresh learning.
  69: (f) => ({ ...f, formatVersion: 70 }),
  // 70 → 71: bump stop kinds (round 18, S7: elastic, rubber, hydraulic, with a hydraulic one's damping). Older files' stops
  // were elastic (their damping takes the default quietly).
  70: (f) => ({ ...f, formatVersion: 71 }),
  // 71 → 72: tire temperature (round 18, S8): each axle's tires' grip against temperature (older files: none, the grip as
  // given) and a test's air and track temperatures (older files: none, the tires' operating temperature).
  71: (f) => ({ ...f, formatVersion: 72 }),
  // 72 → 73: the way into a drift (round 18, S9; a test's `styleValues.driftEntry`). Older files: the handbrake.
  72: (f) => ({ ...f, formatVersion: 73 }),
  // 73 → 74: the search plan (round 19: the driving search's batch and the tuning's, `vehicleOptimizer.loop.searchBatch` /
  // `rateBatch`), which before came from the computer's workers. Older files: 12 each, what a 12-worker computer used.
  73: (f) => ({ ...f, formatVersion: 74 }),
  // 74 → 75: power steering and the driver's hands (round 21, V1 + V2: `steering.assistPower` … `handSpeed`). Older
  // files: manual steering and the default driver (the readers fill them in).
  74: (f) => ({ ...f, formatVersion: 75 }),
  // 75 → 76: drifts can be turned off for a test (`noDrifts`) or a segment (`noDrift`). Older files: allowed, as before.
  75: (f) => ({ ...f, formatVersion: 76 }),
  // 76 → 77: power steering per corner (round 21), on by default with the steering at 400 W. Older files steered by
  // hand (their assist was 0 W unless set): their corners read as without it, unless a power was set (then its steered
  // corners have it), so their results stay as they were.
  76: (f) => {
    const st = isObj(f.steering) && isObj(f.steering.assistPower) ? f.steering.assistPower.value : 0;
    const had = typeof st === 'number' && st > 0;
    return {
      ...f, formatVersion: 77,
      ...(isObj(f.settings) ? { settings: Object.fromEntries(Object.entries(f.settings).map(([k, v]) => [k, isObj(v) && !('powerSteering' in v) ? { ...v, powerSteering: had && v.steered === true } : v])) } : {}),
    };
  },
  // 77 → 78: the parts' strengths (round 23). Older files have none set: every part takes the estimate, as before.
  // (Also round 23: a model-and-tests file's saved results keep each part's worst load, `partUse`; older files have
  // none, so Results → Strength has nothing to show for them until their tests are run again.)
  77: (f) => ({ ...f, formatVersion: 78 }),
  // 78 → 79: where nodes were dragged in the node view (round 24). Older files have none: each node where the layout puts it.
  78: (f) => ({ ...f, formatVersion: 79 }),
  // 79 → 80: the node view's node modes (round 24, W3: the power steering On / Off / Bypass). Older files: all On.
  79: (f) => ({ ...f, formatVersion: 80 }),
  80: (f) => ({ ...f, formatVersion: 81 }),
  // 81 → 82: the brakes wired (round 24, W5: the master cylinder, the proportioning valve, the handbrake). The brake bias
  // from the hydraulics (`useBias`, with them modelled) is now every corner wired straight from the master cylinder; the
  // others go through the valve, at the bias set, as before.
  81: (f) => ({
    ...f, formatVersion: 82,
    ...(isObj(f.brakes) && f.brakes.useBias === true && f.brakes.on === true ? { brakeLines: { direct: [...CORNER_IDS] } } : {}),
  }),
  // 82 → 83: motors added beside the Powertrain (round 24, W6: in the drive as wired). Older files: the one motor.
  82: (f) => ({ ...f, formatVersion: 83 }),
  // 83 → 84: Steering and Power steering nodes added (round 24, W7). Older files: the one of each.
  83: (f) => ({ ...f, formatVersion: 84 }),
  // 84 → 85: master cylinders and valves added (round 24, W8). Two master cylinders on a balance bar are now wired:
  // the rears straight from a second one (the balance bar sets the bias, as it does on such a car).
  84: (f) => {
    if (!isObj(f.brakes) || f.brakes.dualMc !== true) return { ...f, formatVersion: 85 };
    const l = isObj(f.brakeLines) ? f.brakeLines : {};
    const direct = Array.isArray(l.direct) ? l.direct.filter((c) => c !== 'RL' && c !== 'RR') : [];
    const pedal = { ...(isObj(l.pedal) ? l.pedal : {}), RL: 'mc-2', RR: 'mc-2' };
    return { ...f, formatVersion: 85, brakeLines: { ...l, direct, pedal, mcs: [...(Array.isArray(l.mcs) ? l.mcs : []), { id: 'mc-2', type: 'pedal' }] } };
  },
  // 85 → 86: Knee-and-slope valves and ABS modules (round 24, W9). Older files: Fixed % valves, the one ABS module (the
  // corners' ABS ticks).
  85: (f) => ({ ...f, formatVersion: 86 }),
  // 86 → 87: where a steering brake starts (round 24, W10). Older files: at 70 % of the steering's travel to the lock.
  86: (f) => ({ ...f, formatVersion: 87 }),
  // 87 → 88: the signal and logic nodes, and a steering brake's Pull (round 24, W11). Older files: none.
  87: (f) => ({ ...f, formatVersion: 88 }),
  // 88 → 89: the tires as Tire model nodes (round 24, W13): an older file's tire fields are made into nodes on reading.
  88: (f) => ({ ...f, formatVersion: 89 }),
  // 89 → 90: ABS in the brake line (round 24, W14). The first ABS module Off now cuts the pressure: an older file's Off
  // (no anti-lock) is Bypass. An ABS module added gets a channel for each corner it had, fed from that corner's line,
  // and the corner wired from it. A corner on the first (its tick) wired from elsewhere goes through its channel, fed
  // from there.
  89: (f) => {
    const out: Json = { ...f, formatVersion: 90 };
    if (isObj(f.nodeModes) && f.nodeModes.abs === 'off') out.nodeModes = { ...f.nodeModes, abs: 'bypass' };
    const l = isObj(f.brakeLines) ? f.brakeLines : null;
    if (!l) return out;
    const settings = isObj(f.settings) ? f.settings : {};
    const absTick = (c: string) => !(isObj(settings[c]) && (settings[c] as Json).abs === false);
    const pedal: Json = { ...(isObj(l.pedal) ? l.pedal : {}) };
    let direct: string[] = Array.isArray(l.direct) ? l.direct.filter((c): c is string => typeof c === 'string') : [];
    const main = (Array.isArray(l.valves) ? l.valves : []).find((v) => isObj(v) && v.id === 'valve');
    const outs = isObj(main) && typeof main.outputs === 'number' ? main.outputs : 2;
    const before = (c: string) => (direct.includes(c) ? 'mc' : typeof pedal[c] === 'string' ? pedal[c] as string : `valve:${c.startsWith('F') || outs === 1 ? 0 : 1}`);
    const taken = new Set<string>();
    const abs: Json[] = [];
    for (const a of Array.isArray(l.abs) ? l.abs : []) {
      if (!isObj(a) || typeof a.id !== 'string') continue;
      const corners = (Array.isArray(a.corners) ? a.corners : []).filter((c): c is string => typeof c === 'string' && (CORNER_IDS as readonly string[]).includes(c) && !taken.has(c)).slice(0, 4);
      const inputs: Json = {};
      corners.forEach((c, k) => { inputs[String(k)] = before(c); taken.add(c); pedal[c] = `${a.id}:${k}`; direct = direct.filter((x) => x !== c); });
      abs.push({ id: a.id, ...(a.off === true ? { mode: 'bypass' } : {}), channels: Math.max(1, corners.length), ...(corners.length ? { inputs } : {}) });
    }
    const mainInputs: Json = {};
    for (const [k, c] of CORNER_IDS.entries()) {
      if (taken.has(c) || !absTick(c) || (!direct.includes(c) && typeof pedal[c] !== 'string')) continue;
      mainInputs[String(k)] = before(c);
      delete pedal[c];
      direct = direct.filter((x) => x !== c);
    }
    if (Object.keys(mainInputs).length) abs.unshift({ id: 'abs', inputs: mainInputs });
    const { abs: _a, pedal: _p, direct: _d, ...rest } = l;
    out.brakeLines = { ...rest, ...(abs.length ? { abs } : {}), ...(Object.keys(pedal).length ? { pedal } : {}), ...(direct.length ? { direct } : {}) };
    return out;
  },
  // 90 → 91: aero version 2 (round 30, A3): an aero file may be version 2, an Aero node a part of it. An older file
  // has neither: read as it was.
  90: (f) => ({ ...f, formatVersion: 91 }),
  // 91 → 92: the driveshafts' torque reaction (round 31, R1), on by default: an older file has it on (a note says so when
  // it turns a solid axle), each motor's layout automatic, each differential's final drive 3.5.
  91: (f) => ({ ...f, formatVersion: 92 }),
  // 92 → 93: Switch nodes, nodes' versions and the user's node groups (round 38): an older file has none.
  92: (f) => ({ ...f, formatVersion: 93 }),
  // 93 → 94: a second spring or damper per corner (round 38, step 6): an older file has none.
  93: (f) => ({ ...f, formatVersion: 94 }),
  // 94 → 95: the goal list holds a row for every kind, off until ticked (round 39, O3): an older file's list is completed as
  // it is read (`withEveryGoal`).
  94: (f) => ({ ...f, formatVersion: 95 }),
  // 95 → 96: the limits as rows on any characteristic, every one listed and none on by itself (round 39). An older file's
  // ten were on for everyone: the ones changed stay on, the ones left as they came are off (`limitsOfBounds`).
  // 96 → 97: two tires side by side on a hub (round 39, L3): an older file has one.
  96: (f) => ({ ...f, formatVersion: 97 }),
  // 97 → 98: a goal's level (must meet, if possible) and when what is in its way is looked for (round 40): none in an older file.
  97: (f) => ({ ...f, formatVersion: 98 }),
  // 98 → 99: the tests' own goals on from the start (round 40; the user: "the test goals were not on by default like they
  // should"). An older file's were listed off while a run on the tests counted them all the same: the time with a weight of 1.
  98: (f) => ({ ...f, formatVersion: 99, ...(isObj(f.vehicleOptimizer) && Array.isArray(f.vehicleOptimizer.goals) ? { vehicleOptimizer: { ...f.vehicleOptimizer, goals: f.vehicleOptimizer.goals.map((g: unknown) => (
    isObj(g) && !g.on && (TEST_KINDS as readonly string[]).includes(String(g.kind)) ? { ...g, on: true, ...(g.kind === 'testTime' ? { weight: { text: '1', value: 1 } } : {}) } : g)) } } : {}) }),
  // 99 → 100: what a goal wants (Exactly, Below, Above, Between, Outside, Lowest, Highest) and how far inside its bound it
  // aims (round 42, G1, G2): an older file's rows keep their kind's usual way (worked out from their range or lower limit).
  99: (f) => ({ ...f, formatVersion: 100 }),
  95: (f) => ({ ...f, formatVersion: 96, ...(isObj(f.vehicleOptimizer) ? { vehicleOptimizer: limitsOfBounds(f.vehicleOptimizer) } : {}) }),
  39:(f) => ({ ...f, formatVersion: 40, ...(isObj(f.vehicle) && isObj(f.vehicle.fields) ? { vehicle: { ...f.vehicle, fields: { ...f.vehicle.fields, rollingResistance: { text: '0', value: 0 } } } } : {}) }),
  // 34 → 35: aero side force, roll sensitivity and balance shift off.
  34: (f) => ({ ...f, formatVersion: 35, ...(isObj(f.aero) && isObj(f.aero.fields) ? { aero: { ...f.aero, fields: { ...f.aero.fields, CsA: { text: '0', value: 0 }, sideCp: { text: '900', value: 900 }, rollSensF: { text: '0', value: 0 }, rollSensR: { text: '0', value: 0 }, yawBalance: { text: '0', value: 0 } } } } : {}) }),
};

/** Read a check table; unknown checks are ignored, missing ones take the defaults. */
function readChecks(raw: Json): CheckProfile {
  const out = defaultChecks();
  for (const id of CHECK_IDS) {
    const c = raw[id];
    if (!isObj(c)) continue;
    const sev = c.severity === 'pass' || c.severity === 'warn' || c.severity === 'fail' ? c.severity : out[id].severity;
    out[id] = {
      severity: CHECK_META[id].fixed ? out[id].severity : sev,
      ...(typeof c.threshold === 'number' ? { threshold: id === 'pathError' ? Math.round(laneShare(c.threshold) * 100) : c.threshold } : out[id].threshold !== undefined ? { threshold: out[id].threshold } : {}),
      ...(typeof c.threshold2 === 'number' ? { threshold2: c.threshold2 } : out[id].threshold2 !== undefined ? { threshold2: out[id].threshold2 } : {}),
      ...(c.ignore === true && !CHECK_META[id].fixed ? { ignore: true } : {}),
      ...(c.noBreak === true && CHECK_META[id].breaks ? { noBreak: true } : {}),
      ...(typeof c.slows === 'boolean' && !CHECK_META[id].noSlow && c.slows !== !!CHECK_META[id].slows ? { slows: c.slows } : {}),
    };
  }
  return out;
}

/** Read tests; anything malformed is dropped (with a warning) or takes defaults. */
function readTests(raw: unknown, warnings: string[]): TestDesign[] {
  if (!Array.isArray(raw)) return [];
  const out: TestDesign[] = [];
  const fieldOr = (x: unknown, q: Quantity, d: Field, where: string): Field =>
    (isObj(x) && typeof x.text === 'string' && x.text.trim() === '' ? { text: '', value: NaN } : readField(x, q, d, where, warnings));
  // Older files had priority % per test and a weight per segment: they become ranks (largest = 1).
  const valueOf = (x: unknown) => (isObj(x) && typeof x.value === 'number' ? x.value : null);
  const rankOf = (explicit: unknown, legacy: (number | null)[], i: number) => {
    if (typeof explicit === 'number' && explicit >= 1) return Math.round(explicit);
    const v = legacy[i];
    if (v === null || v === undefined) return 1;
    const uniq = [...new Set(legacy.filter((x): x is number => x !== null))].sort((a, b) => b - a);
    return uniq.indexOf(v) + 1;
  };
  const testLegacy = raw.map((t) => (isObj(t) ? valueOf(t.priority) : null));
  for (const [ti, t] of raw.entries()) {
    if (!isObj(t) || !Array.isArray(t.segments)) { warnings.push('a test could not be read, dropped'); continue; }
    const name = typeof t.name === 'string' ? t.name : 'Test';
    const segRaw = t.segments.filter(isObj);
    const segLegacy = segRaw.map((sr) => valueOf(sr.weight));
    const segments = segRaw.map((sr, si) => {
      const d = newSegment();
      const where = (k: string) => `test "${name}" ${k}`;
      const bumpsRaw = isObj(sr.bumps) ? sr.bumps : {};
      return {
        ...d,
        name: typeof sr.name === 'string' ? sr.name : d.name,
        distance: fieldOr(sr.distance, 'distance', d.distance, where('distance')),
        speedStart: fieldOr(sr.speedStart, 'speed', d.speedStart, where('start speed')),
        speedEnd: fieldOr(sr.speedEnd, 'speed', d.speedEnd, where('end speed')),
        path: sr.path === 'left' || sr.path === 'right' ? sr.path : 'straight',
        radius: fieldOr(sr.radius, 'distance', d.radius, where('radius')),
        ...(isObj(sr.width) ? { width: fieldOr(sr.width, 'distance', { text: '', value: 0 }, where('track width')) } : {}),
        latG: fieldOr(sr.latG, 'ratio', OFF, where('lateral g')),
        longG: fieldOr(sr.longG, 'ratio', OFF, where('longitudinal g')),
        grade: fieldOr(sr.grade, 'percent', d.grade, where('grade')),
        bank: fieldOr(sr.bank, 'angle', d.bank, where('bank')),
        bumps: Object.fromEntries(CORNER_IDS.map((id) => [id, fieldOr(bumpsRaw[id], 'length', d.bumps[id], where(`bump ${id}`))])) as TestSegment['bumps'],
        lumpy: sr.lumpy === true,
        ...(sr.coast === true ? { coast: true } : {}),
        // (Round 21, format 76: no drift in this segment.)
        ...(sr.noDrift === true ? { noDrift: true } : {}),
        ...(sr.transition === true ? { transition: true } : {}),
        ...((ROUNDINGS as readonly unknown[]).includes(sr.rounding) ? { rounding: sr.rounding as Rounding } : {}),
        rough: (() => {
          const r = isObj(sr.rough) ? sr.rough : null;
          // Format 8 "lumpy" becomes a rough surface.
          if (!r) return { ...d.rough, on: sr.lumpy === true };
          return {
            on: r.on === true, seed: typeof r.seed === 'number' ? r.seed : d.rough.seed,
            maxHeight: fieldOr(r.maxHeight, 'length', d.rough.maxHeight, where('rough height')),
            scale: fieldOr(r.scale, 'distance', d.rough.scale, where('rough scale')),
            coverage: fieldOr(r.coverage, 'percent', d.rough.coverage, where('rough coverage')),
          };
        })(),
        features: (Array.isArray(sr.features) ? sr.features : []).filter(isObj).map((fr) => {
          const kind = fr.kind === 'pothole' ? 'pothole' : 'bump';
          const df = newFeature(kind);
          return {
            id: typeof fr.id === 'string' ? fr.id : df.id, kind,
            at: fieldOr(fr.at, 'distance', df.at, where('feature position')),
            length: fieldOr(fr.length, 'distance', df.length, where('feature length')),
            height: fieldOr(fr.height, 'length', df.height, where('feature height')),
            side: fr.side === 'left' || fr.side === 'right' ? fr.side : 'both',
          } as TestSegment['features'][number];
        }),
        rank: rankOf(sr.rank, segLegacy, si),
        checks: isObj(sr.checks) ? readChecks(sr.checks) : null,
        profile: typeof sr.profile === 'string' ? sr.profile : null,
      } as TestSegment;
    });
    const checks = isObj(t.checks) ? readChecks(t.checks) : defaultChecks();
    // Format 8 tests had a single grip reserve: it becomes the near-limit check's reserve.
    if (!isObj(t.checks) && isObj(t.margin) && typeof t.margin.value === 'number') checks.nearLimit = { ...checks.nearLimit, threshold: t.margin.value };
    out.push({
      id: typeof t.id === 'string' ? t.id : newTestId('test'), name, segments, checks,
      profile: typeof t.profile === 'string' ? t.profile : isObj(t.checks) ? 'custom' : 'default',
      rank: rankOf(t.rank, testLegacy, ti),
      onFail: t.onFail === 'lift' ? 'lift' : 'report',
      enabled: t.enabled !== false,
      ride: t.ride !== false,
      handling: t.handling !== false,
      ...(t.driverSpeed === true ? { driverSpeed: true } : {}),
      // Round 13, O4 (format 65): kept to the road's center (the racing line tick of older files is dropped).
      ...(t.centerLine === true ? { centerLine: true } : {}),
      // Round 47, B9: only the plan's way (absent: every way, the best kept).
      ...(t.oneWay === true ? { oneWay: true } : {}),
      // Round 13, O1 (format 64): the course type.
      ...(isObj(t.course) && (t.course.kind === 'custom' || (COURSE_KIND_IDS as string[]).includes(String(t.course.kind)))
        ? { course: { on: t.course.on === true, kind: t.course.kind as CourseKind, width: fieldOr(t.course.width, 'distance', { text: '', value: NaN }, `test "${name}" course width`) } } : {}),
      ...(t.style === 'none' || t.style === 'drift' || t.style === 'rally' || t.style === 'drag' ? { style: t.style } : {}),
      // (Round 21, format 76: drifts not allowed in this test.)
      ...(t.noDrifts === true ? { noDrifts: true } : {}),
      speedMode: t.speedMode === 'max' || t.speedMode === 'grip' ? t.speedMode : 'hold',
      // Round 16, R7 (format 69): crests and dips.
      ...((ROUNDINGS as readonly unknown[]).includes(t.rounding) ? { rounding: t.rounding as Rounding } : {}),
      // Round 16, R8: the driving styles' values (each that reads; the others the defaults).
      ...(isObj(t.styleValues) ? { styleValues: {
        handbrake: nonNeg(t.styleValues.handbrake, DEFAULT_STYLE_VALUES.handbrake), leftFoot: nonNeg(t.styleValues.leftFoot, DEFAULT_STYLE_VALUES.leftFoot), lineLock: nonNeg(t.styleValues.lineLock, DEFAULT_STYLE_VALUES.lineLock),
        // (Round 17, R12c: the drift angle held, 0–80°; files from before take the default.)
        driftAngle: Math.min(80, nonNeg(t.styleValues.driftAngle, DEFAULT_STYLE_VALUES.driftAngle)),
        // (Round 18, S9: the way into the drift; absent or unknown: the handbrake.)
        ...((DRIFT_ENTRIES as readonly unknown[]).includes(t.styleValues.driftEntry) && t.styleValues.driftEntry !== 'handbrake' ? { driftEntry: t.styleValues.driftEntry as DriftEntry } : {}),
      } } : {}),
      // Round 18, S8: the air and track temperatures (°C; each that reads).
      ...(isObj(t.weather) ? (() => {
        const T = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > -80 && x < 120 ? x : undefined);
        const air = T(t.weather.air), track = T(t.weather.track);
        return air !== undefined || track !== undefined ? { weather: { ...(air !== undefined ? { air } : {}), ...(track !== undefined ? { track } : {}) } } : {};
      })() : {}),
      // Round 17, R10b: the failure test's broken part.
      ...(isObj(t.broken) && (CORNER_IDS as readonly unknown[]).includes(t.broken.corner) && (BROKEN_KINDS as readonly unknown[]).includes(t.broken.part)
        ? { broken: { corner: t.broken.corner as CornerId, part: t.broken.part as BrokenKind } } : {}),
      // Round 18, S6: the varied roads while optimizing.
      ...(isObj(t.vary) && typeof t.vary.on === 'boolean'
        ? { vary: { on: t.vary.on, ...(typeof t.vary.seed === 'number' && Number.isFinite(t.vary.seed) ? { seed: Math.floor(Math.abs(t.vary.seed)) } : {}), ...(t.vary.grip === true ? { grip: true } : {}), ...(t.vary.wind === true ? { wind: true } : {}) } } : {}),
      ...(t.speedMode === 'max' || t.speedMode === 'grip' ? { gripTarget: typeof t.gripTarget === 'number' && t.gripTarget > 0.2 && t.gripTarget <= 1 ? t.gripTarget : 0.95 } : {}),
      // Round 12, N7 (format 63): segments back the driver may slow down; missing = the default.
      ...(typeof t.slowBack === 'number' && Number.isFinite(t.slowBack) && t.slowBack >= 0 ? { slowBack: Math.min(SLOW_BACK_MAX, Math.round(t.slowBack)) } : {}),
    });
  }
  return out;
}

const tirJson = (m: TirModel) => ({ name: m.name, fittyp: m.fittyp, version: m.version, fnomin: m.fnomin, nompres: m.nompres, p: { ...m.p } });

/** Read a saved .tir tire model; anything malformed is dropped with a warning (the simple model is used). */
function readTireFile(raw: unknown, warnings: string[]): TirModel | null {
  if (raw === undefined || raw === null) return null;
  if (!isObj(raw) || !isObj(raw.p) || typeof raw.fnomin !== 'number' || !(raw.fnomin > 0)) { warnings.push('tire file: unreadable, using the simple tire model'); return null; }
  const p = Object.fromEntries(Object.entries(raw.p).filter(([, v]) => typeof v === 'number' && Number.isFinite(v))) as Record<string, number>;
  return {
    kind: 'tir', name: typeof raw.name === 'string' ? raw.name : 'tire.tir', fittyp: typeof raw.fittyp === 'number' ? raw.fittyp : 61,
    version: raw.version === '5.2' ? '5.2' : '6.1', fnomin: raw.fnomin, nompres: typeof raw.nompres === 'number' ? raw.nompres : 0, p,
  };
}

const compoundOf = (x: unknown): TireCompound => ((TIRE_COMPOUNDS as readonly unknown[]).includes(x) ? x as TireCompound : 'none');
// Missing coefficients take the generic defaults quietly (a migrated file carries only the ones it changed).
const readTireGrip = (raw: unknown) => (isObj(raw) ? readRecord(raw, MF_KEYS, (k) => MF_META[k].quantity, defaultTireGrip(), 'tire grip', []) : defaultTireGrip());

/**
 * Round 24, W13 (format 89): the Tire model nodes. A file before it has its tires made into nodes: each corner's model
 * (its own, else its axle's — the rear's own, else the front's) with its axle's grip against temperature, the corners
 * with the same model and compound on one node, each with the file's simple coefficients.
 */
function readTires(f: Json, warnings: string[]): TireSpec[] {
  if (Array.isArray(f.tires)) {
    const out: TireSpec[] = [];
    for (const x of f.tires) {
      if (!isObj(x) || typeof x.id !== 'string' || !isTireId(x.id) || out.some((t) => t.id === x.id)) { warnings.push('tires: a tire model that isn’t one, ignored'); continue; }
      const corners = (Array.isArray(x.corners) ? x.corners : []).filter((c): c is CornerId => (CORNER_IDS as readonly unknown[]).includes(c));
      out.push({ id: x.id, corners, grip: readTireGrip(x.grip), file: readTireFile(x.file, warnings), compound: compoundOf(x.compound) });
    }
    return out.length ? tidyTires(out) : defaultTires();
  }
  const grip = readTireGrip(f.tireGrip);
  const front = readTireFile(f.tireFile, warnings);
  const rear = f.tireFileRear === 'simple' ? null : f.tireFileRear === undefined || f.tireFileRear === null ? front : readTireFile(f.tireFileRear, warnings);
  const own = isObj(f.tireFileCorners) ? f.tireFileCorners : {};
  const tc = isObj(f.tireCompound) ? f.tireCompound : {};
  const groups: { key: string; file: TirModel | null; compound: TireCompound; corners: CornerId[] }[] = [];
  for (const id of CORNER_IDS) {
    const o = own[id];
    const file = o === 'simple' ? null : o !== undefined && o !== null ? readTireFile(o, warnings) : isFront(id) ? front : rear;
    const compound = compoundOf(isFront(id) ? tc.front : tc.rear);
    const key = `${file ? JSON.stringify(file) : 'simple'}|${compound}`;
    const g = groups.find((x) => x.key === key);
    if (g) g.corners.push(id); else groups.push({ key, file, compound, corners: [id] });
  }
  return groups.map((g, i) => ({ id: `tire-${i + 1}`, corners: g.corners, grip: { ...grip }, file: g.file, compound: g.compound }));
}

/** Read held dimensions; unknown points or measures are dropped with a warning. */
function readDimensions(raw: unknown, warnings: string[]): HeldDimension[] {
  if (!Array.isArray(raw)) return [];
  const out: HeldDimension[] = [];
  for (const r of raw) {
    if (!isObj(r)) continue;
    const root = r.root as CornerId;
    const pk = (name: unknown) => POINT_KEYS.find((k) => cornerParam(root, POINT_NAMES[k]) === name);
    const a = pk(r.a), b = pk(r.b);
    if (!(CORNER_IDS as string[]).includes(String(root)) || !a || !b || !(DIM_MEASURES as string[]).includes(String(r.measure))
      || typeof r.value !== 'number' || !Number.isFinite(r.value)) {
      warnings.push(`held dimension ${String(r.a)} → ${String(r.b)}: not understood, dropped`);
      continue;
    }
    // Format 58: measured key dimensions (older files: every one held, none on the page).
    const role = r.role === 'find' || r.role === 'watch' ? r.role : undefined;
    const range = typeof r.lo === 'number' && typeof r.hi === 'number' && Number.isFinite(r.lo) && Number.isFinite(r.hi) ? { lo: r.lo, hi: r.hi } : null;
    out.push({
      id: newDimId(), root, a, b, measure: r.measure as HeldDimension['measure'], value: r.value, travel: typeof r.travel === 'number' ? r.travel : null,
      ...(role === 'find' && !range ? { role: 'watch' as const } : role ? { role } : {}), ...(r.key === true ? { key: true } : {}), ...(range ? range : {}),
    });
  }
  return out;
}

/** A goal as saved (N3: `lo: null` — a lower limit removed; `range` — the range used instead of the target). */
type GoalJson = { on: boolean; target: FieldJson; weight: FieldJson; lo?: FieldJson | null; hi?: FieldJson; range?: boolean; level?: string; want?: string; inside?: FieldJson };
function goalJson(k: string, g: GoalSetting): GoalJson {
  return {
    on: g.on, target: fj(g.target), weight: fj(g.weight),
    ...(g.lo ? { lo: fj(g.lo) } : LOWER_LIMIT_GOALS.includes(k) ? { lo: null } : {}),
    ...(g.hi ? { hi: fj(g.hi) } : {}), ...(g.range ? { range: true } : {}), ...(g.level ? { level: g.level } : {}),
    ...(g.want ? { want: g.want } : {}), ...(g.inside ? { inside: fj(g.inside) } : {}),
  };
}
/** N3: a goal read back: its range / lower limit when saved; a file without them keeps the default (`d`). */
function readGoal(k: string, g: Json, d: GoalSetting, rf: (x: unknown, q: Quantity, fb: Field, where: string) => Field): GoalSetting {
  const lo = g.lo === null ? undefined : isObj(g.lo) ? rf(g.lo, 'ratio', d.lo ?? d.target, `${k} lower end`) : 'lo' in g ? undefined : d.lo;
  const hi = isObj(g.hi) ? rf(g.hi, 'ratio', d.hi ?? d.target, `${k} upper end`) : undefined;
  return { on: g.on === true, target: rf(g.target, 'ratio', d.target, `${k} target`), weight: rf(g.weight, 'ratio', d.weight, `${k} weight`), ...(lo ? { lo } : {}), ...(hi ? { hi } : {}), ...(g.range === true ? { range: true } : {}), ...(g.level === 'must' || g.level === 'ifPossible' ? { level: g.level } : {}),
    ...(typeof g.want === 'string' && (WANTS as readonly string[]).includes(g.want) ? { want: g.want as Want } : {}),
    ...(isObj(g.inside) ? { inside: rf(g.inside, 'ratio', { text: '5', value: 5 }, `${k} aim inside`) } : {}) };
}

/** Format 67: a goal row as saved (its kind, the corners it is about when not all four, its settings). */
type GoalRowJson = GoalJson & { id?: string; kind: string; corners?: CornerId[] };
const rowJson = (r: GoalRow): GoalRowJson => ({ id: r.id, kind: r.kind, ...(r.corners?.length && r.corners.length < 4 ? { corners: [...r.corners] } : {}), ...goalJson(r.kind, r) });
/** Round 39: a limit as saved (an end left out: no limit on that side). */
interface LimitRowJson { id: string; kind: string; on: boolean; min?: FieldJson; max?: FieldJson; corners?: string[]; by?: string; goal?: string; toCg?: boolean }
const limitJson = (r: LimitRow): LimitRowJson => ({
  id: r.id, kind: r.kind, on: r.on, ...(r.min ? { min: fj(r.min) } : {}), ...(r.max ? { max: fj(r.max) } : {}),
  ...(r.corners?.length && r.corners.length < 4 ? { corners: [...r.corners] } : {}), ...(r.by ? { by: r.by } : {}), ...(r.goal ? { goal: r.goal } : {}), ...(r.toCg ? { toCg: true } : {}),
});
/** The limits read back (unknown kinds dropped); none in the file: a new project's. */
function readLimits(raw: unknown, rf: (x: unknown, q: Quantity, fb: Field, where: string) => Field): LimitRow[] {
  if (!Array.isArray(raw)) return defaultLimits();
  const out: LimitRow[] = [];
  const zero = { text: '0', value: 0 };
  for (const l of raw as unknown[]) {
    if (!isObj(l) || typeof l.kind !== 'string' || !(LIMIT_KINDS as readonly string[]).includes(l.kind)) continue;
    const kind = l.kind as ListKind;
    const corners = Array.isArray(l.corners) ? CORNER_IDS.filter((id) => (l.corners as unknown[]).includes(id)) : [];
    out.push({
      id: typeof l.id === 'string' && l.id && !out.some((r) => r.id === l.id) ? l.id : newLimit(kind).id, kind, on: l.on === true,
      ...(isObj(l.min) ? { min: rf(l.min, 'ratio', zero, `${kind} limit min`) } : {}), ...(isObj(l.max) ? { max: rf(l.max, 'ratio', zero, `${kind} limit max`) } : {}),
      ...(isScoped(kind) && corners.length && corners.length < 4 ? { corners } : {}),
      ...(typeof l.by === 'string' && l.by ? { by: l.by } : {}), ...(typeof l.goal === 'string' && l.goal ? { goal: l.goal } : {}),
      ...(l.toCg === true && kind === 'rollCenter' ? { toCg: true } : {}),
    });
  }
  return out;
}
/** Format 95's `bounds` (one a characteristic, all on in a new project) as rows: the edited ones that were on stay on. */
function limitsOfBounds(vo: Json): Json {
  const { bounds, ...rest } = vo;
  if (!isObj(bounds)) return rest;
  const num = (x: unknown) => (isObj(x) && typeof x.value === 'number' && Number.isFinite(x.value) ? x.value : null);
  const rows = USUAL_KINDS.flatMap((k): LimitRow[] => {
    const b = bounds[k];
    if (!isObj(b)) return [];
    const [x, y] = [num(b.min), num(b.max)];
    if (x === null || y === null) return [];
    const usual = newLimit(k, undefined, false);
    // (Bump steer's number is a size: its minimum never did anything.)
    const same = (k === 'bumpSteer' || Math.min(x, y) === usual.min?.value) && Math.max(x, y) === usual.max?.value;
    const [lo, hi] = x <= y ? [b.min, b.max] : [b.max, b.min];
    return [{ ...usual, id: `limit:${k}`, on: b.on !== false && !same, ...(k === 'bumpSteer' ? {} : { min: lo as unknown as Field }), max: hi as unknown as Field }];
  });
  return { ...rest, limits: withEveryLimit(rows) as unknown as Json[] };
}
/** The goal rows read back (unknown kinds dropped). */
function readRows(raw: unknown[], rf: (x: unknown, q: Quantity, fb: Field, where: string) => Field): GoalRow[] {
  const out: GoalRow[] = [];
  for (const g of raw) {
    if (!isObj(g) || typeof g.kind !== 'string' || !(LIST_KINDS as readonly string[]).includes(g.kind)) continue;
    const kind = g.kind as ListKind;
    const d = newRow(kind, undefined, false);
    const corners = Array.isArray(g.corners) ? CORNER_IDS.filter((id) => (g.corners as unknown[]).includes(id)) : [];
    const id = typeof g.id === 'string' && g.id && !out.some((r) => r.id === g.id) ? g.id : d.id;
    out.push({ id, kind, ...readGoal(kind, g, d, rf), ...(isScoped(kind) && corners.length && corners.length < 4 ? { corners } : {}) });
  }
  return out;
}
/**
 * Round 16, R3 (format 67): an older file's goals as rows — the whole-car goals switched on (all four corners), then
 * each design's Corner goals switched on, about the corners that design is used at (`links`). Goals switched off are
 * left out (their targets went with them).
 */
export function legacyGoalRows(vehicleGoals: unknown, cornerOptimizer: unknown, links: CornerLinks, rf: (x: unknown, q: Quantity, fb: Field, where: string) => Field): GoalRow[] {
  const out: GoalRow[] = [];
  const vg = isObj(vehicleGoals) ? vehicleGoals : {};
  for (const k of VEHICLE_GOAL_KINDS) {
    const g = vg[k];
    if (!isObj(g) || g.on !== true) continue;
    const d = newRow(k, undefined, false);
    out.push({ id: d.id, kind: k, ...readGoal(k, g, d, rf) });
  }
  const co = isObj(cornerOptimizer) ? cornerOptimizer : {};
  for (const root of CORNER_IDS) {
    const o = co[root];
    const goals = isObj(o) && isObj(o.goals) ? o.goals : null;
    if (!goals) continue;
    const corners = CORNER_IDS.filter((id) => rootOf(id, links) === root);
    if (!corners.length) continue;
    for (const k of GOAL_KINDS) {
      const g = goals[k];
      if (!isObj(g) || g.on !== true) continue;
      const kind = listKindOfCorner(k as GoalKind);
      if (!(LIST_KINDS as readonly string[]).includes(kind)) continue;
      const d = newRow(kind, corners, false);
      out.push({ id: d.id, kind, ...readGoal(k, g, d, rf), ...(corners.length < 4 ? { corners } : {}) });
    }
  }
  return out;
}

/** Ranges and goals shared by both optimizer setups. */
function readRangesGoals<G extends Record<string, { on: boolean; target: Field; weight: Field }>>(
  o: Json, goals: G, validKey: (k: string) => boolean, rf: (x: unknown, q: Quantity, fb: Field, where: string) => Field,
): { ranges: Record<string, { lo: Field; hi: Field }>; goals: G } {
  const ranges: Record<string, { lo: Field; hi: Field }> = {};
  for (const [k, r] of Object.entries(isObj(o.ranges) ? o.ranges : {})) {
    if (!validKey(k) || !isObj(r)) continue;
    ranges[k] = { lo: rf(r.lo, 'length', { text: '0', value: 0 }, `${k} min`), hi: rf(r.hi, 'length', { text: '0', value: 0 }, `${k} max`) };
  }
  const gRaw = isObj(o.goals) ? o.goals : {};
  for (const k of Object.keys(goals) as (keyof G & string)[]) {
    const g = gRaw[k];
    if (!isObj(g)) continue;
    const d = goals[k]!;
    (goals as Record<string, unknown>)[k] = readGoal(k, g, d, rf);
  }
  return { ranges, goals };
}

function readVehicleOptimizer(raw: unknown, warnings: string[]): VehicleOptimizerSetup {
  const d = defaultVehicleOptimizerSetup();
  if (!isObj(raw)) return d;
  const rf = (x: unknown, q: Quantity, fb: Field, where: string) => readField(x, q, fb, `vehicle optimizer ${where}`, warnings);
  const valid = (k: string) => {
    const [root, pk, ax] = k.split('.');
    // (Round 5: the adjustments' keys too — `FL.scalar.staticCamber` …; they were dropped on reading.)
    if ((CORNER_IDS as string[]).includes(root!) && pk === 'scalar') return ['staticCamber', 'staticToe', 'tirePressure', 'rideHeight'].includes(ax!);
    // (Round 9, K2: key dimensions — `FL.dim.frameLower` …)
    if ((CORNER_IDS as string[]).includes(root!) && pk === 'dim') return (KEY_DIMS as readonly string[]).includes(ax!);
    return (CORNER_IDS as string[]).includes(root!) && (POINT_KEYS as readonly string[]).includes(pk!) && AXIS_KEYS.includes(ax!);
  };
  const { ranges } = readRangesGoals(raw, {}, valid, rf);
  // Format 67: the rows; an older file's record is converted by the caller (`legacyGoalRows`, the links needed).
  const goals = Array.isArray(raw.goals) ? readRows(raw.goals, rf) : [];
  const opt = (k: 'lateralG' | 'brakingG' | 'accelG' | 'keepClose') => (raw[k] ? rf(raw[k], 'ratio', d[k], k) : d[k]);
  const zero = { text: '0', value: 0 };
  const cw = isObj(raw.caseWeights) ? Object.fromEntries((['lateral', 'braking', 'accel', 'combined', 'exit'] as const)
    .filter((k) => typeof (raw.caseWeights as Json)[k] === 'number' && Number.isFinite((raw.caseWeights as Json)[k]))
    .map((k) => [k, Math.max(0, (raw.caseWeights as Json)[k] as number)])) : null;
  return {
    ranges, goals, lateralG: opt('lateralG'), brakingG: opt('brakingG'), accelG: opt('accelG'), keepClose: opt('keepClose'),
    ...(typeof raw.caseSource === 'string' ? { caseSource: raw.caseSource } : {}),
    ...(typeof raw.starts === 'number' && raw.starts > 1 ? { starts: Math.min(16, Math.round(raw.starts)) } : {}),
    ...(raw.combinedLatG ? { combinedLatG: rf(raw.combinedLatG, 'ratio', zero, 'braking-in-a-turn lateral g') } : {}),
    ...(raw.combinedBrakeG ? { combinedBrakeG: rf(raw.combinedBrakeG, 'ratio', zero, 'braking-in-a-turn braking g') } : {}),
    ...(raw.exitLatG ? { exitLatG: rf(raw.exitLatG, 'ratio', zero, 'power-on exit lateral g') } : {}),
    ...(raw.exitAccelG ? { exitAccelG: rf(raw.exitAccelG, 'ratio', zero, 'power-on exit accelerating g') } : {}),
    ...(cw && Object.keys(cw).length ? { caseWeights: cw } : {}),
    limits: readLimits(raw.limits, rf),
    askLimits: raw.askLimits !== false,
    ...(isObj(raw.wayCheck) ? { wayCheck: readWayCheck(raw.wayCheck) } : {}),
    ...readLoop(raw.loop),
    ...(() => { const l = readLearning(raw.heldLearning); return l ? { heldLearning: l } : {}; })(),
  };
}

/** Round 40: when what is in a goal's way is looked for. */
function readWayCheck(raw: Json): WayCheckSettings {
  const when = (x: unknown, d: WayCheck): WayCheck => (x === 'always' || x === 'past' || x === 'click' ? x : d);
  return { runs: when(raw.runs, DEFAULT_WAY_CHECK.runs), tests: when(raw.tests, DEFAULT_WAY_CHECK.tests), past: typeof raw.past === 'number' && raw.past >= 1 ? raw.past : DEFAULT_WAY_CHECK.past };
}

/** The loop's settings as saved (none known: none written). */
const loopJson = (l: LoopSettings | undefined): { loop?: LoopSettings } => (l ? { loop: { ...l, rates: { ...l.rates } } } : {});
/** The loop's settings read back: each value that reads (a number, a yes / no), the others left to the ones in use. */
function readLoop(raw: unknown): { loop?: LoopSettings } {
  if (!isObj(raw)) return {};
  const cur = loopInUse.get();
  const num = (x: unknown, fb: number | undefined) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : fb);
  const r = isObj(raw.rates) ? raw.rates : {};
  const bool = (x: unknown, fb: boolean | undefined) => (typeof x === 'boolean' ? x : fb);
  const whole = (x: unknown, min: number) => (typeof x === 'number' && Number.isInteger(x) && x >= min ? x : undefined);
  const rates = {
    springs: bool(r.springs, cur?.rates.springs) ?? true, dampers: bool(r.dampers, cur?.rates.dampers) ?? true, knees: bool(r.knees, cur?.rates.knees) ?? true, bars: bool(r.bars, cur?.rates.bars) ?? true,
    spread: num(r.spread, cur?.rates.spread) ?? 2.5, budget: num(r.budget, cur?.rates.budget) ?? 30, withLoop: bool(r.withLoop, cur?.rates.withLoop) ?? true,
  };
  return { loop: {
    maxWiden: num(raw.maxWiden, cur?.maxWiden) ?? 5, minStep: num(raw.minStep, cur?.minStep) ?? 0.25, driveTries: num(raw.driveTries, cur?.driveTries) ?? 16,
    rates, sizeBrakes: bool(raw.sizeBrakes, cur?.sizeBrakes) ?? false,
    // (Round 14, P12: absent in older files: the one in use, else both.)
    searchMoves: raw.searchMoves === 'points' || raw.searchMoves === 'assemblies' || raw.searchMoves === 'both' || raw.searchMoves === 'characteristics' ? raw.searchMoves : cur?.searchMoves ?? 'both',
    // (Round 19: the search plan decides the result, so a file without one — older ones — gets the default, not the one
    // in use: it then gives what it gave on a 12-worker computer, on any computer.)
    searchBatch: whole(raw.searchBatch, 2) ?? DEFAULT_SEARCH_BATCH,
    rateBatch: whole(raw.rateBatch, 1) ?? DEFAULT_RATE_BATCH,
    // (G5, round 42: absent in older files, which ran with these.)
    goalRate: num(raw.goalRate, undefined) ?? DEFAULT_GOAL_RATE, flatStop: num(raw.flatStop, undefined) ?? DEFAULT_FLAT_STOP,
    // (Round 45: absent in older files: the default, as the points step's stop was.)
    learnPool: num(raw.learnPool, undefined) ?? DEFAULT_LEARN_POOL, screenFull: num(raw.screenFull, undefined) ?? DEFAULT_SCREEN_FULL,
    // (Round 47: absent in older files, which ran without it.)
    wideFull: num(raw.wideFull, undefined) ?? DEFAULT_WIDE_FULL,
    // (Round 48: absent in older files, which ran without them.)
    growEnds: num(raw.growEnds, undefined) ?? 0, starts: whole(raw.starts, 1) ?? DEFAULT_STARTS,
  } };
}

const AXIS_KEYS = ['x', 'y', 'z'];

/** Read the optimizer setups; anything unknown is dropped quietly (it's a setup, not the design). */
function readOptimizer(raw: unknown, warnings: string[]): Partial<Record<CornerId, OptimizerSetup>> {
  if (!isObj(raw)) return {};
  const out: Partial<Record<CornerId, OptimizerSetup>> = {};
  for (const id of CORNER_IDS) {
    const o = raw[id];
    if (!isObj(o)) continue;
    const d = defaultOptimizerSetup();
    const rf = (x: unknown, q: Quantity, fb: Field, where: string) => readField(x, q, fb, `optimizer ${id} ${where}`, warnings);
    const ranges: OptimizerSetup['ranges'] = {};
    for (const [k, r] of Object.entries(isObj(o.ranges) ? o.ranges : {})) {
      const [pk, ax] = k.split('.');
      // Point coordinates, setup values (scalar.…) and custom linkage points (custom.…).
      const ok = ((POINT_KEYS as readonly string[]).includes(pk!) && AXIS_KEYS.includes(ax!)) || /^scalar\.(staticCamber|staticToe|tirePressure)$/.test(k) || /^custom\..+\.(p|q)\.[xyz]$/.test(k);
      if (!ok || !isObj(r)) continue;
      ranges[k] = { lo: rf(r.lo, 'length', { text: '0', value: 0 }, `${k} min`), hi: rf(r.hi, 'length', { text: '0', value: 0 }, `${k} max`) };
    }
    out[id] = {
      ranges,
      rollAngle: o.rollAngle ? rf(o.rollAngle, 'angle', d.rollAngle, 'roll angle') : d.rollAngle,
      rackCheck: o.rackCheck ? rf(o.rackCheck, 'length', d.rackCheck, 'rack check') : d.rackCheck,
      keepClose: o.keepClose ? rf(o.keepClose, 'ratio', d.keepClose, 'keep close') : d.keepClose,
      rollLoadFactor: o.rollLoadFactor ? rf(o.rollLoadFactor, 'ratio', d.rollLoadFactor, 'roll load factor') : d.rollLoadFactor,
      ...(typeof o.starts === 'number' && o.starts > 1 ? { starts: Math.min(16, Math.round(o.starts)) } : {}),
      ...(isObj(o.lengthRanges) ? { lengthRanges: Object.fromEntries((['uca', 'lca', 'tieRod'] as const).filter((k) => isObj((o.lengthRanges as Json)[k])).map((k) => {
        const r = (o.lengthRanges as Json)[k] as Json;
        return [k, { lo: rf(r.lo, 'length', { text: '0', value: 0 }, `${k} length min`), hi: rf(r.hi, 'length', { text: '0', value: 0 }, `${k} length max`) }];
      })) } : {}),
    };
  }
  return out;
}

export interface ImportResult {
  design: DesignState;
  name: string;
  warnings: string[];
  /** The file's saved test results (scores), by test id; empty when it has none. */
  results: Record<string, SavedResult>;
  /** Format 59: the base vehicle saved with it (with the file's tests), and when it was opened or started. */
  base?: { design: DesignState; at: string };
}

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Read one saved value: keep the full-precision stored value if the text still agrees, else re-parse the text. */
function readField(raw: unknown, quantity: Quantity, fallback: Field, where: string, warnings: string[]): Field {
  if (!isObj(raw)) {
    warnings.push(`${where}: missing, using default ${fallback.text}`);
    return fallback;
  }
  const text = typeof raw.text === 'string' ? raw.text : undefined;
  const stored = typeof raw.value === 'number' && Number.isFinite(raw.value) ? raw.value : undefined;
  if (text !== undefined) {
    const r = parseValue(text, quantity);
    // The text is rounded for display; keep the stored value unless the text was edited to mean something else.
    if (r.ok) return { text, value: stored !== undefined && Math.abs(r.value - stored) <= 1e-3 + 1e-4 * Math.abs(stored) ? stored : r.value };
  }
  if (stored !== undefined) return { text: text ?? String(stored), value: stored };
  warnings.push(`${where}: unreadable, using default ${fallback.text}`);
  return fallback;
}

function readRecord<K extends string>(
  raw: unknown, keys: readonly K[], quantity: (k: K) => Quantity, defaults: Record<K, Field>, section: string, warnings: string[],
): Record<K, Field> {
  const obj = isObj(raw) ? raw : {};
  const known = new Set<string>(keys);
  for (const k of Object.keys(obj)) if (!known.has(k)) warnings.push(`${section}.${k}: not used by this version, ignored`);
  return Object.fromEntries(keys.map((k) => [k, readField(obj[k], quantity(k), defaults[k], `${section}.${k}`, warnings)])) as Record<K, Field>;
}

/** A custom linkage from a file: bodies, joints with numeric points (anything malformed is dropped with a warning). */
function readCustom(raw: unknown, where: string, w: string[]): CustomLinkage | undefined {
  if (raw === undefined) return undefined;
  if (!isObj(raw)) { w.push(`${where}: not a linkage, ignored`); return undefined; }
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : NaN);
  const vec = (v: unknown) => (isObj(v) ? { x: num(v.x), y: num(v.y), z: num(v.z) } : null);
  const ok = (v: { x: number; y: number; z: number } | null): v is { x: number; y: number; z: number } => !!v && [v.x, v.y, v.z].every(Number.isFinite);
  const bodies = (Array.isArray(raw.bodies) ? raw.bodies : []).filter(isObj)
    .filter((b) => typeof b.id === 'string' && typeof b.name === 'string').map((b) => ({ id: b.id as string, name: b.name as string }));
  const joints: CustomJoint[] = [];
  for (const j of Array.isArray(raw.joints) ? raw.joints : []) {
    if (!isObj(j)) continue;
    const kind = j.kind === 'ball' || j.kind === 'hinge' || j.kind === 'rod' || j.kind === 'cylinder' || j.kind === 'slider' ? j.kind : null;
    const p = vec(j.p), q = vec(j.q);
    if (!kind || typeof j.id !== 'string' || typeof j.a !== 'string' || typeof j.b !== 'string' || !ok(p) || (kind !== 'ball' && !ok(q))) {
      w.push(`${where}: a joint couldn't be read, dropped`);
      continue;
    }
    joints.push({ id: j.id, kind, name: typeof j.name === 'string' ? j.name : j.id, a: j.a, b: j.b, p, ...(kind !== 'ball' && ok(q) ? { q } : {}) });
  }
  return { bodies, joints, ...(typeof raw.damperBody === 'string' ? { damperBody: raw.damperBody } : {}) };
}

/** Steering-arm pivot 120 mm ahead of the inner tie-rod joint (for files from before format 20). */
function withPivotDefaults(points: CornerDesign['geom']['points'], missing: boolean): CornerDesign['geom']['points'] {
  if (!missing) return points;
  const v = (k: keyof typeof points, i: number) => points[k][i]!.value;
  const f = (x: number, y: number, z: number) => [x, y, z].map((n) => ({ text: String(Number(n.toFixed(3))), value: n })) as [Field, Field, Field];
  const [x, y, z] = [v('trInner', 0), v('trInner', 1), v('trInner', 2)];
  return { ...points, strPiv1: f(x, y - 60, z + 120), strPiv2: f(x, y + 90, z + 120) };
}

/** Center-link points around the inner tie-rod joint (for files from before format 31). */
function withLinkDefaults(points: CornerDesign['geom']['points'], missing: boolean): CornerDesign['geom']['points'] {
  if (!missing) return points;
  const i = { x: points.trInner[0].value, y: points.trInner[1].value, z: points.trInner[2].value };
  return { ...points, ...(centerLinkDefaults(i) as Record<'pitEnd' | 'idlPiv1' | 'idlPiv2' | 'idlEnd', [Field, Field, Field]>) };
}

/** Rocker points built from the coilover (for files from before format 19). */
function withRockerDefaults(points: CornerDesign['geom']['points']): CornerDesign['geom']['points'] {
  const v = (k: keyof typeof points) => ({ x: points[k][0].value, y: points[k][1].value, z: points[k][2].value });
  const lay = rockerFromCoilover(v('dmpChassis'), v('dmpArm'), 'lca').rocker;
  const f = (q: { x: number; y: number; z: number }) => [q.x, q.y, q.z].map((n) => ({ text: String(Number(n.toFixed(3))), value: n })) as [Field, Field, Field];
  return { ...points, rkrPiv1: f(lay.pivot1), rkrPiv2: f(lay.pivot2), prArm: f(lay.pushrodLower), prRkr: f(lay.pushrodUpper) };
}

/** Round 38, step 6: a corner's second spring / damper (none in the file: none). */
function readSecond(raw: unknown, id: CornerId, def: CornerDesign, w: string[]): { second?: EditableSecond } {
  if (!isObj(raw)) return {};
  const own = newSecond(def.geom, 'coilover', { rate: def.spring.springRate.value, bump: def.damper.bumpDamping.value, rebound: def.damper.reboundDamping.value }).second!;
  return { second: {
    what: raw.what === 'spring' || raw.what === 'damper' ? raw.what : 'coilover',
    arm: typeof raw.arm === 'string' ? raw.arm : own.arm,
    ...readRecord(raw.fields, SECOND_KEYS, (k) => SECOND_META[k].quantity, own, `${id}.second`, w),
  } };
}

function readCorner(raw: unknown, id: CornerId, def: CornerDesign, warnings: string[], original = FORMAT_VERSION): CornerDesign {
  const c = isObj(raw) ? raw : {};
  if (!isObj(raw)) warnings.push(`${id}: missing, using the default corner`);
  const w = isObj(raw) ? warnings : [];
  const pts = isObj(c.points) ? c.points : {};
  const points = { ...def.geom.points };
  let rockerMissing = false, pivotMissing = false, linkMissing = false;
  for (const k of POINT_KEYS) {
    const name = cornerParam(id, POINT_NAMES[k]);
    const p = pts[name];
    const obj = isObj(p) ? p : {};
    // Format 18 added the multilink's rear-link ends: older files start them at the joints quietly.
    if (!isObj(p) && (k === 'ucaOut2' || k === 'lcaOut2')) { points[k] = points[k === 'ucaOut2' ? 'ucaOut' : 'lcaOut']; continue; }
    // Format 19 added the rocker points: older files get a working rocker from their coilover, quietly.
    if (!isObj(p) && (k === 'rkrPiv1' || k === 'rkrPiv2' || k === 'prArm' || k === 'prRkr')) { rockerMissing = true; continue; }
    // Format 20 added the steering-arm pivot: older files get one ahead of the inner tie-rod joint, quietly.
    if (!isObj(p) && (k === 'strPiv1' || k === 'strPiv2')) { pivotMissing = true; continue; }
    // Format 24 added the Panhard rod (solid axle, 3-link): older files take the default, quietly.
    if (!isObj(p) && (k === 'phChs' || k === 'phAxle')) continue;
    // Format 94 added the second spring's mounts: older files take the default (used only once one is added).
    if (!isObj(p) && (k === 'secChassis' || k === 'secArm') && !isObj(c.second)) continue;
    // Format 31 added the center-link steering points: older files get them around the inner tie-rod joint, quietly.
    if (!isObj(p) && (k === 'pitEnd' || k === 'idlPiv1' || k === 'idlPiv2' || k === 'idlEnd')) { linkMissing = true; continue; }
    if (!isObj(p)) w.push(`${name}: missing, using default`);
    points[k] = (['x', 'y', 'z'] as const).map((ax, i) =>
      readField(obj[ax], 'length', def.geom.points[k][i]!, `${name}.${ax}`, isObj(p) ? w : [])) as [Field, Field, Field];
  }
  const sc = isObj(c.scalars) ? c.scalars : {};
  const scalars = Object.fromEntries(SCALAR_KEYS.map((k) => {
    const name = cornerParam(id, SCALAR_META[k].name);
    // Wheel offset and rim width came with format 15; a blank rim width = the tire's measuring rim.
    const raw = sc[name];
    if (k === 'rimWidth' && (raw === undefined || (isObj(raw) && (raw.text === '' || raw.value === null)))) return [k, { text: '', value: NaN }];
    if (k === 'wheelOffset' && raw === undefined) return [k, def.geom.scalars.wheelOffset];
    return [k, readField(raw, SCALAR_META[k].quantity, def.geom.scalars[k], name, w)];
  })) as CornerDesign['geom']['scalars'];
  const damperRaw = isObj(c.damper) ? c.damper : {};
  const tireRaw = isObj(c.tire) ? c.tire : {};
  const model = tireRaw.model === 'rigid' || tireRaw.model === 'stiffness' || tireRaw.model === 'gas' ? tireRaw.model : def.tireModel;
  return {
    geom: {
      points: withLinkDefaults(withPivotDefaults(rockerMissing ? withRockerDefaults(points) : points, pivotMissing), linkMissing), scalars,
      steerMechanism: c.steerMechanism === 'arm' || c.steerMechanism === 'centerLink' ? c.steerMechanism : 'rack',
      ...(c.steeredAxle === true ? { steeredAxle: true } : {}),
      ...(isObj(c.bushing) ? { bushing: { radial: readField(c.bushing.radial, 'rate', { text: '5000', value: 5000 }, `${id}.bushing.radial`, w), axial: readField(c.bushing.axial, 'rate', { text: '1500', value: 1500 }, `${id}.bushing.axial`, w) } } : {}),
      springLayout: c.springLayout === 'rocker' ? 'rocker' : 'coilover',
      pushrodOn: c.pushrodOn === 'uca' || c.pushrodOn === 'upright' ? c.pushrodOn : 'lca',
      damperArm: c.damperArm === 'uca' || c.damperArm === 'upright' ? c.damperArm : 'lca', kind: (SUSPENSION_KINDS as string[]).includes(c.type as string) ? c.type as SuspensionKind : 'doubleWishbone',
      ...(() => { const cl = readCustom(c.custom, `${id}.custom`, w); return cl ? { custom: cl } : {}; })(), ...readSecond(c.second, id, def, w),
      ...(isObj(c.dual) ? { dual: { spacing: readField(c.dual.spacing, 'length', { text: '270', value: 270 }, `${id}.dual.spacing`, w) } } : {}) },
    spring: readRecord(c.spring, SPRING_KEYS, (k) => SPRING_META[k].quantity, def.spring, `${id}.spring`, w),
    // Damping rates are new in format 8: older files take the defaults quietly.
    damper: (() => {
      // Format 11 added the two-stage damper inputs: older files take the defaults quietly.
      const dw: string[] = [];
      const r = readRecord(damperRaw.fields, DAMPER_KEYS, (k) => DAMPER_META[k].quantity, def.damper, `${id}.damper`, dw);
      if (original >= 8) w.push(...dw.filter((x) => (original >= 11 || !DAMPER_TWO_STAGE_KEYS.some((k) => x.startsWith(`${id}.damper.${k}`))) && (original >= 71 || !x.startsWith(`${id}.damper.bumpStopDamping`))));
      return r;
    })(),
    bumpStop: typeof damperRaw.bumpStop === 'boolean' ? damperRaw.bumpStop : def.bumpStop,
    ...(damperRaw.bumpStopKind === 'rubber' || damperRaw.bumpStopKind === 'hydraulic' ? { bumpStopKind: damperRaw.bumpStopKind } : {}),
    damperMode: damperRaw.mode === 'twoStage' || damperRaw.mode === 'curve' ? damperRaw.mode : 'linear',
    // Format 36: dyno curves and a clicker (older files: none, quietly).
    ...(isObj(damperRaw.curve) ? { damperCurve: {
      softBump: String(damperRaw.curve.softBump ?? ''), softRebound: String(damperRaw.curve.softRebound ?? ''),
      firmBump: String(damperRaw.curve.firmBump ?? ''), firmRebound: String(damperRaw.curve.firmRebound ?? ''),
      clicks: Math.max(0, Math.round(Number(damperRaw.curve.clicks) || 0)), click: Math.max(0, Math.round(Number(damperRaw.curve.click) || 0)),
    } } : {}),
    tireModel: model,
    tire: readRecord(tireRaw.fields, TIRE_KEYS, (k) => TIRE_META[k].quantity, def.tire, `${id}.tire`, w),
    volumeChange: typeof tireRaw.volumeChange === 'boolean' ? tireRaw.volumeChange : def.volumeChange,
    tireSizeText: typeof tireRaw.sizeText === 'string' ? tireRaw.sizeText : '',
  };
}

function readShared(raw: unknown, axle: Axle, warnings: string[]): SharedDesign {
  const def = defaultShared();
  const all = isObj(raw) ? raw : {};
  const a = isObj(all[axle]) ? all[axle] as Json : {};
  const fields = isObj(a.fields) ? a.fields : {};
  const dl = isObj(a.dropLink) ? a.dropLink : {};
  const arb = a.antiRollBar === 'wheelRate' || a.antiRollBar === 'torsionBar' ? a.antiRollBar : 'none';
  return {
    antiRollBar: arb,
    heaveSpring: a.heaveSpring === 'wheelRate' || a.heaveSpring === 'monoshock' ? a.heaveSpring : 'none',
    arbRate: readField(fields.arbRate, SHARED_META.arbRate.quantity, def.arbRate, `shared.${axle}.arbRate`, warnings),
    barRate: readField(fields.barRate, SHARED_META.barRate.quantity, def.barRate, `shared.${axle}.barRate`, warnings),
    lever: readField(fields.lever, SHARED_META.lever.quantity, def.lever, `shared.${axle}.lever`, warnings),
    heaveRate: readField(fields.heaveRate, SHARED_META.heaveRate.quantity, def.heaveRate, `shared.${axle}.heaveRate`, warnings),
    // Round 17, R11b: the monoshock's damping (files before it: the defaults).
    monoBump: fields.monoBump === undefined ? def.monoBump : readField(fields.monoBump, 'damping', def.monoBump, `shared.${axle}.monoBump`, warnings),
    monoRebound: fields.monoRebound === undefined ? def.monoRebound : readField(fields.monoRebound, 'damping', def.monoRebound, `shared.${axle}.monoRebound`, warnings),
    dropLink: (['x', 'y', 'z'] as const).map((k, i) => readField(dl[k], 'length', def.dropLink[i]!, `shared.${axle}.dropLink.${k}`, warnings)) as [Field, Field, Field],
    ...(a.dropLinkOn === 'uca' || a.dropLinkOn === 'upright' || a.dropLinkOn === 'rocker' ? { dropLinkOn: a.dropLinkOn } : {}),
    // Round 17, R11a: the bar's geometry.
    ...(isObj(a.barEnds) && isObj(a.barEnds.pivot) && isObj(a.barEnds.tip) ? { barEnds: {
      pivot: (['x', 'y', 'z'] as const).map((k) => readField(((a.barEnds as Json).pivot as Json)[k], 'length', def.dropLink[0]!, `shared.${axle}.barEnds.pivot.${k}`, warnings)) as [Field, Field, Field],
      tip: (['x', 'y', 'z'] as const).map((k) => readField(((a.barEnds as Json).tip as Json)[k], 'length', def.dropLink[0]!, `shared.${axle}.barEnds.tip.${k}`, warnings)) as [Field, Field, Field],
    } } : {}),
  };
}

/** Round 24: the node view's dragged positions (only finite pairs; none: undefined). */
function readNodeLayout(raw: unknown): Record<string, [number, number]> | undefined {
  if (!isObj(raw)) return undefined;
  const out: Record<string, [number, number]> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n))) out[k] = [v[0] as number, v[1] as number];
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Format 80 (round 24, W3): the nodes not On (anything else: On). Format 81: the Brakes Off and the brakes they had.
 * Format 82: the proportioning valve Off or Bypassed, the handbrake Off, and the brakes of the corners the pressure
 * doesn't reach.
 */
function readNodeModes(raw: unknown): NodeModes | undefined {
  if (!isObj(raw)) return undefined;
  const ps = raw.powerSteering;
  const out: NodeModes = ps === 'off' || ps === 'bypass' ? { powerSteering: ps } : {};
  if (raw.brakes === 'off') out.brakes = 'off';
  if (raw.valve === 'off' || raw.valve === 'bypass') out.valve = raw.valve;
  if (raw.handbrake === 'off') out.handbrake = 'off';
  // (Format 86, W9: the first ABS module Off; format 90, W14: or bypassed.)
  if (raw.abs === 'off' || raw.abs === 'bypass') out.abs = raw.abs;
  const wired: Partial<Record<CornerId, BrakeMount>> = {};
  if (isObj(raw.brakesWired)) for (const id of CORNER_IDS) { const b = raw.brakesWired[id]; if (b === 'outboard' || b === 'inboard' || b === 'driveline') wired[id] = b; }
  if (Object.keys(wired).length) out.brakesWired = wired;
  return Object.keys(out).length ? out : undefined;
}

/** Format 82 (round 24, W5): the brakes as wired (corner lists; anything else dropped). */
/** Round 24, W7: a Steering node added's values. */
const RACK_KEYS = ['cFactor', 'rackLimit'] as const;

/**
 * W7 (format 84): the Steering and Power steering nodes added. A node that isn't one is dropped (with a warning); a
 * Power steering node wired from a Steering node that isn't there goes back to the first; a corner wired to a node
 * that isn't there loses its wire.
 */
function readSteerNodes(raw: unknown, steer: Record<'cFactor' | 'rackLimit' | 'assistPower', Field>, warnings: string[]): SteerNodes | undefined {
  if (!isObj(raw)) return undefined;
  const racks: SteerRackSpec[] = [];
  for (const x of Array.isArray(raw.racks) ? raw.racks : []) {
    if (!isObj(x) || typeof x.id !== 'string' || !/^steering-\d{1,4}$/.test(x.id) || racks.some((r) => r.id === x.id)) { warnings.push('steerNodes: a Steering node that isn’t one, ignored'); continue; }
    racks.push({ id: x.id, ...readRecord(x.fields, RACK_KEYS, (k) => STEER_META[k].quantity, { cFactor: steer.cFactor, rackLimit: steer.rackLimit }, `steerNodes.${x.id}`, warnings) });
  }
  const isRack = (v: unknown): v is string => v === MAIN_RACK || (typeof v === 'string' && racks.some((r) => r.id === v));
  const assists: AssistSpec[] = [];
  for (const x of Array.isArray(raw.assists) ? raw.assists : []) {
    if (!isObj(x) || typeof x.id !== 'string' || !/^psteer-\d{1,4}$/.test(x.id) || assists.some((a) => a.id === x.id)) { warnings.push('steerNodes: a Power steering node that isn’t one, ignored'); continue; }
    const mode: NodeMode = x.mode === 'off' || x.mode === 'bypass' ? x.mode : 'on';
    const f = readRecord(x.fields, ['assistPower'] as const, () => STEER_META.assistPower.quantity, { assistPower: steer.assistPower }, `steerNodes.${x.id}`, warnings);
    assists.push({ id: x.id, from: isRack(x.from) ? x.from : MAIN_RACK, mode, assistPower: f.assistPower });
  }
  const corners: Partial<Record<CornerId, string>> = {};
  const c = isObj(raw.corners) ? raw.corners : {};
  for (const id of CORNER_IDS) {
    const v = c[id];
    if (typeof v === 'string' && (racks.some((r) => r.id === v) || assists.some((a) => a.id === v))) corners[id] = v;
  }
  return tidySteerNodes({ racks, assists, corners, ...(isRack(raw.mainFrom) ? { mainFrom: raw.mainFrom } : {}) });
}

/**
 * Format 82 (W5): the corners straight from the master cylinder, the handbrake's. Format 85 (W8): the master cylinders
 * and valves added (a malformed one dropped, with a warning), and the corners wired from them (a line to a part that
 * isn't there dropped: that corner's brake back on its usual line).
 */
function readBrakeLines(raw: unknown, warnings: string[]): BrakeLines | undefined {
  if (!isObj(raw)) return undefined;
  const list = (x: unknown): CornerId[] | undefined => (Array.isArray(x) ? CORNER_IDS.filter((id) => x.includes(id)) : undefined);
  const direct = list(raw.direct), handbrake = list(raw.handbrake);
  const mcs: McSpec[] = [];
  for (const x of Array.isArray(raw.mcs) ? raw.mcs : []) {
    const type = isObj(x) ? MC_TYPES.find(([t]) => t === x.type)?.[0] : undefined;
    if (!isObj(x) || typeof x.id !== 'string' || !isMcId(x.id) || !type || mcs.some((m) => m.id === x.id)) { warnings.push('brakeLines: a master cylinder that isn’t one, ignored'); continue; }
    const corners = list(x.corners);
    // (Format 87, W10: where a Steering brake one starts, % of the steering's travel to the lock.)
    const from = type === 'steer' && typeof x.from === 'number' && Number.isFinite(x.from) && x.from >= 0 && x.from < 100 ? x.from : undefined;
    // (Format 88, W11: its Pull, from a signal node — dropped below when that node isn't in the file.)
    const pull = type === 'steer' && typeof x.pull === 'string' && isSignalId(x.pull) ? x.pull : undefined;
    mcs.push({ id: x.id, type, ...(x.off === true && x.id !== MAIN_MC && x.id !== MAIN_HANDBRAKE ? { off: true } : {}), ...(corners && type !== 'pedal' ? { corners } : {}), ...(from !== undefined ? { from } : {}), ...(pull ? { pull } : {}) });
  }
  const isPedal = (id: unknown) => typeof id === 'string' && mcsOf({ brakeLines: { mcs } }).some((m) => m.id === id && m.type === 'pedal');
  const valves: ValveSpec[] = [];
  for (const x of Array.isArray(raw.valves) ? raw.valves : []) {
    const outputs = isObj(x) && (x.outputs === 1 || x.outputs === 2 || x.outputs === 4) ? x.outputs : null;
    if (!isObj(x) || typeof x.id !== 'string' || !isValveId(x.id) || !outputs || valves.some((v) => v.id === x.id)) { warnings.push('brakeLines: a proportioning valve that isn’t one, ignored'); continue; }
    const nums = (a: unknown, max: number) => (Array.isArray(a) && a.length === outputs && a.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= max) ? a as number[] : undefined);
    const shares = nums(x.shares, 100);
    // (Format 86, W9: Knee and slope — each output's knee, bar, and slope, %.)
    const knees = nums(x.knees, 1e4), slopes = nums(x.slopes, 100);
    valves.push({
      id: x.id, from: isPedal(x.from) ? x.from as string : MAIN_MC, outputs, ...(x.mode === 'off' || x.mode === 'bypass' ? { mode: x.mode } : {}), ...(shares ? { shares } : {}),
      ...(x.kind === 'knee' ? { kind: 'knee' as const } : {}), ...(knees ? { knees } : {}), ...(slopes ? { slopes } : {}),
    });
  }
  // (Format 86, W9: the ABS modules added. Format 90, W14: in the line — each its mode, channels and their lines in;
  // the first's kept too when its channels or lines in are set.)
  const abs: AbsSpec[] = [];
  const absRaw = Array.isArray(raw.abs) ? raw.abs : [];
  const channelsRead = new Map<string, number>();
  for (const x of absRaw) {
    if (!isObj(x) || typeof x.id !== 'string' || !isAbsId(x.id) || abs.some((a) => a.id === x.id)) { warnings.push('brakeLines: an ABS module that isn’t one, ignored'); continue; }
    const channels = x.channels === 1 || x.channels === 2 || x.channels === 3 || x.channels === 4 ? x.channels : undefined;
    channelsRead.set(x.id, channels ?? (x.id === 'abs' ? 4 : 1));
    abs.push({ id: x.id, ...(x.id !== 'abs' && (x.mode === 'off' || x.mode === 'bypass') ? { mode: x.mode } : {}), ...(channels ? { channels } : {}) });
  }
  const vAll = valvesOf({ brakeLines: { valves } });
  const absCh = (id: string) => channelsRead.get(id) ?? (id === 'abs' ? 4 : 0);
  /** A source there: a Pedal master cylinder, a valve's output, an ABS module's channel. */
  const isSource = (v: unknown): v is string => {
    if (typeof v !== 'string') return false;
    const m = /^(.+):(\d)$/.exec(v);
    if (!m) return isPedal(v);
    return isAbsId(m[1]!) ? Number(m[2]) < absCh(m[1]!) : vAll.some((x) => x.id === m[1] && Number(m[2]) < x.outputs);
  };
  for (const x of absRaw) {
    const a = isObj(x) && typeof x.id === 'string' ? abs.find((y) => y.id === x.id) : undefined;
    if (!a || !isObj((x as Json).inputs)) continue;
    const ins = (x as Json).inputs as Json;
    const inputs: Record<string, string | null> = {};
    for (let k = 0; k < absCh(a.id); k++) {
      const v = ins[String(k)];
      if (v === null) inputs[String(k)] = null;
      else if (isSource(v) && !/^abs(-\d+)?:/.test(v)) inputs[String(k)] = v;
    }
    if (Object.keys(inputs).length) a.inputs = inputs;
  }
  // (A valve's input from an ABS channel, W14.)
  for (let i = 0; i < valves.length; i++) {
    const x = (Array.isArray(raw.valves) ? raw.valves : []).find((y) => isObj(y) && y.id === valves[i]!.id);
    if (isObj(x) && typeof x.from === 'string' && /^abs(-\d+)?:\d$/.test(x.from) && isSource(x.from)) valves[i] = { ...valves[i]!, from: x.from };
  }
  const pedal: Partial<Record<CornerId, string>> = {};
  const p = isObj(raw.pedal) ? raw.pedal : {};
  for (const id of CORNER_IDS) {
    const v = p[id];
    if (isSource(v)) pedal[id] = v;
  }
  const out: BrakeLines = {
    ...(direct?.length ? { direct } : {}), ...(handbrake ? { handbrake } : {}), ...(Object.keys(pedal).length ? { pedal } : {}),
    ...(mcs.length ? { mcs } : {}), ...(valves.length ? { valves } : {}), ...(abs.length ? { abs } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

/**
 * Format 81 (round 24, W4): the drive as wired — kept only as the simulation can drive it (else: the settings'). Format
 * 83 (W6): the motors added, each its wires and engine (a malformed one is dropped, with a warning).
 */
function readDriveline(raw: unknown, warnings: string[]): Driveline | undefined {
  if (!isObj(raw) || !Array.isArray(raw.motor) || !Array.isArray(raw.diffs)) return undefined;
  const ok = (t: unknown): t is string => typeof t === 'string' && /^(FL|FR|RL|RR|diff-[\w-]{1,24})$/.test(t);
  const first: unknown[] = raw.motor;
  const motors: MotorSpec[] = [];
  const taken = new Set<string>();
  for (const m of Array.isArray(raw.motors) ? raw.motors : []) {
    if (!isObj(m) || typeof m.id !== 'string' || !/^motor-\d{1,4}$/.test(m.id) || motors.some((x) => x.id === m.id)) { warnings.push('driveline.motors: a motor that isn’t one, ignored'); continue; }
    const pt = isObj(m.pt) ? m.pt : {};
    const fields = readRecord(pt.fields, PT_KEYS, (k) => PT_META[k].quantity, defaultPowertrain(), `driveline.${m.id}`, warnings);
    // (Each target driven from one place: a wire the first motor or another already has is dropped.)
    const to = [...new Set((Array.isArray(m.to) ? m.to : []).filter(ok))].filter((t) => !first.includes(t) && !taken.has(t));
    to.forEach((t) => taken.add(t));
    motors.push({ id: m.id, to, pt: { ...fields, kind: pt.kind === 'electric' || pt.kind === 'gas' || pt.kind === 'none' ? pt.kind : 'gas', ...readPtLayout(pt.layout) } });
  }
  const diffs: Driveline['diffs'] = [];
  for (const d of raw.diffs) {
    if (!isObj(d) || typeof d.id !== 'string' || !/^diff-[\w-]{1,24}$/.test(d.id) || diffs.some((x) => x.id === d.id)) continue;
    const outs = Array.isArray(d.outs) ? d.outs : [];
    diffs.push({
      id: d.id, type: d.type === 'lsd' || d.type === 'locked' ? d.type : 'open',
      ...(d.mode === 'off' || d.mode === 'bypass' ? { mode: d.mode } : {}),
      // (Format 92, round 31, R1: its final drive.)
      ...(typeof d.finalDrive === 'number' && d.finalDrive > 0 && d.finalDrive < 100 ? { finalDrive: d.finalDrive } : {}),
      outs: [ok(outs[0]) ? outs[0] : null, ok(outs[1]) ? outs[1] : null],
    });
  }
  const dl: Driveline = { motor: [...new Set(raw.motor.filter(ok))], diffs, ...(motors.length ? { motors } : {}) };
  return checkDriveline(dl) ? undefined : dl;
}

/** Format 81: the nodes' names (strings, up to 60 characters). */
function readNodeNames(raw: unknown): Record<string, string> | undefined {
  if (!isObj(raw)) return undefined;
  const out = Object.fromEntries(Object.entries(raw).filter(([k, v]) => typeof v === 'string' && v.trim() && k.length < 80).map(([k, v]) => [k, (v as string).trim().slice(0, 60)]));
  return Object.keys(out).length ? out : undefined;
}

export function importProject(data: unknown): ImportResult {
  if (!isObj(data) || data.format !== FILE_FORMAT) throw new Error('Not a Suspension Calculator project file');
  const warnings: string[] = [];
  let f: Json = data;
  let v = typeof f.formatVersion === 'number' ? f.formatVersion : 1;
  if (v > FORMAT_VERSION) {
    warnings.push(`Saved by a newer version (file format ${v}, app ${String(f.appVersion ?? '?')}); values this version doesn't know are ignored.`);
  }
  while (v < FORMAT_VERSION) {
    const step = MIGRATIONS[v];
    if (!step) throw new Error(`Can't upgrade file format ${v}`);
    f = step(f);
    v += 1;
    warnings.push(`Upgraded from file format ${v - 1} to ${v}.`);
  }

  // (Round 47, B10: the generic design, not the default car, so an older file's missing values read as they always did.)
  const def = baseDesign();
  const defCorner: CornerDesign = def.corners.FL;
  // Values that didn't exist in the file's original format take defaults quietly.
  const original = typeof data.formatVersion === 'number' ? data.formatVersion : 1;
  const older = original < 3;
  const olderThan4 = original < 4;
  const cornersRaw = isObj(f.corners) ? f.corners : {};
  const corners = Object.fromEntries(CORNER_IDS.map((id) => [id, readCorner(cornersRaw[id], id, defCorner, warnings, original)])) as Record<CornerId, CornerDesign>;
  const linksRaw = isObj(f.links) ? f.links : {};
  const links: CornerLinks = {
    frontPair: typeof linksRaw.frontPair === 'boolean' ? linksRaw.frontPair : DEFAULT_LINKS.frontPair,
    rearPair: typeof linksRaw.rearPair === 'boolean' ? linksRaw.rearPair : DEFAULT_LINKS.rearPair,
    rearFromFront: typeof linksRaw.rearFromFront === 'boolean' ? linksRaw.rearFromFront : DEFAULT_LINKS.rearFromFront,
  };
  // A solid axle or twist beam is one part under both wheels, so its left and right corners share one design
  // (a file could have them apart): link them, keeping the axle's design (the left one's when both are axles).
  for (const [pair, l, r, name] of [['frontPair', 'FL', 'FR', 'front'], ['rearPair', 'RL', 'RR', 'rear']] as const) {
    if (links[pair] || (pair === 'rearPair' && links.rearFromFront)) continue;
    const kl = corners[l].geom.kind, kr = corners[r].geom.kind;
    if (!isOneAxle(kl) && !isOneAxle(kr)) continue;
    const from = isOneAxle(kl) ? 'left' : 'right';
    if (from === 'right') corners[l] = corners[r];
    links[pair] = true;
    warnings.push(`The ${name} ${SUSPENSION_LABELS[(from === 'left' ? kl : kr)!].toLowerCase()} is one axle under both wheels: its left and right corners now share the ${from} corner's design.`);
  }
  const settingsRaw = isObj(f.settings) ? f.settings : {};
  const settingsRead = (Object.fromEntries(CORNER_IDS.map((id) => {
    const r = isObj(settingsRaw[id]) ? settingsRaw[id] as Json : {};
    return [id, {
      steered: typeof r.steered === 'boolean' ? r.steered : DEFAULT_SETTINGS[id].steered,
      // (Round 21, format 77: power steering on this corner; absent: as *Steers*.)
      ...(typeof r.powerSteering === 'boolean' ? { powerSteering: r.powerSteering } : {}),
      powered: typeof r.powered === 'boolean' ? r.powered : DEFAULT_SETTINGS[id].powered,
      brake: r.brake === 'none' || r.brake === 'inboard' || r.brake === 'outboard' || r.brake === 'driveline' ? r.brake : DEFAULT_SETTINGS[id].brake,
      drive: r.drive === 'hub' ? 'hub' : 'chassis',
      abs: typeof r.abs === 'boolean' ? r.abs : true,
      diff: r.diff === 'locked' || r.diff === 'lsd' ? r.diff : 'open',
    }];
  })) as Record<CornerId, CornerSettings>);
  // N2: one differential per axle (and a brake before it): its left corner's, the one the model used.
  const settings = oneDiffPerAxle(settingsRead);
  for (const [l, r, name] of [['FL', 'FR', 'front'], ['RL', 'RR', 'rear']] as const) {
    if (settingsRead[r].diff !== settings[r].diff) warnings.push(`The ${name} axle had a different differential on each side: one differential per axle now, the left side's (${settings[l].diff === 'lsd' ? 'limited-slip' : settings[l].diff}), as the model used.`);
  }
  const activeCorner = (CORNER_IDS as string[]).includes(String(f.activeCorner)) ? f.activeCorner as CornerId : 'FL';
  const vehicleRaw = isObj(f.vehicle) ? f.vehicle : {};
  const motion = isObj(f.motion) ? f.motion : {};
  const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : d);

  const design: DesignState = {
    presetId: typeof f.presetId === 'string' ? f.presetId : 'custom',
    ...corners.FL, // replaced with the active corner's root below
    // The variable ratio came with format 20: older files keep a constant ratio quietly.
    // Format 23: the other mechanism's own steering values (older files: none, quietly).
    // Format 30: a measured steering ratio (older files: none, quietly).
    ...(typeof f.steeringCurve === 'string' && f.steeringCurve.trim() ? { steerCurve: f.steeringCurve } : {}),
    steerSaved: Object.fromEntries(Object.entries(isObj(f.steeringSaved) ? f.steeringSaved : {})
      .filter(([m, rec]) => (m === 'rack' || m === 'arm' || m === 'centerLink') && isObj(rec))
      .map(([m, rec]) => [m, readRecord(rec, MECH_STEER_KEYS, (k) => STEER_META[k].quantity, def.steer, `steering (${m})`, warnings)])) as DesignState['steerSaved'],
    steer: (() => {
      const w: string[] = [];
      const r = readRecord(f.steering, STEER_KEYS, (k) => STEER_META[k].quantity, def.steer, 'steering', w);
      const older = isObj(f.steering) && !('cFactorLock' in f.steering);
      // Format 75 (round 21): power steering and the driver's hands; older files take the defaults quietly.
      const noSystem = isObj(f.steering) && !('assistPower' in f.steering);
      warnings.push(...w.filter((x) => !(older && x.startsWith('steering.cFactorLock'))
        && !(noSystem && STEER_SYSTEM_KEYS.some((k) => x.startsWith(`steering.${k}`)))));
      return r;
    })(),
    droop: num(motion.droop, def.droop),
    bump: num(motion.bump, def.bump),
    driver: motion.driver === 'contactPatch' ? 'contactPatch' : 'wheelCenter',
    corners, links, settings, activeCorner,
    // Files upgraded from format 1 had no vehicle inputs: use the defaults quietly.
    vehicle: (() => {
      // Files before format 10 have no ride inputs: they take the defaults quietly.
      const w: string[] = [];
      const r = readRecord(vehicleRaw.fields, VEHICLE_KEYS, (k) => VEHICLE_META[k].quantity, def.vehicle, 'vehicle', w);
      if (!olderThan4) warnings.push(...w.filter((x) => (original >= 10 || !RIDE_KEYS.some((k) => x.startsWith(`vehicle.${k}`))) && (original >= 17 || !x.startsWith('vehicle.yawInertia')) && (original >= 34 || !x.startsWith('vehicle.relaxation'))));
      return r;
    })(),
    autoPreload: typeof vehicleRaw.autoPreload === 'boolean' ? vehicleRaw.autoPreload : def.autoPreload,
    cornerLoadMode: vehicleRaw.cornerLoadMode === 'manual' ? 'manual' : 'vehicle',
    shared: { front: readShared(f.shared, 'front', older ? [] : warnings), rear: readShared(f.shared, 'rear', older ? [] : warnings) },
    // Round 17, R11c: links between the axles (two different corners on different axles each; others dropped).
    ...(() => {
      const ls = (Array.isArray(f.cornerLinks) ? f.cornerLinks : []).filter(isObj).filter((l) => (CORNER_IDS as readonly unknown[]).includes(l.a) && (CORNER_IDS as readonly unknown[]).includes(l.b)
        && isFront(l.a as CornerId) !== isFront(l.b as CornerId))
        .map((l, i) => ({
          id: typeof l.id === 'string' ? l.id : `link${i + 1}`, a: l.a as CornerId, b: l.b as CornerId, mode: l.mode === 'difference' ? 'difference' as const : 'sum' as const,
          rate: readField(l.rate, 'rate', { text: '0', value: 0 }, `cornerLinks.${i}.rate`, warnings),
          bump: readField(l.bump, 'damping', { text: '0', value: 0 }, `cornerLinks.${i}.bump`, warnings),
          rebound: readField(l.rebound, 'damping', { text: '0', value: 0 }, `cornerLinks.${i}.rebound`, warnings),
        }));
      return ls.length ? { cornerLinks: ls } : {};
    })(),
    locks: Object.fromEntries((Array.isArray(f.locks) ? f.locks : []).filter((k): k is string => typeof k === 'string').map((k) => [k, true as const])),
    wizardLocks: Object.fromEntries(Object.entries(isObj(f.wizardLocks) ? f.wizardLocks : {})
      .filter(([k, v]) => Array.isArray(f.locks) && f.locks.includes(k) && (v === 'profile' || (SETUP_STEPS as readonly string[]).includes(v as string)))) as DesignState['wizardLocks'],
    optimizer: readOptimizer(f.optimizer, warnings),
    vehicleOptimizer: (() => {
      const vo = readVehicleOptimizer(f.vehicleOptimizer, warnings);
      // Round 16, R3: an older file's goals (by kind, and per design) as rows of the one list.
      const raw = isObj(f.vehicleOptimizer) ? f.vehicleOptimizer.goals : undefined;
      // Format 95 (round 39): the kinds that showed without being in the list are rows of it, off.
      if (Array.isArray(raw)) return original < 95 ? { ...vo, goals: withEveryGoal(vo.goals) } : vo;
      const rf = (x: unknown, q: Quantity, fb: Field, where: string) => readField(x, q, fb, `goal ${where}`, warnings);
      return { ...vo, goals: withEveryGoal(legacyGoalRows(raw, f.optimizer, links, rf)) };
    })(),
    grip: isObj(f.grip) ? readRecord(f.grip, GRIP_KEYS, (k) => GRIP_META[k].quantity, defaultGrip(), 'grip', warnings) : defaultGrip(),
    // (Format 89, W13: the Tire model nodes; an older file's tires made into nodes.)
    tires: readTires(f, warnings),
    aero: (() => {
      const a = isObj(f.aero) ? f.aero : {};
      const fields = readRecord(a.fields, AERO_KEYS, (k) => AERO_META[k].quantity, defaultAero(), 'aero', isObj(f.aero) ? warnings : []);
      // A saved aero file goes through the importer again (checks it).
      const file = isObj(a.file) ? parseAero(JSON.stringify(a.file), typeof a.file.name === 'string' ? a.file.name : 'aero').model : null;
      return { ...fields, on: a.on === true, file };
    })(),
    // A set ride height came with format 48: older files rest at the design position.
    rideHeight: (() => {
      const r = isObj(f.rideHeight) ? f.rideHeight : {};
      const num = (x: unknown, dflt: number) => (isObj(x) && typeof x.value === 'number' && Number.isFinite(x.value) ? { text: typeof x.text === 'string' ? x.text : String(x.value), value: x.value } : { text: String(dflt), value: dflt });
      // Round 16, R6b (format 68): a corner's own offset from its axle's.
      const rc = isObj(r.corners) ? r.corners : {};
      const corners = Object.fromEntries(CORNER_IDS.filter((id) => isObj(rc[id])).map((id) => [id, num(rc[id], 0)]));
      return { on: r.on === true, front: num(r.front, 100), rear: num(r.rear, 100), offset: num(r.offset, 0), ...(Object.keys(corners).length ? { corners } : {}) };
    })(),
    // Upper frame width links came with format 56: older files have none, quietly.
    frameLinks: Object.fromEntries(Object.entries(isObj(f.frameLinks) ? f.frameLinks : {})
      .filter(([k, l]) => (CORNER_IDS as string[]).includes(k) && isObj(l) && (l.kind === 'same' || l.kind === 'offset'))
      .map(([k, l]) => {
        const o = (l as Json).offset;
        const offset = isObj(o) && typeof o.value === 'number' && Number.isFinite(o.value) ? { text: typeof o.text === 'string' ? o.text : String(o.value), value: o.value } : { text: '0', value: 0 };
        return [k, { kind: (l as Json).kind as 'same' | 'offset', offset }];
      })),
    // Added key dimensions came with format 57: older files list none (Known / Find ones still show as added).
    keyDims: (Array.isArray(f.keyDims) ? f.keyDims : []).filter((k): k is string => typeof k === 'string' && (() => {
      const [root, mid, d] = k.split('.');
      return (CORNER_IDS as string[]).includes(root!) && mid === 'dim' && (KEY_DIMS as readonly string[]).includes(d ?? '');
    })()),
    // The powertrain came with format 45: older files have none (only the tires limit the drive), quietly.
    powertrain: (() => {
      const a = isObj(f.powertrain) ? f.powertrain : {};
      const fields = readRecord(a.fields, PT_KEYS, (k) => PT_META[k].quantity, defaultPowertrain(), 'powertrain', isObj(f.powertrain) ? warnings : []);
      return { ...fields, kind: a.kind === 'electric' || a.kind === 'gas' ? a.kind : 'none', ...readPtLayout(a.layout) } as PowertrainSettings;
    })(),
    // Brake hydraulics came with format 21: older files have them off, quietly.
    brakes: (() => {
      const b = isObj(f.brakes) ? f.brakes : {};
      const fields = readRecord(b.fields, BRAKE_KEYS, (k) => BRAKE_META[k].quantity, defaultBrakes(), 'brakes', isObj(f.brakes) ? warnings : []);
      // Brake fade came with format 25: older files have it off, quietly.
      const fd = isObj(b.fade) ? b.fade : {};
      const fade = readRecord(fd.fields, FADE_KEYS, (k) => FADE_META[k].quantity, defaultBrakes(), 'brakes.fade', isObj(b.fade) ? warnings : []);
      // Drums, wheel room, detailed hydraulics and the ladder came with format 39: older files get discs, the simple model, quietly.
      const mo = isObj(b.more) ? b.more : {};
      const more = readRecord(mo.fields, BRAKE_MORE_KEYS, (k) => BRAKE_MORE_META[k].quantity, defaultBrakes(), 'brakes.more', isObj(b.more) ? warnings : []);
      return {
        ...fields, ...fade, ...more, on: b.on === true, tc: b.tc === true, fade: fd.on === true, dualMc: b.dualMc === true,
        drumF: mo.drumF === true, drumR: mo.drumR === true, detail: mo.detail === true, allowDiscF: mo.allowDiscF === true, allowDiscR: mo.allowDiscR === true,
      };
    })(),
    // Part strengths came with format 78: older files get the estimates, quietly.
    strength: readStrength(f.strength),
    // Node positions came with format 79: older files place every node where the layout puts it, quietly.
    ...((() => { const n = readNodeLayout(f.nodeLayout); return n ? { nodeLayout: n } : {}; })()),
    ...((() => { const m = readNodeModes(f.nodeModes); return m ? { nodeModes: m } : {}; })()),
    ...((() => { const dl = readDriveline(f.driveline, warnings); return dl ? { driveline: dl } : {}; })()),
    ...((() => { const n = readNodeNames(f.nodeNames); return n ? { nodeNames: n } : {}; })()),
    // Aero parts came with format 83: older files have none, quietly.
    ...((() => {
      const parts: AeroPart[] = [];
      for (const x of Array.isArray(f.aeroParts) ? f.aeroParts : []) {
        if (!isObj(x) || typeof x.id !== 'string' || !/^aero-\d{1,4}$/.test(x.id) || parts.some((p) => p.id === x.id)) { warnings.push('aeroParts: an aero part that isn’t one, ignored'); continue; }
        const zero = { text: '0', value: 0 };
        const fields = readRecord(x.fields, AERO_PART_KEYS, (k) => AERO_META[k].quantity, { CdA: zero, downF: zero, downR: zero }, `aeroParts.${x.id}`, warnings);
        parts.push({ id: x.id, on: x.on !== false, ...fields, ...(typeof x.filePart === 'string' && x.filePart.trim() && x.filePart.length <= 200 ? { filePart: x.filePart.trim() } : {}) });
      }
      return parts.length ? { aeroParts: parts } : {};
    })()),
    ...((() => { const l = readBrakeLines(f.brakeLines, warnings); return l ? { brakeLines: l } : {}; })()),
    ...((() => { const sg = readSignals(f.signals, warnings); return sg ? { signals: sg } : {}; })()),
    ...((() => { const sw = readSwitches(f.switches, warnings); return sw ? { switches: sw } : {}; })()),
    ...((() => { const ng = readGroups(f.nodeGroups, warnings); return ng ? { nodeGroups: ng } : {}; })()),
    ...((() => { const oc = readOpenCorners(f.openCorners), lc = readOpenCorners(f.looseCorners, oc ?? []); return { ...(oc ? { openCorners: oc } : {}), ...(lc ? { looseCorners: lc } : {}) }; })()),
    ...((() => { const nc = readNodeColors(f.nodeColors); return nc ? { nodeColors: nc } : {}; })()),
    ...((() => { const mf = readMeasureFrame(f.measureFrame); return mf && !isDefaultFrame(mf) ? { measureFrame: mf } : {}; })()),
    ...((() => {
      const raw = f.placement && typeof f.placement === 'object' ? f.placement as Record<string, unknown> : {};
      const out: Partial<Record<PlaceTarget, Placement>> = {};
      for (const t of ['fusion', 'blender'] as const) { const p = readPlacement(raw[t], t); if (p) out[t] = p; }
      return Object.keys(out).length ? { placement: out } : {};
    })()),
    // Steering and Power steering nodes added came with format 84: older files have none, quietly.
    ...((() => { const sn = readSteerNodes(f.steerNodes, def.steer, warnings); return sn ? { steerNodes: sn } : {}; })()),
    shimmy: (() => {
      const m = isObj(f.shimmy) ? f.shimmy : {};
      return { ...readRecord(m.fields, SHIMMY_KEYS, (k) => SHIMMY_META[k].quantity, defaultShimmy(), 'shimmy', isObj(f.shimmy) ? warnings : []), check: m.check !== false, handsOn: m.handsOn !== false };
    })(),
    // Towing came with format 22: older files have no trailer, quietly.
    tow: (() => {
      const t = isObj(f.tow) ? f.tow : {};
      return { ...readRecord(t.fields, TOW_KEYS, (k) => TOW_META[k].quantity, defaultTow(), 'tow', isObj(f.tow) ? warnings : []), on: t.on === true };
    })(),
    ...(['track', 'road', 'offroad', 'drift', 'towing', 'drag'].includes(f.useCase as string) ? { useCase: f.useCase as DesignState['useCase'] } : {}),
    setupStatus: Object.fromEntries(Object.entries(isObj(f.setupStatus) ? f.setupStatus : {})
      .filter(([k, v]) => (SETUP_STEPS as readonly string[]).includes(k) && (v === 'entered' || v === 'estimated'))) as DesignState['setupStatus'],
    dimensions: readDimensions(f.dimensions, warnings),
    tests: readTests(f.tests, warnings),
  };
  Object.assign(design, corners[rootOf(activeCorner, links)]);
  // (W8: two master cylinders or one is the wiring's.)
  design.brakes = { ...design.brakes, dualMc: dualOf(design) };
  // (Round 38: the nodes' versions, made to fit what they're of.)
  const versions = readVersions(f.versions, design, warnings);
  if (versions) design.versions = versions;
  // (W11: a steering brake's Pull from a signal node the file doesn't have goes back to its own rule.)
  if (design.brakeLines?.mcs?.some((m) => m.pull && !design.signals?.some((n) => n.id === m.pull))) {
    design.brakeLines = { ...design.brakeLines, mcs: design.brakeLines.mcs.map((m) => (m.pull && !design.signals?.some((n) => n.id === m.pull) ? (({ pull: _p, ...rest }) => rest)(m) : m)) };
    warnings.push('brakeLines: a steering brake’s Pull from a signal node that isn’t there, taken away');
  }
  // Before format 55 a set ride height was the chassis reference's (y = 0) above the ground: the same car is at
  // that plus the frame bottom's height in the chassis frame (round 9, K1).
  if (original < 55 && design.rideHeight.on) {
    const rail = designFrameRail(design, 0);
    if (rail) {
      const conv = (fd: Field, y: number) => { const v = Math.round((fd.value + y) * 10) / 10; return { text: String(v), value: v }; };
      design.rideHeight = { ...design.rideHeight, front: conv(design.rideHeight.front, rail.front.y), rear: conv(design.rideHeight.rear, rail.rear.y) };
      warnings.push(`Ride height is now measured to the frame bottom (the lowest frame mount): ${design.rideHeight.front.value} mm front, ${design.rideHeight.rear.value} mm rear — the car sits where it did.`);
    }
  }
  // Round 31, R1: the torque reaction is on in older files too; say so where it changes the car (it turns a solid axle).
  if (original < 92) {
    const t = torqueReactionOf(design);
    const axles = (['front', 'rear'] as const).filter((a) => t?.[a]?.on === 'axle');
    if (axles.length) warnings.push(`Torque reaction is now on: the driveshaft turns the driven solid ${axles.join(' and ')} axle about the car’s length, moving load between its wheels while it drives (final drive ${DEFAULT_FINAL_DRIVE}:1 until you set it on the differential). Turn it off on the motor’s node if you don’t want it.`);
  }
  return { design, name: typeof f.name === 'string' && f.name ? f.name : 'Imported layout', warnings, results: readResults(f.results), ...readBase(f.base, design) };
}

/** Round 31, R1 (format 92): a motor's torque reaction and how it sits, where they aren't the defaults (absent: all are). */
interface PtLayoutJson { reaction?: false; shaft?: 'lengthwise' | 'crosswise'; spin?: 'ccw'; sits?: 'front' | 'rear' | 'axle' }
function ptLayoutJson(pt: PowertrainSettings): { layout?: PtLayoutJson } {
  const l: PtLayoutJson = {
    ...(pt.reaction === false ? { reaction: false as const } : {}),
    ...(pt.shaft && pt.shaft !== 'auto' ? { shaft: pt.shaft } : {}),
    ...(pt.spin === 'ccw' ? { spin: 'ccw' as const } : {}),
    ...(pt.sits && pt.sits !== 'auto' ? { sits: pt.sits } : {}),
  };
  return Object.keys(l).length ? { layout: l } : {};
}
function readPtLayout(raw: unknown): Partial<PowertrainSettings> {
  if (!isObj(raw)) return {};
  return {
    ...(raw.reaction === false ? { reaction: false } : {}),
    ...(raw.shaft === 'lengthwise' || raw.shaft === 'crosswise' ? { shaft: raw.shaft } : {}),
    ...(raw.spin === 'ccw' ? { spin: 'ccw' as const } : {}),
    ...(raw.sits === 'front' || raw.sits === 'rear' || raw.sits === 'axle' ? { sits: raw.sits } : {}),
  };
}

/** The base vehicle saved in a file (format 59), with the file's tests; none when it is missing or unreadable. */
function readBase(raw: unknown, design: DesignState): { base?: { design: DesignState; at: string } } {
  if (!isObj(raw)) return {};
  try {
    const b = importProject(raw);
    return { base: { design: { ...b.design, tests: design.tests }, at: typeof raw.savedAt === 'string' ? raw.savedAt : '' } };
  } catch { return {}; }
}
