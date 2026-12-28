/**
 * App side of the optimizers: turns the setups (free coordinates + ranges, goals, locks) into a
 * CornerProblem or a VehicleProblem, and runs them in a Web Worker so the UI stays responsive.
 */
import { blendCurves, parseDamperCurve } from '../core/vehicle/vehicle';
import type { RolloverStats } from '../core/vehicle/rollover';
import type { DropResult, DropCheck } from '../core/tests/drop';
import { brakeCapacity, type BrakeSystem, type BrakeCapacity, type BrakeAxle, type BrakeDetail, type WheelRoom, type BiasCurve } from '../core/vehicle/brakes';
import type { BrakeThermal } from '../core/vehicle/brakeThermal';
import type { TrailerSpec } from '../core/vehicle/towing';
import { centerDiffOf, drivelineOf, driveUnits } from './driveline';
import { torqueReactionOf } from './torqueReaction';
import { dualOf, valveGains, valveBias, handbrakeFor, steerBrakesFor, kneeOnAxle, absFor, absLowFor } from './brakeLines';
import {
  GOAL_META, reportCorner, variableValue, getPoint,
  type CornerProblem, type CornerReport, type HardpointId, type ProgressInfo, type Variable, type Hold,
} from '../core/optimize/corner';
import {
  VEHICLE_GOAL_META, reportVehicle, vehicleSteps, vehicleBounds, sensitivityPlan, sensitivityResult,
  type SensitivitySample, type VehicleProblem, type VehicleReport, type VehicleVariable, type VehicleHold, type BoundKind, designRideHeight, vehicleVariableValue, geometriesAt } from '../core/optimize/vehicle';
import { dimensionMoves, frameGroups, keyDimOf, offeredDims } from '../core/optimize/keyDims';
import type { DoubleWishboneGeometry } from '../core/suspension/doubleWishbone';
import { CAR_DIMS, DIM_LABEL, dimRangeKey, dimState, isMirrored, parseDimRangeKey } from './keyDims';
import { POINT_LABELS } from './components';
import type { GripModel } from '../core/tire/grip';
import { scaleGrip, type MFCoeffs, type TireGrip } from '../core/tire/magicFormula';
import type { TirModel } from '../core/tire/tir';
import { airDensity, withoutParts, type AeroModel } from '../core/vehicle/aero';
import type { Powertrain } from '../core/vehicle/powertrain';
import type { TireSample, TireFitResult } from '../core/tire/fit';
import type { TireForceModel } from '../core/tire/model';
import { CORNER_IDS, isFront, tirePressure, type AxleShared, type CornerId, type DamperSpec, type CornerLink } from '../core/vehicle/vehicle';
import { vec3 } from '../core/math/vec3';
import type { EffortSpec } from '../core/suspension/steeringEffort';
import { strengthToJson } from '../core/suspension/strength';
import { shimmyKicks, type ShimmySpec } from '../core/optimize/shimmyOf';
import { inputPerRev, type SteeringSpec } from '../core/tests/steer';
import { racksOf, assistsOf } from './steerNodes';
import { tireOf, type TireSpec } from './tireNodes';
import { ratioSpecOf, layoutOf, activePointKeys, OPT_DEFAULT_RANGE,
  POINT_KEYS, rootOf, toGeometry, toProfile, toForceModel, mergedCorners, vehicleStaticLoads, defaultOptimizerSetup, GRIP_KEYS, MF_KEYS,
  DEFAULT_DAMPER_CURVE, type DamperCurveText, type AppState, type FadeKey, type PointKey, type OptimizerSetup, type SharedDesign, type CornerLinkDesign, type GripKey, type MFKey, type Field, type DamperKey, type DamperMode,
  type BrakeKey, type BrakeMoreKey, isVehScalar, type VehScalar, type VehUpdateKey, isHeld, STEER_META, type SteerKey,
  powerSteeringMode, type NodeModes } from './store';
import type { SteerSystem } from '../core/tests/steerTorque';
import { carGoalsOf, cornerGoalsOf } from './goalList';
import { STATE_KEY } from './anchors';
import { lockKeys, pointAxisLocked } from './locks';
import { toSpec } from './heldDimensions';
import type { SegmentSpec } from '../core/tests/segments';
import { keepBetterLine, type TestRun, type TestRunOptions, type PlaybackFrame } from '../core/tests/run';
import { assembleVehicle, type VehicleSensitivity } from '../core/optimize/vehicle';
import { rateSteps, type RateVar, type RateTest, type RateProgress, type RateResult } from '../core/optimize/rates';
import { runSteps } from '../core/optimize/leastSquares';
import { POOL_SIZE, createPool } from './workerPool';
import { statesForTests } from './tests';

const AXES = ['x', 'y', 'z'] as const;
export const varKey = (k: PointKey, axis: 0 | 1 | 2) => `${k}.${AXES[axis]}`;
export function parseVarKey(key: string): { k: PointKey; axis: 0 | 1 | 2 } | null {
  const [k, a] = key.split('.');
  const axis = AXES.indexOf(a as 'x');
  return (POINT_KEYS as readonly string[]).includes(k!) && axis >= 0 ? { k: k as PointKey, axis: axis as 0 | 1 | 2 } : null;
}
/** Custom linkage joint points: `custom.<joint>.<p|q>.<x|y|z>` ↔ the optimizer's `custom:<joint>:<p|q>`. */
export const customVarKey = (joint: string, which: 'p' | 'q', axis: 0 | 1 | 2) => `custom.${joint}.${which}.${AXES[axis]}`;
export function parseCustomVarKey(key: string): { joint: string; which: 'p' | 'q'; axis: 0 | 1 | 2 } | null {
  const m = /^custom\.(.+)\.(p|q)\.([xyz])$/.exec(key);
  return m ? { joint: m[1]!, which: m[2] as 'p' | 'q', axis: AXES.indexOf(m[3] as 'x') as 0 | 1 | 2 } : null;
}
/** The joint and point of a `custom:<joint>:<p|q>` optimizer variable (null for a hardpoint). */
export function customOfVariable(id: string): { joint: string; which: 'p' | 'q' } | null {
  if (!id.startsWith('custom:')) return null;
  const [, joint, which] = id.split(':');
  return { joint: joint!, which: which === 'q' ? 'q' : 'p' };
}
/**
 * Round 5: the vehicle optimizer's other variables — `FL.scalar.staticCamber` / `staticToe` / `tirePressure` (a
 * design's), `FL.scalar.rideHeight` (the front axle's) and `RL.scalar.rideHeight` (the rear's).
 */
export const vehScalarKey = (root: CornerId, name: VehScalar) => `${root}.scalar.${name}`;
export function parseVehScalarKey(key: string): { root: CornerId; name: VehScalar } | null {
  const [root, mid, name] = key.split('.');
  return (CORNER_IDS as string[]).includes(root!) && mid === 'scalar' && isVehScalar(name ?? '') ? { root: root as CornerId, name: name as VehScalar } : null;
}
/** A vehicle optimizer result variable as a store update (a point, or one of the other variables). */
export const vehUpdateOf = (v: { root?: CornerId; point: HardpointId | string; axis: 0 | 1 | 2 }, value: number): { root: CornerId; key: VehUpdateKey; axis: 0 | 1 | 2; value: number } =>
  ({ root: v.root!, key: isVehScalar(v.point) ? v.point : pointKeyOf(v.point as HardpointId), axis: v.axis, value });
/** The range key of a vehicle update. */
export const vehRangeKeyOf = (u: { root: CornerId; key: VehUpdateKey; axis: 0 | 1 | 2 }) =>
  (u.key === 'wheelbase' ? dimRangeKey('FL', 'wheelbase') : isVehScalar(u.key) ? vehScalarKey(u.root, u.key) : vehVarKey(u.root, u.key, u.axis));
/** The range key of a vehicle optimizer variable (a point's, another variable's, a key dimension's). */
export function vehVarRangeKey(v: { root?: CornerId; point: HardpointId | string; axis: 0 | 1 | 2 }): string {
  const d = keyDimOf(v.point);
  return d ? dimRangeKey(v.root ?? 'FL', d) : vehRangeKeyOf(vehUpdateOf(v, 0));
}
const XYZ = ['X', 'Y', 'Z'] as const;
const SCALAR_NAME: Record<VehScalar, string> = { staticCamber: 'static camber', staticToe: 'static toe', tirePressure: 'tire pressure', rideHeight: 'ride height', springRate: 'spring rate', barRate: 'anti-roll bar' };
/** A vehicle optimizer variable in words: `FL Upper arm, front pivot X`, `front ride height`, `FL Frame width, lower`, `Wheelbase`. */
export function vehVarLabel(v: { root?: CornerId; point: HardpointId | string; axis: 0 | 1 | 2 }): string {
  const d = keyDimOf(v.point);
  if (d) return CAR_DIMS.includes(d) ? DIM_LABEL[d] : `${v.root} ${DIM_LABEL[d]}`;
  if (isVehScalar(v.point)) return v.point === 'rideHeight' || v.point === 'barRate' ? `${v.root === 'FL' ? 'front' : 'rear'} ${SCALAR_NAME[v.point]}` : `${v.root} ${SCALAR_NAME[v.point]}`;
  return `${v.root ? `${v.root} ` : ''}${POINT_LABELS[pointKeyOf(v.point as HardpointId)]} ${XYZ[v.axis]}`;
}
/** R5c: an axle's anti-roll bar lock (the rate its kind uses). */
export const barLockKey = (s: Pick<AppState, 'shared'>, axle: 'front' | 'rear') => `shared.${axle}.${s.shared[axle].antiRollBar === 'torsionBar' ? 'barRate' : 'arbRate'}`;
/** A vehicle variable's unit. */
export const vehVarUnit = (point: string) =>
  (point === 'staticCamber' || point === 'staticToe' ? 'angle' : point === 'tirePressure' ? 'pressure' : 'length') as 'angle' | 'pressure' | 'length';

/**
 * A vehicle optimizer result (each variable at a value) as store updates. Round 9, K2: a key dimension becomes
 * what it moves — the X of each point it sets (from the geometry at those values, after the points' own
 * updates), the wheelbase, or both axles' ride heights (ground clearance, the rake kept).
 */
export function vehUpdatesOf(p: Pick<VehicleProblem, 'designs' | 'variables'>, vars: VehicleVariable[], values: number[]) {
  type U = { root: CornerId; key: VehUpdateKey; axis: 0 | 1 | 2; value: number };
  const out: U[] = [];
  const dimRoots = new Set<CornerId>();
  vars.forEach((v, i) => {
    const d = keyDimOf(v.point), val = values[i]!;
    if (!d) out.push(vehUpdateOf(v, val));
    else if (d === 'wheelbase') out.push({ root: 'FL', key: 'wheelbase', axis: 0, value: val });
    else if (d === 'groundClearance') {
      if (!v.ref) return;
      const m = Math.min(v.ref.front, v.ref.rear);
      out.push({ root: 'FL', key: 'rideHeight', axis: 0, value: val + v.ref.front - m }, { root: 'RL', key: 'rideHeight', axis: 0, value: val + v.ref.rear - m });
    } else dimRoots.add(v.root);
  });
  if (dimRoots.size) {
    const q = { ...p, variables: vars } as VehicleProblem;
    const geoms = geometriesAt(q, values);
    for (const root of dimRoots) {
      const idx = vars.map((v, i) => (v.root === root ? i : -1)).filter((i) => i >= 0);
      const moves = dimensionMoves(p.designs[root]!.geometry, idx.map((i) => vars[i]!), idx.map((i) => values[i]!));
      for (const id of moves.keys()) {
        const pt = getPoint(geoms[root]!, id);
        if (pt) out.push({ root, key: pointKeyOf(id), axis: 0, value: pt.x });
      }
    }
  }
  return out;
}

