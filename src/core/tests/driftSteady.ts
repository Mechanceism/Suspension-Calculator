/**
 * Round 18, S9: a drift's steady state, worked out ahead (docs/MATH.md § Starting a drift). In a turn of radius R with the
 * car's sideslip β (the rear out: the car points into the turn by β more than it moves), at a steady speed V:
 *
 *   the yaw rate r = V / R, the acceleration V² / R toward the turn's centre (across the car's motion): in the car's frame
 *   a_x = (V² / R)·sin β forward, a_y = (V² / R)·cos β to the inside;
 *   no yaw moment: the fronts' side force F_yf·cos δ·a = the rears' F_yr·b, and m·a_y = F_yr + F_yf·cos δ, so
 *     F_yr = m·a_y·a / L,  F_yf·cos δ = m·a_y·b / L;
 *   along the car: the rears' drive force F_xr = m·a_x − F_yf·sin δ (a countersteered front's side force pushes forward);
 *   the rears saturated by it, as the world model's tires are (their side force within the grip keeps √(1 − (F_x / peak)²)
 *     of their side force at their slip angle): (F_xr / P_x)² + (F_yr / F_y(α_r))² = 1, α_r = atan(tan β + b / (R cos β));
 *   the fronts within their grip at their slip angle α_f (inverted from their curve), steered to their motion less it:
 *     countersteer δ_c = atan(tan β − a / (R cos β)) − α_f (+ away from the turn).
 *
 * The loads with the forward acceleration (N_r = m (g·a + a_x·h) / L), each axle's two tires alike. V comes from the rears'
 * limit (the forces grow as V²: V² ← V² ÷ the ellipse's value, a few rounds). Not held: no driven rears, the fronts past
 * their grip (they can't hold the nose), the rears not pushed at all (too small an angle: a grip turn), the engine short
 * of the push at that speed, or more countersteer than the steering has.
 */
import { mfLateral, mfPeaks, mfPeakSlips, DEFAULT_MF, type TireGrip } from '../tire/magicFormula';
import { tirePressure, type CornerId } from '../vehicle/vehicle';
import type { AssembledVehicle, VehicleProblem } from '../optimize/vehicle';
import type { PlanCar } from './plan';
import { aeroForces } from '../vehicle/aero';
import { G } from './segments';
import { steerTable } from './handling';

export interface DriftCar {
  /** kg; m (wheelbase), m (the CG behind the front axle), m (the CG's height). */
  mass: number;
  wheelbase: number;
  toFront: number;
  cgHeight: number;
  /** Each axle's tires' grip model and pressure (kPa). */
  front: { grip: TireGrip; pressure?: number };
  rear: { grip: TireGrip; pressure?: number };
  /** The powertrain's most push at speed v (m/s), N; none: only the tires limit it. */
  drive?: ((v: number) => number) | null;
  drivenRear: boolean;
  /** The most the front wheels steer, rad (none: not checked). */
  lock?: number;
  /** S11: at speed v (m/s) the aero drag (N) and downforce on each axle (N, + down); the rolling resistance coefficient. */
  aero?: ((v: number) => { drag: number; front: number; rear: number }) | null;
  rollingResistance?: number;
}

export interface DriftState {
  /** The sideslip held, rad (magnitude). */
  beta: number;
  /** Speed, m/s. */
  v: number;
  /** The front wheels' angle away from the turn, rad (< 0: still into it). */
  countersteer: number;
  /** The rears' drive force, N (both), and their side force, N. */
  push: number;
  rearSide: number;
  /** The fronts' side force against their peak (0–1). */
  frontUse: number;
  /** S11: of the push, what holds the speed against the drag and the rolling resistance, N. */
  resist: number;
  /**
   * Round 21, V5: the largest sideslip the steering's full lock still holds in this turn, rad (≥ beta; driftPlan sets it,
   * when the lock is known): how far past the angle the rear may swing on the way in and still be caught.
   */
  catch?: number;
}
/** Not held at the angle asked: why, and the largest angle (whole degrees, ≥ 2°) this car holds in that turn, if any. */
export type DriftPlan = DriftState | { why: string; beta: number; most?: DriftState };
export const canDrift = (d: DriftPlan | undefined | null): d is DriftState => !!d && !('why' in d);
/** Round 18, S11: the least angle the driver aims for in place of one it can't hold (rad); below it, not committed to. */
export const DRIFT_AIM_MIN = (5 * Math.PI) / 180;
/** S11: the share of the steering's lock a steady drift may use: the rest kept to catch it with (the user's car at 14° of its 15° spun). */
export const LOCK_SHARE = 0.75;
/** The steady drift the driver aims for: the one asked when held, else the most it holds there (DRIFT_AIM_MIN or more), else none. */
export function driftAim(d: DriftPlan | undefined | null): DriftState | null {
  if (canDrift(d)) return d;
  return d && d.most && d.most.beta >= DRIFT_AIM_MIN ? d.most : null;
}

