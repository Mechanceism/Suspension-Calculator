/**
 * Handling over time (Phase C; docs/MATH.md § Tests, Phase C): the pieces the world driver (worldDriver.ts) and the world
 * model's read-back (world.ts) share — the car's steering table (each wheel's road-wheel angle vs rack travel, from its
 * own steering kinematics, so Ackermann / anti-Ackermann is in it; the rack stops at its limit), the driver's hands
 * (`steerStep`: a steering lag and a rate limit toward the command), the path ahead (`pathOffset`) and the grip rule (a
 * tire past its peak slip angle slides). Round 11, M3f2: the old planar handling model (the car's lateral velocity, yaw
 * rate and path errors on top of the old road-frame ride model, with its own driver) is gone with that model.
 */
import type { AssembledVehicle, VehicleProblem } from '../optimize/vehicle';
import { CORNER_IDS, isFront, isLeft, shareLateral, U_MAX, type CornerId, type GripSummary, type TireCaps } from '../vehicle/vehicle';
import { wheelSteerAngle, cornerRack } from './steer';

/** Road-wheel angle of each wheel vs rack travel (from the steering kinematics, at ride height). */
export interface SteerTable {
  /** Rack travel samples, mm (left corner's rack input), from −limit to +limit. */
  rack: number[];
  /** Each wheel's heading change, rad (+ = front of the wheel toward the left). */
  wheel: Record<CornerId, number[]>;
  /** Effective steer angle: mean steered front angle − mean steered rear angle, rad. */
  eff: number[];
  limit: number;
  /** No steered wheels (or the rack doesn't turn them). */
  none: boolean;
  /** No steering data: the front wheels take the commanded angle, no limit. */
  ideal: boolean;
}

const TABLES = new WeakMap<AssembledVehicle, SteerTable>();

export function steerTable(p: VehicleProblem, asm: AssembledVehicle): SteerTable {
  const hit = TABLES.get(asm);
  if (hit) return hit;
  const s = p.steering;
  const zeros = { FL: [], FR: [], RL: [], RR: [] } as Record<CornerId, number[]>;
  let t: SteerTable;
  if (!s) t = { rack: [], wheel: zeros, eff: [], limit: Infinity, none: false, ideal: true };
  else {
    const limit = Math.abs(s.rackLimit);
    const ids = CORNER_IDS.filter((id) => s.steered[id]);
    const N = 41;
    const rack = Array.from({ length: N }, (_, k) => -limit + (2 * limit * k) / (N - 1));
    const wheel = {} as Record<CornerId, number[]>;
    for (const id of CORNER_IDS) {
      const c = asm.built.get(p.roots[id]);
      // (Round 24, W7: a corner on a rack of its own at that rack's travel.)
      wheel[id] = rack.map((r0) => { const r = cornerRack(s, id, r0); return !s.steered[id] || !c ? 0 : isLeft(id) ? wheelSteerAngle(c, r) : -wheelSteerAngle(c, -r); });
      fillGaps(wheel[id]);
    }
    const front = ids.filter(isFront), rear = ids.filter((id) => !isFront(id));
    const mean = (g: CornerId[], k: number) => (g.length ? g.reduce((a, id) => a + wheel[id][k]!, 0) / g.length : 0);
    const eff = rack.map((_, k) => mean(front, k) - mean(rear, k));
    const span = Math.abs(eff[N - 1]! - eff[0]!);
    t = { rack, wheel, eff, limit, none: !(limit > 0) || ids.length === 0 || !(span > 1e-4) || !eff.every(Number.isFinite), ideal: false };
  }
  TABLES.set(asm, t);
  return t;
}

/** Replace NaN samples (the corner couldn't be solved there) by the nearest solved one. */
function fillGaps(a: number[]) {
  const ok = a.map(Number.isFinite);
  if (!ok.some(Boolean)) { a.fill(0); return; }
  for (let i = 0; i < a.length; i++) {
    if (ok[i]) continue;
    let j = 1;
    while (!(ok[i - j] ?? false) && !(ok[i + j] ?? false)) j++;
    a[i] = ok[i - j] ? a[i - j]! : a[i + j]!;
  }
}

/** Linear interpolation on increasing (not necessarily even) samples xs. */
const lerp = (xs: number[], ys: number[], x: number) => {
  const n = xs.length;
  if (x <= xs[0]!) return ys[0]!;
  if (x >= xs[n - 1]!) return ys[n - 1]!;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m]! <= x) lo = m; else hi = m; }
  const w = xs[hi]! - xs[lo]!;
  return ys[lo]! + (w > 0 ? ((ys[hi]! - ys[lo]!) * (x - xs[lo]!)) / w : 0);
};

/** Rack travel (mm) for an effective steer angle, clamped to the limit; atLock when it needs more. */
export function rackFor(t: SteerTable, eff: number): { rack: number; needed: number; atLock: boolean } {
  if (t.ideal || t.none) return { rack: 0, needed: NaN, atLock: t.none && Math.abs(eff) > 1e-3 };
  const n = t.eff.length;
  const inc = t.eff[n - 1]! >= t.eff[0]!;
  const e = inc ? t.eff : [...t.eff].reverse();
  const r = inc ? t.rack : [...t.rack].reverse();
  const lo = e[0]!, hi = e[n - 1]!;
  if (eff >= lo && eff <= hi) { const rack = lerp(e, r, eff); return { rack, needed: rack, atLock: false }; }
  // Beyond full lock: the end of the table, and a linear estimate of what it would need.
  const end = eff > hi ? n - 1 : 0;
  const k = (e[n - 1]! - e[0]!) / (r[n - 1]! - r[0]!);
  return { rack: r[end]!, needed: r[end]! + (eff - e[end]!) / (k || 1e-9), atLock: true };
}

