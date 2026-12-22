/**
 * Steering effort at the steering wheel (docs/MATH.md § Steering effort), for the optimizers' goals.
 *
 * By virtual work through the corner's own steering kinematics, a torque T about the steering axis needs
 *   T_sw = T · dθ/dθ_sw        dθ = the knuckle's rotation about the steering axis, dθ_sw = steering-wheel angle
 * with dθ/dθ_sw = (dθ / d input) · c / 2π (c = steering input per steering-wheel turn: rack mm or arm deg),
 * so racks, steering arms and center links are treated alike. Both front wheels count (× 2):
 * - **Parking:** the patch twisted about the steering axis's ground point against friction μ
 *   (`parkingTorque`). Grows with the scrub radius: a large one drags the patch round a circle.
 * - **At speed:** the side force at a lateral acceleration a, F = a · F_z per wheel (the inside wheel's lower
 *   load and the outside wheel's higher one add up to 2 × static), acting the pneumatic trail behind the
 *   patch, about the axis: mechanical + pneumatic trail (and the axis's tilt). Measured straight ahead at
 *   ride height, where the vertical-load (jacking) torques of the two sides cancel.
 */
import { type Vec3, vec3, sub, dot, cross, length, normalize, Y_AXIS, addScaled } from '../math/vec3';
import type { CornerInputs, CornerState, DoubleWishboneGeometry } from './doubleWishbone';
import type { Poses } from '../solver/system';
import { steeringLoads, parkingTorque } from './steering';
import { characteristics } from './characteristics';
import { rotatePointAboutAxis } from '../math/geom';
import { patchSamples, type TireProfile } from '../tire/geometry';
import { solveLoadedHeight, type TireForceModel } from '../tire/model';
import { driverShare, type SteerSystem } from '../tests/steerTorque';

export interface EffortSpec {
  /** Steering input per steering-wheel revolution at center: rack mm/rev (steering arm: arm deg/rev). */
  cFactor: number;
  /** Tire friction for parking. */
  mu: number;
  /** Static tire load, N. */
  load: number;
  /** Lateral acceleration for the at-speed effort, g. */
  lateralG: number;
  /** Pneumatic trail, mm (the side force acts this far behind the patch). */
  pneumaticTrail: number;
  /** Tire: the patch for the parking torque (without one, the rigid contact point). */
  tire?: { profile: TireProfile; model: TireForceModel };
  /**
   * Round 21, V1: power steering. Given, the parking and at-speed efforts are what's left for the driver (steerTorque.ts
   * driverShare): parking at its rated steering-wheel speed and standing still; at speed at 100 km/h (its taper there).
   */
  assist?: SteerSystem;
}

export interface SteeringEffort {
  /** Steering-wheel torque to turn both front wheels at standstill, N·m. */
  parking: number;
  /**
   * Round 16, R4: the torque at the steering wheel that turns both front wheels back to center (+ = back to center,
   * N·m). `slow`: the weight lift — steered a quarter turn of the steering wheel, the front of the car rises (KPI, with
   * caster and scrub); its weight pushes the wheels back. `speed`: the side force at the check's lateral g on the
   * mechanical trail alone (no pneumatic trail: what the geometry gives), null when that g is 0. Only when asked.
   */
  recenter?: { slow: number; speed: number | null };
  /** Steering-wheel torque to hold both front wheels at the lateral g, N·m. */
  atSpeed: number;
  /** Knuckle rotation about the steering axis per steering-wheel rotation, at center. */
  ratio: number;
  /** Round 21, V1: with power steering, the efforts without it (parking and atSpeed are then the driver's share). */
  unassisted?: { parking: number; atSpeed: number };
}

interface Solvable { solve(inputs: CornerInputs, initial?: Poses): CornerState; geometry: DoubleWishboneGeometry }

