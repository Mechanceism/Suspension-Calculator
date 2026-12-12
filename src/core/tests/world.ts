/**
 * The car in one world frame (round 11, M3b; docs/MATH.md § Tests, the ride in one world frame).
 *
 * The body's position and orientation (6 movements) and the four wheel travels, in world coordinates (m; x, y the
 * course's top view, z up) — no road frame, no switch to a level frame in the air. Each tire pushes along the road's
 * normal under it by how far it is squashed against the road there (surface.ts); a wheel off the ground carries
 * nothing; the body turns about its own center of mass whatever touches.
 *
 * Generalized speeds u = (v, ω, q̇): the body origin's velocity and the body's angular velocity (both world), and each
 * travel's rate. Every mass is a point on the body or a wheel center (the sprung body also has its inertia about its
 * CG); a point's velocity is J·u with J = [I | −[r]× | ∂p/∂q], so the mass matrix is Σ m JᵀJ (+ the body's inertia)
 * and the generalized forces Σ JᵀF, less the velocity terms m Jᵀ(ω×(ω×r) + 2 ω×ṗ_q) and ω×(Iω) (Kane's equations).
 * The suspension's own forces (springs and bump stops, the anti-roll bar / heave spring, the dampers) act along the
 * travels as in the steady solve.
 *
 * The body's axes are the vehicle frame's (x left, y up, z forward, front axle at z = 0, mm in the corner tables);
 * its orientation R takes them to the world (a unit quaternion).
 */
import type { VehicleProblem, AssembledVehicle } from '../optimize/vehicle';
import { vehicleInputOf } from '../optimize/vehicle';
import {
  CORNER_IDS, placement, sprungProperties, solveVehicle, sharedForce, damperForce, isFront, NO_SHARED,
  type CornerId, type VehicleCorner, type VehicleResult,
} from '../vehicle/vehicle';
import { springForce } from '../suspension/spring';
import { solveLinear } from '../math/linalg';
import { G } from './segments';
import { tireTable, rimDamping } from './tireTable';
import { surfaceAt, centerAt, type SurfaceMap } from './surface';

export type V3 = [number, number, number];

export interface WorldState {
  /** The body origin (the vehicle frame's: the front axle's center at its design height), m, world. */
  p: V3;
  /** Orientation: unit quaternion (w, x, y, z) taking the vehicle frame's axes to the world's. */
  o: [number, number, number, number];
  /** Travels, m (+ bump), FL FR RL RR. */
  q: [number, number, number, number];
  /** Velocity of the body origin and angular velocity (world), m/s and rad/s; travel rates, m/s. */
  v: V3;
  w: V3;
  qd: [number, number, number, number];
}

/** One tire's contact now. */
export interface WorldTire {
  /** Vertical (normal) load, N, and the road's normal there. */
  load: number;
  normal: V3;
  /** Contact point and wheel center, world, m; spin axis (outboard), world. */
  contact: V3;
  wheelCenter: V3;
  axis: V3;
  /** Wheel-center height over the road along its normal, mm, and the wheel's tilt to it (axis · normal). */
  h0: number;
  tilt: number;
  /** The road under it: segment (the lookup's hint). */
  segment: number;
}

export interface WorldEval {
  /** u̇ = (v̇, ω̇, q̈). */
  acc: number[];
  M: number[][];
  tires: Record<CornerId, WorldTire>;
  /** Each corner's spring force (N) and spring length (mm). */
  spring: Record<CornerId, { force: number; length: number }>;
}

/** A force on a tire along the road (drive, brake, side; M3c), world, N, at its contact point; and whether it acts at the wheel center for the travel (inboard brake / chassis drive). */
export type TireForce = (id: CornerId, t: WorldTire, st: WorldState) => { f: V3; atCenter?: V3 } | null;