const DEG = 180 / Math.PI;

/** The car for the solver: the planner's car (mass, CG, wheelbase, load share, powertrain) and each axle's tires as the world model has them. */
export function driftCarOf(p: VehicleProblem, asm: AssembledVehicle, car: PlanCar): DriftCar {
  const byId = Object.fromEntries(asm.corners.map((c) => [c.id, c])) as Record<CornerId, AssembledVehicle['corners'][number]>;
  const axle = (id: CornerId) => {
    const c = byId[id], pr = c ? tirePressure(c.tire.model) : undefined;
    return { grip: c?.tire.grip ?? p.tireGrip ?? DEFAULT_MF, ...(pr !== undefined ? { pressure: pr } : {}) };
  };
  const L = car.wheelbase / 1000;
  // (The steering's lock: the effective angle at the rack's travel either way, the smaller.)
  const tb = steerTable(p, asm), lock = tb.ideal || tb.none || !tb.eff.length ? undefined : Math.min(Math.abs(tb.eff[0]!), Math.abs(tb.eff[tb.eff.length - 1]!));
  return {
    ...(lock !== undefined ? { lock } : {}),
    mass: car.mass, wheelbase: L, toFront: L * (1 - car.frontShare), cgHeight: car.cgHeight / 1000,
    front: axle('FL'), rear: axle('RL'), drive: car.drive ?? null, drivenRear: car.drivenRear,
    rollingResistance: car.rollingResistance ?? 0,
    ...(p.aero ? { aero: (v: number) => {
      const rh = { front: -asm.groundY, rear: -asm.groundY };
      const f = aeroForces({ model: p.aero!.model, rho: p.aero!.rho, speed: v }, rh, rh, {}, p.wheelbase);
      return { drag: f.drag, front: -f.liftF, rear: -f.liftR };
    } } : {}),
  };
}

/** The steady drift at sideslip β (rad) in a turn of radius R (m). */
export function driftSteady(c: DriftCar, R: number, beta: number): DriftPlan {
  const b0 = Math.abs(beta);
  if (!c.drivenRear) return { why: 'it has no driven rear wheels to hold it with', beta: b0 };
  if (!(R > 0) || !(b0 > 0)) return { why: 'not a turn', beta: b0 };
  const m = c.mass, L = c.wheelbase, a = c.toFront, b = L - a, h = c.cgHeight;
  const sb = Math.sin(b0), cb = Math.cos(b0);
  const alphaR = Math.atan(Math.tan(b0) + b / (R * cb)), thetaF = Math.atan(Math.tan(b0) - a / (R * cb));
  const fIn = (fz: number) => ({ fz, ...(c.front.pressure !== undefined ? { pressure: c.front.pressure } : {}) });
  const rIn = (fz: number) => ({ fz, ...(c.rear.pressure !== undefined ? { pressure: c.rear.pressure } : {}) });
  let V2 = G * R, dc = 0, FxR = 0, FyR = 0, use = 0, resist = 0;
  for (let it = 0; it < 60; it++) {
    const ac = V2 / R, ax = ac * sb, ay = ac * cb;
    // (S11: the downforce on each axle, the drag and rolling resistance the push holds the speed against.)
    const ae = c.aero ? c.aero(Math.sqrt(V2)) : { drag: 0, front: 0, rear: 0 };
    const W = m * G + ae.front + ae.rear;
    const Nr = Math.min(W, Math.max(0, (m * (G * a + ax * h)) / L + ae.rear)), Nf = W - Nr;
    resist = ae.drag + (c.rollingResistance ?? 0) * W;
    FyR = (m * ay * a) / L;
    const FyF = (m * ay * b) / (L * Math.cos(dc));
    FxR = m * ax - FyF * Math.sin(dc) + resist;
    // The rears' limit: their drive peak and their side force at their slip angle (each of two tires).
    const px = 2 * mfPeaks(c.rear.grip, rIn(Nr / 2)).x, py = 2 * Math.abs(mfLateral(c.rear.grip, alphaR, rIn(Nr / 2)));
    if (!(px > 0) || !(py > 0)) return { why: 'the rears have no grip at that load', beta: b0 };
    const e = Math.hypot(Math.max(0, FxR) / px, FyR / py);
    // The fronts: their slip angle for the side force asked (each tire), up to their peak.
    const pk = mfPeaks(c.front.grip, fIn(Nf / 2)).y, aPk = Math.abs(mfPeakSlips(c.front.grip, fIn(Nf / 2)).alpha);
    const per = FyF / 2;
    use = pk > 0 ? per / pk : Infinity;
    let alphaF = aPk;
    if (use < 1) {
      let lo = 0, hi = aPk;
      for (let k = 0; k < 50; k++) { const mid = (lo + hi) / 2; if (Math.abs(mfLateral(c.front.grip, mid, fIn(Nf / 2))) < per) lo = mid; else hi = mid; }
      alphaF = (lo + hi) / 2;
    }
    const dcNew = thetaF - alphaF;
    const done = Math.abs(e - 1) < 1e-9 && Math.abs(dcNew - dc) < 1e-9;
    dc = dcNew;
    V2 = V2 / Math.max(e, 1e-6);
    if (done) break;
  }
  const v = Math.sqrt(V2);
  if (!(use <= 1)) return { why: `the front tires can't hold the nose in (they'd need ${use.toFixed(2)}× their grip)`, beta: b0 };
  if (!(FxR - resist > 0)) return { why: 'the rears wouldn\'t need pushing past their grip at that angle (a grip turn, not a drift)', beta: b0 };
  const avail = c.drive ? c.drive(v) : Infinity;
  if (avail < FxR) return { why: `the engine can't push the rears past their grip at ${(v * 3.6).toFixed(0)} km/h (it needs ${(FxR / 1000).toFixed(1)} kN, it gives ${(avail / 1000).toFixed(1)} kN)`, beta: b0 };
  if (c.lock !== undefined && dc > LOCK_SHARE * c.lock) return { why: `it needs ${(dc * DEG).toFixed(0)}° of countersteer and the steering stops at ${(c.lock * DEG).toFixed(0)}° (a quarter kept to catch it with)`, beta: b0 };
  return { beta: b0, v, countersteer: dc, push: FxR, rearSide: FyR, frontUse: use, resist };
}

