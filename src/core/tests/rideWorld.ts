/**
 * Round 11, M3e2: the run on the world model.
 *
 * `rideWorld` drives a test and returns its `RideRun` on the 3D world model (world.ts; since M3f2 the only one, the old
 * road-frame model `rideOn` removed; `rideRun` here assembles the car and calls it): the car
 * is a body moving over the course (surface.ts), its tires on the road under them, driven by the world driver
 * (worldDriver.ts). What the old model had to stitch together — the road frame turning under the car, taking off and
 * landing, the planar handling model beside the ride — is one motion here.
 *
 * Each step (2 ms) the driver reads the car on the course and asks the wheels for steer, drive and brake; the car steps
 * on (RK4). A segment ends when the front axle passes its end (the lookup's distance along the course). Every check
 * (10 ms) the state is read back as the steady solve's result (`car.result`, in the road's plane under the car) and
 * judged by the rules and spells the old model used too (ride.ts: instantChecks, spellBook, landingPeaks, kickback, the
 * segment notes). The driver always steers (the car only follows a turn if its wheels are steered); with `handling` off
 * (the user, 2026-12-12) the driving checks — off the line, sideslip, spin, full lock — aren't reported and the run
 * doesn't end off course. Without `driverSpeed` the set speeds are held exactly (the driver's stiff speed control).
 *
 * A segment's held bumps (`SegmentSpec.bumps`: a block or a hole under single wheels, the whole segment) raise the road under
 * those tires from the segment's start (M3e3, `car.hold`), as the old model's ground offsets. Round 11, M4a: each eases on
 * over its tire's patch length and the reach at which its tread first meets the edge (the tire envelopes a step edge).
 *
 * Towing (M3f): the trailer is a body of the world model (world.ts); the run reads its articulation (its heading against
 * the car's, in the road's plane) and its sway — against a kinematic trailer driven by the same hitch (its axle never
 * slipping sideways: ψ̇_k = v_hitch · n_k / L_t), the slow part of the difference taken off by a 1 s low pass, as the old
 * sway model (trailerSway.ts) — and the hitch's load from the trailer's force on the car.
 */
import { assembleVehicle, vehicleInputOf, type VehicleProblem, type AssembledVehicle } from '../optimize/vehicle';
import type { DoubleWishboneGeometry } from '../suspension/doubleWishbone';
import { CORNER_IDS, forceSetup, isLeft, isFront, type CornerId, type CornerResult, type VehicleCorner } from '../vehicle/vehicle';
import { tireForceInCorner } from '../suspension/partForces';
import { aeroForces } from '../vehicle/aero';
import { roadEffective, speedAlong, G, type RoadState } from './segments';
import { classifyState, worstSeverity, PROFILES, laneShare, trackOf, type Finding } from './checks';
import { steerForTurn, cornerRack } from './steer';
import { KINEMATIC_SPEED } from './handling';
import { planDuration, planAt } from './plan';
import { stateFacts, frameFacts, slipDifference, dimsOf, powertrainForce, type PlaybackFrame, type TestSegmentSpec } from './run';
import { WheelSpin, wheelGroundSpeeds, spinSpeed, AIR_LOAD } from './wheelSpin';
import { thermalSpec, heatStep, hotPressure, stiffnessAt, gripAtTemperature, type TireHeat, type TireTemps } from '../tire/thermal';
import { surfaceMap, roadZ, centerAt } from './surface';
import { lineAt } from './line';
import { worldCar, type WorldEval, type WorldState, type V3 } from './world';
import { newSwayState, swayOf } from './trailerSway';
import { newSpine, spineStep, dynamicResponse, riskCriterion, type SpineState } from './injury';
import { worldDriver, type CarOnCourse, type DriverNote } from './worldDriver';
import { addDrive, driveNow, driveCurve, type DriveBins } from './driveUse';
import { partUseTracker, partMarginFindings, ownStrength, steerRatingOf, type PartUseState } from './partUse';
import { strengthRoot, partWarnAt } from '../suspension/strength';
import {
  instantChecks, spellBook, landingPeaks, kickbackOf, kickbackFinding, steerHeavyFinding, endFinding, endSpeedNote, partFinding, brokeFindings, type Broken, type WorstPart, injuryFinding, type InjuryPeak, stuckText, type PartOver, speedNote, techniqueText, driverSteerNeed,
  offCourseLimit, offCourseOf, lostAcceleration,
  type RideOptions, type SegmentDrive, type RideRun, type RideCheckpoint, type RideEnd, type RideMeasures,
} from './ride';

const DEG = 180 / Math.PI;
const NO_METRICS: RideMeasures = { liftTime: 0, bumpStopTime: 0, loadVariation: 0, heaveAccRms: 0, duration: 0 };
const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scl3 = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const add3 = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mid = (a: V3, b: V3): V3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
const crs3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** A vector turned by a unit quaternion (w, x, y, z), or back (`inv`). */
export function turn(o: readonly number[], v: V3, inv = false): V3 {
  const w = o[0]!, q: V3 = inv ? [-o[1]!, -o[2]!, -o[3]!] : [o[1]!, o[2]!, o[3]!];
  const t = scl3(crs3(q, v), 2);
  return add3(add3(v, scl3(t, w)), crs3(q, t));
}

/** Round 11, M4b: a corner at a moment: its tire's force (along its heading, to its left, its load; N), travel (mm) and the rack (mm). */
export interface PartMoment { fx: number; fy: number; load: number; travel: number; rack: number }

/**
 * Round 11, M4b: the corner's part furthest past its own rating at a moment (its force there ÷ its largest over the 1-2-3
 * cases at the design position, × the rating's safety factor limit ÷ 3), or null: no parts known (solid axles, the twist
 * beam) or the linkage doesn't solve there.
 */
/** Round 18, S7: an energy in words: "24 J", "1.23 kJ", "12.3 kJ". */
export const energyText = (J: number) => (J < 1000 ? `${J.toFixed(0)} J` : `${(J / 1000).toFixed(J < 10000 ? 2 : 1)} kJ`);
/** Round 18, S7: each corner whose frame gave way this segment (from `before` to `after`): the energy it took, about how far it bent. */
export function frameFindings(severity: Finding['severity'], x: number, before: Record<CornerId, { mm: number; J: number }>, after: Record<CornerId, { mm: number; J: number }>, when: Partial<Record<CornerId, number>>, out: Finding[]): void {
  for (const id of CORNER_IDS) {
    const mm = after[id].mm - before[id].mm, J = after[id].J - before[id].J;
    if (!(mm > 0)) continue;
    const t = when[id] ?? 0;
    out.push({ check: 'frameGive', severity, corners: [id], t, text: `${id}: the frame gave way at its bump travel stop at ${t.toFixed(2)} s: ${energyText(J)} taken, bent about ${mm < 10 ? mm.toFixed(1) : mm.toFixed(0)} mm (it gives at ${+x.toFixed(2)}× its static load at the tire)` });
  }
}