export interface WorldCar {
  corners: VehicleCorner[];
  /** The sprung body: mass (kg), CG (vehicle frame, mm) and inertia about it (kg·m²: pitch about x, yaw about y, roll about z). */
  sprung: { mass: number; cg: { x: number; y: number; z: number }; inertia: V3 };
  totalMass: number;
  /** Each tire's load at rest (the steady solve). */
  staticLoad: Record<CornerId, number>;
  /** The steady solve at rest on level ground. */
  steady: VehicleResult;
  /** At rest on the course at a distance from its start (the front axle over it; settled as on level ground, then turned with the road). */
  place(total: number): WorldState;
  evaluate(st: WorldState, tf?: TireForce): WorldEval;
  /** One step of h seconds (RK4; wheels stopped at their travel limits by an impulse). */
  step(st: WorldState, h: number, tf?: TireForce): WorldEval;
  /** The whole car's center of mass (world, m) and its velocity. */
  centerOfMass(st: WorldState): { p: V3; v: V3 };
  /** Kinetic + gravity + spring + tire energy, J (for checks). */
  energy(st: WorldState): number;
  /** Angular momentum about the whole car's center of mass, world, kg·m²/s (for checks). */
  angularMomentum(st: WorldState): V3;
  /** Heading (rad, from +x toward +y), pitch (rad, + nose up) and roll (rad, + right side down) of the body. */
  attitude(st: WorldState): { heading: number; pitch: number; roll: number };
}

// ── small vector helpers (arrays, for speed) ──
const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add3 = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scl3 = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const crs3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm3 = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** Rotation matrix (rows) of a unit quaternion. */
function matOf(o: WorldState['o']): number[][] {
  const [w, x, y, z] = o;
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
  ];
}
const mul = (R: number[][], a: { x: number; y: number; z: number }, s = 1): V3 => [
  (R[0]![0]! * a.x + R[0]![1]! * a.y + R[0]![2]! * a.z) * s,
  (R[1]![0]! * a.x + R[1]![1]! * a.y + R[1]![2]! * a.z) * s,
  (R[2]![0]! * a.x + R[2]![1]! * a.y + R[2]![2]! * a.z) * s,
];
/** Unit quaternion of a rotation matrix. */
function quatOf(m: number[][]): WorldState['o'] {
  const t = m[0]![0]! + m[1]![1]! + m[2]![2]!;
  let w: number, x: number, y: number, z: number;
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    w = s / 4; x = (m[2]![1]! - m[1]![2]!) / s; y = (m[0]![2]! - m[2]![0]!) / s; z = (m[1]![0]! - m[0]![1]!) / s;
  } else if (m[0]![0]! > m[1]![1]! && m[0]![0]! > m[2]![2]!) {
    const s = Math.sqrt(1 + m[0]![0]! - m[1]![1]! - m[2]![2]!) * 2;
    w = (m[2]![1]! - m[1]![2]!) / s; x = s / 4; y = (m[0]![1]! + m[1]![0]!) / s; z = (m[0]![2]! + m[2]![0]!) / s;
  } else if (m[1]![1]! > m[2]![2]!) {
    const s = Math.sqrt(1 + m[1]![1]! - m[0]![0]! - m[2]![2]!) * 2;
    w = (m[0]![2]! - m[2]![0]!) / s; x = (m[0]![1]! + m[1]![0]!) / s; y = s / 4; z = (m[1]![2]! + m[2]![1]!) / s;
  } else {
    const s = Math.sqrt(1 + m[2]![2]! - m[0]![0]! - m[1]![1]!) * 2;
    w = (m[1]![0]! - m[0]![1]!) / s; x = (m[0]![2]! + m[2]![0]!) / s; y = (m[1]![2]! + m[2]![1]!) / s; z = s / 4;
  }
  const l = Math.hypot(w, x, y, z);
  return [w / l, x / l, y / l, z / l];
}
const matMul = (A: number[][], B: number[][]) => A.map((r) => [0, 1, 2].map((j) => r[0]! * B[0]![j]! + r[1]! * B[1]![j]! + r[2]! * B[2]![j]!));
/** The vehicle frame's axes in a level world at heading 0: x (left) → +y, y (up) → +z, z (forward) → +x. */
const AXES = [[0, 0, 1], [1, 0, 0], [0, 1, 0]];

const PARTNER: Record<CornerId, CornerId> = { FL: 'FR', FR: 'FL', RL: 'RR', RR: 'RL' };
const N_U = 10;