/** Vehicle optimizer keys carry the design (root corner): `FL.trInner.y`. */
export const vehVarKey = (root: CornerId, k: PointKey, axis: 0 | 1 | 2) => `${root}.${varKey(k, axis)}`;
export function parseVehVarKey(key: string): { root: CornerId; k: PointKey; axis: 0 | 1 | 2 } | null {
  const i = key.indexOf('.');
  const root = key.slice(0, i);
  const rest = parseVarKey(key.slice(i + 1));
  return (CORNER_IDS as string[]).includes(root) && rest ? { root: root as CornerId, ...rest } : null;
}
const POINT_OF: Record<HardpointId, PointKey> = Object.fromEntries(
  Object.entries(STATE_KEY).map(([pk, hp]) => [hp, pk]),
) as Record<HardpointId, PointKey>;
export const pointKeyOf = (id: HardpointId): PointKey => POINT_OF[id];

export const setupOf = (s: AppState): OptimizerSetup => s.optimizer[rootOf(s.activeCorner, s.links)] ?? defaultOptimizerSetup();

type RangeMap = Record<string, { lo: Field; hi: Field }>;
const rangeField = (x: number): Field => ({ text: String(Number(x.toFixed(2))), value: x });
const around = (v: number) => ({ lo: rangeField(v - OPT_DEFAULT_RANGE), hi: rangeField(v + OPT_DEFAULT_RANGE) });

/**
 * Round 18, S1 (the user: "if the user didn't set a distance or lock something then it's fine to move"): every
 * suspension hardpoint coordinate not locked is free — its range the user's (stored), else ±25 mm around where it is
 * now. Setup values, springs, bars, tire size stay free only when the user frees them (stored ranges).
 * `defaults` lists the keys added here (not the user's): the build doesn't report them as skipped.
 */
export function freeVehicleRanges(s: AppState): { ranges: RangeMap; defaults: Set<string> } {
  const ranges: RangeMap = { ...s.vehicleOptimizer.ranges };
  const defaults = new Set<string>();
  const all = mergedCorners(s);
  for (const { root } of designRoots(s)) {
    const g = all[root].geom;
    for (const k of activePointKeys(g.kind, layoutOf(g), g.steerMechanism, g.steeredAxle)) for (const a of [0, 1, 2] as const) {
      const key = vehVarKey(root, k, a);
      if (ranges[key] || pointAxisLocked(s.locks, root, k, a, g.damperArm, g.kind, layoutOf(g), g.steerMechanism, g.steeredAxle)) continue;
      ranges[key] = around(g.points[k][a].value);
      defaults.add(key);
    }
  }
  return { ranges, defaults };
}

/** Round 18, S1: the Corner optimizer's free values — the active design's unlocked hardpoints (and a custom linkage's joint points), ±25 mm unless set. */
export function freeCornerRanges(s: AppState): { ranges: RangeMap; defaults: Set<string> } {
  const ranges: RangeMap = { ...setupOf(s).ranges };
  const defaults = new Set<string>();
  const g = s.geom;
  const root = rootOf(s.activeCorner, s.links);
  for (const k of activePointKeys(g.kind, layoutOf(g), g.steerMechanism, g.steeredAxle)) for (const a of [0, 1, 2] as const) {
    const key = varKey(k, a);
    if (ranges[key] || pointAxisLocked(s.locks, root, k, a, g.damperArm, g.kind, layoutOf(g), g.steerMechanism, g.steeredAxle)) continue;
    ranges[key] = around(g.points[k][a].value);
    defaults.add(key);
  }
  if (g.kind === 'custom') {
    for (const j of g.custom?.joints ?? []) for (const w of j.kind === 'ball' ? ['p'] as const : ['p', 'q'] as const) {
      const p = w === 'q' ? j.q : j.p;
      if (!p) continue;
      for (const a of [0, 1, 2] as const) {
        const key = customVarKey(j.id, w, a);
        if (ranges[key] || s.locks[lockKeys.custom(root, j.id, w, a)]) continue;
        ranges[key] = around([p.x, p.y, p.z][a]!);
        defaults.add(key);
      }
    }
  }
  return { ranges, defaults };
}

/** Round 18, S1: the default ranges written into the store (a Tests optimize run: its rounds and widening need them fixed, not following the design). */
export function vehicleRangesFilled(s: AppState): RangeMap {
  return freeVehicleRanges(s).ranges;
}

/** A "rigid" tire is modelled as a very stiff one so every corner has a defined tire force. */
export const RIGID_TIRE: TireForceModel = { kind: 'stiffness', rate: 1e5 };

/** Magic Formula coefficients from their fields. */
/** Aerodynamics for the solver (undefined when off): the imported model or the generic values, and the air density. */
/** The brake system from the inputs (front / rear tire radii from the designs on each axle). */
export interface BrakesModel {
  system: BrakeSystem;
  capacity: BrakeCapacity;
  thermal?: BrakeThermal;
  /** Detailed hydraulics (fluid and pedal travel), when chosen. */
  detail?: BrakeDetail;
  /** Room for the brakes inside each axle's wheel. */
  room: { front: WheelRoom; rear: WheelRoom };
  /** Tire radius per axle, mm. */
  tireRadius: { front: number; rear: number };
}

export function brakesOf(s: Pick<AppState, 'brakes'> & Partial<Pick<AppState, 'settings' | 'nodeModes' | 'brakeLines' | 'vehicle'>> & Parameters<typeof mergedCorners>[0]): BrakesModel | null {
  const b = s.brakes;
  if (!b?.on) return null;
  const v = (k: BrakeKey | BrakeMoreKey) => b[k].value;
  const axle = (side: 'F' | 'R', drum: boolean): BrakeAxle => ({
    kind: drum ? 'drum' : 'disc',
    mcBore: v(`mcBore${side}`), pistonDiameter: v(`pistonDia${side}`), pistonsPerSide: v(`pistons${side}`), padMu: v(`padMu${side}`), rotorRadius: v(`rotorR${side}`),
    wheelCylinder: v(`wcBore${side}`), drumRadius: v(`drumR${side}`), brakeFactor: v(`brakeFactor${side}`), fadeSensitivity: drum ? v('drumFadeK') : 1,
  });
  // (Round 24, W8: the axles on two master cylinders as wired — a balance bar between them — or one tandem.)
  const wired = s.settings ? { settings: s.settings, nodeModes: s.nodeModes, brakeLines: s.brakeLines, ...(s.vehicle ? { vehicle: s.vehicle } : {}) } : null;
  const system: BrakeSystem = {
    maxPedalForce: v('maxPedalForce'), pedalRatio: v('pedalRatio'), boost: v('boost'), dualMc: wired ? dualOf(wired) : b.dualMc, balanceFront: v('balanceFront') / 100,
    front: axle('F', !!b.drumF), rear: axle('R', !!b.drumR),
  };
  // One brake through the differential: one rotor for the axle (round 5).
  if (s.settings?.FL?.brake === 'driveline') system.front.rotors = 1;
  if (s.settings?.RL?.brake === 'driveline') system.rear.rotors = 1;
  const all = mergedCorners(s);
  const g = (id: CornerId) => all[rootOf(id, s.links)].geom.scalars;
  const r = (id: CornerId) => g(id).tireDiameter.value / 2;
  // (W8: each circuit's pressure share through its proportioning valve, from the braking each axle makes at full pressure.)
  // (W9: a Knee-and-slope valve's, at the pressure its master cylinder makes at the most pedal force.)
  if (wired) {
    const nat = brakeCapacity(system, { front: r('FL'), rear: r('RL') });
    const gain = valveGains(wired, nat.axleForce, { front: nat.pressure.front / 100, rear: nat.pressure.rear / 100 });
    if (gain.front !== 1 || gain.rear !== 1) system.gain = gain;
  }
  const room = (id: CornerId): WheelRoom => ({ rimDiameter: g(id).rimDiameter.value, clearance: v('brakeRoom'), padHeight: v('padHeight') });
  const f = (k: FadeKey) => b[k].value;
  const thermal: BrakeThermal | undefined = b.fade ? {
    rotorMass: { front: f('rotorMassF'), rear: f('rotorMassR') }, cooling: f('cooling'),
    fadeStart: f('fadeStart'), fadeEnd: f('fadeEnd'), fadeLoss: f('fadeLoss') / 100, air: f('fadeAir'), start: f('fadeStartTemp'),
    sensitivity: { front: system.front.fadeSensitivity ?? 1, rear: system.rear.fadeSensitivity ?? 1 },
  } : undefined;
  const detail: BrakeDetail | undefined = b.detail ? {
    mcStroke: v('mcStroke'), maxPedalTravel: v('maxPedalTravel'), padClearance: v('padClearance'), shoeClearance: v('shoeClearance'),
    compliance: { front: v('complianceF'), rear: v('complianceR') },
  } : undefined;
  const tireRadius = { front: r('FL'), rear: r('RL') };
  return { system, capacity: brakeCapacity(system, tireRadius), ...(thermal ? { thermal } : {}), ...(detail ? { detail } : {}), room: { front: room('FL'), rear: room('RL') }, tireRadius };
}

/**
 * Round 24, W5: the brake bias the tests use (front share, 0–1), as the brakes are wired: the proportioning valve's
 * bias, the hydraulics' own split (the master cylinders and calipers; worked out even with the hydraulics not
 * modelled) for an axle wired straight from the master cylinder, or between them (`brakeLines.ts` § brakeBias).
 */
export function brakeBiasOf(s: Parameters<typeof brakesOf>[0] & Pick<AppState, 'vehicle' | 'settings' | 'nodeModes' | 'brakeLines'>, brakes?: BrakesModel | null): number {
  // (W8: both axles on one valve's outputs, or one axle braked: exact. Else the hydraulics' split, with each circuit's
  // pressure share through its valve — worked out even with the hydraulics not modelled.)
  const exact = valveBias(s);
  if (exact !== null) return exact;
  const nat = (brakes ?? brakesOf({ ...s, brakes: { ...s.brakes, on: true } }))?.capacity.bias ?? NaN;
  return Number.isFinite(nat) ? nat : s.vehicle.brakeBias.value / 100;
}

/**
 * Round 24, W9: the brake bias as the braking force rises, when an axle is on a Knee-and-slope valve (else undefined:
 * the one bias throughout). From the hydraulics (modelled or not) at 25 pedal forces up to the most: each circuit's
 * pressure, each valve's output for it, the axles' forces.
 */