/** Steering effort of a corner design at `state` (ride height, straight ahead). null when it can't steer. */
export function steeringEffort(corner: Solvable, state: CornerState, s: EffortSpec, recenter = false): SteeringEffort | null {
  if (!(s.cFactor > 0)) return null;
  const h = 0.5;
  const r0 = state.inputs.rack ?? 0;
  const a = corner.solve({ ...state.inputs, rack: r0 + h }, state.poses);
  const b = corner.solve({ ...state.inputs, rack: r0 - h }, state.poses);
  if (a.solve.status !== 'converged' || b.solve.status !== 'converged') return null;
  const p = state.points;
  const u = normalize(sub(p.steerUpper, p.steerLower));
  // The knuckle's rotation about the steering axis (the spin axis seen along it), rad per input unit.
  const flat = (v: Vec3) => normalize(addScaled(v, u, -dot(v, u)));
  const fa = flat(a.spinAxis), fb = flat(b.spinAxis);
  const dTheta = Math.atan2(length(cross(fa, fb)), dot(fa, fb)) / (2 * h);
  const ratio = (dTheta * s.cFactor) / (2 * Math.PI);
  if (!(ratio > 0) || !Number.isFinite(ratio)) return null;
  const chars = characteristics(state);
  // The ground under the loaded tire (or the rigid contact).
  let groundY = chars.contactPoint.y;
  let samples: { points: Vec3[]; weights: number[] } = { points: [chars.contactPoint], weights: [1] };
  if (s.tire) {
    const ch = solveLoadedHeight(s.tire.model, s.tire.profile, dot(Y_AXIS, state.spinAxis), Math.max(s.load, 1)).centerHeight;
    groundY = p.wheelCenter.y - ch;
    const ps = patchSamples(p.wheelCenter, state.spinAxis, { point: vec3(0, groundY, 0), normal: Y_AXIS }, s.tire.profile, 24, 10);
    if (ps.points.length) samples = ps;
  }
  // The steering axis meets that ground here.
  if (Math.abs(u.y) < 1e-9) return null;
  const axisGround = addScaled(p.steerLower, u, (groundY - p.steerLower.y) / u.y);
  const park = parkingTorque(samples, axisGround, s.load, s.mu); // N·mm about the axis
  // Side force on the outside (loaded) wheel points inboard; only its torque about the axis.
  const contact = vec3(chars.contactPoint.x, groundY, chars.contactPoint.z);
  const lat = steeringLoads(state, contact, { vertical: 0, lateral: -s.lateralG * s.load, longitudinal: 0, pneumaticTrail: s.pneumaticTrail }, vec3(1, 0, 0), s.cFactor).axisTorque;
  const parking = (2 * Math.abs(park) * ratio) / 1000, atSpeed = (2 * Math.abs(lat) * ratio) / 1000;
  const A = s.assist;
  const out: SteeringEffort = A && A.assistPower > 0
    ? { parking: driverShare(A, parking, A.assistSpeed, 0), atSpeed: driverShare(A, atSpeed, A.assistSpeed, 100 / 3.6), ratio, unassisted: { parking, atSpeed } }
    : { parking, atSpeed, ratio };
  if (!recenter) return out;
  // R4, at speed: the side force on the mechanical trail only (+ trail = the axis meets the ground ahead of the patch:
  // the force behind it turns the wheel back).
  const mech = s.lateralG > 0
    ? steeringLoads(state, contact, { vertical: 0, lateral: -s.lateralG * s.load, longitudinal: 0, pneumaticTrail: 0 }, vec3(1, 0, 0), s.cFactor).axisTorque
    : null;
  const speed = mech === null ? null : (Math.sign(chars.mechanicalTrail) * 2 * Math.abs(mech) * ratio) / 1000;
  const slow = weightLift(corner, state, s);
  if (slow === null) return out;
  return { ...out, recenter: { slow, speed } };
}

/** Round 21: the tire friction the tie rod's steering case turns the wheels against at standstill (a dry road, rubber). */
export const PARK_RATE_MU = 1;

/**
 * Round 21 (V6's gap): the tie rod's force (N) in the steering case — the wheel turned at standstill on a dry road
 * (PARK_RATE_MU), the patch twisted about the steering axis, the parking torque above. That is what sizes a real tie
 * rod; the 1-2-3 load cases barely load one on a design with little scrub or trail (it then had no rating and its
 * overloads went unjudged). By virtual work the rack's push for this wheel is the parking torque at the steering wheel
 * for both wheels ÷ 2 × 2π ÷ c (c: rack m per steering-wheel turn); along the tie rod it is that ÷ |cos| of the tie rod's
 * angle to the rack's travel (no less than 0.2). Rack steering only (a steering arm's input is an angle): else null.
 * `load`: the corner's static tire load (N); with a tire, its patch (else the rigid contact point).
 */