// (Round 23, step 5: moved to partUse.ts, so the optimizer's part goal rates parts as the tests do.)
export { steerRatingOf };

export function worstPart(p: VehicleProblem, asm: AssembledVehicle, id: CornerId, at: PartMoment, staticLoad: number, limit: number): (WorstPart & { past: WorstPart[] }) | null {
  const c = asm.built.get(p.roots[id]);
  const rated = c?.partRatings(steerRatingOf(p, asm, id, staticLoad));
  if (!c || !rated || !rated.size) return null;
  // (Round 24, W7: a corner on a rack of its own at that rack's travel.)
  const own = p.steering ? cornerRack(p.steering, id, at.rack) : at.rack;
  const rack = p.steering?.steered[id] ? (isLeft(id) ? own : -own) : 0;
  let s;
  try { s = c.solve({ travel: at.travel, rack }); } catch { return null; }
  if (s.solve.status !== 'converged') return null;
  const f = c.partForces(s, [tireForceInCorner(s.spinAxis, isLeft(id), at.fx, at.fy, at.load)])?.[0];
  if (!f) return null;
  const k = (Math.max(staticLoad, 1) * limit) / 3, top = Math.max(...rated.values());
  let best: WorstPart | null = null;
  const past: WorstPart[] = [];
  // Round 23, step 3: a part with a strength of its own is judged by it (*Part under its safety factor*), not the estimate.
  const specs = p.strength ? p.strength.parts[strengthRoot(id, p.strength.links)] : undefined;
  for (const { part, force } of f) {
    if (specs && ownStrength(specs[part]) && specs[part]!.source !== 'estimate') continue;
    const r0 = rated.get(part);
    // A part the rated cases barely load (e.g. a tie rod with no bump steer) has no rating to judge it by.
    if (!r0 || r0 < 0.02 * top) continue;
    const ratio = force / (r0 * k);
    if (!best || ratio > best.ratio) best = { part, ratio };
    if (ratio > 1) past.push({ part, ratio });
  }
  return best ? { ...best, past } : null;
}

/** A test over time on a car from its design (assembled here): `rideWorld`, or the error if the geometry can't be assembled. */
export function rideRun(
  p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, segments: TestSegmentSpec[], o: RideOptions = {},
): RideRun {
  const asm = assembleVehicle(p, geometries);
  if (!asm) return { frames: [], findings: segments.map(() => []), metrics: { ...NO_METRICS }, error: 'The suspension geometry cannot be assembled.' };
  return rideWorld(p, asm, segments, o);
}

/** Round 13, O2: the car's width over its tires (track + the widest tire, m), as a run measures it; null if it can't be assembled. */
export function carWidthOf(p: VehicleProblem): number | null {
  const geometries = Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry]));
  const asm = assembleVehicle(p, geometries);
  if (!asm) return null;
  return (2 * dimsOf(p, asm).halfTrack + Math.max(0, ...asm.corners.map((c) => c.tire.profile.width))) / 1000;
}