export function worldCar(p: VehicleProblem, asm: AssembledVehicle, map: SurfaceMap): WorldCar {
  const ride = p.ride ?? { rollInertia: 35, pitchInertia: 100, tireDamping: 100 };
  const corners: VehicleCorner[] = asm.corners.map((c) => ({ ...c, tireForceAt: tireTable(c) }));
  const byId = Object.fromEntries(corners.map((c) => [c.id, c])) as Record<CornerId, VehicleCorner>;
  const in0 = { ...vehicleInputOf(p, asm, { lateralG: 0, brakingG: 0, accelG: 0 }), corners };
  const steady = solveVehicle(in0);
  const sp = sprungProperties(in0);
  const staticLoad = Object.fromEntries(CORNER_IDS.map((id) => [id, steady.corners[id].tireLoad])) as Record<CornerId, number>;
  const pl = Object.fromEntries(CORNER_IDS.map((id) => [id, placement(id, in0.wheelbase)])) as Record<CornerId, ReturnType<typeof placement>>;
  const shared = Object.fromEntries(CORNER_IDS.map((id) => [id, { partner: byId[PARTNER[id]], axle: (isFront(id) ? in0.shared?.front : in0.shared?.rear) ?? NO_SHARED }])) as Record<CornerId, { partner: VehicleCorner; axle: typeof NO_SHARED }>;
  const totalMass = in0.totalMass;
  // The sprung body's yaw inertia: the whole car's (about its CG; *Yaw inertia*, default m (0.45 L)²) less what the
  // sprung CG's offset and the wheels carry.
  const wcDesign = (id: CornerId) => pl[id].point(byId[id].table.at(0).wc);
  const cgT = in0.cg;
  const horiz2 = (a: { x: number; z: number }) => ((a.x - cgT.x) ** 2 + (a.z - cgT.z) ** 2) / 1e6;
  const yawTotal = p.ride?.yawInertia ?? p.mass * (0.45 * in0.wheelbase / 1000) ** 2;
  const yawS = Math.max(0.1 * yawTotal, yawTotal - sp.mass * horiz2(sp.cg) - CORNER_IDS.reduce((a, id) => a + byId[id].unsprungMass * horiz2(wcDesign(id)), 0));
  const inertia: V3 = [Math.max(ride.pitchInertia, 1e-3), Math.max(yawS, 1e-3), Math.max(ride.rollInertia, 1e-3)];
  const cgB = { x: sp.cg.x / 1000, y: sp.cg.y / 1000, z: sp.cg.z / 1000 };
  const hints: Record<CornerId, number> = { FL: 0, FR: 0, RL: 0, RR: 0 };
  /** Where each corner's contact was at the last evaluation: the road normal and the distance from the wheel center (m), the guess for the next lookup. */
  const tireRadius = Object.fromEntries(CORNER_IDS.map((id) => [id, byId[id].tire.profile.radius / 1000])) as Record<CornerId, number>;
  const lastContact = Object.fromEntries(CORNER_IDS.map((id) => [id, { n: [0, 0, 1] as V3, t: tireRadius[id] }])) as Record<CornerId, { n: V3; t: number }>;
  const status: Record<CornerId, 'ok' | 'droop' | 'bump'> = { FL: 'ok', FR: 'ok', RL: 'ok', RR: 'ok' };

  /** A corner's kinematics at the travels (mm), in the vehicle frame. */
  const sample = (id: CornerId, qmm: number, qpmm: number) => {
    const c = byId[id];
    return c.axle ? c.axle.table.at(c.axle.side, qmm, qpmm) : c.table.at(qmm);
  };

  /** The suspension's own generalized force on each travel (springs, bump stops, bar / heave spring), N; no dampers. */
  const internal = (q: number[]): number[] => {
    const Q = [0, 0, 0, 0];
    CORNER_IDS.forEach((id, k) => {
      const c = byId[id];
      if (c.rigid) return;
      const kp = CORNER_IDS.indexOf(PARTNER[id]);
      const s = sample(id, q[k]! * 1000, q[kp]! * 1000) as ReturnType<typeof sample> & { dLX?: number };
      const fs = Number.isFinite(s.L) ? springForce(c.spring, s.L) : 0;
      Q[k] += (Number.isFinite(s.dL) ? fs * s.dL : 0) + sharedForce(c, shared[id].partner, shared[id].axle, q[k]! * 1000, q[kp]! * 1000);
      if (c.axle && Number.isFinite(s.dLX ?? NaN)) Q[kp] += fs * s.dLX!;
    });
    return Q;
  };

  const evaluate = (st: WorldState, tf?: TireForce): WorldEval => {
    const R = matOf(st.o);
    const M = Array.from({ length: N_U }, () => new Array<number>(N_U).fill(0));
    const Q = new Array<number>(N_U).fill(0);
    const w = st.w;
    /** A point mass m at r (from the body origin, world) moving along the travels by cols (k → ∂p/∂q_k): its mass and velocity terms. */
    const addPoint = (m: number, r: V3, cols: [number, V3][], aPath: V3 = [0, 0, 0]) => {
      const rr = dot3(r, r);
      for (let a = 0; a < 3; a++) {
        M[a]![a]! += m;
        for (let b = 0; b < 3; b++) M[3 + a]![3 + b]! += m * ((a === b ? rr : 0) - r[a]! * r[b]!);
      }
      // v–ω: m·(−[r]×); ω–v: its transpose.
      const X = [[0, r[2], -r[1]], [-r[2], 0, r[0]], [r[1], -r[0], 0]];
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { M[a]![3 + b]! += m * X[a]![b]!; M[3 + b]![a]! += m * X[a]![b]!; }
      for (const [k, T] of cols) {
        const rT = crs3(r, T);
        for (let a = 0; a < 3; a++) {
          M[a]![6 + k]! += m * T[a]!; M[6 + k]![a]! += m * T[a]!;
          M[3 + a]![6 + k]! += m * rT[a]!; M[6 + k]![3 + a]! += m * rT[a]!;
        }
        for (const [l, U] of cols) M[6 + k]![6 + l]! += m * dot3(T, U);
      }
      // Velocity terms: a = ω×(ω×r) + 2 ω×(Σ T q̇) + the curve of the point's own path (Σ ∂²p/∂q_k∂q_l q̇_k q̇_l).
      let vq: V3 = [0, 0, 0];
      for (const [k, T] of cols) vq = add3(vq, scl3(T, st.qd[k]!));
      const aq = add3(add3(crs3(w, crs3(w, r)), scl3(crs3(w, vq), 2)), aPath);
      force(scl3(aq, -m), r, cols);
    };
    /** A force F (world, N) at r (from the body origin) on a point moving along the travels by cols. */
    const force = (F: V3, r: V3, cols: [number, V3][]) => {
      Q[0] += F[0]; Q[1] += F[1]; Q[2] += F[2];
      const t = crs3(r, F);
      Q[3] += t[0]; Q[4] += t[1]; Q[5] += t[2];
      for (const [k, T] of cols) Q[6 + k] += dot3(F, T);
    };
    // The sprung body: its CG and its inertia about it (world: R I Rᵀ), the gyroscopic term ω×(Iω).
    const rCg = mul(R, cgB);
    addPoint(sp.mass, rCg, []);
    force([0, 0, -sp.mass * G], rCg, []);
    const Iw = [0, 1, 2].map((a) => [0, 1, 2].map((b) => R[a]![0]! * inertia[0] * R[b]![0]! + R[a]![1]! * inertia[1] * R[b]![1]! + R[a]![2]! * inertia[2] * R[b]![2]!));
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) M[3 + a]![3 + b]! += Iw[a]![b]!;
    const Iww: V3 = [dot3(Iw[0] as V3, w), dot3(Iw[1] as V3, w), dot3(Iw[2] as V3, w)];
    const gyro = crs3(w, Iww);
    Q[3] -= gyro[0]; Q[4] -= gyro[1]; Q[5] -= gyro[2];
    // The suspension's own forces along the travels.
    const Qi = internal(st.q);
    for (let k = 0; k < 4; k++) Q[6 + k] += Qi[k]!;
    const tires = {} as Record<CornerId, WorldTire>;
    const spring = {} as Record<CornerId, { force: number; length: number }>;
    CORNER_IDS.forEach((id, k) => {
      const c = byId[id];
      const kp = CORNER_IDS.indexOf(PARTNER[id]);
      const s = sample(id, st.q[k]! * 1000, st.q[kp]! * 1000) as ReturnType<typeof sample> & { dwcX?: { x: number; y: number; z: number }; dcpmX?: { x: number; y: number; z: number }; dLX?: number };
      const P = pl[id];
      const rWc = mul(R, P.point(s.wc), 1 / 1000);
      const wc = add3(st.p, rWc);
      const axis = mul(R, P.dir(s.axis));
      const rigid = !!c.rigid;
      const Dwc = rigid ? null : mul(R, P.dir(s.dwc));
      const Dcp = rigid ? null : mul(R, P.dir(s.dcpm));
      const DwcX = !rigid && c.axle && s.dwcX ? mul(R, P.dir(s.dwcX)) : null;
      const DcpX = !rigid && c.axle && s.dcpmX ? mul(R, P.dir(s.dcpmX)) : null;
      const colsWc: [number, V3][] = [...(Dwc ? [[k, Dwc] as [number, V3]] : []), ...(DwcX ? [[kp, DwcX] as [number, V3]] : [])];
      const colsCp: [number, V3][] = [...(Dcp ? [[k, Dcp] as [number, V3]] : []), ...(DcpX ? [[kp, DcpX] as [number, V3]] : [])];
      // The wheel: its mass at its center, its weight. Its path curves: the second difference of the center along the
      // travels' speeds, over δ that moves them 0.5 mm (the tables are smooth in slope).
      let aPath: V3 = [0, 0, 0];
      if (!rigid) {
        const vk = st.qd[k]!, vp = c.axle ? st.qd[kp]! : 0, sp = Math.max(Math.abs(vk), Math.abs(vp));
        if (sp > 1e-6) {
          // The three points kept inside the tables (they hold still past their ends).
          const dt = 5e-4 / sp, dk = dt * vk * 1000, dp = dt * vp * 1000;
          const inside = (q: number, d: number, t: { lo: number; hi: number }) => Math.min(t.hi - Math.abs(d), Math.max(t.lo + Math.abs(d), q));
          const qk = inside(st.q[k]! * 1000, dk, c.table), qp = c.axle ? inside(st.q[kp]! * 1000, dp, byId[PARTNER[id]].table) : 0;
          const a = sample(id, qk + dk, qp + dp).wc, o = sample(id, qk, qp).wc, b = sample(id, qk - dk, qp - dp).wc;
          aPath = mul(R, P.dir({ x: a.x - 2 * o.x + b.x, y: a.y - 2 * o.y + b.y, z: a.z - 2 * o.z + b.z }), 1 / (1000 * dt * dt));
        }
      }
      addPoint(c.unsprungMass, rWc, colsWc, aPath);
      force([0, 0, -c.unsprungMass * G], rWc, colsWc);
      // Damper along the travel(s).
      if (!rigid) {
        const dL = Number.isFinite(s.dL) ? s.dL : 0, dLX = DwcX && Number.isFinite(s.dLX ?? NaN) ? s.dLX! : 0;
        const fd = c.damper ? damperForce(c.damper, dL * st.qd[k]! + dLX * st.qd[kp]!) : 0;
        Q[6 + k] -= dL * fd;
        if (dLX) Q[6 + kp] -= dLX * fd;
      }
      spring[id] = { force: Number.isFinite(s.L) ? springForce(c.spring, s.L) : 0, length: s.L };
      // The road under the wheel: one lookup, where the last evaluation put the contact (the wheel center pushed out along
      // that contact's direction and distance), then the contact on the road's plane there.
      const contactOn = (n: V3, z: number, at: V3) => {
        const h = dot3(sub3(wc, [at[0], at[1], z]), n);
        const na = dot3(n, axis);
        const d = norm3(add3(scl3(n, -1), scl3(axis, na)));
        const t = h / Math.max(Math.sqrt(Math.max(0, 1 - na * na)), 0.05);
        return { h, cp: add3(wc, scl3(d, t)), tilt: na, t };
      };
      const last = lastContact[id];
      const guess = add3(wc, scl3(norm3(add3(scl3(last.n, -1), scl3(axis, dot3(last.n, axis)))), last.t));
      const sf = surfaceAt(map, guess[0], guess[1], hints[id]);
      hints[id] = sf.where.segment;
      const n: V3 = [sf.normal.x, sf.normal.y, sf.normal.z];
      const ct = contactOn(n, sf.z, guess);
      lastContact[id] = { n, t: Math.min(Math.max(ct.t, 0), 2 * tireRadius[id]) };
      const h0 = ct.h * 1000;
      const f0 = c.tireForceAt!(h0, ct.tilt);
      let load = 0;
      if (f0 > 0) {
        // Tire damping on the rate it closes on the road (the road's own rise under a moving wheel included: v·n).
        let vWc = add3(st.v, crs3(w, rWc));
        for (const [kk, T] of colsWc) vWc = add3(vWc, scl3(T, st.qd[kk]!));
        const cT = ride.tireDamping + rimDamping(c, h0, ct.tilt, staticLoad[id]);
        load = Math.max(0, f0 - cT * dot3(vWc, n));
      }
      const tire: WorldTire = { load, normal: n, contact: ct.cp, wheelCenter: wc, axis, h0, tilt: ct.tilt, segment: sf.where.segment };
      tires[id] = tire;
      const rCp = sub3(ct.cp, st.p);
      if (load > 0) force(scl3(n, load), rCp, colsCp);
      const ex = tf?.(id, tire, st);
      if (ex) {
        // Along the road at the contact; for the travel at the wheel center when the torque goes to the chassis.
        force(ex.f, rCp, ex.atCenter ? [] : colsCp);
        if (ex.atCenter) for (const [kk, T] of colsWc) Q[6 + kk] += dot3(ex.atCenter, T);
      }
    });
    // A rigid corner (no suspension) has no travel: its row and column drop out.
    CORNER_IDS.forEach((id, k) => {
      if (!byId[id].rigid) return;
      for (let j = 0; j < N_U; j++) { M[6 + k]![j] = 0; M[j]![6 + k] = 0; }
      M[6 + k]![6 + k] = 1; Q[6 + k] = 0;
    });
    const acc = solveLinear(M, Q) ?? new Array<number>(N_U).fill(0);
    return { acc, M, tires, spring };
  };

  type Y = number[];
  const pack = (st: WorldState): Y => [...st.p, ...st.o, ...st.q, ...st.v, ...st.w, ...st.qd];
  const unpack = (y: Y): WorldState => ({
    p: [y[0]!, y[1]!, y[2]!], o: [y[3]!, y[4]!, y[5]!, y[6]!], q: [y[7]!, y[8]!, y[9]!, y[10]!],
    v: [y[11]!, y[12]!, y[13]!], w: [y[14]!, y[15]!, y[16]!], qd: [y[17]!, y[18]!, y[19]!, y[20]!],
  });
  const deriv = (y: Y, tf?: TireForce): { d: Y; e: WorldEval } => {
    const st = unpack(y);
    const e = evaluate(st, tf);
    const [qw, qx, qy, qz] = st.o, [wx, wy, wz] = st.w;
    // ȯ = ½ (0, ω) ⊗ o (ω in the world).
    const od = [(-wx * qx - wy * qy - wz * qz) / 2, (wx * qw + wy * qz - wz * qy) / 2, (wy * qw + wz * qx - wx * qz) / 2, (wz * qw + wx * qy - wy * qx) / 2];
    return { d: [...st.v, ...od, ...st.qd, ...e.acc], e };
  };

  const step = (st: WorldState, h: number, tf?: TireForce): WorldEval => {
    const y = pack(st);
    const ax = (a: Y, b: Y, s: number) => a.map((ai, j) => ai + b[j]! * s);
    const k1 = deriv(y, tf).d;
    const k2 = deriv(ax(y, k1, h / 2), tf).d;
    const k3 = deriv(ax(y, k2, h / 2), tf).d;
    const k4 = deriv(ax(y, k3, h), tf).d;
    const yn = y.map((yi, j) => yi + (h / 6) * (k1[j]! + 2 * k2[j]! + 2 * k3[j]! + k4[j]!));
    const n = unpack(yn);
    const l = Math.hypot(...n.o);
    n.o = [n.o[0] / l, n.o[1] / l, n.o[2] / l, n.o[3] / l];
    // Hard travel limits: a wheel at its limit is stopped by an impulse through the mass matrix (the body and the
    // other wheels take their share: an inelastic hit), as in the road-frame model.
    const stops: number[] = [];
    CORNER_IDS.forEach((id, k) => {
      const c = byId[id];
      status[id] = 'ok';
      if (c.rigid) { n.q[k] = 0; n.qd[k] = 0; return; }
      const qmm = n.q[k] * 1000;
      if (qmm < c.table.lo) { n.q[k] = c.table.lo / 1000; status[id] = 'droop'; if (n.qd[k] < 0) stops.push(k); }
      else if (qmm > c.table.hi) { n.q[k] = c.table.hi / 1000; status[id] = 'bump'; if (n.qd[k] > 0) stops.push(k); }
    });
    let e = evaluate(n, tf);
    if (stops.length) {
      for (let pass = 0; pass < 3; pass++) {
        let u = [...n.v, ...n.w, ...n.qd];
        for (const k of stops) {
          const qd = u[6 + k]!;
          if (status[CORNER_IDS[k]!] === 'droop' ? qd >= 0 : qd <= 0) continue;
          const ek = new Array<number>(N_U).fill(0); ek[6 + k] = 1;
          const wv = solveLinear(e.M, ek);
          if (!wv || !(Math.abs(wv[6 + k]!) > 1e-12)) { u[6 + k] = 0; continue; }
          const lam = -qd / wv[6 + k]!;
          u = u.map((ui, j) => ui + wv[j]! * lam);
        }
        n.v = [u[0]!, u[1]!, u[2]!]; n.w = [u[3]!, u[4]!, u[5]!]; n.qd = [u[6]!, u[7]!, u[8]!, u[9]!];
      }
      e = evaluate(n, tf);
    }
    Object.assign(st, n);
    return e;
  };

  /** Every mass point: (mass, offset from the body origin, velocity), world. */
  const masses = (st: WorldState) => {
    const R = matOf(st.o);
    const out: { m: number; r: V3; v: V3 }[] = [];
    const rCg = mul(R, cgB);
    out.push({ m: sp.mass, r: rCg, v: add3(st.v, crs3(st.w, rCg)) });
    CORNER_IDS.forEach((id, k) => {
      const kp = CORNER_IDS.indexOf(PARTNER[id]);
      const s = sample(id, st.q[k]! * 1000, st.q[kp]! * 1000) as ReturnType<typeof sample> & { dwcX?: { x: number; y: number; z: number } };
      const r = mul(R, pl[id].point(s.wc), 1 / 1000);
      let v = add3(st.v, crs3(st.w, r));
      if (!byId[id].rigid) {
        v = add3(v, scl3(mul(R, pl[id].dir(s.dwc)), st.qd[k]!));
        if (byId[id].axle && s.dwcX) v = add3(v, scl3(mul(R, pl[id].dir(s.dwcX)), st.qd[kp]!));
      }
      out.push({ m: byId[id].unsprungMass, r, v });
    });
    return { out, R };
  };

  const centerOfMass = (st: WorldState) => {
    const { out } = masses(st);
    let m = 0, pp: V3 = [0, 0, 0], vv: V3 = [0, 0, 0];
    for (const x of out) { m += x.m; pp = add3(pp, scl3(x.r, x.m)); vv = add3(vv, scl3(x.v, x.m)); }
    return { p: add3(st.p, scl3(pp, 1 / m)), v: scl3(vv, 1 / m) };
  };

  const angularMomentum = (st: WorldState): V3 => {
    const { out, R } = masses(st);
    const G0 = centerOfMass(st);
    let H: V3 = [0, 0, 0];
    for (const x of out) H = add3(H, scl3(crs3(sub3(add3(st.p, x.r), G0.p), sub3(x.v, G0.v)), x.m));
    const Iw = [0, 1, 2].map((a) => [0, 1, 2].map((b) => R[a]![0]! * inertia[0] * R[b]![0]! + R[a]![1]! * inertia[1] * R[b]![1]! + R[a]![2]! * inertia[2] * R[b]![2]!));
    return add3(H, [dot3(Iw[0] as V3, st.w), dot3(Iw[1] as V3, st.w), dot3(Iw[2] as V3, st.w)]);
  };

  const energy = (st: WorldState) => {
    const { out, R } = masses(st);
    let E = 0;
    for (const x of out) E += 0.5 * x.m * dot3(x.v, x.v) + x.m * G * (st.p[2] + x.r[2]);
    // The body's rotation about its CG.
    const wb = [0, 1, 2].map((a) => R[0]![a]! * st.w[0] + R[1]![a]! * st.w[1] + R[2]![a]! * st.w[2]);
    E += 0.5 * (inertia[0] * wb[0]! ** 2 + inertia[1] * wb[1]! ** 2 + inertia[2] * wb[2]! ** 2);
    // Springs: −∫ of their generalized force along the straight path from zero travel (they are conservative).
    const n = 60;
    for (let j = 0; j < n; j++) {
      const sMid = (j + 0.5) / n;
      const Qi = internal(st.q.map((q) => q * sMid));
      for (let k = 0; k < 4; k++) E -= (Qi[k]! * st.q[k]!) / n;
    }
    // Tires: ∫ of the force over how far each is squashed (from just touching, by its table).
    const e = evaluate({ ...st, v: [0, 0, 0], w: [0, 0, 0], qd: [0, 0, 0, 0] });
    for (const id of CORNER_IDS) {
      const t = e.tires[id];
      const c = byId[id];
      for (let h = t.h0; h < c.tire.profile.radius + 2; h += 0.05) E += c.tireForceAt!(h + 0.025, t.tilt) * 0.05 / 1000;
    }
    return E;
  };

  const attitude = (st: WorldState) => {
    const R = matOf(st.o);
    const fwd = mul(R, { x: 0, y: 0, z: 1 }), left = mul(R, { x: 1, y: 0, z: 0 });
    const heading = Math.atan2(fwd[1], fwd[0]);
    const pitch = Math.asin(Math.max(-1, Math.min(1, fwd[2])));
    // Roll: the left axis's rise out of the level plane through the forward axis (+ = left up, right side down).
    const roll = Math.asin(Math.max(-1, Math.min(1, left[2] / Math.max(Math.cos(pitch), 1e-9))));
    return { heading, pitch, roll };
  };

  const place = (total: number): WorldState => {
    const c = centerAt(map, total);
    const a = surfaceAt(map, c.x, c.y);
    const grade = a.where.grade, heading = c.heading, bank = a.where.bank;
    // World turn of the level car: heading about z, then the grade (nose up) and the bank (+ left lower).
    const ch = Math.cos(heading), sh = Math.sin(heading), cg = Math.cos(grade), sg = Math.sin(grade), cb = Math.cos(bank), sb = Math.sin(bank);
    const Rz = [[ch, -sh, 0], [sh, ch, 0], [0, 0, 1]];
    const Ry = [[cg, 0, -sg], [0, 1, 0], [sg, 0, cg]];
    const Rx = [[1, 0, 0], [0, cb, sb], [0, -sb, cb]];
    // The steady pose in the vehicle frame: Rz(roll)·Rx(pitch) (+ pitch nose down; + roll right side down).
    const cr = Math.cos(steady.pose.roll), sr = Math.sin(steady.pose.roll), cp = Math.cos(steady.pose.pitch), spp = Math.sin(steady.pose.pitch);
    const Rpose = matMul([[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]], [[1, 0, 0], [0, cp, -spp], [0, spp, cp]]);
    const Rroad = matMul(Rz, matMul(Ry, Rx));
    const R = matMul(Rroad, matMul(AXES, Rpose));
    const up = mul(matMul(Rroad, AXES), { x: 0, y: (steady.pose.heave - in0.groundY) / 1000, z: 0 });
    for (const id of CORNER_IDS) { hints[id] = c.segment; lastContact[id] = { n: [a.normal.x, a.normal.y, a.normal.z], t: tireRadius[id] }; }
    return {
      p: add3([c.x, c.y, a.z], up), o: quatOf(R),
      q: CORNER_IDS.map((id) => steady.corners[id].travel / 1000) as WorldState['q'],
      v: [0, 0, 0], w: [0, 0, 0], qd: [0, 0, 0, 0],
    };
  };

  return { corners, sprung: { mass: sp.mass, cg: sp.cg, inertia }, totalMass, staticLoad, steady, place, evaluate, step, centerOfMass, energy, angularMomentum, attitude };
}
