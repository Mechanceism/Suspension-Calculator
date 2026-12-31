/**
 * Vehicle view model (L6): builds all four corners from their (linked) designs, solves the whole-car
 * equilibrium, and derives the results shown in the Vehicle view.
 */
import { rollStiffness, ackermannLinesCross } from '../core/suspension/derived';
import { brakesOf, brakeBiasOf, brakeBiasCurveOf, trailerOf } from './optimizer';
import { absFor, absLowFor } from './brakeLines';
import { useDesignApp } from './designOverride';
import { useMemo, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  toGeometry, toProfile, toForceModel, mergedCorners, rootOf, vehicleStaticLoads,
  type CornerDesign, type DesignState,
} from './store';
import { DoubleWishbone, type CornerState, type DoubleWishboneGeometry } from '../core/suspension/doubleWishbone';
import { frameRail, frameBottomY, frameClearance, lowestPart, railPlace, frameMounts } from '../core/vehicle/frame';
import { characteristics, type Characteristics } from '../core/suspension/characteristics';
import { fitFreeLength, secondForceAt } from '../core/suspension/spring';
import { contactPatch, type ContactPatch, type TireProfile } from '../core/tire/geometry';
import type { TireForceModel } from '../core/tire/model';
import { CornerTable, type TrackedPoint } from '../core/vehicle/cornerTable';
import { AxleTable, AxleCornerTable } from '../core/vehicle/axleTable';
import type { CornerTableLike } from '../core/vehicle/vehicle';
import { brakeOnChassis, barArmAngle, driveBand, aeroLoadsAt } from '../core/vehicle/vehicle';
import type { AeroLoad } from '../core/vehicle/aero';
import { centerDiffOf } from './driveline';
import { torqueReactionOf } from './torqueReaction';
import type { TorqueReaction } from '../core/vehicle/torqueReaction';
import { racksOf } from './steerNodes';
import { cornerRack as cornerRackOf } from '../core/tests/steer';

import { staticTravelFor, fitMonoshocks } from '../core/optimize/vehicle';
import {
  CORNER_IDS, isLeft, isFront, placement, poseFns, cornerPoseFns, solveVehicle, vehicleAt, designGroundY, axleRollCenter,
  type CornerId, type VehicleResult, type ChassisPose, type VehicleCorner, type AxleShared,
} from '../core/vehicle/vehicle';
import type { SharedDesign } from './store';
import { vec3, distance, dot, Y_AXIS, type Vec3 } from '../core/math/vec3';
import { secondOf, type SecondWhat } from './second';
import { roadEffective } from '../core/tests/segments';
import { sameGrip, tireGripFor, tireGripForCorner, aeroOf, cornerLinksOf, frameTwistOf } from './optimizer';
import { tireOf } from './tireNodes';

const G = 9.80665;
/** A "rigid" tire is modelled as a very stiff one so every corner has a defined tire force. */
const RIGID_TIRE: TireForceModel = { kind: 'stiffness', rate: 1e5 };

export interface VehicleCornerView {
  id: CornerId;
  root: CornerId;
  rack: number;
  state: CornerState;
  chars: Characteristics;
  patch: ContactPatch | null;
  /** World spin axis (outboard). */
  axisWorld: Vec3;
  profile: TireProfile;
  /** Anti-roll-bar drop-link mount (corner frame, moved with the arm), if a torsion bar is used. */
  dropLink: Vec3 | null;
  /** Round 38, step 6: what its second unit is (none: it has none). */
  second?: SecondWhat;
  /** Round 17, R11a: the torsion bar's pivot on the chassis and its arm's tip now (corner frame), with its geometry on. */
  bar?: { pivot: Vec3; tip: Vec3 } | null;
  unsprungMass: number;
}

export interface AxleTransfer {
  /** Lateral load transfer, N (+ = outside tire gains load). */
  total: number;
  /** Part carried through the links (roll-center height), N. */
  geometric: number;
  /** Part carried through the springs (body roll), N. */
  elastic: number;
}