/** Each wheel's steer angle (rad, + left) at a rack travel, or the ideal front angle without data. */
export function wheelAngles(t: SteerTable, rack: number, effIdeal: number): Record<CornerId, number> {
  if (t.ideal) return { FL: effIdeal, FR: effIdeal, RL: 0, RR: 0 };
  if (t.none) return { FL: 0, FR: 0, RL: 0, RR: 0 };
  return Object.fromEntries(CORNER_IDS.map((id) => [id, lerp(t.rack, t.wheel[id], rack)])) as Record<CornerId, number>;
}

export const effAt = (t: SteerTable, rack: number, effIdeal: number) =>
  (t.ideal ? effIdeal : t.none ? 0 : lerp(t.rack, t.eff, rack));

/** The driver's hands on the steering (steerStep): the effective steer angle reached (rad, after lag and rate limit, clamped at full lock), the rack travel (mm), the rack the command needs (may be beyond full lock), at full lock, and the command (rad, effective road-wheel angle). */
export interface SteerState { delta: number; rack: number; cmd: number; atLock: boolean; want: number }

/** Below this speed (m/s) the tires barely slip: the car's sideslip isn't judged and the trailer follows as the kinematic one. */
export const KINEMATIC_SPEED = 3;

/** Lateral offset of the path D metres ahead, in the frame of its tangent here (m, + left). */
export function pathOffset(kappaAt: (s: number) => number, s: number, D: number): number {
  const n = 10, ds = D / n;
  let psi = 0, y = 0;
  for (let j = 0; j < n; j++) {
    const k = kappaAt(s + (j + 0.5) * ds);
    const mid = psi + (k * ds) / 2;
    y += Math.sin(mid) * ds;
    psi += k * ds;
  }
  return y;
}

export interface DriverSpec {
  /** Preview time, s (default 0.7). */
  preview?: number;
  /** Steering lag, s (default 0.05). */
  lag?: number;
  /** Most road-wheel steering rate, rad/s (default 0.9 ≈ 50°/s). */
  rate?: number;
}

/** Round 21, V2: the fastest the road wheels may turn each way (rad/s of the effective angle, ≥ 0), or pushed back (±1) at `back` rad/s. */
export interface SteerRates { up: number; down: number; pushed: number; back: number }

/** The driver's hands: the steering's lag and rate limit toward the command, the rack stopped at full lock (the driver
 * asks at most 0.1 rad past it, so a need beyond it shows). Sets delta, rack, atLock, want and cmd (the rack the command
 * needs). Shared by the handling model and the world driver (round 11, M3d). */
export function steerStep(t: SteerTable, st: SteerState, cmd: number, h: number, d: DriverSpec = {}, lim?: SteerRates) {
  const rate = d.rate ?? 0.9, lag = d.lag ?? 0.05;
  if (!t.ideal && !t.none) {
    const lockL = effAt(t, t.limit, 0), lockR = effAt(t, -t.limit, 0);
    const hi = Math.max(lockL, lockR) + 0.1, lo = Math.min(lockL, lockR) - 0.1;
    cmd = Math.max(lo, Math.min(hi, cmd));
  }
  const want = (cmd - st.delta) / lag;
  // Round 21, V2: the steering's forces bound the rate each way (road-wheel rad/s, + = + effective angle), or push it back.
  const hiR = lim ? (lim.pushed ? lim.pushed * lim.back : Math.min(rate, lim.up)) : rate;
  const loR = lim ? (lim.pushed ? lim.pushed * lim.back : -Math.min(rate, lim.down)) : -rate;
  const next = st.delta + h * Math.max(loR, Math.min(hiR, want));
  const rk = rackFor(t, next);
  st.want = cmd;
  st.cmd = t.ideal ? NaN : rackFor(t, cmd).needed;
  st.rack = rk.rack;
  st.atLock = rk.atLock;
  st.delta = effAt(t, rk.rack, next);
}

/**
 * Grip as the driven car uses it: the axles' use from the forces the tires actually give, and a tire past
 * its peak slip angle slides (its force can't exceed the peak, so the force alone wouldn't show it).
 */
export function handlingGrip(g: GripSummary, fx: Record<CornerId, number>, fy: Record<CornerId, number>, caps: Record<CornerId, TireCaps>, use: Record<CornerId, number>) {
  for (const id of CORNER_IDS) {
    const c = g.corners[id];
    if (use[id] > 1) {
      c.utilization = Math.min(U_MAX, Math.max(c.utilization, use[id]));
      if (c.state === 'grip') c.state = 'sliding';
    }
  }
  const axle = (l: CornerId, r: CornerId) => {
    const u = shareLateral(fy[l] + fy[r], [fx[l], fx[r]], [caps[l].y, caps[r].y], [caps[l].x, caps[r].x]).u;
    const slide = (use[l] + use[r]) / 2;
    return slide > 1 ? Math.max(u, slide) : u;
  };
  g.axles = { front: axle('FL', 'FR'), rear: axle('RL', 'RR') };
  g.maxUtilization = Math.max(...CORNER_IDS.map((id) => g.corners[id].utilization));
  g.passed = g.passed && g.maxUtilization <= 1;
}