export function brakeBiasCurveOf(s: Parameters<typeof brakeBiasOf>[0]): BiasCurve | undefined {
  if (!kneeOnAxle(s)) return undefined;
  const m = brakesOf({ ...s, brakes: { ...s.brakes, on: true } });
  if (!m) return undefined;
  const base = brakeCapacity({ ...m.system, gain: undefined }, m.tireRadius);
  const force: number[] = [], bias: number[] = [];
  for (let k = 1; k <= 25; k++) {
    const x = k / 25;
    const g = valveGains(s, base.axleForce, { front: (x * base.pressure.front) / 100, rear: (x * base.pressure.rear) / 100 });
    const f = x * base.axleForce.front * g.front, r = x * base.axleForce.rear * g.rear;
    if (!(f + r > 0)) continue;
    force.push(f + r);
    bias.push(f / (f + r));
  }
  return force.length > 1 ? { force, bias } : undefined;
}

/** The trailer from the towing inputs, or undefined when not towing. */
export function trailerOf(s: Pick<AppState, 'tow'>): TrailerSpec | undefined {
  const t = s.tow;
  if (!t?.on) return undefined;
  return {
    mass: t.trailerMass.value, tongueShare: t.tongueShare.value / 100, hitchHeight: t.hitchHeight.value, hitchBehindRear: t.hitchBehindRear.value,
    hitchToAxle: t.hitchToAxle.value, cgHeight: t.trailerCgHeight.value, brakeShare: t.trailerBrakes.value / 100, yawRadius: t.trailerYawRadius.value,
    ...(t.tongueLimit.value > 0 ? { tongueLimit: t.tongueLimit.value * 9.80665 } : {}),
  };
}

/** Round 31, R2: the frame's twist for the core (N·m/° → N·m/rad; the axis height above the ground unless automatic), or none. */
export function frameTwistOf(s: Pick<AppState, 'vehicle'>): VehicleProblem['frameTwist'] {
  const v = s.vehicle;
  if (!(v.frameStiffness.value > 0)) return undefined;
  return {
    stiffness: (v.frameStiffness.value * 180) / Math.PI, damping: Math.max(0, v.frameDamping.value / 100),
    ...(v.frameAxis.value > 0 ? { axisHeight: v.frameAxis.value } : {}),
  };
}

/** The powertrain for the core (none: only the tires limit the drive). */
export function powertrainOf(s: Pick<AppState, 'powertrain'>): Powertrain | undefined {
  const a = s.powertrain;
  if (!a || a.kind === 'none') return undefined;
  const v = (k: keyof typeof a) => (a[k] as { value: number }).value;
  return {
    kind: a.kind, peakTorque: Math.max(0, v('peakTorque')), peakPower: Math.max(0, v('peakPower')), maxRpm: Math.max(1, v('maxRpm')),
    ...(a.kind === 'gas' ? { torqueRpm: v('torqueRpm'), powerRpm: v('powerRpm'), idleRpm: v('idleRpm'), clutchRpm: v('clutchRpm') } : {}),
    ratio: Math.max(1e-3, v('ratio')), efficiency: Math.min(1, Math.max(0, v('efficiency') / 100)),
  };
}

/**
 * Round 24, W6: the motors added in the node view that drive something, for the core (absent with none: the runs'
 * keys unchanged). Each with its own powertrain, corners and center differential.
 */
export function motorsOf(s: Pick<AppState, 'driveline' | 'settings'>): VehicleProblem['motors'] {
  const dl = drivelineOf(s);
  if (!dl.motors?.length) return undefined;
  const units = driveUnits(dl, s.settings);
  const out = dl.motors.flatMap((m) => {
    const u = units.find((x) => x.motor === m.id);
    if (!u?.corners.length) return [];
    const pt = powertrainOf({ powertrain: m.pt });
    return [{ corners: u.corners, ...(pt ? { powertrain: pt } : {}), ...(u.center && u.center !== 'open' ? { centerDiff: u.center } : {}) }];
  });
  return out.length ? out : undefined;
}

export function aeroOf(s: Pick<AppState, 'aero'> & Partial<Pick<AppState, 'aeroParts'>>): { model: AeroModel; rho: number; wind?: [number, number, number] } | undefined {
  const a = s.aero;
  // Round 24, W6: the aero parts added (a front wing, a rear wing…) On, their areas together, on top of the Aero's; with
  // the Aero Off, the parts alone (its air and its drag height still theirs).
  const on = (s.aeroParts ?? []).filter((x) => x.on && !x.filePart);
  // Round 30, A3: the file's parts whose Aero nodes are Off are left out of it.
  const offFile = (s.aeroParts ?? []).filter((x) => x.filePart && !x.on).map((x) => x.filePart!);
  const parts = on.length ? on.reduce((t, x) => ({ CdA: t.CdA + x.CdA.value, ClAf: t.ClAf - x.downF.value, ClAr: t.ClAr - x.downR.value }), { CdA: 0, ClAf: 0, ClAr: 0 }) : null;
  if (a && !a.on && parts) {
    return { model: { name: 'parts', CdA: 0, ClAf: 0, ClAr: 0, parts, rideHeightRef: 'absolute', dragHeight: a.dragHeight.value }, rho: airDensity(a.altitude.value, a.temperature.value), ...(a.wind && (a.wind[0] || a.wind[1]) ? { wind: a.wind } : {}) };
  }
  if (!a?.on) return undefined;
  // The side force, roll sensitivity and balance shift (generic values) also apply to an imported model that has none.
  const extra = {
    ...(a.CsA.value ? { CsA: a.CsA.value, sideCp: a.sideCp.value } : {}),
    ...(a.rollSensF.value || a.rollSensR.value ? { rollSens: { front: a.rollSensF.value, rear: a.rollSensR.value } } : {}),
    ...(a.yawBalance.value ? { yawBalance: a.yawBalance.value } : {}),
  };
  const own: AeroModel = a.file ? { ...extra, ...withoutParts(a.file, offFile) } : { name: 'generic', CdA: a.CdA.value, ClAf: -a.downF.value, ClAr: -a.downR.value, rideHeightRef: 'absolute', dragHeight: a.dragHeight.value, ...extra };
  const model: AeroModel = parts ? { ...own, parts } : own;
  return { model, rho: airDensity(a.altitude.value, a.temperature.value), ...(a.wind && (a.wind[0] || a.wind[1]) ? { wind: a.wind } : {}) };
}

/**
 * Round 18, S6b: the state a varied road with f × the grip drives — every tire model's friction × f (the simple
 * Magic Formula's μ terms, each .tir's LMUX / LMUY, the contact-patch model's μ_ref). f = 1: the state itself.
 */
export function gripScaledState(s: AppState, f: number): AppState {
  if (f === 1) return s;
  const fieldTimes = (x: Field) => ({ ...x, text: String(x.value * f), value: x.value * f });
  const tir = <T,>(m: T): T => (m && typeof m === 'object' && (m as { kind?: string }).kind === 'tir' ? scaleGrip(m as unknown as TireGrip, f) as unknown as T : m);
  return {
    ...s,
    // (Round 24, W13: every Tire model node's.)
    tires: s.tires.map((t) => ({
      ...t, file: tir(t.file),
      grip: { ...t.grip, pDx1: fieldTimes(t.grip.pDx1), pDx2: fieldTimes(t.grip.pDx2), pDy1: fieldTimes(t.grip.pDy1), pDy2: fieldTimes(t.grip.pDy2) },
    })),
    grip: { ...s.grip, muRef: fieldTimes(s.grip.muRef) },
  };
}

/** Round 18, S6c: the state a varied road's wind drives (world m/s; it acts only with aero on). */
export function windState(s: AppState, wind: [number, number, number]): AppState {
  return wind[0] || wind[1] ? { ...s, aero: { ...s.aero, wind } } : s;
}

/** The tire grip model of an axle (its left corner's Tire model node's). */
export function tireGripFor(s: Pick<AppState, 'tires'>, axle: 'front' | 'rear'): TireGrip {
  return tireGripForCorner(s, axle === 'front' ? 'FL' : 'RL');
}

/** Round 16, R6b: the corners' own ride height offsets (none set: nothing). */
export function cornerRideOffsets(r: AppState['rideHeight']): { corners?: Partial<Record<CornerId, number>> } {
  const e = Object.entries(r.corners ?? {}).filter(([, f]) => f && Number.isFinite(f.value) && f.value !== 0);
  return e.length ? { corners: Object.fromEntries(e.map(([id, f]) => [id, f!.value])) } : {};
}

/**
 * Round 16, R6 — round 24, W13: a corner's tire grip model, its Tire model node's (its file, or its simple
 * coefficients). The same object for every corner on one node (a node's simple model is made once per node list).
 */
export function tireGripForCorner(s: Pick<AppState, 'tires'>, id: CornerId): TireGrip {
  return gripOfNodes(s.tires).get(tireOf(s.tires, id).id)!;
}
const gripMemo = new WeakMap<readonly TireSpec[], Map<string, TireGrip>>();
function gripOfNodes(tires: readonly TireSpec[]): Map<string, TireGrip> {
  let m = gripMemo.get(tires);
  if (!m) { m = new Map(tires.map((t) => [t.id, tireGripOf(t.grip, t.file)])); gripMemo.set(tires, m); }
  return m;
}

/**
 * The corners' grip models for the whole-car problem when they aren't all one tire (else undefined: the problem's
 * `tireGrip` is every corner's).
 */
export function tireGripCornersOf(s: Pick<AppState, 'tires'>): Partial<Record<CornerId, TireGrip>> | undefined {
  const one = CORNER_IDS.every((id) => tireOf(s.tires, id) === tireOf(s.tires, 'FL'));
  return one ? undefined : Object.fromEntries(CORNER_IDS.map((id) => [id, tireGripForCorner(s, id)]));
}

/**
 * W13: the tires' grip against temperature for the problem — per axle (each its left corner's node), and per corner
 * where a corner's differs from its axle's (none: every tire 'none').
 */
export function tireCompoundsOf(s: Pick<AppState, 'tires'>): Pick<VehicleProblem, 'tireCompound' | 'tireCompoundCorners'> {
  const of = (id: CornerId) => tireOf(s.tires, id).compound;
  if (CORNER_IDS.every((id) => of(id) === 'none')) return {};
  const axle = { front: of('FL'), rear: of('RL') };
  const own = CORNER_IDS.filter((id) => of(id) !== axle[isFront(id) ? 'front' : 'rear']);
  return { tireCompound: axle, ...(own.length ? { tireCompoundCorners: Object.fromEntries(own.map((id) => [id, of(id)])) } : {}) };
}

/** The tire grip model in use: a loaded `.tir` file, or the simple coefficients. */
export const tireGripOf = (g: Record<MFKey, Field>, file?: TirModel | null): TireGrip =>
  file ?? (Object.fromEntries(MF_KEYS.map((k) => [k, g[k].value])) as unknown as MFCoeffs);