export interface VehicleModel {
  error: string | null;
  result: VehicleResult | null;
  /** Round 31, R1: each tire's load less what it would be without the driveshafts' torque reaction (N), while it drives. */
  torqueShift?: Record<CornerId, number>;
  /** Round 31, R2: with a frame that twists, the twist axis's height (chassis frame, mm); the rear half turns about it by result.pose.twist. */
  twistAxisY?: number;
  corners: Partial<Record<CornerId, VehicleCornerView>>;
  staticLoads: Record<CornerId, number>;
  groundY: number;
  /** Roll centers in world coordinates (x, y) and height above ground. */
  rollCenters: { front: { x: number; y: number; h: number } | null; rear: { x: number; y: number; h: number } | null };
  /** The frame bottom above the ground at each axle (round 9, K1: the static ride height's measure), mm. */
  rideHeight: { front: number; rear: number };
  /**
   * Ground clearance now (round 9, K1), mm: the lowest of the frame (its bottom rail) and the suspension's low parts
   * (the wheel-side points keep their design height above the ground as the car settles), and which it is.
   */
  groundClearance: { value: number; what: string } | null;
  transfer: { front: AxleTransfer; rear: AxleTransfer; lltdFront: number };
  /** Roll stiffness per axle from this cornering state, N·m/deg (NaN without cornering), and roll per g. */
  rollStiffness: { front: number; rear: number };
  rollGradient: number;
  /**
   * Classic Ackermann lines (vehicle frame, sprung): each front steering axis (at the tie-rod height) through
   * its outer tie-rod joint, and where they cross (null = parallel). 100 % Ackermann: on the rear axle.
   */
  ackermannLines: AckermannAxle[];
  /** Longitudinal (braking) load transfer onto the front axle vs. static, N. */
  frontLoadGain: number;
  /** Classic geometric anti-dive (front) and anti-lift (rear) under braking, % (side-view IC, brake mount, bias). */
  antiDive: number;
  antiLift: number;
  /** Classic geometric anti-squat (rear) and front anti-lift under acceleration, % (side-view IC, drive mount, split). */
  antiSquat: number;
  antiLiftAccel: number;
  rolloverG: number;
  sprungCgWorld: Vec3 | null;
  /** Round 30, A4: the aero loads on the body now (body frame; none without aero or speed), to draw along their lines. */
  aeroLoads?: AeroLoad[];
  /**
   * Round 5: the unsprung CG (the corners' masses at their wheel centers, mass-weighted) and the total CG (the
   * mass-weighted average of the sprung and unsprung CGs — it moves as the wheels travel and the body rolls / pitches).
   */
  unsprungCgWorld: Vec3 | null;
  totalCgWorld: Vec3 | null;
  /** The same object while the design stays the same (not the motion): a key for results worked out per design (rollover, round 5). */
  designKey?: object;
  wheelbase: number;
  /** Accelerations used in the solve, g (+ lateral = left turn, + longitudinal = accelerating). */
  accel: { lateral: number; longitudinal: number };
  /** Round 10, L5: each wheel's angle in the playback frame (rad, + rolling forward); none: the wheels aren't turned. */
  spin?: Record<CornerId, number>;
}

const pickVehicleInputs = (s: DesignState) => ({
  geom: s.geom, spring: s.spring, damper: s.damper, bumpStop: s.bumpStop, bumpStopKind: s.bumpStopKind, damperMode: s.damperMode, damperCurve: s.damperCurve, tireModel: s.tireModel, tire: s.tire,
  volumeChange: s.volumeChange, tireSizeText: s.tireSizeText, corners: s.corners, links: s.links,
  settings: s.settings, activeCorner: s.activeCorner, vehicle: s.vehicle, autoPreload: s.autoPreload,
  droop: s.droop, bump: s.bump, shared: s.shared, cornerLinks: s.cornerLinks,
  // (Round 24, W9: the brakes as wired — the bias, the valves, the ABS modules.)
  nodeModes: s.nodeModes, brakeLines: s.brakeLines,
});

/** Playback's corner tables, shared by every view of the same corner design (keyed by its design, rack and range). */
const PLAYBACK_TABLES = new Map<string, CornerTable>();
/** The motion plays' kept cars, per frame cache (so they go when anything else about the car changes). */
const playStore = new WeakMap<object, Map<string, VehicleModel | null>>();