export function tieRodParkingForce(corner: Solvable, state: CornerState, s: { cFactor: number; load: number; tire?: EffortSpec['tire']; mu?: number }): number | null {
  const g = corner.geometry;
  if (g.steering && g.steering.kind !== 'rack') return null;
  const e = steeringEffort(corner, state, { cFactor: s.cFactor, mu: s.mu ?? PARK_RATE_MU, load: s.load, lateralG: 0, pneumaticTrail: 0, ...(s.tire ? { tire: s.tire } : {}) });
  if (!e || !(e.parking > 0)) return null;
  const rack = (e.parking / 2) * (2 * Math.PI) / (s.cFactor / 1000);
  const p = state.points;
  const tr = sub(p.trOuter, p.trInner), ax = g.rackAxis ?? vec3(1, 0, 0);
  if (!(length(tr) > 0) || !(length(ax) > 0)) return null;
  const cos = Math.abs(dot(normalize(tr), normalize(ax)));
  return rack / Math.max(cos, 0.2);
}

/**
 * R4: the weight-lift returning torque at the steering wheel (N·m, + = back to center), a quarter turn of the
 * steering wheel off center. With the suspension held where it is, the wheel turns about the steering axis (the
 * knuckle's angle for that input from the steering kinematics) and its lowest point moves down (KPI: either way) or
 * up; on the ground that lifts the car instead, by the same amount (rigid springs: the most it can be). The other
 * front wheel is this one's mirror image at the opposite input, so the pair's lift at input r is
 * E(r) = F_z · (drop(r) + drop(−r)), and the torque at the steering wheel is dE/dθ_sw = dE/dr · c / 2π.
 */
function weightLift(corner: Solvable, state: CornerState, s: EffortSpec): number | null {
  const p = state.points;
  const r0 = state.inputs.rack ?? 0;
  const u = normalize(sub(p.steerUpper, p.steerLower));
  const flat = (v: Vec3) => normalize(addScaled(v, u, -dot(v, u)));
  const f0 = flat(state.spinAxis);
  // The wheel's lowest point: its center less the radius in the wheel plane's downward direction (the radius from
  // the state given: the center's height over its contact point).
  const reach = (a: Vec3) => Math.sqrt(Math.max(0, 1 - a.y * a.y));
  const R = (p.wheelCenter.y - p.contact.y) / Math.max(reach(state.spinAxis), 1e-6);
  const low = (wc: Vec3, a: Vec3) => wc.y - R * reach(a);
  const y0 = low(p.wheelCenter, state.spinAxis);
  const y = (r: number): number | null => {
    const st = corner.solve({ ...state.inputs, rack: r0 + r }, state.poses);
    if (st.solve.status !== 'converged') return null;
    // The knuckle's angle about the axis for this input, then the wheel turned that far about the fixed axis.
    const f1 = flat(st.spinAxis);
    const th = Math.atan2(dot(u, cross(f0, f1)), dot(f0, f1));
    const wc = rotatePointAboutAxis(p.wheelCenter, p.steerLower, u, th);
    const a = sub(rotatePointAboutAxis(addScaled(p.steerLower, state.spinAxis, 1), p.steerLower, u, th), p.steerLower);
    return low(wc, a);
  };
  const lift = (r: number): number | null => {
    const a = y(r), b = y(-r);
    return a === null || b === null ? null : s.load * (y0 - a + (y0 - b));
  };
  // A quarter turn (an eighth when that is past the lock), the slope by central differences.
  for (const q of [s.cFactor / 4, s.cFactor / 8]) {
    const d = Math.max(0.05, q * 0.05);
    const a = lift(q + d), b = lift(q - d);
    if (a !== null && b !== null) return ((a - b) / (2 * d)) * (s.cFactor / (2 * Math.PI)) / 1000;
  }
  return null;
}