export const gripModelOf = (g: Record<GripKey, Field>): GripModel =>
  Object.fromEntries(GRIP_KEYS.map((k) => [k, g[k].value])) as unknown as GripModel;

/** Round 17, R11c: the links between axles in solver units (a damper only when it has some damping). */
export const cornerLinksOf = (links: readonly CornerLinkDesign[]): CornerLink[] => links.filter((l) => l.a !== l.b).map((l) => ({
  a: l.a, b: l.b, mode: l.mode, rate: l.rate.value, ...(l.bump.value > 0 || l.rebound.value > 0 ? { damper: { bump: l.bump.value, rebound: l.rebound.value } } : {}),
}));

/** Shared components of an axle, in solver units. */
export const toAxleShared = (a: SharedDesign): AxleShared => ({
  antiRollBar: a.antiRollBar === 'wheelRate' ? { kind: 'wheelRate', rate: a.arbRate.value }
    : a.antiRollBar === 'torsionBar'
      // N·m/deg → N·mm/rad
      ? { kind: 'torsionBar', barRate: a.barRate.value * 1000 * (180 / Math.PI), lever: a.lever.value, ...(a.barEnds ? { ends: { pivot: vec3(a.barEnds.pivot[0].value, a.barEnds.pivot[1].value, a.barEnds.pivot[2].value), tip: vec3(a.barEnds.tip[0].value, a.barEnds.tip[1].value, a.barEnds.tip[2].value) } } : {}) }
      : { kind: 'none' },
  heaveSpring: a.heaveSpring === 'wheelRate' ? { kind: 'wheelRate', rate: a.heaveRate.value }
    : a.heaveSpring === 'monoshock' ? { kind: 'monoshock', rate: a.heaveRate.value, damper: { bump: a.monoBump.value, rebound: a.monoRebound.value } } : { kind: 'none' },
});

export const holdsFor = (s: AppState, root: CornerId): Hold[] => {
  const out: Hold[] = s.dimensions.filter((d) => d.root === root && isHeld(d)).map((d) => ({ dimension: toSpec(d) }));
  for (const arm of ['uca', 'lca'] as const) {
    for (const which of ['length', 'inclination', 'planAngle', 'frontViewAngle'] as const) {
      if (s.locks[lockKeys.derived(root, arm, which)]) out.push({ arm, which });
    }
  }
  return out;
};

/** Round 9, K4: measured key dimensions set to Find — kept within their range (they don't drive points). */
export const rangesFor = (s: AppState, root: CornerId): { hold: Hold; lo: number; hi: number }[] =>
  s.dimensions.filter((d) => d.root === root && d.role === 'find' && Number.isFinite(d.lo) && Number.isFinite(d.hi))
    .map((d) => ({ hold: { dimension: toSpec(d) }, lo: Math.min(d.lo!, d.hi!), hi: Math.max(d.lo!, d.hi!) }));

export interface BuiltProblem<P> {
  problem: P;
  /** Free coordinates skipped because they're locked (or belong to a design that no longer exists). */
  skippedLocked: string[];
  /** Why it can't run yet (no goals, no variables…). */
  blockers: string[];
  /** Round 9, K2 (vehicle): free values skipped because a key dimension sets them (its points' X, the ride heights). */
  skippedDims?: string[];
}

export function buildProblem(s: AppState): BuiltProblem<CornerProblem> {
  const o = setupOf(s);
  const root = rootOf(s.activeCorner, s.links);
  const geometry = toGeometry(s.geom);
  const skippedLocked: string[] = [];
  // R5a: the design's key dimensions set to Find (Key dimensions; shared with the Whole car optimizer).
  const gd = geometryDims(s, root, geometry, (k) => s.vehicleOptimizer.ranges[k]);
  const variables: Variable[] = [...gd.variables];
  const skippedDims: string[] = [];
  // Round 18, S1: every unlocked hardpoint is free (±25 mm unless the user set its range).
  const free = freeCornerRanges(s);
  for (const [key, r] of Object.entries(free.ranges)) {
    // Setup values: static camber / toe (deg), the tire's set pressure (kPa).
    const sv = key.startsWith('scalar.') ? key.slice(7) : null;
    if (sv) {
      // Locked setup values (by hand, or entered in the setup wizard) stay as they are.
      const lockKey = sv === 'tirePressure' ? lockKeys.field(root, 'tire', 'pressure') : lockKeys.field(root, 'scalar', sv);
      if (s.locks[lockKey]) { skippedLocked.push(key); continue; }
      if (sv === 'staticCamber' || sv === 'staticToe' || (sv === 'tirePressure' && s.tireModel === 'gas')) variables.push({ point: sv, axis: 0, lo: r.lo.value, hi: r.hi.value });
      continue;
    }
    const cv = parseCustomVarKey(key);
    if (cv) {
      // A custom linkage's joint point (only while the design is one).
      if (s.locks[lockKeys.custom(root, cv.joint, cv.which, cv.axis)]) { skippedLocked.push(key); continue; }
      if (s.geom.kind === 'custom' && s.geom.custom?.joints.some((j) => j.id === cv.joint)) variables.push({ point: `custom:${cv.joint}:${cv.which}`, axis: cv.axis, lo: r.lo.value, hi: r.hi.value });
      continue;
    }
    const v = parseVarKey(key);
    if (!v) continue;
    if (v.axis === 0 && gd.setBy.has(STATE_KEY[v.k] as HardpointId)) { if (!free.defaults.has(key)) skippedDims.push(key); continue; }
    if (pointAxisLocked(s.locks, root, v.k, v.axis, s.geom.damperArm, s.geom.kind, layoutOf(s.geom), s.geom.steerMechanism, s.geom.steeredAxle)) { skippedLocked.push(key); continue; }
    variables.push({ point: STATE_KEY[v.k] as HardpointId, axis: v.axis, lo: r.lo.value, hi: r.hi.value });
  }
  // Round 16, R3: the project's goal rows that cover a corner of this design.
  const goals = cornerGoalsOf(s.vehicleOptimizer.goals, root, (id) => rootOf(id, s.links));
  const rack = Math.abs(o.rackCheck.value);
  const model = toForceModel(s.tireModel, s.tire, s.volumeChange);
  const staticLoad = s.cornerLoadMode === 'vehicle'
    ? vehicleStaticLoads(s.vehicle, mergedCorners(s), s.links)[s.activeCorner]
    : s.spring.cornerLoad.value;
  const problem: CornerProblem = {
    geometry, droop: -Math.abs(s.droop), bump: Math.abs(s.bump), samples: 9,
    rackPositions: rack > 0 && s.settings[s.activeCorner].steered ? [-rack, rack] : [],
    rollAngle: o.rollAngle.value, wheelbase: s.vehicle.wheelbase.value, goals, variables, holds: holdsFor(s, root), keepClose: Math.max(0, o.keepClose.value), starts: o.starts ?? 1,
    ranges: (['uca', 'lca', 'tieRod'] as const).flatMap((k) => {
      const r = o.lengthRanges?.[k];
      if (!r) return [];
      const hold: Hold = k === 'tieRod' ? { dimension: { a: 'trInner', b: 'trOuter', measure: 'distance', value: 0, travel: null } } : { arm: k, which: 'length' };
      return [{ hold, lo: r.lo.value, hi: r.hi.value }];
    }).concat(rangesFor(s, root)),
    tire: model ? { profile: toProfile(s.geom), model, staticLoad, rollLoadFactor: o.rollLoadFactor.value, grip: gripModelOf(s.grip), tireGrip: tireGripForCorner(s, s.activeCorner), pressure: tirePressure(model) } : undefined,
    ...(s.settings[s.activeCorner].steered && s.geom.kind !== 'twistBeam' ? { steering: effortSpecOf(s, staticLoad, s.activeCorner) } : {}),
  };
  const blockers: string[] = [];
  if (!goals.length) blockers.push('Turn on at least one goal.');
  if (!variables.length) blockers.push('Everything is locked: unlock a coordinate (Locks) or free a setup value.');
  if (goals.length && goals.every((g) => g.weight <= 0)) blockers.push('Every goal has weight 0.');
  if (!model && goals.some((g) => GOAL_META[g.kind].maximize)) blockers.push('Contact area and grip need a tire model (Tire: stiffness or air spring).');
  return { problem, skippedLocked, blockers, ...(skippedDims.length ? { skippedDims } : {}) };
}

/** The steering-effort goals' inputs: ratio at center, parking μ, pneumatic trail, the check's lateral g, the tire load. */
export function effortSpecOf(s: Pick<AppState, 'steer' | 'steerCurve'> & Partial<Pick<AppState, 'settings' | 'nodeModes' | 'steerNodes'>>, load: number, corner?: CornerId): EffortSpec {
  const sys0 = steerSystemOf(s);
  // (Round 24, W7: a corner's own assist — the Power steering node it's wired through, or none — and its own rack's
  // travel per turn, when it's on a node added.)
  const own = corner && s.settings ? assistsOf(s as Parameters<typeof assistsOf>[0], sys0.assistPower)?.[corner] : undefined;
  const sys = own === undefined ? sys0 : { ...sys0, assistPower: own };
  const rack = corner && s.settings ? racksOf(s as Parameters<typeof racksOf>[0], { cFactor: s.steer.cFactor.value })?.[corner] : undefined;
  return {
    cFactor: inputPerRev(0, ratioSpecOf(s)) * (rack ? Math.abs(rack.scale) || 1 : 1), mu: s.steer.mu.value, load,
    lateralG: s.steer.effortG.value, pneumaticTrail: s.steer.pneumaticTrail.value,
    ...(sys.assistPower > 0 ? { assist: sys } : {}),
  };
}

/**
 * Round 21: power steering is on where a steered corner has it ticked (absent: as *Steers*); without settings, on.
 * Round 24, W3: not with the power steering node bypassed (by hand) or Off.
 */
export const powerSteeringOn = (settings: AppState['settings'] | undefined, modes?: NodeModes) =>
  powerSteeringMode(modes) === 'on' && (!settings || CORNER_IDS.some((id) => settings[id].steered && settings[id].powerSteering !== false));

/**
 * Round 21, V1 + V2: power steering and the driver's hands, from the steering inputs (W, shares, rad/s, N·m). Its power is
 * 0 (manual) when no steered corner has power steering ticked.
 */
export function steerSystemOf(s: Pick<AppState, 'steer'> & Partial<Pick<AppState, 'settings' | 'nodeModes'>>): SteerSystem {
  const v = (k: SteerKey) => s.steer[k]?.value ?? STEER_META[k].initial;
  const D = Math.PI / 180;
  return {
    assistPower: powerSteeringOn(s.settings, s.nodeModes) ? Math.max(0, v('assistPower')) : 0, assistFeel: Math.min(1, Math.max(0, v('assistFeel') / 100)),
    assistTaper: Math.min(1, Math.max(0, v('assistTaper') / 100)), assistSpeed: Math.max(10, v('assistSpeed')) * D,
    friction: Math.max(0, v('steerFriction')), driverTorque: Math.max(1, v('driverTorque')), handSpeed: Math.max(10, v('handSpeed')) * D,
    returnSpeed: Math.max(0, v('returnSpeed')), returnG: Math.max(0.01, v('returnG')),
  };
}