export function useVehicle(enabled: boolean): VehicleModel | null {
  const s = useDesignApp(useShallow(pickVehicleInputs));
  // Motion inputs are separate so moving a slider doesn't rebuild the corners (or their cached curves).
  const rack = useDesignApp((st) => st.rack);
  // (Round 24, W7: the corners on a Steering node added, each its rack's ratio and limit; a string so it's stable.)
  const racksKey = useDesignApp((st) => JSON.stringify(racksOf(st, { cFactor: st.steer.cFactor.value }) ?? null));
  const ownRacks = useMemo(() => JSON.parse(racksKey) as ReturnType<typeof racksOf> | null, [racksKey]);
  // (Round 31, R1: the driveshafts' torque reaction as wired; a string so it's stable.)
  const tqKey = useDesignApp((st) => JSON.stringify(torqueReactionOf(st) ?? null));
  const torqueReaction = useMemo(() => JSON.parse(tqKey) as TorqueReaction | null, [tqKey]);
  const lateralGKin = useDesignApp((st) => st.lateralG);
  const longitudinalG = useDesignApp((st) => st.longitudinalG);
  const roadGrade = useDesignApp((st) => st.roadGrade);
  const roadBank = useDesignApp((st) => st.roadBank);
  const wheelBumps = useDesignApp((st) => st.wheelBumps);
  // (Round 24, W13: the Tire model nodes.)
  const tires = useDesignApp((st) => st.tires);
  // The test playback's pose (ride over time) belongs to the Tests workspace only: elsewhere the car is solved.
  // The playback's pose (Tests, and Compare's test views).
  const rideView = useDesignApp((st) => (st.workspace === 'tests' || st.workspace === 'compare' ? st.rideView : null));
  // The playback's wheel angles (round 10, L5): a ghost car turns its wheels by its own run.
  const spin = useDesignApp((st) => (st.wheelSpin && (st.workspace === 'tests' || st.workspace === 'compare') && !st.testView ? st.spinView : null));
  // Steering playing in the Vehicle view: the rack moves every frame, so the tables are made the playback way
  // (rounded rack, 21 points, the shared cache) — a 41-point table per frame made ▶ Steer lag (round 4).
  const steerPlay = useDesignApp((st) => !!st.playingSteer);
  const vehiclePlay = useDesignApp((st) => !!(st.playingSteer || st.playingLateral || st.playingLongitudinal));
  const aeroSettings = useDesignApp((st) => st.aero);
  // (Round 24, W6: the aero parts added in the node view.)
  const aeroParts = useDesignApp((st) => st.aeroParts);
  const rideSettings = useDesignApp((st) => st.rideHeight);
  const brakeSettings = useDesignApp((st) => st.brakes);
  const towSettings = useDesignApp((st) => st.tow);
  const speed = useDesignApp((st) => st.vehicleSpeed);
  // Grade and bank fold into what the tires must supply (see core/tests/segments.ts).
  const road = roadEffective(lateralGKin, longitudinalG, Math.atan(roadGrade / 100), (roadBank * Math.PI) / 180);
  const lateralG = road.lateralG;
  const brakingG = road.brakingG;
  const accelG = road.accelG;
  const tableCache = useRef(new WeakMap<object, Map<string, CornerTable>>());
  const axleCache = useRef(new WeakMap<object, Map<string, AxleTable>>());
  const lastPose = useRef<ChassisPose | undefined>(undefined);

  // Corners: linked corners share a design object (and so a DoubleWishbone and its tables).
  const setup = useMemo(() => {
    if (!enabled) return null;
    try {
      const all = mergedCorners(s as unknown as DesignState);
      const built = new Map<CornerDesign, { corner: DoubleWishbone; model: TireForceModel; profile: ReturnType<typeof toProfile>; key: string }>();
      for (const id of CORNER_IDS) {
        const d = all[rootOf(id, s.links)];
        if (!built.has(d)) {
          built.set(d, {
            corner: new DoubleWishbone(toGeometry(d.geom)),
            key: JSON.stringify(d.geom),
            model: toForceModel(d.tireModel, d.tire, d.volumeChange) ?? RIGID_TIRE,
            profile: toProfile(d.geom),
          });
        }
      }
      return { all, built, error: null as string | null };
    } catch (e) {
      return { all: null, built: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [enabled, s.geom, s.spring, s.damper, s.bumpStop, s.bumpStopKind, s.tireModel, s.tire, s.volumeChange, s.tireSizeText, s.corners, s.links, s.activeCorner]);

  // Playback: each frame's pose object is stable, so a frame shown once is shown again from here (until
  // anything else about the car changes).
  const frameCache = useMemo(() => new WeakMap<object, VehicleModel | null>(),
    [enabled, setup, s.vehicle, s.links, s.settings, s.autoPreload, s.droop, s.bump, s.shared, s.cornerLinks, s.nodeModes, s.brakeLines, tires, aeroSettings, aeroParts, brakeSettings, towSettings, speed, rideSettings, ownRacks, torqueReaction]);
  // Round 37: what the car's motion doesn't change (its loads and springs at rest, the ground, its lowest parts), worked
  // out once per design (made anew with frameCache): a play or a playback only works out what moves.
  const atRest = useMemo<{ car?: ReturnType<typeof restOf>; freeLength: Partial<Record<CornerId, number>> }>(() => ({ freeLength: {} }), [frameCache]); // eslint-disable-line react-hooks/exhaustive-deps
  const result = useMemo<VehicleModel | null>(() => {
    if (rideView && frameCache.has(rideView)) return frameCache.get(rideView)!;
    // The motion plays step through the same positions every cycle (playLoop.ts): each step's car is kept
    // (with everything else about the car the same; frameCache is remade when it changes).
    const key = vehiclePlay ? `play|${rack}|${lateralG}|${brakingG}|${accelG}` : null;
    let plays = playStore.get(frameCache);
    if (key && plays?.has(key)) return plays.get(key)!;
    const out = computeModel();
    if (rideView && out && !out.error) frameCache.set(rideView, out);
    if (key && out && !out.error) {
      if (!plays) { plays = new Map(); playStore.set(frameCache, plays); }
      plays.set(key, out);
      if (plays.size > 600) plays.delete(plays.keys().next().value!);
    }
    return out;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, setup, s.vehicle, s.links, s.settings, s.autoPreload, s.droop, s.bump, s.shared, s.cornerLinks, s.nodeModes, s.brakeLines, rack, lateralG, brakingG, accelG, road.gravityScale, wheelBumps, tires, rideView, aeroSettings, aeroParts, brakeSettings, towSettings, speed, frameCache, steerPlay, vehiclePlay, rideSettings, ownRacks, torqueReaction]);

  function restOf(all: Record<CornerId, CornerDesign>, built: NonNullable<NonNullable<typeof setup>['built']>) {
    const v = s.vehicle, wheelbase = v.wheelbase.value;
    const staticLoads = vehicleStaticLoads(v, all, s.links);
    // The ground at the design position first (the design and the static loads only): a set ride height
    // puts each axle at some travel at rest, and the springs' preload is fitted there (round 4, F21).
    const groundY = designGroundY(CORNER_IDS.map((id) => {
      const d = all[rootOf(id, s.links)];
      const b = built.get(d)!;
      const design = b.corner.design();
      return { contactY: design.points.contact.y, profile: b.profile, model: b.model, staticLoad: staticLoads[id], tilt: design.spinAxis.y };
    }));
    const rideSet = rideSettings;
    // The frame's bottom (round 9, K1): the ride height is its height above the ground.
    const roots = Object.fromEntries(CORNER_IDS.map((id) => [id, rootOf(id, s.links)])) as Record<CornerId, CornerId>;
    const geoms = Object.fromEntries(CORNER_IDS.map((id) => [roots[id], built.get(all[roots[id]])!.corner.geometry])) as Partial<Record<CornerId, DoubleWishboneGeometry>>;
    const frame = frameRail({ roots, wheelbase, frameOffset: rideSet?.offset?.value ?? 0 }, geoms);
    const low = lowestPart({ roots, wheelbase }, geoms);
    const restTravels = Object.fromEntries(CORNER_IDS.map((id) => [id, staticTravelFor(groundY, rideSet?.on ? (isFront(id) ? rideSet.front.value : rideSet.rear.value) + (rideSet.corners?.[id]?.value ?? 0) : undefined, s.droop, s.bump, frameBottomY(frame, isFront(id) ? 'front' : 'rear')).travel])) as Record<CornerId, number>;
    return { staticLoads, groundY, roots, geoms, frame, low, restTravels };
  }

  function computeModel(): VehicleModel | null {
    if (!enabled || !setup) return null;
    const v = s.vehicle;
    const wheelbase = v.wheelbase.value;
    const empty: VehicleModel = {
      error: setup.error, result: null, corners: {}, staticLoads: { FL: 0, FR: 0, RL: 0, RR: 0 }, groundY: 0,
      rollCenters: { front: null, rear: null }, rideHeight: { front: NaN, rear: NaN }, groundClearance: null,
      transfer: { front: { total: 0, geometric: 0, elastic: 0 }, rear: { total: 0, geometric: 0, elastic: 0 }, lltdFront: NaN },
      rollStiffness: { front: NaN, rear: NaN }, rollGradient: NaN, ackermannLines: [],
      rolloverG: NaN, sprungCgWorld: null, unsprungCgWorld: null, totalCgWorld: null, wheelbase, accel: { lateral: 0, longitudinal: 0 }, frontLoadGain: NaN, antiDive: NaN, antiLift: NaN, antiSquat: NaN, antiLiftAccel: NaN,
    };
    if (!setup.all || !setup.built) return empty;
    const all = setup.all;
    try {
      const { staticLoads, groundY, roots, geoms, frame, low, restTravels } = (atRest.car ??= restOf(all, setup.built));
      const restTravel = (id: CornerId) => restTravels[id];
      const range: [number, number] = [-Math.abs(s.droop), Math.abs(s.bump)];
      const corners: VehicleCorner[] = [];
      const racks = {} as Record<CornerId, number>;
      for (const id of CORNER_IDS) {
        const d = all[rootOf(id, s.links)];
        const b = setup.built.get(d)!;
        // (Round 24, W7: a corner on a Steering node added at its own rack's travel.)
        const at = rideView?.racks?.[id] ?? rack;
        const own = ownRacks?.[id] ? cornerRackOf({ racks: ownRacks }, id, at) : at;
        const cornerRack = s.settings[id].steered ? (isLeft(id) ? own : -own) : 0;
        racks[id] = cornerRack;
        // Playing back (pose and travels given): the tables at the rack rounded to 1 mm, with 21 points, kept in
        // one cache for every view of the same design (the current car, a snapshot's ghost and its results). In a
        // turn the rack moves every frame, and a table per frame (41 solves per steered corner, per view) made
        // playback lag in turns; the corners drawn are still solved at the exact rack.
        const quick = !!rideView || steerPlay;
        const tableRack = quick ? Math.round(cornerRack) : cornerRack;
        let byRack = tableCache.current.get(b.corner);
        if (!byRack) { byRack = new Map(); tableCache.current.set(b.corner, byRack); }
        const axleShared = s.shared[isFront(id) ? 'front' : 'rear'];
        const dl = axleShared.antiRollBar === 'torsionBar'
          ? vec3(axleShared.dropLink[0].value, axleShared.dropLink[1].value, axleShared.dropLink[2].value) : null;
        const dlOn = axleShared.dropLinkOn ?? 'lca';
        const key = `${tableRack.toFixed(3)}|${range[0]}|${range[1]}|${dl ? `${dl.x},${dl.y},${dl.z},${dlOn}` : '-'}`;
        const mu = d.spring.unsprungMass.value;
        const rigid = b.corner.kind === 'rigid';
        // Round 17, R11b: on a monoshock axle the corner's own spring isn't there (its bump stop is).
        const mono = axleShared.heaveSpring === 'monoshock';
        // A solid axle: one table over both wheels' travel (cached with the design), preload from its heave ratio.
        let axleRef: { table: AxleTable; side: 'L' | 'R' } | undefined;
        let table: CornerTableLike | undefined;
        let freeLength = d.spring.freeLength.value;
        // Round 38, step 6: a second spring / damper, with a table of its own following its lower mount.
        const u = rigid ? undefined : b.corner.geometry.second;
        let secondTable: CornerTableLike | undefined;
        const coupled = b.corner.solidAxle ?? b.corner.twistBeam;
        if (coupled) {
          const axRack0 = b.corner.geometry.steeredAxle && s.settings[id].steered ? rack : 0;
          const axRack = quick ? Math.round(axRack0) : axRack0;
          // A drop-link anti-roll bar: the table tracks its mount on the axle (or on each twist-beam arm).
          const following = (p: Vec3 | null) => {
            const akey = `axle|${range[0]}|${range[1]}|${axRack}|${p ? `${p.x},${p.y},${p.z}` : '-'}`;
            const byKey = axleCache.current.get(b.corner) ?? new Map<string, AxleTable>();
            let t = byKey.get(akey);
            if (!t) {
              t = new AxleTable(coupled, range, 17, axRack, p ?? undefined);
              byKey.set(akey, t);
              if (byKey.size > 12) byKey.delete(byKey.keys().next().value!);
              axleCache.current.set(b.corner, byKey);
            }
            return t;
          };
          const at = following(dl);
          const side = isLeft(id) ? 'L' : 'R';
          axleRef = { table: at, side };
          table = new AxleCornerTable(at, side);
          const tr = restTravel(id);
          const s0 = at.at(side, tr, tr), mr = -(s0.dL + s0.dLX);
          // What the second spring holds at rest is taken off the preload.
          let held = 0;
          if (u) {
            const t2 = following(u.armPoint);
            secondTable = new AxleCornerTable(t2, side);
            const s2 = t2.at(side, tr, tr), l = distance(u.chassis, s2.ex);
            const e = { x: (s2.ex.x - u.chassis.x) / l, y: (s2.ex.y - u.chassis.y) / l, z: (s2.ex.z - u.chassis.z) / l };
            held = -secondForceAt(b.corner.geometry, l) * dot(e, { x: s2.dex.x + s2.dexX.x, y: s2.dex.y + s2.dexX.y, z: s2.dex.z + s2.dexX.z });
          }
          if (s.autoPreload && !mono && Number.isFinite(s0.L) && mr > 1e-6) freeLength = s0.L + (Math.max(0, staticLoads[id] - mu * G) - held) / mr / d.spring.springRate.value;
        } else {
          const following = (key: string, extra?: TrackedPoint) => {
            const shared = quick ? `${b.key}|${key}` : null;
            let t = shared ? PLAYBACK_TABLES.get(shared) : byRack.get(key);
            if (t) return t;
            t = new CornerTable(b.corner, tableRack, range, quick ? 21 : 41, extra);
            if (shared) {
              PLAYBACK_TABLES.set(shared, t);
              if (PLAYBACK_TABLES.size > 160) PLAYBACK_TABLES.delete(PLAYBACK_TABLES.keys().next().value!);
            } else {
              byRack.set(key, t);
              if (byRack.size > 24) byRack.delete(byRack.keys().next().value!);
            }
            return t;
          };
          table = following(key, dl ? { body: dlOn, point: dl } : undefined);
          // (Its mount is part of the design, so `b` and this key say it all.)
          if (u) secondTable = following(`${tableRack.toFixed(3)}|${range[0]}|${range[1]}|second`, { body: u.arm, point: u.armPoint });
          if (s.autoPreload && !rigid && !mono) freeLength = atRest.freeLength[id] ??= fitFreeLength(b.corner, d.spring.springRate.value, Math.max(0, staticLoads[id] - mu * G), restTravel(id));
        }
        corners.push({
          id, table: table!, ...(axleRef ? { axle: axleRef } : {}), unsprungMass: mu, ...(rigid ? { rigid: true } : {}), tire: { profile: b.profile, model: b.model, ...(!sameGrip({ ...s, tires }, id, 'FL') ? { grip: tireGripForCorner({ ...s, tires }, id) } : {}) }, brake: s.settings[id].brake, abs: absFor(s, id), ...(absLowFor(s, id) ? { absLow: true } : {}),
          drive: s.settings[id].powered ? s.settings[id].drive : 'none',
          ...(u && secondTable ? { second: { table: secondTable, chassis: u.chassis, spring: u.springRate ? { rate: u.springRate, freeLength: u.freeLength ?? 0 } : null, damper: u.damping ?? null } } : {}),
          spring: {
            rate: mono ? 0 : d.spring.springRate.value, freeLength,
            ...(d.bumpStop ? { bumpStopLength: d.damper.bumpStopLength.value, bumpStopRate: d.damper.bumpStopRate.value, ...(d.bumpStopKind && d.bumpStopKind !== 'elastic' ? { bumpStopKind: d.bumpStopKind, bumpStopDamping: d.damper.bumpStopDamping.value } : {}) } : {}),
          },
        });
      }
      const cg = vec3(v.cgX.value, groundY + v.cgY.value, v.cgZ.value);
      const toAxle = (a: SharedDesign): AxleShared => ({
        antiRollBar: a.antiRollBar === 'wheelRate' ? { kind: 'wheelRate', rate: a.arbRate.value }
          : a.antiRollBar === 'torsionBar'
            // N·m/deg → N·mm/rad
            ? { kind: 'torsionBar', barRate: a.barRate.value * 1000 * (180 / Math.PI), lever: a.lever.value, ...(a.barEnds ? { ends: { pivot: vec3(a.barEnds.pivot[0].value, a.barEnds.pivot[1].value, a.barEnds.pivot[2].value), tip: vec3(a.barEnds.tip[0].value, a.barEnds.tip[1].value, a.barEnds.tip[2].value) } } : {}) }
            : { kind: 'none' },
        heaveSpring: a.heaveSpring === 'wheelRate' ? { kind: 'wheelRate', rate: a.heaveRate.value }
          : a.heaveSpring === 'monoshock' ? { kind: 'monoshock', rate: a.heaveRate.value, damper: { bump: a.monoBump.value, rebound: a.monoRebound.value } } : { kind: 'none' },
      });
      const brk = brakesOf({ ...s, brakes: brakeSettings } as never);
      // (Round 24, W5: as the brakes are wired — the valve's bias, the hydraulics' own split, or between.)
      const bias = brakeBiasOf({ ...s, brakes: brakeSettings } as never, brk);
      // Round 24, W4: the center differential as wired (undefined: by the drive split).
      const center = centerDiffOf(s);
      const vin = {
        corners, totalMass: v.mass.value, cg, wheelbase, groundY, lateralG, brakingG, brakeBias: bias,
        // (W9: the bias at this braking, with a Knee-and-slope valve.)
        ...((() => { const c = brakeBiasCurveOf({ ...s, brakes: brakeSettings } as never); return c ? { brakeBiasCurve: c } : {}; })()),
        accelG, driveSplit: v.driveSplit.value / 100,
        ...(s.cornerLinks?.length ? { links: cornerLinksOf(s.cornerLinks) } : {}),
        shared: fitMonoshocks({ front: toAxle(s.shared.front), rear: toAxle(s.shared.rear) }, corners, (id) => Math.max(0, staticLoads[id] - all[rootOf(id, s.links)].spring.unsprungMass.value * G), restTravel, s.autoPreload),
        gravityScale: road.gravityScale, groundOffset: wheelBumps, tireGrip: tireGripFor({ ...s, tires }, 'front'),
        diff: { front: s.settings.FL.diff, rear: s.settings.RL.diff },
        ...(center && center !== 'open' ? { centerDiff: center } : {}),
        // (Playing a test back: the frame's own speed for the aero, A4.)
        ...(aeroOf({ aero: aeroSettings, aeroParts }) && (rideView?.air?.speed ?? speed) > 0 ? { aero: { ...aeroOf({ aero: aeroSettings, aeroParts })!, speed: rideView?.air?.speed ?? speed } } : {}),
        ...(speed > 0 && v.rollingResistance.value > 0 ? { rollingResistance: v.rollingResistance.value } : {}),
        ...(brk ? { brakeLimit: { front: brk.capacity.axleForce.front, rear: brk.capacity.axleForce.rear, maxPedal: brk.system.maxPedalForce } } : {}),
        ...(trailerOf({ tow: towSettings }) ? { trailer: trailerOf({ tow: towSettings })! } : {}),
        ...(torqueReaction ? { torqueReaction } : {}),
        // Round 31, R2: the frame's twist, about its axis (set above the ground, else the frame mounts' average height).
        ...((() => {
          const ft = frameTwistOf(s);
          if (!ft) return {};
          const ys = CORNER_IDS.flatMap((id) => { const g = geoms[roots[id]]; return g ? frameMounts(g).map((m) => m.p.y) : []; });
          const axisY = ft.axisHeight !== undefined ? groundY + ft.axisHeight : ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : groundY + v.cgY.value / 2;
          return { frameTwist: { stiffness: ft.stiffness, ...(ft.damping !== undefined ? { damping: ft.damping } : {}), axisY } };
        })()),
      };
      // Playback of the ride over time poses the car directly (body motion and travels from the simulation).
      const res = rideView ? vehicleAt(vin, rideView.pose, rideView.travel) : solveVehicle(vin, { guess: lastPose.current });
      if (res.converged) lastPose.current = res.pose;
      const P = poseFns(res.pose);

      // Exact corner states at the solved travels, for drawing and characteristics.
      const views: Partial<Record<CornerId, VehicleCornerView>> = {};
      // A solid axle or twist beam is one part under both wheels: solve it once at both travels and take
      // each corner from that (the right one from the axle's right side), so both wheels sit on it.
      const pairs = new Map<CornerId, ReturnType<DoubleWishbone['solveAxle']>>();
      const stateOf = (id: CornerId, corner: DoubleWishbone) => {
        if (!corner.solidAxle && !corner.twistBeam) return corner.solve({ travel: res.corners[id].travel, rack: racks[id] });
        const l: CornerId = isFront(id) ? 'FL' : 'RL', r: CornerId = isFront(id) ? 'FR' : 'RR';
        let pair = pairs.get(l);
        if (!pair) {
          const axRack = corner.geometry.steeredAxle && s.settings[l].steered ? rack : 0;
          pair = corner.solveAxle({ left: res.corners[l].travel, right: res.corners[r].travel, rack: axRack });
          pairs.set(l, pair);
        }
        return isLeft(id) ? pair.left : pair.right;
      };
      for (const c of corners) {
        const d = all[rootOf(c.id, s.links)];
        const b = setup.built.get(d)!;
        const state = stateOf(c.id, b.corner);
        const pl = placement(c.id, wheelbase);
        // (Round 31, R2: a rear corner on the twisted rear half.)
        const Pc = cornerPoseFns(res.pose, !!vin.frameTwist && !isFront(c.id), vin.frameTwist?.axisY);
        const wcWorld = Pc.point(pl.point(state.points.wheelCenter));
        const axisWorld = Pc.rot(pl.dir(state.spinAxis));
        const patch = contactPatch(wcWorld, axisWorld, { point: vec3(0, res.corners[c.id].groundY, 0), normal: Y_AXIS }, b.profile, 24);
        const axleShared = s.shared[isFront(c.id) ? 'front' : 'rear'];
        const dropLink = axleShared.antiRollBar === 'torsionBar'
          ? b.corner.pointOn(state, axleShared.dropLinkOn ?? 'lca', vec3(axleShared.dropLink[0].value, axleShared.dropLink[1].value, axleShared.dropLink[2].value))
          : null;
        // Round 17, R11a: the bar's arm turned as its drop link follows the mount.
        const be = axleShared.antiRollBar === 'torsionBar' ? axleShared.barEnds : undefined;
        let bar: { pivot: Vec3; tip: Vec3 } | null = null;
        if (be && dropLink) {
          const f3 = (f: [{ value: number }, { value: number }, { value: number }]) => vec3(f[0].value, f[1].value, f[2].value);
          const ends = { pivot: f3(be.pivot), tip: f3(be.tip) };
          const a = barArmAngle(ends, f3(axleShared.dropLink), dropLink);
          if (a) {
            const ry = ends.tip.y - ends.pivot.y, rz = ends.tip.z - ends.pivot.z, cth = Math.cos(a.angle), sth = Math.sin(a.angle);
            bar = { pivot: ends.pivot, tip: vec3(ends.tip.x, ends.pivot.y + ry * cth - rz * sth, ends.pivot.z + ry * sth + rz * cth) };
          }
        }
        views[c.id] = { id: c.id, root: rootOf(c.id, s.links), rack: racks[c.id], state, chars: characteristics(state), patch, axisWorld, profile: b.profile, dropLink, bar, ...(secondOf(d.geom) ? { second: secondOf(d.geom)!.what } : {}), unsprungMass: c.unsprungMass };
      }

      // Roll centers from the actual left/right corners (front view, world).
      const rcFor = (l: CornerId, r: CornerId) => {
        const side = (id: CornerId) => {
          const view = views[id]!;
          const pl = placement(id, wheelbase);
          const Pc = cornerPoseFns(res.pose, !!vin.frameTwist && !isFront(id), vin.frameTwist?.axisY);
          const toW = (p: Vec3) => Pc.point(pl.point(p));
          return { contact: toW(view.chars.contactPoint), ic: view.chars.frontViewIC ? toW(view.chars.frontViewIC) : null };
        };
        const rc = axleRollCenter(side(l), side(r));
        return rc ? { ...rc, h: rc.y - groundY } : null;
      };
      const rollCenters = { front: rcFor('FL', 'FR'), rear: rcFor('RL', 'RR') };

      // Lateral load transfer per axle, split into link (geometric) and spring (elastic) parts.
      const outsideSign = Math.sign(lateralG) || 1; // left turn (+) loads the right side
      const axle = (l: CornerId, r: CornerId, rc: { h: number } | null): AxleTransfer => {
        const L = res.corners[l];
        const R = res.corners[r];
        const total = (outsideSign * (R.tireLoad - L.tireLoad)) / 2;
        const track = L.contact.x - R.contact.x;
        const lateral = Math.abs(L.lateralForce + R.lateralForce);
        const geometric = rc && track > 0 ? (lateral * rc.h) / track : 0;
        return { total, geometric, elastic: total - geometric };
      };
      const front = axle('FL', 'FR', rollCenters.front);
      const rear = axle('RL', 'RR', rollCenters.rear);
      const trackF = res.corners.FL.contact.x - res.corners.FR.contact.x;
      const trackR = res.corners.RL.contact.x - res.corners.RR.contact.x;
      const ride = (axle: 'front' | 'rear') => P.point(vec3(0, frameBottomY(frame, axle), axle === 'front' ? 0 : -wheelbase)).y - groundY;
      const frameNow = frame ? frameClearance(frame, res.pose, () => groundY) : null;
      const lowNow = low ? low.y - groundY : Infinity;
      const groundClearance = frameNow && frameNow.clearance <= lowNow
        ? { value: frameNow.clearance, what: `frame bottom, ${railPlace(frameNow.share)}` }
        : low ? { value: lowNow, what: `${low.corner} ${low.name}` } : null;
      // Classic anti-dive / anti-lift from the side-view IC: tan θ · (L / h) · axle brake share.
      // θ from the contact patch (outboard brake) or the wheel center (inboard brake).
      const antiOf = (ids: CornerId[], share: number, sign: number) => {
        const vals = ids.filter((id) => s.settings[id].brake !== 'none').map((id) => {
          const ch = views[id]!.chars;
          const th = brakeOnChassis(s.settings[id].brake) ? ch.antiAngleWheelCenter : ch.antiAngleContact;
          return sign * Math.tan(th) * (wheelbase / v.cgY.value) * share * 100;
        });
        return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
      };
      const frontStatic = staticLoads.FL + staticLoads.FR;
      // Anti-squat (rear) / anti-lift (front) under acceleration: θ from the wheel center for a
      // chassis diff, from the contact patch for a hub motor; share = the axle's drive share.
      const poweredIds = CORNER_IDS.filter((id) => s.settings[id].powered);
      const frontPowered = poweredIds.filter((id) => isFront(id));
      const rearPowered = poweredIds.filter((id) => !isFront(id));
      // (W4: through a center differential that isn't open, the static loads' split within its band.)
      const [blo, bhi] = driveBand(center, v.driveSplit.value / 100);
      const frontShareStatic = frontStatic / Math.max(1e-9, frontStatic + staticLoads.RL + staticLoads.RR);
      const split = frontPowered.length && rearPowered.length ? (bhi - blo > 1e-9 ? Math.min(bhi, Math.max(blo, frontShareStatic)) : blo) : frontPowered.length ? 1 : 0;
      const driveAnti = (ids: CornerId[], share: number, sign: number) => {
        const vals = ids.map((id) => {
          const ch = views[id]!.chars;
          const th = s.settings[id].drive === 'hub' ? ch.antiAngleContact : ch.antiAngleWheelCenter;
          return sign * Math.tan(th) * (wheelbase / v.cgY.value) * share * 100;
        });
        return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : NaN;
      };
      return {
        error: res.converged ? (res.notes.length ? res.notes.join(' ') : null) : 'Vehicle solve did not fully converge — check corner travel ranges and loads.',
        result: res, corners: views, staticLoads, groundY, rollCenters,
        ...(vin.aero ? { aeroLoads: aeroLoadsAt(vin, res.pose, rideView?.air?.sideslip ?? 0) } : {}),
        // (Round 31, R1: the load the torque reaction moves: the same car solved without it.)
        ...((() => {
          if (rideView || !res.converged || !res.torqueReaction) return {};
          const base = solveVehicle({ ...vin, torqueReaction: undefined }, { guess: res.pose });
          return base.converged ? { torqueShift: Object.fromEntries(CORNER_IDS.map((id) => [id, res.corners[id].tireLoad - base.corners[id].tireLoad])) as Record<CornerId, number> } : {};
        })()),
        rideHeight: { front: ride('front'), rear: ride('rear') }, groundClearance,
        transfer: { front, rear, lltdFront: front.total + rear.total !== 0 ? front.total / (front.total + rear.total) : NaN },
        rollStiffness: Math.abs(lateralG) > 0.02
          ? { front: rollStiffness(front.elastic, trackF, (res.pose.roll * 180) / Math.PI), rear: rollStiffness(rear.elastic, trackR, (res.pose.roll * 180) / Math.PI) }
          : { front: NaN, rear: NaN },
        rollGradient: Math.abs(lateralG) > 0.02 ? Math.abs((res.pose.roll * 180) / Math.PI / lateralG) : NaN,
        ackermannLines: ackermannAxles(views, s.settings, wheelbase),
        rolloverG: (0.5 * (trackF + trackR)) / (2 * v.cgY.value),
        frontLoadGain: res.corners.FL.tireLoad + res.corners.FR.tireLoad - frontStatic,
        antiDive: antiOf(['FL', 'FR'], bias, 1),
        // Rear: a side-view IC ahead of and above the wheel resists lift.
        antiLift: antiOf(['RL', 'RR'], 1 - bias, -1),
        antiSquat: driveAnti(rearPowered, 1 - split, -1),
        antiLiftAccel: driveAnti(frontPowered, split, 1),
        sprungCgWorld: P.point(res.sprungCg),
        ...(vin.frameTwist ? { twistAxisY: vin.frameTwist.axisY } : {}),
        designKey: frameCache,
        ...(() => {
          // The unsprung masses at their wheel centers, and with the body the whole car's CG (round 5).
          let mu = 0, sx = 0, sy = 0, sz = 0;
          for (const c of vin.corners) { const w = res.corners[c.id]?.wheelCenter; if (!w || !(c.unsprungMass > 0)) continue; mu += c.unsprungMass; sx += w.x * c.unsprungMass; sy += w.y * c.unsprungMass; sz += w.z * c.unsprungMass; }
          const sc = P.point(res.sprungCg), ms = res.sprungMass;
          const unsprung = mu > 0 ? vec3(sx / mu, sy / mu, sz / mu) : null;
          const total = unsprung && ms + mu > 0 ? vec3((sc.x * ms + unsprung.x * mu) / (ms + mu), (sc.y * ms + unsprung.y * mu) / (ms + mu), (sc.z * ms + unsprung.z * mu) / (ms + mu)) : sc;
          return { unsprungCgWorld: unsprung, totalCgWorld: total };
        })(),
        wheelbase,
        accel: { lateral: lateralG, longitudinal: res.notes.length ? -brakingG : accelG - brakingG },
      };
    } catch (e) {
      return { ...empty, error: e instanceof Error ? e.message : String(e) };
    }
  }

  return useMemo(() => (result && spin ? { ...result, spin } : result), [result, spin]);
}

export { isFront };

/** One axle's Ackermann lines (vehicle frame, design-frame points of the solved corners). */
export interface AckermannAxle {
  axle: 'front' | 'rear';
  /** Per steered corner: its steering axis at the outer tie-rod joint's height (k) and that joint (t). */
  lines: { id: CornerId; k: Vec3; t: Vec3; axis: [Vec3, Vec3] }[];
  /** Where the two lines cross in top view (null: one line, or parallel). */
  cross: { x: number; z: number } | null;
  /** Where they should cross for classic Ackermann: the other axle's center, or midway when both axles steer. */
  target: { x: number; z: number; label: string };
}

/**
 * Classic Ackermann check for every steered corner, per axle: from its steering axis through its steering
 * arm's outer joint (top view). A non-steered corner has no line.
 */
export function ackermannAxles(views: Partial<Record<CornerId, VehicleCornerView>>, settings: Record<CornerId, { steered: boolean }>, wheelbase: number): AckermannAxle[] {
  const arm = (id: CornerId) => {
    const v = views[id];
    if (!v || !settings[id].steered) return null;
    const p = v.state.points, pl = placement(id, wheelbase);
    const lo = p.steerLower, up = p.steerUpper, t = p.trOuter;
    const f = Math.abs(up.y - lo.y) > 1e-9 ? (t.y - lo.y) / (up.y - lo.y) : 0;
    return { id, k: pl.point(vec3(lo.x + f * (up.x - lo.x), t.y, lo.z + f * (up.z - lo.z))), t: pl.point(t), axis: [pl.point(lo), pl.point(up)] as [Vec3, Vec3] };
  };
  const frontSteers = settings.FL.steered || settings.FR.steered, rearSteers = settings.RL.steered || settings.RR.steered;
  const out: AckermannAxle[] = [];
  for (const [axle, l, r] of [['front', 'FL', 'FR'], ['rear', 'RL', 'RR']] as const) {
    const lines = [arm(l), arm(r)].filter((x): x is NonNullable<typeof x> => !!x);
    if (!lines.length) continue;
    const cross = lines.length === 2 ? ackermannLinesCross(lines[0]!.k, lines[0]!.t, lines[1]!.k, lines[1]!.t) : null;
    const target = frontSteers && rearSteers ? { x: 0, z: -wheelbase / 2, label: 'Midway (both axles steer)' }
      : axle === 'front' ? { x: 0, z: -wheelbase, label: 'Rear axle center' } : { x: 0, z: 0, label: 'Front axle center' };
    out.push({ axle, lines, cross, target });
  }
  return out;
}