/** The run on the world model. */
export function rideWorld(p: VehicleProblem, asm: AssembledVehicle, segments: TestSegmentSpec[], o: RideOptions = {}): RideRun {
  const dt = o.dt ?? 0.002;
  const dims = dimsOf(p, asm);
  const carWidth = (2 * dims.halfTrack + Math.max(0, ...asm.corners.map((c) => c.tire.profile.width))) / 1000;
  const ht = dims.halfTrack / 1000;
  const durations = segments.map((sg) => { if (sg.plan && sg.plan.s.length > 1) return planDuration(sg.plan); const v = (sg.v0 + sg.v1) / 2; return v > 0 ? sg.distance / v : 0; });
  const total = durations.reduce((a, b) => a + b, 0);
  const maxFrames = o.maxFrames ?? 1500;
  const resume = o.resume && o.resume.segment > 0 && o.resume.segment < segments.length ? o.resume : undefined;
  const frameDt = resume?.frameDt ?? o.frameDt ?? Math.max(1 / (o.hz ?? 25), total / maxFrames);
  const from = resume?.segment ?? 0;
  let stop = Math.min(segments.length - 1, o.stopAfter ?? segments.length - 1);
  const checkpoints: (RideCheckpoint | undefined)[] = [];
  const findings: Finding[][] = segments.map(() => []);
  const frames: PlaybackFrame[] = [];
  const checkDt = o.checkEvery ?? 0.01;
  const gripTime = o.gripTime ?? 0.1;
  const handling = !!o.handling;
  const drv = handling && !!o.driverSpeed;
  const INSTANT = instantChecks(handling);
  if (!(total > 0)) return { frames, findings, metrics: { ...NO_METRICS }, frameDt };
  const starts: number[] = [];
  segments.reduce((a, sg) => { starts.push(a); return a + sg.distance; }, 0);

  const map = surfaceMap(segments);
  const car = worldCar(p, asm, map);
  const mass = car.totalMass;
  const byId = Object.fromEntries(car.corners.map((c) => [c.id, c])) as Record<CornerId, VehicleCorner>;
  const canDrive = car.corners.some((c) => c.drive !== 'none');
  // The resistances the driver expects: drag at the design ride height and rolling resistance.
  const crr = Math.max(0, p.rollingResistance ?? 0);
  const rh0 = { front: -asm.groundY, rear: -asm.groundY };
  const dragAt = (u: number) => (p.aero && u > 0 ? aeroForces({ model: p.aero.model, rho: p.aero.rho, speed: u }, rh0, rh0).drag : 0);
  const pulled = mass + (car.trailer?.mass ?? 0);
  // Round 13, O8: per segment, how far the car's center may stray with its edges on the track (the Off the line check's room).
  const room = segments.map((sg) => (trackOf(sg.trackWidth, laneShare((sg.checks ?? PROFILES.default.checks).pathError?.threshold), carWidth, o.laneCarWidth) - carWidth) / 2);
  const driver = worldDriver(car, p, asm, map, segments, { ...o.driver, exact: !drv, resist: (u) => dragAt(u) + crr * pulled * G, ...(o.line ? { line: o.line } : {}), ...(o.catchSlides === false ? { catchSlides: false } : {}), ...(o.edgeRoom !== false ? { room } : {}), ...(o.feet === false ? { feet: false } : {}), ...(o.slideEase === false ? { slideEase: false } : {}), ...(o.lineEase === false ? { lineEase: false } : {}) });
  const ptForce = powertrainForce(p, asm);
  const L = Math.max(p.wheelbase, 1) / 1000;
  const kickback = kickbackOf(p, asm);
  // Round 11, M4c: the driver on the seat (Brinkley's model), driven by the seat's felt acceleration in its own axes: the
  // change of its velocity over each step (a hard stop's impulse kept whole) less gravity. The seat in the body (m).
  const seatB: V3 = [p.cg.x / 1000, (asm.groundY + p.cg.height + (p.seat?.above ?? 0)) / 1000, (p.cg.z + (p.seat?.ahead ?? 0)) / 1000];
  const seatVel = (s: WorldState): V3 => add3(s.v, crs3(s.w, turn(s.o, seatB)));
  const spine: SpineState = newSpine();

  // The car at the course start (the front axle over it), moving along the road at the first segment's speed.
  const st: WorldState = car.place(0);
  {
    const c = centerAt(map, 0), g = segments[0]?.grade ?? 0, u0 = segments[0]?.v0 ?? 0;
    st.v = [u0 * Math.cos(c.heading) * Math.cos(g), u0 * Math.sin(c.heading) * Math.cos(g), u0 * Math.sin(g)];
  }
  let last: WorldEval | null = null;
  const staticLoad = { ...car.staticLoad };
  // Round 23, step 3: each part's worst share of its own strength through the drive (the estimate's limit: the
  // default *Part overloaded* rule's, as the Strength menu shows it).
  const uses = partUseTracker(p, asm, staticLoad, PROFILES.default.checks.partOverload?.threshold ?? 4.5,
    (id, c) => c.loadRatings(steerRatingOf(p, asm, id, staticLoad[id])));
  const loadMean = { ...staticLoad };
  let liftTime = 0, bumpStopTime = 0, loadVarSum = 0, accSum = 0, metricCount = 0, lastMetricT = 0;
  let bumpWork = 0, dissipated = 0, kickMean = NaN, maxKick = 0, maxPathError = 0, maxSideslip = 0;
  // Round 21, V2: the driver's most torque on the steering wheel over the run, its share of their strength, the time held back.
  const steerRun = { torque: 0, share: 0, limited: 0 };
  // Round 21, V9: the most torque and power the driveline delivered at each rpm of the driven wheels.
  const driveBins: DriveBins = {};
  let rollMargin: { margin: number; t: number; speed: number; ay: number } | null = null;
  // O10: the driver's moves between throttle and brake (the pedal last pushed past 0.02 g: +1, −1, 0 none yet).
  let pedalSwaps = 0, pedalSide = 0;
  // Towing: the trailer's sway against the kinematic one (articulation φ, the kinematic φ_k, the low-passed difference), the most.
  const TS = car.trailer ? newSwayState() : null;
  let maxSway = 0;
  let t0 = 0, nextFrame = 0;
  const wheelSpin = new WheelSpin(segments[from]?.v0 ?? 0);
  const times: (number | undefined)[] = segments.map(() => undefined);
  const how: (SegmentDrive | undefined)[] = segments.map(() => undefined);
  const aeroOutside = new Set<string>();
  const technique: (string | undefined)[] = segments.map(() => undefined);
  const tireTemps: (TireTemps | undefined)[] = segments.map(() => undefined);
  const tireStart: (TireTemps | undefined)[] = segments.map(() => undefined);

  // Round 18, S8: each tire's tread and inflation-air temperatures (thermal.ts): soaked at the test's air temperature at
  // the start (absent: the tires' operating temperature), heated by the friction in its patch and its rolling
  // resistance, cooled by the air and the road; its grip (its compound's curve) and stiffness (its air's pressure) follow.
  const opTemp = (() => { const m = byId.FL.tire.model; return m.kind === 'gas' ? m.conditions.operatingTemperature : 20; })();
  const airOf = (sg: TestSegmentSpec | undefined) => sg?.weather?.air ?? opTemp;
  const trackOfSeg = (sg: TestSegmentSpec | undefined) => sg?.weather?.track ?? airOf(sg);
  const heatSpec = Object.fromEntries(CORNER_IDS.map((id) => [id, thermalSpec(byId[id].tire.profile)])) as Record<CornerId, ReturnType<typeof thermalSpec>>;
  const heat = Object.fromEntries(CORNER_IDS.map((id) => [id, { tread: airOf(segments[0]), air: airOf(segments[0]) }])) as Record<CornerId, TireHeat>;
  // (Round 24, W13: a corner's own, else its axle's.)
  const compoundOf = (id: CornerId) => p.tireCompoundCorners?.[id] ?? p.tireCompound?.[isFront(id) ? 'front' : 'rear'];
  const applyHeat = () => car.setTireHeat(
    Object.fromEntries(CORNER_IDS.map((id) => [id, gripAtTemperature(compoundOf(id), heat[id].tread)])),
    Object.fromEntries(CORNER_IDS.map((id) => [id, stiffnessAt(byId[id].tire.model, heat[id].air)])));
  const tempsNow = (): TireTemps => Object.fromEntries(CORNER_IDS.map((id) => {
    const pr = hotPressure(byId[id].tire.model, heat[id].air);
    return [id, { tread: heat[id].tread, air: heat[id].air, ...(pr !== undefined ? { pressure: pr } : {}) }];
  })) as TireTemps;
  const save = (segment: number): RideCheckpoint => ({
    segment, frameCount: (resume?.frameCount ?? 0) + frames.length, frameDt,
    state: structuredClone({
      st, last, driver: driver.st, memory: car.memory(), loadMean, liftTime, bumpStopTime, loadVarSum, accSum, metricCount, lastMetricT,
      bumpWork, dissipated, kickMean, maxKick, maxPathError, maxSideslip, rollMargin, t0, nextFrame, TS, maxSway, pedalSwaps, pedalSide,
      wheels: { angle: wheelSpin.angle, tread: wheelSpin.tread }, spine, heat, steerRun, driveBins, partUse: uses.save(),
    }),
  });
  if (resume) {
    const r = structuredClone(resume.state) as ReturnType<typeof save>['state'] & {
      st: WorldState; last: WorldEval | null; driver: typeof driver.st; memory: unknown; loadMean: typeof loadMean; liftTime: number; bumpStopTime: number;
      loadVarSum: number; accSum: number; metricCount: number; lastMetricT: number; bumpWork: number; dissipated: number; kickMean: number; maxKick: number;
      maxPathError: number; maxSideslip: number; rollMargin: typeof rollMargin; t0: number; nextFrame: number; wheels: { angle: WheelSpin['angle']; tread: WheelSpin['tread'] };
      TS: typeof TS; maxSway: number; spine: SpineState; pedalSwaps?: number; pedalSide?: number; heat?: typeof heat; steerRun?: typeof steerRun; driveBins?: DriveBins;
      partUse?: PartUseState;
    };
    // (Round 21: the steering's run-wide most and time held back, and the drive's curve so far, carried on; round 23:
    // each part's worst so far, and when each corner was last looked at.)
    if (r.steerRun) Object.assign(steerRun, r.steerRun);
    if (r.driveBins) Object.assign(driveBins, r.driveBins);
    uses.restore(r.partUse);
    Object.assign(st, r.st);
    last = r.last;
    Object.assign(driver.st, r.driver);
    car.recall(r.memory);
    Object.assign(loadMean, r.loadMean);
    ({ liftTime, bumpStopTime, loadVarSum, accSum, metricCount, lastMetricT, bumpWork, dissipated, kickMean, maxKick, maxPathError, maxSideslip, rollMargin, t0, nextFrame, maxSway } = r);
    pedalSwaps = r.pedalSwaps ?? 0; pedalSide = r.pedalSide ?? 0;
    if (TS && r.TS) Object.assign(TS, r.TS);
    Object.assign(spine, r.spine);
    Object.assign(wheelSpin.angle, r.wheels.angle); Object.assign(wheelSpin.tread, r.wheels.tread);
    if (r.heat) for (const id of CORNER_IDS) Object.assign(heat[id], r.heat[id]);
  }
  applyHeat();

  let ended: RideEnd | undefined;
  segments.forEach((sg, i) => {
    if (i < from || i > stop || ended) return;
    checkpoints[i] = save(i);
    const T = durations[i]!;
    if (!(T > 0)) return;
    // Round 17, R10b: the failure test's broken part, through this segment.
    car.setBroken(sg.broken ?? null);
    // Round 11, M4a: a held block / hole eases on (and the last one off) as the car rolls into the segment, as a tire
    // envelopes a step edge (Schmeitz's tandem cam): over its patch length and the reach √(2·R·h) at which its tread first
    // meets an edge h high — not a step in one 2 ms step.
    const holdFrom = (i > 0 ? segments[i - 1]!.bumps : undefined) ?? {}, holdTo = sg.bumps ?? {};
    const easing = CORNER_IDS.some((id) => (holdFrom[id] ?? 0) !== (holdTo[id] ?? 0));
    const easeHold = (s: number) => {
      let k = 1;
      car.hold(Object.fromEntries(CORNER_IDS.map((id) => {
        const a = holdFrom[id] ?? 0, b = holdTo[id] ?? 0, fp = car.footprint[id];
        const kc = Math.min(1, Math.max(0, s) / (fp.length + Math.sqrt((2 * fp.radius * Math.abs(b - a)) / 1000)));
        k = Math.min(k, kc);
        return [id, a + (b - a) * kc];
      })));
      return k;
    };
    let sEase = 0, kEase = easeHold(easing ? 0 : Infinity);
    const checks = sg.checks ?? PROFILES.default.checks;
    const airT = airOf(sg), trackT = trackOfSeg(sg);
    // Round 18, S7: the frame gives way past its rating at a wheel's bump travel stop (it takes the landing's energy and
    // doesn't spring back): a Fail, with the energy it took and about how far it bent.
    const fg = (checks.frameGive ?? PROFILES.default.checks.frameGive)!;
    const giveX = fg.threshold ?? 6, giving = fg.severity !== 'pass';
    car.setFrameGive(giving ? Object.fromEntries(CORNER_IDS.map((id) => [id, giveX * Math.max(staticLoad[id], 1)])) : null);
    const gave0 = car.frameGave(), gaveT: Partial<Record<CornerId, number>> = {};
    const offLimit = offCourseLimit(carWidth, laneShare(checks.pathError?.threshold), sg.trackWidth, o.laneCarWidth);
    const spells = spellBook(INSTANT, gripTime);
    const peak = landingPeaks(byId);
    // Round 11, M4a: each corner's force at its tire against its rating (× its static load); past it the corner breaks.
    // Round 23 (the user chose it): the warning comes at the limit ÷ the overall safety factor (3× at 1.5, 4.5 ÷ 1.5),
    // so the overall factor reaches the parts left on the estimate too.
    const po0 = (checks.partOverload ?? PROFILES.default.checks.partOverload)!;
    const po = { ...po0, threshold2: partWarnAt(po0.threshold ?? 4.5, p.strength) };
    const rated = po.severity !== 'pass';
    const breakAt = po.threshold ?? 4.5;
    let part = { r: 0, id: 'FL' as CornerId, t: 0 };
    // M4b: past the corner's rating, part by part (each against its own rating): the furthest past, and when it was. Each
    // corner's spell past its rating is checked at each new high and at least every 10 ms (a check solves the linkage).
    let over: PartOver | null = null;
    uses.startSegment();
    const pm = (checks.partMargin ?? PROFILES.default.checks.partMargin)!;
    const spell = Object.fromEntries(CORNER_IDS.map((id) => [id, { max: 0, last: -Infinity, n: 0 }])) as Record<CornerId, { max: number; last: number; n: number }>;
    // The user (2026-12-13): a part past its own rating breaks, is mended and the run goes on: every part that broke this
    // segment, when it first did and again (a later spell of its corner past its rating: `spell` the last one it broke in).
    const broken = new Map<string, Broken & { spell: number }>();
    const sawBreak = (id: CornerId, part: string | null, ratio: number, r: number, t: number, n: number) => {
      const key = `${id} ${part ?? ''}`, b = broken.get(key);
      if (!b) return void broken.set(key, { id, part, t, r, ratio, again: [], spell: n });
      if (b.spell !== n) { b.again.push(t); b.spell = n; }
      b.r = Math.max(b.r, r); b.ratio = Math.max(b.ratio, ratio);
    };
    // M4c: the driver's most injury risk this segment, against the limits for about 5 % and 0.5 % risk.
    const inj = (checks.driverInjury ?? PROFILES.default.checks.driverInjury)!;
    let injMed: InjuryPeak | null = null, injLow: InjuryPeak | null = null;
    const nSteps = Math.max(1, Math.ceil(T / dt));
    const h = T / nSteps;
    // The segment lasts until the front axle passes its end — however long that takes while the car keeps going; held at
    // a crawl (0.5 m/s) for 5 s, or not there at a crawl's pace: stuck, the run ends there. A segment that ends in a stop
    // (set speed 0 at its end) is done once the car has stopped within 1 m of its end (its speed eases to 0 there).
    const toStop = (sg.plan && sg.plan.s.length > 1 ? planAt(sg.plan, sg.distance).v : sg.v1) < 0.1;
    const maxSteps = Math.max(nSteps * 4, Math.ceil(sg.distance / 0.5 / h)) + Math.ceil(5 / h);
    let gone: { why: RideEnd['why']; text: string } | null = null;
    let crawl = 0, nextCheck = t0, tEnd = T, segEnd = false;
    let lifted = 0, slowed = 0, held = 0, vMin = Infinity, kickSeg = 0, kickT = 0, uNow = 0;
    let steerPeak = { share: 0, torque: 0, t: 0 }, steerHeld = 0, steerPushed = false;
    const tech = { hbPulls: 0, hbTime: 0, lfb: 0, ll: 0, sbTime: 0, sbMost: 0, slides: 0, slideTime: 0, driftTime: 0, driftSum: 0, llTread: undefined as [number, number] | undefined, entries: { clutch: 0, power: 0, swapped: 0, sized: 0 } };
    let slidePrev = false;
    let techPrev: DriverNote['tech'] = null;
    // (V5: this kick counted as held to the lock's catch already.)
    let kickSized = false;
    let onEnd: CarOnCourse | null = null;
    for (let n = 1; n <= maxSteps && !segEnd; n++) {
      const tt = n * h;
      const t = t0 + tt;
      if (easing && kEase < 1) kEase = easeHold(sEase);
      const cmd = driver.command(st, last, h);
      const vSeat = seatVel(st);
      const e = car.step(st, h, cmd.drive);
      last = e;
      if (![...st.p, ...st.o, ...st.q].every(Number.isFinite)) return void findings[i]!.push({ check: 'noSolution', severity: 'fail', text: `The ride simulation became unstable at ${t.toFixed(2)} s` });
      if (giving) { const g = car.frameGave(); for (const id of CORNER_IDS) if (gaveT[id] === undefined && g[id].mm > gave0[id].mm) gaveT[id] = t; }
      {
        const f = turn(st.o, add3(scl3(sub3(seatVel(st), vSeat), 1 / h), [0, 0, G]), true);
        spineStep(spine, [f[2], f[0], f[1]], h);
        if (inj.severity !== 'pass') {
          const dr = dynamicResponse(spine), m = riskCriterion(dr, 'medium'), l = riskCriterion(dr, 'low');
          if (!injMed || m.beta > injMed.beta) injMed = { ...m, t };
          if (!injLow || l.beta > injLow.beta) injLow = { ...l, t };
        }
      }
      for (let k = 0; k < CORNER_IDS.length; k++) {
        const T = e.tires[CORNER_IDS[k]!];
        uses.step(k, { fx: T.fx, fy: T.fy, load: T.load, travel: st.q[k]! * 1000, rack: driver.st.rack }, t, i);
      }
      if (rated) {
        for (let k = 0; k < CORNER_IDS.length; k++) {
          const id = CORNER_IDS[k]!, T = e.tires[id];
          const r = Math.sqrt(T.load * T.load + T.fx * T.fx + T.fy * T.fy) / Math.max(staticLoad[id], 1);
          if (r > part.r) part = { r, id, t };
          const sp = spell[id];
          if (!(r > breakAt)) { sp.max = 0; continue; }
          if (sp.max === 0) sp.n++;
          if (!(r > sp.max) && t - sp.last < 0.01) continue;
          sp.max = Math.max(sp.max, r); sp.last = t;
          const worst = worstPart(p, asm, id, { fx: T.fx, fy: T.fy, load: T.load, travel: st.q[k]! * 1000, rack: driver.st.rack }, staticLoad[id], breakAt);
          // A corner without parts of its own (solid axles, the twist beam): its own rating decides.
          const ratio = worst ? worst.ratio : r / breakAt;
          if (!over || ratio > over.ratio) over = { r, id, t, ratio, worst: worst ? { part: worst.part, ratio: worst.ratio } : null };
          const past: { part: string | null; ratio: number }[] = worst ? worst.past : ratio > 1 ? [{ part: null, ratio }] : [];
          for (const w of past) sawBreak(id, w.part, w.ratio, r, t, sp.n);
        }
      }
      const note = cmd.note;
      {
        const ps = note.force > 0.02 * pulled * G ? 1 : note.force < -0.02 * pulled * G ? -1 : 0;
        if (ps !== 0 && pedalSide !== 0 && ps !== pedalSide) pedalSwaps++;
        if (ps !== 0) pedalSide = ps;
      }
      const on: CarOnCourse = driver.locate(st);
      const sNow = on.total - starts[i]!;
      sEase = sNow;
      onEnd = on;
      uNow = on.u;
      // What the driver did (the segment's notes) and the driving style's techniques.
      if (note.lifted) lifted += h;
      if (note.slowed) slowed += h;
      if (note.held) held += h;
      if (note.tech === 'hb') { if (techPrev !== 'hb') tech.hbPulls++; tech.hbTime += h; }
      if (note.tech === 'lfb') tech.lfb += h;
      // (Round 24, W10: the steering brake's time, and the most it was pulled.)
      if (note.steerBrake) { tech.sbTime += h; tech.sbMost = Math.max(tech.sbMost, note.steerBrake); }
      if ((note.tech === 'clutch' || note.tech === 'power') && note.entry) tech.entries[note.tech]++;
      if (note.kickSwap) tech.entries.swapped++;
      if (note.entry) kickSized = false;
      if (note.kickSized && !kickSized) { tech.entries.sized++; kickSized = true; }
      if (note.tech === 'll') {
        tech.ll += h;
        const rt = (heat.RL.tread + heat.RR.tread) / 2;
        if (!tech.llTread) tech.llTread = [rt, rt]; else tech.llTread[1] = rt;
      }
      // (S12: the tires' temperatures as the driver begins the segment — after a line-lock's burnout.)
      if (!tireStart[i] && note.tech !== 'll') tireStart[i] = tempsNow();
      // O6: the slides the driver caught (each one, and how long the pedals were held for them).
      if (note.slide) { if (!slidePrev) tech.slides++; tech.slideTime += h; }
      slidePrev = !!note.slide;
      // R12c: a drift held (how long, and its mean angle).
      if (note.drift !== undefined) { tech.driftTime += h; tech.driftSum += Math.abs(note.drift) * h; }
      techPrev = note.tech;
      vMin = Math.min(vMin, uNow);
      // (Only when the driver wants to go faster: not braking to a stop, not coasting, not the line-lock. The speed asked 2 m
      // on counts too: from a standstill the plan's speed where the car is, 0, asks nothing — a car that can't pull away
      // went on to the step limit, 85 s for 40 m, before it was stuck.)
      const wants = Math.max(note.target, speedAlong(sg, sNow + 2)) > 1 && !sg.coast && note.tech !== 'll';
      crawl = uNow < 0.5 && wants ? crawl + h : 0;
      segEnd = sNow >= sg.distance || (toStop && sNow >= sg.distance - 1 && Math.abs(uNow) < 0.05);
      if (segEnd) tEnd = tt;
      else if (crawl > 5 || n === maxSteps || (wants && uNow < -0.5)) gone = { why: 'stuck', text: stuckText(crawl, sNow, sg.distance, uNow < -0.5) };

      // The road's push on the tires climbing (or rolling off) a bump face — each tire's load along the road, from its
      // contact's normal tilted to the road's plane under the car — what it took from the forward motion, the heat.
      const fr = car.roadFrame(st, e);
      const push = {} as Record<CornerId, number>;
      for (const id of CORNER_IDS) {
        push[id] = e.tires[id].load * dot3(e.tires[id].normal, fr.fwd);
        bumpWork -= push[id] * Math.max(uNow, 0) * h;
      }
      dissipated += e.diss * h;
      if (kickback.count) {
        const res = Object.fromEntries(CORNER_IDS.map((id) => [id, { tireLoad: e.tires[id].load, lateralForce: e.tires[id].fy, longitudinalForce: e.tires[id].driveAsk + e.tires[id].brakeAsk }])) as unknown as Record<CornerId, CornerResult>;
        const Tk = kickback.torque(res, push);
        kickMean = Number.isFinite(kickMean) ? kickMean + (Tk - kickMean) * Math.min(1, h / 0.3) : Tk;
        const kick = Math.abs(Tk - kickMean);
        if (kick > kickSeg) { kickSeg = kick; kickT = t; }
      }
      // Round 21, V2: the steering's forces on the driver this step.
      const sfx = driver.st.steerFx;
      if (sfx) {
        if (sfx.share > steerPeak.share) steerPeak = { share: sfx.share, torque: sfx.driver, t };
        if (sfx.limited) steerHeld += h;
        if (sfx.pushed) steerPushed = true;
      }

      // The lateral and longitudinal g the tires give (as the old model had them: the side force with the bank's share of gravity).
      const w = on.where;
      const grav = G * Math.sin(w.bank) * Math.cos(w.grade);
      // (Towing: with the trailer's pull and side force at the hitch.)
      const hF = e.trailer?.force;
      const sumFy = CORNER_IDS.reduce((a, id) => a + e.tires[id].fy, 0) + (hF ? dot3(hF, fr.left) : 0);
      const sumFx = CORNER_IDS.reduce((a, id) => a + e.tires[id].fx + e.tires[id].roll, 0) + (hF ? dot3(hF, fr.fwd) : 0);
      const ay = (sumFy / mass + grav) / (G * Math.max(Math.cos(w.bank), 0.1));
      const ax = (sumFx - (e.aero?.drag ?? 0)) / (mass * G) - Math.sin(w.grade);
      const beta = Math.atan2(on.v, Math.max(uNow, 0.5)) * DEG;
      if (handling) { maxPathError = Math.max(maxPathError, Math.abs(on.eY)); if (uNow >= KINEMATIC_SPEED) maxSideslip = Math.max(maxSideslip, Math.abs(beta)); }
      if (handling && !gone) gone = offCourseOf(on.eY, on.ePsi, offLimit);
      // Towing: the articulation in the road's plane, and the kinematic trailer driven by the same hitch (followed at walking
      // pace, where tire slip means nothing).
      if (TS && e.trailer && car.trailer) {
        const tf = e.trailer.fwd;
        TS.phi = Math.atan2(dot3(tf, fr.left), dot3(tf, fr.fwd));
        const r = dot3(st.w, fr.up);
        if (uNow >= KINEMATIC_SPEED) {
          const nk = add3(scl3(fr.fwd, -Math.sin(TS.phiK)), scl3(fr.left, Math.cos(TS.phiK)));
          TS.phiK += h * (dot3(e.trailer.hitchV, nk) / car.trailer.hitchToAxle - r);
          TS.devLP += (TS.phi - TS.phiK - TS.devLP) * Math.min(1, h / 1.0);
        } else {
          TS.phiK = TS.phi;
          TS.devLP += (0 - TS.devLP) * Math.min(1, h / 1.0);
        }
      }

      // Tipping (round 5), on the body's real attitude: the whole car's CG straight down (gravity's way) against the lines
      // through its left and right contact patches; past one of them it rolls over. End over end: past the front or rear
      // wheels' contacts while they bear. Upside down is rolled over whatever the contacts.
      {
        const cg = car.centerOfMass(st).p;
        const hd = car.attitude(st).heading;
        const fwdH: V3 = [Math.cos(hd), Math.sin(hd), 0], leftH: V3 = [-Math.sin(hd), Math.cos(hd), 0];
        const T4 = e.tires;
        const xL = dot3(mid(T4.FL.contact, T4.RL.contact), leftH), xR = dot3(mid(T4.FR.contact, T4.RR.contact), leftH), cx = dot3(cg, leftH);
        const half = Math.abs(xL - xR) / 2;
        if (half > 1e-3) {
          const lo = Math.min(xL, xR), hi = Math.max(xL, xR);
          const margin = Math.min(hi - cx, cx - lo) / half;
          if (!rollMargin || margin < rollMargin.margin) rollMargin = { margin, t, speed: uNow, ay };
          if (margin < 0 && !gone) gone = { why: 'rolledOver', text: `Rolled over: the car's CG passed over its ${cx > hi === (xL > xR) ? 'left' : 'right'} wheels' contact patches at ${(uNow * 3.6).toFixed(0)} km/h, ${Math.abs(ay).toFixed(2)} g lateral` };
        }
        if (!gone) {
          const bears = (a: CornerId, b: CornerId) => T4[a].load > 1 || T4[b].load > 1;
          const over = bears('FL', 'FR') && dot3(sub3(cg, mid(T4.FL.contact, T4.FR.contact)), fwdH) > 0 ? 'front'
            : bears('RL', 'RR') && dot3(sub3(cg, mid(T4.RL.contact, T4.RR.contact)), fwdH) < 0 ? 'rear' : null;
          if (over) gone = { why: 'rolledOver', text: `Flipped end over end: the car's CG passed over its ${over} wheels' contact patches at ${(uNow * 3.6).toFixed(0)} km/h` };
        }
        if (!gone && bodyUp(st)[2] < 0) gone = { why: 'rolledOver', text: `Rolled over: the car is upside down at ${(uNow * 3.6).toFixed(0)} km/h` };
      }
      if (gone) { tEnd = tt; segEnd = true; }
      const isFrame = !(t + 1e-9 < nextFrame && !segEnd);
      const isCheck = isFrame || t + 1e-9 >= nextCheck;
      if (!isCheck) continue;

      // The state as the checks see it: the forces the steady model would set up for these accelerations (the notes, what
      // can't be met, the brake pedal), the world state read back.
      const eff = roadEffective(ay, ax, w.grade, w.bank);
      const input = vehicleInputOf(p, asm, { lateralG: eff.lateralG, brakingG: eff.brakingG, accelG: eff.accelG, gravityScale: eff.gravityScale, speed: uNow });
      const fs = forceSetup({ ...input, corners: car.corners });
      const result = car.result(st, e, { notes: fs.notes, unmet: fs.unmet });
      if (e.aero?.outside) for (const k of e.aero.outside) aeroOutside.add(k);
      if (fs.brakePedal) result.brakePedal = fs.brakePedal;
      // Ride measures, accumulated at each check (the body's acceleration along the road's normal).
      const aV = dot3([e.acc[0]!, e.acc[1]!, e.acc[2]!], fr.up);
      const dtm = t - lastMetricT;
      lastMetricT = t;
      const loads = {} as Record<CornerId, number>;
      for (const id of CORNER_IDS) {
        const fz = e.tires[id].load;
        loads[id] = fz;
        if (fz < 25) liftTime += dtm;
        if (result.corners[id].onBumpStop) bumpStopTime += dtm;
        loadMean[id] += (fz - loadMean[id]) * Math.min(1, dtm / 0.5);
        loadVarSum += ((fz - loadMean[id]) / Math.max(staticLoad[id], 1)) ** 2;
      }
      accSum += aV * aV;
      metricCount++;
      peak.note(t, Math.abs(aV) / G, loads);
      nextCheck = t + checkDt;
      if (isFrame) nextFrame = t + frameDt;
      // The wheels turn on (round 10, L5): each by its ground speed and its tire's state.
      const yawRate = st.w[2];
      {
        const ground = wheelGroundSpeeds(uNow, yawRate, ht);
        wheelSpin.step(dtm, Object.fromEntries(CORNER_IDS.map((id) => {
          const c = result.corners[id];
          return [id, { ground: ground[id], radius: (c.wheelCenter.y - c.contact.y) / 1000, grip: result.grip!.corners[id], load: c.tireLoad, brake: c.brakeForce }];
        })) as unknown as Parameters<WheelSpin['step']>[1], ptForce);
        // Round 18, S8: in the line-lock the rears spin on the engine's power (the driver asks of them only what the front
        // brakes hold, so the car stays): at full throttle the tread spins up until the powertrain's push falls to what
        // the rears deliver sliding (v ≈ P ÷ F), as a burnout from rest does in wheelSpin.ts.
        if (note.tech === 'll') {
          const rears = CORNER_IDS.filter((id) => !isFront(id) && Math.abs(e.tires[id].fx) > 1);
          const F = rears.reduce((a, id) => a + Math.abs(e.tires[id].fx), 0);
          if (F > 0) {
            const v = ptForce ? spinSpeed(ground.RL, F, Math.max(F, ptForce(0)), ptForce) : 15;
            for (const id of rears) {
              const r = Math.max((result.corners[id].wheelCenter.y - result.corners[id].contact.y) / 1000, 0.05);
              wheelSpin.angle[id] += ((v - wheelSpin.tread[id]) / r) * dtm;
              wheelSpin.tread[id] = v;
            }
          }
        }
        // Round 21, V9: the torque and power the driveline delivered, at the driven wheels' real rpm (driveUse.ts).
        if (canDrive) addDrive(driveBins, driveNow(Object.fromEntries(CORNER_IDS.filter((id) => byId[id].drive !== 'none').map((id) => {
          const T = e.tires[id], c = result.corners[id];
          return [id, { driveAsk: T.driveAsk, brakeAsk: T.brakeAsk, fx: T.fx, radius: (c.wheelCenter.y - c.contact.y) / 1000, tread: wheelSpin.tread[id] }];
        }))));
        // Round 18, S8: the tires' heat over the check: the friction in each patch (its forces on their sliding speeds: the
        // tread's speed against the ground's along it, tan α·v across it) and its rolling resistance.
        if (dtm > 0) {
          for (const id of CORNER_IDS) {
            const T = e.tires[id], hs = heat[id], ax = Math.abs(T.vx);
            const friction = T.load > AIR_LOAD ? Math.abs(T.fx) * Math.abs(wheelSpin.tread[id] - ground[id]) + Math.abs(T.fy) * ax * Math.abs(Math.tan(T.slip)) : 0;
            heatStep(hs, heatSpec[id], { friction, rolling: Math.abs(T.roll * T.vx), speed: ax, load: T.load, pressure: hotPressure(byId[id].tire.model, hs.air) }, airT, trackT, dtm);
          }
          applyHeat();
        }
      }
      const offsets = Object.fromEntries(CORNER_IDS.map((id) => [id, result.corners[id].contact.y - asm.groundY]).filter(([, d]) => Math.abs(d as number) > 1e-6)) as Partial<Record<CornerId, number>>;
      const rs: RoadState = { name: `${i + 1}@${t.toFixed(2)}s`, segment: i, speed: uNow, ay, ax, at: sNow, ...eff, groundOffset: offsets, grade: w.grade, bank: w.bank };
      // Steering: what the driver steers (handling), or what the turn needs (as the old model: the slip difference quantized).
      const ds = driver.st;
      // (O4: on the line, steering back toward it and the turn's angle are the line's.)
      const lq = o.line ? lineAt(o.line, w.total) : null;
      const steer = handling ? driverSteerNeed(p, driver.table, L, { cmd: ds.cmd, rack: ds.rack, want: ds.want, eY: on.eY - (lq?.n ?? 0) }, sg.path === 'straight', lq ? lq.k : w.curvature)
        : p.steering && sg.path !== 'straight'
          ? steerForTurn(asm.built, p.roots, p.steering, p.wheelbase, sg.path, sg.radius, Math.round(slipDifference(result) / 8.7e-4) * 8.7e-4) : null;
      rs.rack = steer?.rackUsed ?? 0;
      const sw = TS ? swayOf(TS) : null;
      if (sw && handling) maxSway = Math.max(maxSway, sw.sway * DEG);
      const hdf = handling ? { pathError: on.eY, sideslip: uNow >= KINEMATIC_SPEED ? beta : 0, atLock: ds.atLock, carWidth, ...(sg.trackWidth !== undefined ? { trackWidth: sg.trackWidth } : {}), ...(o.laneCarWidth ? { laneCarWidth: o.laneCarWidth } : {}), ...(sw && TS ? { sway: sw.sway * DEG, jackknife: sw.jackknife, articulation: TS.phi * DEG } : {}) } : undefined;
      // (The burnout's spinning rears are the rear axle at its grip on the world tires too: not a slide.)
      const meant = note.tech === 'll' ? ['wheelspin', 'lockup', 'absActive', 'oversteer'] : note.tech === 'hb' ? ['lockup', 'absActive'] : [];
      // The frame's ground: the road under each point of the car's plan, as a height in the road frame (mm).
      const groundAt = (x: number, z: number) => {
        const W: V3 = [fr.O[0] + (fr.left[0] * x + fr.fwd[0] * z) / 1000, fr.O[1] + (fr.left[1] * x + fr.fwd[1] * z) / 1000, fr.O[2] + (fr.left[2] * x + fr.fwd[2] * z) / 1000];
        return asm.groundY + (roadZ(map, W[0], W[1], on.segment).z - W[2]) * fr.up[2] * 1000;
      };
      const fnd = classifyState({ ...stateFacts(p, asm, rs, result, steer), handling: hdf, ...(asm.frame ? { frame: frameFacts(asm, result.pose, groundAt) } : {}) }, checks)
        .filter((x) => x.check !== 'beyondGrip' && !meant.includes(x.check));
      spells.see(fnd, t, lostAcceleration(result, p.mass), checkDt);
      if (!isFrame) continue;
      const travel = {} as Record<CornerId, number>;
      for (const id of CORNER_IDS) travel[id] = result.corners[id].travel;
      const att = car.attitude(st);
      const trailerNow = car.trailerAt(st);
      const path = centerAt(map, on.total);
      // (Counted on as the course's heading is, not wrapped at half a turn: playback turns the car between frames.)
      const heading = att.heading + 2 * Math.PI * Math.round((path.heading - att.heading) / (2 * Math.PI));
      frames.push({
        t, segment: i, s: sNow, speed: uNow, ay, ax, grade: w.grade, bank: w.bank, groundOffset: offsets,
        pos: { x: fr.O[0], y: fr.O[1], z: fr.O[2] }, heading,
        rack: steer?.rackUsed ?? ds.rack, severity: worstSeverity(fnd),
        ...(handling ? { handling: { pathError: on.eY, sideslip: beta, yawRate, steer: ds.delta * DEG, atLock: ds.atLock, path: { x: path.x, y: path.y }, ...(sw && TS ? { trailer: { articulation: TS.phi * DEG, sway: sw.sway * DEG } } : {}) } } : {}),
        utilization: Object.fromEntries(CORNER_IDS.map((id) => { const u = result.grip?.corners[id].utilization ?? NaN; return [id, loads[id] > 25 && u < 100 ? u : NaN]; })) as Record<CornerId, number>,
        findings: fnd.filter((x) => x.severity !== 'pass').map((x) => x.text),
        wheelRotation: wheelSpin.snapshot(),
        tireTemp: tempsNow(),
        // In the air (no tire on the road), a flight: the pose's heave over the road is its height, not the suspension's
        // (playback draws it as it is, not × the motion factor).
        ride: { pose: result.pose, travel, tireLoad: loads, ...(CORNER_IDS.every((id) => !(loads[id] > 0)) ? { lift: Math.max(0, result.pose.heave - car.steady.pose.heave) } : {}) },
        world: { p: [...st.p], o: [...st.o], ...(trailerNow ? { trailer: { hitch: trailerNow.hitch, o: trailerNow.o, size: car.trailer!.size } } : {}) },
      });
      o.onFrame?.(frames[frames.length - 1]!, (resume?.frameCount ?? 0) + frames.length - 1);
      if (gone) break;
    }
    spells.report(findings[i]!, handling);
    peak.judge(checks, findings[i]!);
    if (rated) { if (broken.size) brokeFindings(po, [...broken.values()], findings[i]!); else partFinding(po, part, findings[i]!, over); }
    if (pm.severity !== 'pass') partMarginFindings(pm.severity, uses, findings[i]!);
    injuryFinding(inj, injMed, injLow, findings[i]!);
    if (giving) frameFindings(fg.severity, giveX, gave0, car.frameGave(), gaveT, findings[i]!);
    maxKick = Math.max(maxKick, kickSeg);
    kickbackFinding(checks, kickSeg, kickT, findings[i]!);
    if (p.steerSystem && steerPeak.share > 0) {
      steerHeavyFinding(checks, steerPeak, steerHeld, steerPushed, findings[i]!);
      if (steerPeak.share > steerRun.share) { steerRun.share = steerPeak.share; steerRun.torque = steerPeak.torque; }
      steerRun.limited += steerHeld;
    }
    tireTemps[i] = tempsNow();
    // (Round 18, S8: what the driver did is said for a segment the run ended in too: a line-lock before a spin.)
    technique[i] = techniqueText(tech, p);
    if (gone) {
      ended = { segment: i, t: t0 + tEnd, why: gone.why, text: gone.text };
      findings[i]!.push(endFinding(ended));
      times[i] = tEnd;
      t0 += tEnd;
      stop = i;
      return;
    }
    if (drv) { const nt = speedNote(sg, checks, { lifted, slowed, held, uEnd: uNow, vMin, canDrive, t: t0 + tEnd }); if (nt) findings[i]!.push(nt); }
    // D2: left faster than its end speed (it didn't slow down in time).
    if (drv) { const ov = endSpeedNote(sg, checks, { uEnd: uNow, t: t0 + tEnd }); if (ov) findings[i]!.push(ov); }
    // (The line-lock before the launch isn't part of the run's time: the clock starts when the car leaves the line.)
    times[i] = tEnd - tech.ll;
    t0 += tEnd;
    const hf = 1 / CORNER_IDS.length;
    how[i] = {
      lifted, slowed, held, slide: tech.slideTime, time: times[i]!,
      end: { u: uNow, v: onEnd?.v ?? 0, yaw: st.w[2], eY: onEnd?.eY ?? 0, ePsi: onEnd?.ePsi ?? 0, roll: car.attitude(st).roll, heave: CORNER_IDS.reduce((a, _, k) => a + st.q[k]! * hf, 0), steer: driver.st.delta, tread: CORNER_IDS.reduce((a, id) => a + heat[id].tread * hf, 0) },
    };
    if (i < stop && o.stopWhen?.(i, findings[i]!, how[i])) stop = i;
  });
  if (!ended) checkpoints[stop + 1] = save(stop + 1);
  const nAcc = Math.max(1, metricCount);
  const metrics: RideMeasures = {
    liftTime, bumpStopTime, duration: total,
    loadVariation: Math.sqrt(loadVarSum / Math.max(1, metricCount * 4)),
    heaveAccRms: Math.sqrt(accSum / nAcc),
    ...(handling ? { maxPathError, maxSideslip } : {}),
    ...(drv ? { pedalSwaps } : {}),
    ...(TS && handling ? { maxSway } : {}),
    ...(rollMargin ? { rollMargin } : {}),
    bumpWork, dissipated, ...(kickback.count ? { maxKickback: maxKick } : {}),
    ...(p.steerSystem && steerRun.share > 0 ? { steerEffort: { ...steerRun } } : {}),
    ...(Object.keys(driveBins).length ? { driveUse: driveCurve(driveBins) } : {}),
    ...(Object.keys(uses.run).length ? { partUse: uses.run } : {}),
  };
  return { frames, findings, metrics, checkpoints, frameDt, last: stop, times, how, technique, tireTemps, tireStart, ...(ended ? { ended } : {}), ...(aeroOutside.size ? { aeroOutside: [...aeroOutside] } : {}) };
}

/** The body's up axis in the world (unit). */
function bodyUp(st: WorldState): V3 {
  const [w, x, y, z] = st.o;
  return [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
}