/**
 * The car's steering for the tests: which corners steer, the first rack's ratio and limit, and (round 24, W7) the
 * corners on a Steering node added (its own ratio and limit) and each corner's assist when a Power steering node added
 * (or a rack added) is in use — absent otherwise, so the runs' keys are unchanged.
 */
export function steeringOf(s: Pick<AppState, 'settings' | 'steer' | 'steerCurve'> & Partial<Pick<AppState, 'nodeModes' | 'steerNodes'>>): SteeringSpec {
  const main = { cFactor: s.steer.cFactor.value };
  const racks = racksOf(s, main);
  const assist = assistsOf(s, steerSystemOf(s).assistPower);
  let rackLimit = Math.abs(s.steer.rackLimit.value);
  // (With no corner on the first rack, the steering wheel's travel ends where the first of the racks used reaches its own.)
  if (racks) {
    const onMain = CORNER_IDS.some((id) => s.settings[id].steered && !racks[id]);
    if (!onMain) {
      const ends = Object.values(racks).map((r) => (Math.abs(r!.scale) > 1e-9 ? r!.limit / Math.abs(r!.scale) : Infinity));
      const end = Math.min(...ends);
      if (Number.isFinite(end) && end > 0) rackLimit = end;
    }
  }
  return {
    steered: Object.fromEntries(CORNER_IDS.map((id) => [id, s.settings[id].steered])) as SteeringSpec['steered'],
    rackLimit, cFactor: s.steer.cFactor.value, cFactorLock: s.steer.cFactorLock.value,
    ...(ratioSpecOf(s).curve ? { curve: ratioSpecOf(s).curve } : {}),
    ...(racks ? { racks } : {}),
    ...(assist ? { assist } : {}),
  };
}

/** Steering-effort inputs for each steered design (by root corner), with that corner's static tire load. */
function effortByDesign(s: AppState): Partial<Record<CornerId, EffortSpec>> {
  const all = mergedCorners(s);
  const loads = vehicleStaticLoads(s.vehicle, all, s.links);
  const out: Partial<Record<CornerId, EffortSpec>> = {};
  for (const { root, corners } of designRoots(s)) {
    if (all[root].geom.kind === 'twistBeam' || !corners.some((id) => s.settings[id].steered)) continue;
    out[root] = effortSpecOf(s, loads[root], corners.find((id) => s.settings[id].steered));
  }
  return out;
}

/** The shimmy inputs (angles to rad, shares to fractions; the imbalance at the front rim, kg·m). */
export function shimmySpecOf(s: AppState): ShimmySpec {
  const m = s.shimmy;
  const rim = mergedCorners(s)[rootOf('FL', s.links)].geom.scalars.rimDiameter.value / 2000;
  return {
    stiffness: Math.max(1, m.shimStiffness.value), damper: Math.max(0, m.shimDamper.value), steeringWheelInertia: Math.max(1e-4, m.swInertia.value),
    handsOn: m.handsOn, maxSpeed: Math.max(5, m.shimMaxSpeed.value), imbalance: (Math.max(0, m.imbalance.value) / 1000) * rim, check: m.check,
    wear: { freePlay: (Math.max(0, m.freePlay.value) * Math.PI) / 180, stiffness: Math.max(0.01, m.wornStiffness.value / 100), damper: Math.max(0, m.wornDamper.value / 100) },
  };
}

/** The corner designs in use (root corners) and which corners share each. */
export function designRoots(s: Pick<AppState, 'links'>): { root: CornerId; corners: CornerId[] }[] {
  const roots = [...new Set(CORNER_IDS.map((id) => rootOf(id, s.links)))];
  return roots.map((root) => ({ root, corners: CORNER_IDS.filter((id) => rootOf(id, s.links) === root) }));
}

/** A design's damper for the ride model (high-speed rates and knees only for two-stage dampers). */
export function damperOf(d: { damper: Record<DamperKey, Field>; damperMode: DamperMode; damperCurve?: DamperCurveText }): DamperSpec {
  const v = (k: DamperKey) => Math.max(0, d.damper[k].value);
  const base = { bump: v('bumpDamping'), rebound: v('reboundDamping') };
  if (d.damperMode === 'curve') {
    // Dyno curves, at the clicker's position between full soft and full firm.
    const c = d.damperCurve ?? DEFAULT_DAMPER_CURVE;
    const t = c.clicks > 0 ? Math.min(1, Math.max(0, c.click / c.clicks)) : 0;
    const curve = (soft: string, firm: string) => blendCurves(parseDamperCurve(soft).pts, parseDamperCurve(firm).pts, t);
    const bump = curve(c.softBump, c.firmBump), rebound = curve(c.softRebound, c.firmRebound);
    // The low-speed slope stands in for the rate where a single rate is needed (damping ratios).
    const slope = (pts: [number, number][], fallback: number) => (pts.length ? pts[0]![1] / Math.max(pts[0]![0], 1e-6) : fallback);
    return { bump: slope(bump, base.bump), rebound: slope(rebound, base.rebound), curve: { bump, rebound } };
  }
  return d.damperMode === 'twoStage'
    ? { ...base, bumpHigh: v('bumpDampingHigh'), reboundHigh: v('reboundDampingHigh'), bumpKnee: v('bumpKnee'), reboundKnee: v('reboundKnee') }
    : base;
}

/**
 * A design's geometry key dimensions (round 9, K2; R5a: the Corner optimizer too): a Find one is a variable (its range
 * in the vehicle optimizer's free values, shared by both optimizers); a Known, Find or linked frame width sets its frame
 * points' X, and a Find track the wheel center's, so their own X variables are skipped (`setBy`).
 */
export function geometryDims(s: AppState, root: CornerId, g: DoubleWishboneGeometry, range: (key: string) => { lo: Field; hi: Field } | undefined): { variables: Variable[]; setBy: Set<HardpointId> } {
  const variables: Variable[] = [];
  const setBy = new Set<HardpointId>();
  const mirror = isMirrored(s.links, root);
  const groups = frameGroups(g);
  const link = s.frameLinks[root];
  const offsetKey = dimRangeKey(root, 'frameOffset');
  const offsetFree = link?.kind === 'offset' && !!s.vehicleOptimizer.ranges[offsetKey];
  for (const d of offeredDims(g)) {
    if (d === 'frameOffset') continue;
    const st = dimState(s, root, d);
    if (st === 'unsure') continue;
    const grp = d === 'frameLower' ? groups.lower : d === 'frameUpper' ? groups.upper : null;
    if (grp) for (const id of grp.points) setBy.add(id);
    if (st === 'linked') {
      const r = offsetFree ? range(offsetKey) : null;
      if (r) variables.push({ point: 'dim:frameOffset', axis: 0, lo: r.lo.value, hi: r.hi.value, mirror });
      continue;
    }
    if (st !== 'find') continue;
    const r = range(dimRangeKey(root, d));
    if (!r) continue;
    if (d === 'track') setBy.add('wheelCenter');
    const linkTo = d === 'frameLower' && link && !offsetFree ? { link: link.kind === 'same' ? 0 : link.offset.value } : {};
    variables.push({ point: `dim:${d}`, axis: 0, lo: r.lo.value, hi: r.hi.value, mirror, ...linkTo });
  }
  return { variables, setBy };
}

/**
 * The car as the app has it now, as a problem and built once: the panels that read it share one build (round 34, L4;
 * the store's state is never changed in place, so the same state is the same car). Read only.
 */
export function currentCar(s: AppState): { problem: VehicleProblem; asm: ReturnType<typeof assembleVehicle> } {
  let c = CURRENT_CAR.get(s);
  if (!c) {
    const { problem } = buildVehicleProblem(s);
    c = { problem, asm: assembleVehicle(problem, Object.fromEntries(Object.entries(problem.designs).map(([r, d]) => [r, d!.geometry]))) };
    CURRENT_CAR.set(s, c);
  }
  return c;
}
const CURRENT_CAR = new WeakMap<AppState, { problem: VehicleProblem; asm: ReturnType<typeof assembleVehicle> }>();