/** The steady drift at β (rad) in a turn of radius R, else why not and the most it holds there (down a degree at a time). */
export function driftPlan(c: DriftCar, R: number, beta: number): DriftPlan {
  const d = driftSteady(c, R, beta);
  if (canDrift(d)) return withCatch(c, R, d);
  if (!c.drivenRear) return d;
  for (let deg = Math.ceil(Math.abs(beta) * DEG) - 1; deg >= 2; deg--) {
    const m = driftSteady(c, R, deg / DEG);
    if (canDrift(m)) return { ...d, most: withCatch(c, R, m) };
  }
  return d;
}

/** V5: the steps (rad) and the most past the angle (rad) the catch is looked for over. */
const CATCH_STEP = 0.25 / DEG, CATCH_MAX = 20 / DEG;
/**
 * Round 21, V5: the state with the largest sideslip the full lock holds in that turn (DriftState.catch): up from its angle
 * in CATCH_STEP steps while the steady drift there needs no more countersteer than the lock (the whole lock: the quarter
 * LOCK_SHARE keeps back is what catches the swing). Without a known lock, none.
 */
function withCatch(c: DriftCar, R: number, d: DriftState): DriftState {
  if (c.lock === undefined) return d;
  const full = { ...c, lock: c.lock / LOCK_SHARE };
  let most = d.beta;
  for (let b = d.beta + CATCH_STEP; b <= d.beta + CATCH_MAX; b += CATCH_STEP) {
    const s = driftSteady(full, R, b);
    if (!canDrift(s)) break;
    most = b;
  }
  return { ...d, catch: most };
}

/** The plan in words: "25° at 32 km/h: 12° of countersteer, the rears pushing 2.1 kN" or why it can't be held. */
export function driftText(d: DriftPlan): string {
  const ang = `${(d.beta * DEG).toFixed(0)}°`;
  if (!canDrift(d)) {
    const aim = driftAim(d);
    return `this car can't hold a ${ang} drift here: ${d.why}${aim ? `; the driver aims for ${driftText(aim)}` : d.most ? ` (it holds ${(d.most.beta * DEG).toFixed(0)}° at ${(d.most.v * 3.6).toFixed(0)} km/h: too little to aim for)` : ''}`;
  }
  const steer = d.countersteer >= 0 ? `${(d.countersteer * DEG).toFixed(0)}° of countersteer` : `the wheels still ${(-d.countersteer * DEG).toFixed(0)}° into the turn`;
  return `a ${ang} drift held at ${(d.v * 3.6).toFixed(0)} km/h: ${steer}, the rears pushing ${(d.push / 1000).toFixed(1)} kN`;
}