/** `caseSource` overrides the optimizer's load-case source (a test id or 'all'), e.g. for the Tests optimize loop. */
export function buildVehicleProblem(s: AppState, over: { caseSource?: string; plans?: Parameters<typeof statesForTests>[3] } = {}): BuiltProblem<VehicleProblem> {
  const brakes = brakesOf(s);
  const brk = brakes ? {
    limit: { front: brakes.capacity.axleForce.front, rear: brakes.capacity.axleForce.rear, maxPedal: brakes.system.maxPedalForce },
  } : null;
  const o = { ...s.vehicleOptimizer, ...(over.caseSource ? { caseSource: over.caseSource } : {}) };
  const all = mergedCorners(s);
  const roots = designRoots(s).map((r) => r.root);
  const designs: VehicleProblem['designs'] = {};
  for (const root of roots) {
    const d = all[root];
    designs[root] = {
      geometry: toGeometry(d.geom), profile: toProfile(d.geom), model: toForceModel(d.tireModel, d.tire, d.volumeChange) ?? RIGID_TIRE,
      springRate: d.spring.springRate.value, freeLength: d.spring.freeLength.value, unsprungMass: d.spring.unsprungMass.value,
      damping: damperOf(d),
      bumpStop: d.bumpStop ? { length: d.damper.bumpStopLength.value, rate: d.damper.bumpStopRate.value, ...(d.bumpStopKind && d.bumpStopKind !== 'elastic' ? { kind: d.bumpStopKind, damping: d.damper.bumpStopDamping.value } : {}) } : undefined,
    };
  }
  const variables: VehicleVariable[] = [];
  const skippedLocked: string[] = [];
  // Round 9, K2: the key dimensions (keyDims.ts). A Find one is a variable; a Known, Find or linked frame width
  // sets its frame points' X (and Find track the wheel center's), so their own X variables are skipped.
  const skippedDims: string[] = [];
  const setBy = new Set<string>();
  const usedDims = new Set<string>();
  const range = (key: string) => { const r = o.ranges[key]; if (r) usedDims.add(key); return r; };
  for (const root of roots) {
    const gd = geometryDims(s, root, designs[root]!.geometry, range);
    variables.push(...gd.variables.map((v) => ({ ...v, root })));
    for (const id of gd.setBy) setBy.add(`${root}.${id}`);
  }
  const fl = rootOf('FL', s.links);
  const carDim = (d: 'wheelbase' | 'groundClearance') => (roots.includes(fl) ? dimState(s, fl, d) : 'unsure');
  const wb = carDim('wheelbase') === 'find' ? range(dimRangeKey(fl, 'wheelbase')) : null;
  if (wb) variables.push({ root: 'FL', point: 'dim:wheelbase', axis: 0, lo: wb.lo.value, hi: wb.hi.value });
  const gcState = carDim('groundClearance');
  const gc = gcState === 'find' ? range(dimRangeKey(fl, 'groundClearance')) : null;
  const clearance: VehicleVariable | null = gc ? { root: 'FL', point: 'dim:groundClearance', axis: 0, lo: gc.lo.value, hi: gc.hi.value } : null;
  if (clearance) variables.push(clearance);
  // Round 18, S1: every unlocked hardpoint of every design is free (±25 mm unless the user set its range).
  const free = freeVehicleRanges(s);
  for (const [key, r] of Object.entries(free.ranges)) {
    if (parseDimRangeKey(key)) { if (!usedDims.has(key)) skippedLocked.push(key); continue; }
    // Round 5: a design's static camber / toe / tire pressure, an axle's ride height.
    const sv = parseVehScalarKey(key);
    if (sv?.name === 'rideHeight' && gcState !== 'unsure') { skippedDims.push(key); continue; }
    if (sv) {
      const d = all[sv.root];
      const axle = sv.root === 'FL' ? 'front' : 'rear';
      const lock = sv.name === 'tirePressure' ? lockKeys.field(sv.root, 'tire', 'pressure') : sv.name === 'rideHeight' ? null
        : sv.name === 'springRate' ? lockKeys.field(sv.root, 'spring', 'springRate') : sv.name === 'barRate' ? barLockKey(s, axle) : lockKeys.field(sv.root, 'scalar', sv.name);
      // R5c: a spring on a design that has one; a bar on an axle that has one (its root FL / RL).
      const usable = sv.name === 'rideHeight' ? (sv.root === 'FL' || sv.root === 'RL')
        : sv.name === 'barRate' ? (sv.root === 'FL' || sv.root === 'RL') && s.shared[axle].antiRollBar !== 'none'
        : roots.includes(sv.root) && (sv.name !== 'tirePressure' || d.tireModel === 'gas') && (sv.name !== 'springRate' || d.geom.kind !== 'rigid');
      if (!usable || (lock && s.locks[lock])) { skippedLocked.push(key); continue; }
      variables.push({ root: sv.root, point: sv.name, axis: 0, lo: r.lo.value, hi: r.hi.value });
      continue;
    }
    const v = parseVehVarKey(key);
    if (!v) continue;
    if (v.axis === 0 && setBy.has(`${v.root}.${STATE_KEY[v.k]}`)) { if (!free.defaults.has(key)) skippedDims.push(key); continue; }
    if (!roots.includes(v.root) || pointAxisLocked(s.locks, v.root, v.k, v.axis, all[v.root].geom.damperArm, all[v.root].geom.kind, layoutOf(all[v.root].geom), all[v.root].geom.steerMechanism, all[v.root].geom.steeredAxle)) { skippedLocked.push(key); continue; }
    variables.push({ root: v.root, point: STATE_KEY[v.k] as HardpointId, axis: v.axis, lo: r.lo.value, hi: r.hi.value });
  }
  const holds: VehicleHold[] = roots.flatMap((root) => holdsFor(s, root).map((h) => ({ ...h, root })));
  const keptRanges = roots.flatMap((root) => rangesFor(s, root).map((r) => ({ ...r, root })));
  // Round 16, R3: every goal row — the car's own and the scoped ones, and the Corner-only ones for each design in scope.
  const { goals, designGoals } = carGoalsOf(o.goals, (id) => rootOf(id, s.links));
  // F28: the characteristic bounds that are on.
  const bounds = Object.entries(o.bounds ?? {}).filter(([, b]) => b.on).map(([k, b]) => ({ kind: k as BoundKind, min: Math.min(b.min.value, b.max.value), max: Math.max(b.min.value, b.max.value) }));
  const v = s.vehicle;
  const dl = (a: SharedDesign) => (a.antiRollBar === 'torsionBar' ? vec3(a.dropLink[0].value, a.dropLink[1].value, a.dropLink[2].value) : null);
  const problem: VehicleProblem = {
    designs,
    ...(bounds.length ? { bounds } : {}),
    roots: Object.fromEntries(CORNER_IDS.map((id) => [id, rootOf(id, s.links)])) as Record<CornerId, CornerId>,
    settings: Object.fromEntries(CORNER_IDS.map((id) => [id, {
      // (Round 24, W9: ABS from the ABS modules wired to it that are On.)
      brake: s.settings[id].brake, drive: s.settings[id].powered ? s.settings[id].drive : 'none', abs: absFor(s, id), ...(absLowFor(s, id) ? { absLow: true } : {}),
    }])) as VehicleProblem['settings'],
    diff: { front: s.settings.FL.diff, rear: s.settings.RL.diff },
    // Round 24, W4: the center differential as wired (absent when open or not there: the runs' keys unchanged).
    ...((() => { const c = centerDiffOf(s); return c && c !== 'open' ? { centerDiff: c } : {}; })()),
    // Round 31, R1: the driveshafts' torque reaction as wired (absent where it does nothing: the runs' keys unchanged).
    ...((() => { const t = torqueReactionOf(s); return t ? { torqueReaction: t } : {}; })()),
    // Round 31, R2: the frame's twist (absent while it's rigid: 0).
    ...(frameTwistOf(s) ? { frameTwist: frameTwistOf(s)! } : {}),
    steering: steeringOf(s),
    ...(goals.some((g) => VEHICLE_GOAL_META[g.kind].limit || g.kind === 'recentering') ? { effort: effortByDesign(s) } : {}),
    ride: { rollInertia: Math.max(0.1, v.rollInertia.value), pitchInertia: Math.max(0.1, v.pitchInertia.value), yawInertia: Math.max(0.1, v.yawInertia.value), tireDamping: Math.max(0, v.tireDamping.value), relaxation: Math.max(0, v.relaxation.value) },
    mass: v.mass.value, cg: { x: v.cgX.value, height: v.cgY.value, z: v.cgZ.value }, seat: { ahead: v.seatAhead.value, above: v.seatAbove.value }, wheelbase: v.wheelbase.value,
    rollingResistance: Math.max(0, v.rollingResistance.value), pneumaticTrail: s.steer.pneumaticTrail.value,
    steerSystem: steerSystemOf(s),
    shimmy: shimmySpecOf(s),
    // (Round 24, W13: each Tire model node's grip against temperature.)
    ...tireCompoundsOf(s),
    // Round 23, step 3: the parts' own strengths (absent while every part is on the estimate at 1.5×: the runs' keys unchanged).
    ...(s.strength && strengthToJson(s.strength) ? { strength: s.strength } : {}),
    brakeBias: brakeBiasOf(s, brakes), driveSplit: v.driveSplit.value / 100, autoPreload: s.autoPreload,
    // (W9: the bias as the braking force rises, with a Knee-and-slope valve: absent otherwise, the runs' keys unchanged.)
    ...((() => { const c = brakeBiasCurveOf(s); return c ? { brakeBiasCurve: c } : {}; })()),
    ...(brk ? { brakeLimit: brk.limit } : {}),
    // (Round 24, W5: the handbrake as wired.)
    ...(handbrakeFor(s) ? { handbrake: handbrakeFor(s) } : {}),
    // (W10: the steering brakes as wired.)
    ...(steerBrakesFor(s) ? { steerBrakes: steerBrakesFor(s) } : {}),
    // (W11: the signal nodes, when a steering brake's Pull is wired from one.)
    ...(s.signals?.length && steerBrakesFor(s)?.some((b) => b.pull) ? { signals: s.signals } : {}),
    ...(s.brakes.tc ? { brakeTC: true } : {}),
    ...(brakes?.thermal ? { brakeThermal: brakes.thermal } : {}),
    ...(brakes?.detail ? { brakeDetail: { system: brakes.system, detail: brakes.detail } } : {}),
    ...(trailerOf(s) ? { trailer: trailerOf(s)! } : {}),
    shared: { front: toAxleShared(s.shared.front), rear: toAxleShared(s.shared.rear) },
    ...(s.cornerLinks?.length ? { links: cornerLinksOf(s.cornerLinks) } : {}),
    dropLinks: { front: dl(s.shared.front), rear: dl(s.shared.rear) },
    dropLinkOn: { front: s.shared.front.dropLinkOn ?? 'lca', rear: s.shared.rear.dropLinkOn ?? 'lca' },
    droop: Math.abs(s.droop), bump: Math.abs(s.bump),
    cases: {
      lateralG: Math.max(0, o.lateralG.value), brakingG: Math.max(0, o.brakingG.value), accelG: Math.max(0, o.accelG.value),
      ...(o.combinedLatG && o.combinedBrakeG ? { combined: { lateralG: Math.max(0, o.combinedLatG.value), brakingG: Math.max(0, o.combinedBrakeG.value) } } : {}),
      ...(o.exitLatG && o.exitAccelG ? { exit: { lateralG: Math.max(0, o.exitLatG.value), accelG: Math.max(0, o.exitAccelG.value) } } : {}),
      ...(o.caseWeights ? { weights: o.caseWeights } : {}),
    },
    // R5b: the cornering limit while braking brakes at the Braking-in-a-turn g (when set).
    ...(o.combinedBrakeG && o.combinedBrakeG.value > 0 ? { limitBrakingG: o.combinedBrakeG.value } : {}),
    states: o.caseSource && (o.caseSource === 'all' || s.tests.some((x) => x.id === o.caseSource))
      ? statesForTests(s.tests, o.caseSource, { wheelbase: v.wheelbase.value, halfTrack: Math.abs(toGeometry(all[rootOf('FL', s.links)].geom).wheel.center.x) }, over.plans) : undefined,
    goals, ...(designGoals.length ? { designGoals } : {}), variables, holds, ...(keptRanges.length ? { ranges: keptRanges } : {}), aero: aeroOf(s), ...(powertrainOf(s) ? { powertrain: powertrainOf(s) } : {}), ...(motorsOf(s) ? { motors: motorsOf(s) } : {}),
    ...(s.rideHeight?.on ? { rideHeight: { front: s.rideHeight.front.value, rear: s.rideHeight.rear.value, ...cornerRideOffsets(s.rideHeight) } } : {}), frameOffset: s.rideHeight?.offset?.value ?? 0, grip: gripModelOf(s.grip), tireGrip: tireGripFor(s, 'front'), ...(tireOf(s.tires, 'RL') !== tireOf(s.tires, 'FL') ? { tireGripRear: tireGripFor(s, 'rear') } : {}), ...(tireGripCornersOf(s) ? { tireGripCorners: tireGripCornersOf(s) } : {}), keepClose: Math.max(0, o.keepClose.value), starts: o.starts ?? 1,
  };
  // Ground clearance moves both axles' ride heights from where they are (set, or the design position).
  if (clearance) {
    const rh = problem.rideHeight;
    const dr = rh?.front !== undefined && rh?.rear !== undefined ? null : designRideHeight(problem);
    const ref = { front: rh?.front ?? dr!.front, rear: rh?.rear ?? dr!.rear };
    if (Number.isFinite(ref.front) && Number.isFinite(ref.rear)) clearance.ref = ref;
    else { variables.splice(variables.indexOf(clearance), 1); skippedLocked.push(dimRangeKey(fl, 'groundClearance')); }
  }
  const blockers: string[] = [];
  const weights = [...goals.map((g) => g.weight), ...designGoals.map((d) => d.goal.weight)];
  if (!weights.length) blockers.push('Turn on at least one goal.');
  if (!variables.length) blockers.push('Everything is locked: unlock a coordinate (Locks) or free an adjustment.');
  if (weights.length && weights.every((w) => w <= 0)) blockers.push('Every goal has weight 0.');
  const c = problem.cases;
  const anyCase = c.lateralG || c.brakingG || c.accelG || (c.combined && c.combined.lateralG && c.combined.brakingG);
  if (!problem.states?.length && !anyCase && goals.some((g) => !['geometry', 'limit', 'brakeLimit', 'liftOff', 'drop'].includes(VEHICLE_GOAL_META[g.kind].uses))) {
    blockers.push('Turn on at least one load case (cornering, braking, accelerating or braking in a turn).');
  }
  return { problem, skippedLocked, blockers, skippedDims };
}

export type RunResult<R> = R & { status: string; iterations: number; cost0: number; cost: number };
export interface RunHandle<R> {
  stop(): void;
  done: Promise<{ result: RunResult<R>; stopped: boolean }>;
}

type Msg<R> = { type: 'progress'; info: ProgressInfo } | { type: 'done'; result: R & { lsq: { status: string; iterations: number; cost0: number; cost: number } } } | { type: 'error'; message: string };

function run<P, R>(kind: 'corner' | 'vehicle', problem: P, onProgress: (p: ProgressInfo) => void, reportAt: (x: number[] | null) => R): RunHandle<R> {
  const worker = new Worker(new URL('./optimizer.worker.ts', import.meta.url), { type: 'module' });
  let last: ProgressInfo | null = null;
  let finish: (v: Awaited<RunHandle<R>['done']>) => void = () => {};
  let fail: (e: unknown) => void = () => {};
  const done = new Promise<Awaited<RunHandle<R>['done']>>((res, rej) => { finish = res; fail = rej; });
  worker.onmessage = (e: MessageEvent) => {
    const m = e.data as Msg<R>;
    if (m.type === 'progress') { last = m.info; onProgress(m.info); return; }
    worker.terminate();
    if (m.type === 'error') { fail(new Error(m.message)); return; }
    const r = m.result;
    finish({ result: { ...r, status: r.lsq.status, iterations: r.lsq.iterations, cost0: r.lsq.cost0, cost: r.lsq.cost }, stopped: false });
  };
  worker.onerror = (e) => { worker.terminate(); fail(new Error(e.message || 'Optimizer worker failed')); };
  worker.postMessage({ kind, problem });
  return {
    done,
    stop: () => {
      worker.terminate();
      // Best point so far (or the start, if no iteration finished yet).
      const report = reportAt(last?.x ?? null);
      finish({ result: { ...report, status: 'stopped', iterations: last?.iteration ?? 0, cost0: last?.cost0 ?? NaN, cost: last?.cost ?? NaN }, stopped: true });
    },
  };
}

export const runOptimizer = (problem: CornerProblem, onProgress: (p: ProgressInfo) => void): RunHandle<CornerReport> =>
  run('corner', problem, onProgress, (x) => reportCorner(problem, x ?? problem.variables.map((v) => variableValue(problem.geometry, v))));

const runVehicleOnce = (problem: VehicleProblem, onProgress: (p: ProgressInfo) => void): RunHandle<VehicleReport> =>
  POOL_SIZE > 1 && problem.variables.length > 1
    ? runVehicleParallel(problem, onProgress)
    : run('vehicle', problem, onProgress, (x) => reportVehicle(problem, x ?? (() => { const ride0 = problem.variables.some((v) => v.point === 'rideHeight') ? designRideHeight(problem) : undefined; return problem.variables.map((v) => vehicleVariableValue(problem, v, ride0)); })()));

/**
 * The vehicle optimizer. Final checks before the result is offered:
 *  - with the Shimmy margin goal, the worn kick test (real free play, imbalance) at the fastest speeds; if the wheels
 *    still wobble the margin asked for goes up by 0.03 and the optimizer continues from there (at most twice);
 *  - R4: with the Survives-a-drop goal, first the calibration (the starting design's real drop height sets the factor
 *    on the energy estimate: dropEnergy.ts), and after the run the real drop of the result from the goal's height (in
 *    a worker: parts and the driver judged as Vehicle results → Drop height); if it fails, the energy goal's height goes
 *    up 10 % and the optimizer continues (at most twice). The last check is in the result (`dropCheck`).
 */
export function runVehicleOptimizer(problem: VehicleProblem, onProgress: (p: ProgressInfo) => void): RunHandle<VehicleReport> {
  const shimmyOn = !!problem.shimmy && problem.goals.some((g) => g.kind === 'shimmy');
  const dropGoal = problem.goals.find((g) => g.kind === 'drop' && g.weight > 0);
  if (!shimmyOn && !dropGoal) return runVehicleOnce(problem, onProgress);
  let cur: RunHandle<VehicleReport> | null = null;
  let stopped = false;
  let job: { cancel(): void } | null = null;
  let finishEarly: (v: Awaited<RunHandle<VehicleReport>['done']>) => void = () => {};
  const early = new Promise<Awaited<RunHandle<VehicleReport>['done']>>((res) => { finishEarly = res; });
  type Geoms = Partial<Record<CornerId, import('../core/suspension/doubleWishbone').DoubleWishboneGeometry>>;
  const withGeoms = (q: VehicleProblem, geoms: Geoms): VehicleProblem => ({
    ...q, designs: Object.fromEntries(Object.entries(q.designs).map(([r, d]) => [r, { ...d!, geometry: geoms[r as CornerId] ?? d!.geometry }])),
  });
  const wobbles = (geoms: VehicleReport['geometries']) => [1, 0.8, 0.6].some((k) => shimmyKicks(problem, problem.shimmy!.maxSpeed * k, geoms as never)?.worn.shimmies);
  const dropped = async (geoms: Geoms): Promise<DropCheck | null> => {
    if (!dropGoal) return null;
    try {
      const j = runDropCheckJob(withGeoms(problem, geoms), dropGoal.target);
      job = j;
      return await j.done;
    } catch { return null; } finally { job = null; }
  };
  const done = (async () => {
    // The calibration (once, before the run; the energy estimate alone is far on the safe side).
    let base = problem;
    let cal: { k: number; real: number } | null = null;
    if (dropGoal && problem.dropCalibration === undefined) {
      try {
        const j = runDropCalibrationJob(problem);
        job = j;
        cal = await j.done;
      } catch { cal = null; } finally { job = null; }
      if (cal) base = { ...problem, dropCalibration: cal.k };
    }
    if (stopped) return early;
    let q = base;
    cur = runVehicleOnce(base, onProgress);
    let out = await cur.done;
    let shimmyK = 0, dropK = 0;
    let check: DropCheck | null = null;
    for (;;) {
      if (out.stopped || stopped) break;
      const geoms = out.result.geometries as Geoms;
      const wob = shimmyOn && shimmyK < 2 && wobbles(geoms);
      check = await dropped(geoms);
      if (stopped) break;
      const fell = !!check && !check.passes && !check.why && dropK < 2;
      if (!wob && !fell) break;
      if (wob) shimmyK++;
      if (fell) dropK++;
      q = withGeoms({
        ...q, goals: q.goals.map((g) => (g.kind === 'shimmy' && wob ? { ...g, target: g.target + 0.03 } : g.kind === 'drop' && fell ? { ...g, target: g.target * 1.1 } : g)),
      }, geoms);
      cur = runVehicleOnce(q, onProgress);
      const next = await cur.done;
      // Report against the original start (the moves add up).
      const rep = reportVehicle(base, next.result.variables.map((v) => v.after));
      out = { result: { ...next.result, ...rep, ...(shimmyK ? { shimmyRecheck: shimmyK } : {}), ...(dropK ? { dropRecheck: dropK } : {}) } as RunResult<VehicleReport>, stopped: next.stopped };
    }
    if (check || cal) out = { ...out, result: { ...out.result, ...(check ? { dropCheck: check } : {}), ...(cal ? { dropCalibration: cal } : {}) } };
    return out;
  })();
  return {
    done,
    stop: () => {
      stopped = true;
      job?.cancel();
      if (cur) cur.stop();
      else {
        // Stopped during the calibration: nothing moved.
        const x = problem.variables.length ? reportVehicle(problem, vehicleBounds(problem).x0) : reportVehicle(problem, []);
        finishEarly({ result: { ...x, status: 'stopped', iterations: 0, cost0: NaN, cost: NaN } as RunResult<VehicleReport>, stopped: true });
      }
    },
  };
}

/**
 * The vehicle optimizer over a pool of workers: the search runs here (light), every point it needs is
 * evaluated in a worker (the Jacobian's columns at once, `pool.size` damping trials at once).
 */
function runVehicleParallel(problem: VehicleProblem, onProgress: (p: ProgressInfo) => void): RunHandle<VehicleReport> {
  const pool = createPool({ type: 'vehicle', problem });
  let last: ProgressInfo | null = null;
  let stopped = false;
  let finish: (v: Awaited<RunHandle<VehicleReport>['done']>) => void = () => {};
  let fail: (e: unknown) => void = () => {};
  const done = new Promise<Awaited<RunHandle<VehicleReport>['done']>>((res, rej) => { finish = res; fail = rej; });
  const steps = vehicleSteps(problem, (info) => { last = info; onProgress(info); return !stopped; }, pool.size);
  runSteps(steps, (xs) => pool.map<number[] | null>(xs.map((x) => ({ kind: 'residuals', x }))))
    .then(async (lsq) => {
      const report = await pool.run<VehicleReport>({ kind: 'report', x: lsq.x });
      pool.terminate();
      finish({ result: { ...report, lsq, status: lsq.status, iterations: lsq.iterations, cost0: lsq.cost0, cost: lsq.cost } as RunResult<VehicleReport>, stopped: false });
    })
    .catch((e: unknown) => { pool.terminate(); if (!stopped) fail(e); });
  return {
    done,
    stop: () => {
      if (stopped) return;
      stopped = true;
      pool.terminate();
      const report = reportVehicle(problem, last?.x ?? vehicleBounds(problem).x0);
      finish({ result: { ...report, status: 'stopped', iterations: last?.iteration ?? 0, cost0: last?.cost0 ?? NaN, cost: last?.cost ?? NaN }, stopped: true });
    },
  };
}

/** A job stopped by the user (its worker terminated): the wait ends with this, not an error to show. */
export class JobCancelled extends Error {
  constructor() { super('Stopped'); this.name = 'JobCancelled'; }
}
export const isCancelled = (e: unknown) => e instanceof JobCancelled;

/** One worker job with one answer (no progress), cancellable. */
function runOneJob<T>(job: { kind: string; problem: VehicleProblem; height?: number }, name: string): { done: Promise<T | null>; cancel(): void } {
  const worker = new Worker(new URL('./optimizer.worker.ts', import.meta.url), { type: 'module' });
  let stop = () => {};
  const done = new Promise<T | null>((res, rej) => {
    stop = () => rej(new JobCancelled());
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as { type: 'done'; result: T | null } | { type: 'error'; message: string };
      worker.terminate();
      if (m.type === 'error') rej(new Error(m.message)); else res(m.result);
    };
    worker.onerror = (e) => { worker.terminate(); rej(new Error(e.message || `${name} worker failed`)); };
  });
  worker.postMessage(job);
  return { done, cancel: () => { worker.terminate(); stop(); } };
}

/** Rollover stats in the worker (round 5: a dozen whole-car solves, too slow for the view's own update). */
export const runRolloverJob = (problem: VehicleProblem) => runOneJob<RolloverStats>({ kind: 'rollover', problem }, 'Rollover');

/** Round 11, M4d: the drop height in the worker (the car dropped from heights in turn: about 0.5–3 s). */
export const runDropJob = (problem: VehicleProblem) => runOneJob<DropResult>({ kind: 'drop', problem }, 'Drop height');
/** R4: the Survives-a-drop goal's calibration (the start's real drop height and the factor on the energy), in the worker. */
export const runDropCalibrationJob = (problem: VehicleProblem) => runOneJob<{ k: number; real: number }>({ kind: 'dropCal', problem }, 'Drop calibration');
/** R4: one drop from `height` (the Survives-a-drop goal's real check), in the worker. */
export const runDropCheckJob = (problem: VehicleProblem, height: number) => runOneJob<DropCheck>({ kind: 'dropAt', problem, height }, 'Drop check');

/**
 * Run a test in the worker. Cancelling ends the wait (with JobCancelled) — it used to wait forever.
 * `onFrames` (round 10, L4): the run's frames over time as they're worked out — the frames from index `from` on
 * (replacing any there were from there), about every 100 ms.
 */
export function runTestJob(problem: VehicleProblem, segments: SegmentSpec[], opts: TestRunOptions, onFrames?: (from: number, frames: PlaybackFrame[]) => void, lines?: LineAsk): { done: Promise<TestRun>; cancel(): void } {
  if (lines) return twoLineJob(problem, segments, opts, onFrames, lines);
  const job = testWorker<TestRun>({ kind: 'test', problem, segments, opts, ...(onFrames ? { stream: true } : {}) }, onFrames);
  return { done: job.done, cancel: job.cancel };
}

/**
 * Round 22 (the user: running *Autocross (complex)* "looks like it finishes and then starts over"): runTestJob drives
 * O5's two lines as their own jobs, the least curvature in a second worker started by how many of the Device menu's
 * workers (POOL_SIZE) are free (`freeTestWorkers`) at the time:
 * - two or more free when the line is picked (before any driving; a big machine, or a batch with room): at once;
 * - one free when the drive on the line picked falls behind (TestRunOptions.onLate: the check likely due): then;
 * - else after the first drive, only when the check is due (as runTest drives them).
 * Dropped if the check isn't due after all. The answer is runTest's either way. Why not always at once: measured on a
 * 2-core, 4-thread laptop (POOL_SIZE 2), the road car's *Autocross (complex)* took 15.6 s one after the other and
 * 11.5 s with both started together — but a run that didn't need the second (the FSAE car's) went from 6.3 to 9.1 s,
 * the two sharing the cores; so with one worker to spare it waits for the run to fall behind (the default car: by
 * segment 4 of 21). `onStage` gets what's happening, for the progress line (null: nothing to add).
 */
export interface LineAsk { onStage?: (text: string | null) => void }

/** Round 22: test workers running now (runTestJob's), to judge whether a second line has a worker to spare. */
let busyTestWorkers = 0;
/** The Device menu's workers not running a test now (round 22). */
export const freeTestWorkers = () => POOL_SIZE - busyTestWorkers;
const STAGE_EARLY = 'also driving the smoothest line alongside, in case the chosen one drives slower than planned';
const STAGE_LATE = 'the chosen line is driving slower than planned: also driving the smoothest line alongside';

/** O5's check in words: how much slower than planned the chosen line drove. */
export const lineSlowText = (c: { planned: number; driven: number }) => `the chosen line drove ${Math.round((c.driven / c.planned - 1) * 100)} % slower than planned`;

/**
 * One test job in its own worker (counted busy until it answers or is stopped): its answer, its streamed frames, and
 * round 22's line pick and running late; cancel ends the wait.
 */
function testWorker<R>(msg: object, onFrames?: (from: number, frames: PlaybackFrame[]) => void, on?: { line?: (variant: number) => void; late?: () => void }): { done: Promise<R>; cancel(): void } {
  const worker = new Worker(new URL('./optimizer.worker.ts', import.meta.url), { type: 'module' });
  busyTestWorkers++;
  let busy = true;
  const end = () => { worker.terminate(); if (busy) { busy = false; busyTestWorkers--; } };
  let stop = () => {};
  const done = new Promise<R>((res, rej) => {
    stop = () => rej(new JobCancelled());
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as { type: 'done'; result: R } | { type: 'error'; message: string } | { type: 'frames'; from: number; frames: PlaybackFrame[] } | { type: 'line'; variant: number } | { type: 'late' };
      if (m.type === 'frames') { onFrames?.(m.from, m.frames); return; }
      if (m.type === 'line') { on?.line?.(m.variant); return; }
      if (m.type === 'late') { on?.late?.(); return; }
      end();
      if (m.type === 'error') rej(new Error(m.message)); else res(m.result);
    };
    worker.onerror = (e) => { end(); rej(new Error(e.message || 'Test worker failed')); };
  });
  worker.postMessage(msg);
  return { done, cancel: () => { end(); stop(); } };
}

/** Round 22: the test with O5's two lines as their own jobs (runTest's answer, the same run for run). */
function twoLineJob(problem: VehicleProblem, segments: SegmentSpec[], opts: TestRunOptions, onFrames: ((from: number, frames: PlaybackFrame[]) => void) | undefined, { onStage }: LineAsk): { done: Promise<TestRun>; cancel(): void } {
  let other: ReturnType<typeof testWorker<TestRun>> | null = null;
  let cancelled = false;
  const startOther = () => { other ??= testWorker<TestRun>({ kind: 'test', problem, segments, opts, line: 'smoothest' }); return other; };
  // (Started alongside only with a worker free for it: two free at the pick, one once the first falls behind.)
  const alongside = (need: number, stage: string) => {
    if (cancelled || other || freeTestWorkers() < need) return;
    startOther();
    onStage?.(stage);
  };
  const chosen = testWorker<{ run: TestRun; check: { planned: number; driven: number } | null }>(
    { kind: 'test', problem, segments, opts, line: 'chosen', ...(onFrames ? { stream: true } : {}) }, onFrames,
    { line: (variant) => { if (variant > 0) alongside(2, STAGE_EARLY); }, late: () => alongside(1, STAGE_LATE) });
  const done = chosen.done.then(async ({ run, check }) => {
    if (!check) { other?.cancel(); other?.done.catch(() => {}); onStage?.(null); return run; }
    const o = other;
    onStage?.(o ? `${lineSlowText(check)}: finishing the drive on the smoothest line…` : `driving it again on the smoothest line (${lineSlowText(check)})…`);
    const alt = await startOther().done;
    onStage?.(null);
    return keepBetterLine(run, alt, check);
  });
  done.catch(() => { other?.cancel(); other?.done.catch(() => {}); onStage?.(null); });
  return { done, cancel: () => { cancelled = true; chosen.cancel(); other?.cancel(); other?.done.catch(() => {}); } };
}

/** A worker job with progress messages; stop() ends it (the caller keeps the last progress). */
function progressJob<R, P>(msg: unknown, onProgress: (p: P) => void): { done: Promise<R>; stop(): void } {
  const worker = new Worker(new URL('./optimizer.worker.ts', import.meta.url), { type: 'module' });
  let finish: (r: R) => void = () => {};
  let fail: (e: unknown) => void = () => {};
  const done = new Promise<R>((res, rej) => { finish = res; fail = rej; });
  worker.onmessage = (e: MessageEvent) => {
    const m = e.data as { type: 'progress'; info: P } | { type: 'done'; result: R } | { type: 'error'; message: string };
    if (m.type === 'progress') { onProgress(m.info); return; }
    worker.terminate();
    if (m.type === 'error') fail(new Error(m.message)); else finish(m.result);
  };
  worker.onerror = (e) => { worker.terminate(); fail(new Error(e.message || 'Worker failed')); };
  worker.postMessage(msg);
  return { done, stop: () => { worker.terminate(); fail(new Error('stopped')); } };
}

/** What matters most (DOE sensitivity) for a vehicle problem, in the worker. */
export function runSensitivityJob(problem: VehicleProblem, samples: number, onProgress: (p: { sample: number; of: number }) => void): { done: Promise<VehicleSensitivity | null>; stop(): void } {
  if (POOL_SIZE < 2) return progressJob<VehicleSensitivity | null, { sample: number; of: number }>({ kind: 'sensitivity', problem, samples }, onProgress);
  // Every DOE sample in its own task, over the pool.
  const pool = createPool({ type: 'vehicle', problem });
  const { us, xs } = sensitivityPlan(problem, samples);
  let n = 0;
  const done = Promise.all(xs.map((x) => pool.run<SensitivitySample>({ kind: 'sensitivity', x }).then((r) => { onProgress({ sample: ++n, of: xs.length }); return r; })))
    .then((out) => sensitivityResult(problem, us, out))
    .finally(() => pool.terminate());
  return { done, stop: () => pool.terminate() };
}

/** Tune springs / dampers / bars on the ride (Bayesian optimization), in the worker. */
export function runRatesJob(problem: VehicleProblem, tests: RateTest[], vars: RateVar[], budget: number, mode: 'pass' | 'improve', batch: number, onProgress: (p: RateProgress) => void): { done: Promise<RateResult>; stop(): void } {
  // Round 19: `batch` rate sets suggested together (the project's search plan), whatever the workers: one worker scores
  // them one after another, more score them side by side — the same sets, the same result.
  if (POOL_SIZE < 2) return progressJob<RateResult, RateProgress>({ kind: 'rates', problem, tests, vars, budget, mode, batch }, onProgress);
  // Bayesian batches of rate sets ("constant liar"), spread over the workers.
  const pool = createPool({ type: 'rates', problem, tests, vars, mode });
  let stopped = false;
  const steps = rateSteps(vars, { budget, batch }, (i) => { onProgress(i); return !stopped; });
  const done = runSteps(steps, (xs) => pool.map<number[]>(xs.map((x) => ({ kind: 'score', x })))).finally(() => pool.terminate());
  return { done, stop: () => { stopped = true; pool.terminate(); } };
}

/** Fit a tire model to measured data, in the worker. */
export const runTireFitJob = (samples: TireSample[], name: string, onProgress: (p: { stage: string; iteration: number }) => void, unloadedRadius?: number) =>
  progressJob<TireFitResult, { stage: string; iteration: number }>({ kind: 'tirefit', samples, name, ...(unloadedRadius ? { unloadedRadius } : {}) }, onProgress);

