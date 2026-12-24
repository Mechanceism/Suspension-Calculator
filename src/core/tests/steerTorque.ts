/**
 * Round 21, V1 + V2: the steering's forces in the drive (docs/MATH.md § Steering forces in the drive).
 *
 * The torque the tires put on the steering wheel, each step: every steered front tire's forces (its load along the road's
 * normal, its forward and side forces, the side force a pneumatic trail behind the contact) taken about its steering axis,
 * τ = ((r_contact − r_axis) × F) · û, and carried to the steering wheel by virtual work (the rack's generalized force
 * Q = Σ τ dθ/dr, then T = Q · c / 2π, c the rack travel per steering-wheel turn there). So a turn's side force on the trail
 * pushes the wheel back toward center, the vertical loads through the kingpin angle and caster lift the car as it steers,
 * and brake or drive forces act through the scrub radius — winding in fights what unwinding is helped by.
 *
 * The driver turns the steering wheel against that (and the steering's friction) with their strength, less the faster
 * the hands move (T_hand(ω) = T_max (1 − ω / ω_max)), with power steering's help: the assist gives at most its power ÷ the
 * steering-wheel speed (rated at a typical speed: the most force it gives turning slowly), less with speed (taper), and
 * leaves the driver a share of the effort (feel). The fastest the wheel can turn each way follows; a driver who can't hold
 * the wheel against the tires is pushed back.
 */
import { cross, dot, normalize, sub, type Vec3, vec3 } from '../math/vec3';
import { CORNER_IDS, isFront, isLeft, type CornerId } from '../vehicle/vehicle';
import type { AssembledVehicle, VehicleProblem } from '../optimize/vehicle';
import { inputPerRev, cornerRack } from './steer';
import type { SteerTable } from './handling';
import type { WorldTire } from './world';

/** The steering system and the driver's hands (round 21). */
export interface SteerSystem {
  /** Power steering's power, W (0 = manual steering). */
  assistPower: number;
  /** The share of the effort the driver still feels with the assist working (0–1). */
  assistFeel: number;
  /** The share of the assist taken away at 100 km/h (0–1; linear in the speed up to there). */
  assistTaper: number;
  /** The steering-wheel speed its power is rated at, rad/s: the most torque it adds is power ÷ this (turning slower than this, no more). */
  assistSpeed: number;
  /** Friction in the steering, at the steering wheel, N·m. */
  friction: number;
  /** The driver's strength at the steering wheel, N·m. */
  driverTorque: number;
  /** The driver's fastest hand speed at the steering wheel, rad/s. */
  handSpeed: number;
  /** V3: the return-to-center check — let go at this speed (m/s) from a turn at this lateral g. */
  returnSpeed: number;
  returnG: number;
}

const DEG = Math.PI / 180;
/** Defaults: manual steering; estimates for the driver (see docs/MATH.md: a firm two-handed push, a quick hand). */
export const DEFAULT_STEER_SYSTEM: SteerSystem = {
  assistPower: 0, assistFeel: 0.25, assistTaper: 0.5, assistSpeed: 360 * DEG, friction: 1, driverTorque: 40, handSpeed: 900 * DEG,
  returnSpeed: 80 / 3.6, returnG: 0.4,
};

/** The assist's speed fade: its share left at a road speed (m/s). */
const taperAt = (s: SteerSystem, u: number) => 1 - Math.max(0, Math.min(1, s.assistTaper)) * Math.min(1, Math.abs(u) / (100 / 3.6));

/** The most torque the assist adds at the steering wheel at a steering-wheel speed (rad/s) and road speed (m/s), N·m. */
export function assistMax(s: SteerSystem, omega: number, u: number): number {
  if (!(s.assistPower > 0)) return 0;
  return (s.assistPower * taperAt(s, u)) / Math.max(Math.abs(omega), s.assistSpeed, 1e-3);
}

/**
 * The driver's torque for a net effort E (N·m: what turning the wheel needs, friction included) at a steering-wheel speed
 * and road speed: all of it without assist; with it, the feel's share, or what the assist can't give.
 */
export function driverShare(s: SteerSystem, E: number, omega: number, u: number): number {
  if (!(E > 0)) return 0;
  if (!(s.assistPower > 0)) return E;
  return Math.max(Math.max(0, Math.min(1, s.assistFeel)) * E, E - assistMax(s, omega, u));
}

/** The driver's strength left at a hand speed (rad/s), N·m. */
export const handTorque = (s: SteerSystem, omega: number) => Math.max(0, s.driverTorque * (1 - Math.abs(omega) / Math.max(s.handSpeed, 1e-3)));

export interface SteerLimit {
  /** The fastest the steering wheel can turn toward + rack and toward − rack, rad/s (≥ 0). */
  up: number;
  down: number;
  /** Not held: the tires push the wheel this way (+1 / −1) at `back` rad/s; 0 when the driver holds it. */
  pushed: number;
  back: number;
  /** The driver's torque to hold the wheel still here, N·m, and as a share of their strength. */
  hold: number;
  share: number;
}

/**
 * How fast the steering wheel can turn each way, against the tires' torque on it (N·m, + toward + rack) at a road speed.
 * Moving one way needs E = friction − dir · T_tires (friction always against the motion); the hand speed is the fastest
 * where the driver's share of it is within their strength left at that speed (both monotone: bisection).
 */
export function steerLimit(s: SteerSystem, tires: number, u: number): SteerLimit {
  const fastest = (dir: 1 | -1) => {
    const E = s.friction - dir * tires;
    const ok = (w: number) => driverShare(s, E, w, u) <= handTorque(s, w);
    if (ok(s.handSpeed * 0.999)) return s.handSpeed;
    if (!ok(0)) return 0;
    let lo = 0, hi = s.handSpeed;
    for (let k = 0; k < 30; k++) { const m = (lo + hi) / 2; if (ok(m)) lo = m; else hi = m; }
    return lo;
  };
  // Holding still: friction helps hold, the assist gives its most at rest.
  const need = Math.max(0, Math.abs(tires) - s.friction);
  const hold = driverShare(s, need, 0, u);
  const share = hold / Math.max(s.driverTorque, 1e-6);
  if (hold > s.driverTorque) {
    // Pushed back by the excess (as fast as the hands at twice the strength: a crude rate, without the steering's inertia).
    const back = s.handSpeed * Math.min(1, (hold - s.driverTorque) / Math.max(s.driverTorque, 1e-6));
    return { up: 0, down: 0, pushed: tires > 0 ? 1 : -1, back, hold, share };
  }
  return { up: fastest(1), down: fastest(-1), pushed: 0, back: 0, hold, share };
}

/** One steered front corner's steering axis at a rack travel (its own frame: x outboard, y up, z forward; m). */
interface Lever { a: Vec3; u: Vec3; dThetaDr: number }
export interface SteerLevers {
  ids: CornerId[];
  rack: number[];
  /** Per corner, per rack sample (the table's): its axis from the wheel center, its direction, and the knuckle's turn per rack mm (rad/mm, + rack = the left corner's rack input). */
  levers: Record<string, (Lever | null)[]>;
}

const LEVERS = new WeakMap<AssembledVehicle, SteerLevers | null>();

/** The steered front corners' steering axes over the steer table's rack samples (null: none known). */
export function steerLevers(p: VehicleProblem, asm: AssembledVehicle, table: SteerTable): SteerLevers | null {
  if (LEVERS.has(asm)) return LEVERS.get(asm)!;
  let out: SteerLevers | null = null;
  const s = p.steering;
  if (s && !table.ideal && !table.none && table.rack.length > 1) {
    // (Round 24, W7: and a rear corner on a rack of its own — four-wheel steering — at that rack's travel, its knuckle's
    // turn per mm of the first rack scaled by its ratio.)
    const ids = CORNER_IDS.filter((id) => s.steered[id] && (isFront(id) ? !p.axles?.front : !!s.racks?.[id] && !p.axles?.rear));
    const levers: Record<string, (Lever | null)[]> = {};
    for (const id of ids) {
      const c = asm.built.get(p.roots[id]);
      const sg = isLeft(id) ? 1 : -1;
      const own = s.racks?.[id];
      levers[id] = table.rack.map((r0) => {
        if (!c) return null;
        const r = cornerRack(s, id, r0);
        // (Held at its own limit: the first rack's travel no longer turns it.)
        const scale = !own ? 1 : Math.abs(r0 * own.scale) >= Math.abs(own.limit) ? 0 : own.scale;
        try {
          const h = 0.25, loc = sg * r;
          const st = c.solve({ travel: 0, rack: loc });
          const a1 = c.solve({ travel: 0, rack: loc + h }, st.poses), a0 = c.solve({ travel: 0, rack: loc - h }, st.poses);
          if (st.solve.status !== 'converged' || a1.solve.status !== 'converged' || a0.solve.status !== 'converged') return null;
          const pt = st.points;
          const u = normalize(sub(pt.steerUpper, pt.steerLower));
          const flat = (v: Vec3) => normalize(sub(v, vec3(u.x * dot(v, u), u.y * dot(v, u), u.z * dot(v, u))));
          const f0 = flat(a0.spinAxis), f1 = flat(a1.spinAxis);
          const dTh = Math.atan2(dot(u, cross(f0, f1)), dot(f0, f1)) / (2 * h);
          const ax = sub(pt.steerLower, pt.wheelCenter);
          return { a: vec3(ax.x / 1000, ax.y / 1000, ax.z / 1000), u, dThetaDr: dTh * sg * scale };
        } catch { return null; }
      });
    }
    if (ids.some((id) => levers[id]!.some(Boolean))) out = { ids, rack: table.rack, levers };
  }
  LEVERS.set(asm, out);
  return out;
}

/** World → the body's frame (x left, y up, z forward) by its orientation quaternion (w, x, y, z): Rᵀ v. */
function toBody(o: [number, number, number, number], v: readonly number[]): Vec3 {
  const [w, x, y, z] = o;
  // R's columns are the body axes in the world; Rᵀ v = (col_x · v, col_y · v, col_z · v).
  const cx = [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)];
  const cy = [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
  const cz = [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
  return vec3(cx[0]! * v[0]! + cx[1]! * v[1]! + cx[2]! * v[2]!, cy[0]! * v[0]! + cy[1]! * v[1]! + cy[2]! * v[2]!, cz[0]! * v[0]! + cz[1]! * v[1]! + cz[2]! * v[2]!);
}

/**
 * The tires' torque on the steering wheel (N·m, + toward + rack) now: each steered front tire's forces about its steering
 * axis (from the lever table at this rack, placed at the wheel center) through the rack to the steering wheel.
 * `steer`: each wheel's heading change (rad) as driven; `o`: the body's orientation; `tp`: the pneumatic trail, m.
 */
export function tireSteerTorque(L: SteerLevers, p: VehicleProblem, rack: number, tires: Record<CornerId, WorldTire>, steer: Partial<Record<CornerId, number>>, o: [number, number, number, number], tp: number, per?: Partial<Record<CornerId, number>>): number {
  const n = L.rack.length;
  const x = Math.max(L.rack[0]!, Math.min(L.rack[n - 1]!, rack));
  const k = Math.min(n - 2, Math.max(0, Math.floor(((x - L.rack[0]!) / (L.rack[n - 1]! - L.rack[0]!)) * (n - 1))));
  const w = (x - L.rack[k]!) / ((L.rack[k + 1]! - L.rack[k]!) || 1);
  let Q = 0; // N·m per rack mm
  for (const id of L.ids) {
    const A = L.levers[id]![k], B = L.levers[id]![k + 1];
    const lv = A && B ? { a: mix(A.a, B.a, w), u: normalize(mix(A.u, B.u, w)), d: A.dThetaDr + (B.dThetaDr - A.dThetaDr) * w } : A ?? B ? { a: (A ?? B)!.a, u: (A ?? B)!.u, d: (A ?? B)!.dThetaDr } : null;
    const T = tires[id];
    if (!lv || !T || !(T.load > 0)) continue;
    const sg = isLeft(id) ? 1 : -1;
    const loc = (v: Vec3) => vec3(sg * v.x, v.y, v.z);
    const nB = loc(toBody(o, T.normal));
    // The wheel's heading on the road: its spin axis (to the left) flattened onto the road, turned by its steer (as world.ts).
    const axL = toBody(o, T.axis);
    const aL = isLeft(id) ? axL : vec3(-axL.x, -axL.y, -axL.z);
    const nb = toBody(o, T.normal);
    const an = dot(aL, nb);
    const l0 = normalize(sub(aL, vec3(nb.x * an, nb.y * an, nb.z * an)));
    const f0 = cross(l0, nb);
    const d = steer[id] ?? 0, cd = Math.cos(d), sd = Math.sin(d);
    const fwB = vec3(f0.x * cd + l0.x * sd, f0.y * cd + l0.y * sd, f0.z * cd + l0.z * sd);
    const lwB = cross(nb, fwB);
    const fw = loc(fwB), lw = loc(lwB);
    const rc = loc(toBody(o, [T.contact[0] - T.wheelCenter[0], T.contact[1] - T.wheelCenter[1], T.contact[2] - T.wheelCenter[2]]));
    const arm = sub(rc, lv.a);
    const F = vec3(nB.x * T.load + fw.x * T.fx + lw.x * T.fy, nB.y * T.load + fw.y * T.fx + lw.y * T.fy, nB.z * T.load + fw.z * T.fx + lw.z * T.fy);
    // The side force acts the pneumatic trail behind the contact — shrinking to nothing as the tire reaches its grip (the
    // brush model's aligning moment falls past its peak: the steering goes light at the limit).
    const t = tp * Math.max(0, 1 - Math.abs(T.fy) / Math.max(T.capY, 1e-6));
    const back = vec3(-fw.x * t, -fw.y * t, -fw.z * t);
    const tau = dot(cross(arm, F), lv.u) + dot(cross(back, vec3(lw.x * T.fy, lw.y * T.fy, lw.z * T.fy)), lv.u);
    Q += tau * lv.d;
    if (per) per[id] = tau * lv.d;
  }
  const c = p.steering ? inputPerRev(rack, p.steering) : 0;
  // (W7: and each corner's share, for the assist it's wired through.)
  if (per) for (const id of L.ids) per[id] = ((per[id] ?? 0) * c) / (2 * Math.PI);
  return (Q * c) / (2 * Math.PI);
}

/**
 * Round 24, W7: the torque the tires put on the steering wheel, by assist — each group the corners behind one Power
 * steering node (its power, W; 0: by hand), summed from `tireSteerTorque`'s per-corner shares. One group (the usual case):
 * the steering system's own limit, unchanged.
 */
export interface SteerGroup { tires: number; power: number }

export function steerGroups(L: SteerLevers, p: VehicleProblem, per: Partial<Record<CornerId, number>>, s: SteerSystem): SteerGroup[] {
  const by = new Map<number, number>();
  for (const id of L.ids) {
    const w = p.steering?.assist?.[id] ?? s.assistPower;
    by.set(w, (by.get(w) ?? 0) + (per[id] ?? 0));
  }
  return [...by].map(([power, tires]) => ({ power, tires }));
}

/**
 * W7: the driver's torque to turn the wheel one way (dir) at a hand speed with several assists. Each rack's assist helps
 * against its own tires only: a group whose tires resist (E > 0) leaves the driver its assist's share; one whose tires
 * help (E ≤ 0) helps the driver. The steering's friction is the first group's (it is one steering column).
 */
export function driverFor(s: SteerSystem, groups: SteerGroup[], dir: number, omega: number, u: number): number {
  if (groups.length <= 1) return driverShare({ ...s, assistPower: groups[0]?.power ?? s.assistPower }, s.friction - dir * (groups[0]?.tires ?? 0), omega, u);
  let d = 0;
  groups.forEach((g, k) => {
    const E = (k === 0 ? s.friction : 0) - dir * g.tires;
    d += E <= 0 ? E : driverShare({ ...s, assistPower: g.power }, E, omega, u);
  });
  return Math.max(0, d);
}

/** W7: `steerLimit` with several assists (one group: exactly `steerLimit`). */
export function steerLimitBy(s: SteerSystem, groups: SteerGroup[], u: number): SteerLimit {
  if (groups.length <= 1) return steerLimit({ ...s, assistPower: groups[0]?.power ?? s.assistPower }, groups[0]?.tires ?? 0, u);
  const tires = groups.reduce((a, g) => a + g.tires, 0);
  const fastest = (dir: 1 | -1) => {
    const ok = (w: number) => driverFor(s, groups, dir, w, u) <= handTorque(s, w);
    if (ok(s.handSpeed * 0.999)) return s.handSpeed;
    if (!ok(0)) return 0;
    let lo = 0, hi = s.handSpeed;
    for (let k = 0; k < 30; k++) { const m = (lo + hi) / 2; if (ok(m)) lo = m; else hi = m; }
    return lo;
  };
  // Holding still against the tires' push (its direction: the sum's), each group's assist at its most at rest.
  const push = tires >= 0 ? 1 : -1;
  const each = groups.reduce((a, g) => { const n = push * g.tires; return a + (n > 0 ? driverShare({ ...s, assistPower: g.power }, n, 0, u) : n); }, 0);
  const hold = Math.max(0, each - s.friction);
  const share = hold / Math.max(s.driverTorque, 1e-6);
  if (hold > s.driverTorque) {
    const back = s.handSpeed * Math.min(1, (hold - s.driverTorque) / Math.max(s.driverTorque, 1e-6));
    return { up: 0, down: 0, pushed: push, back, hold, share };
  }
  return { up: fastest(1), down: fastest(-1), pushed: 0, back: 0, hold, share };
}

const mix = (a: Vec3, b: Vec3, w: number) => vec3(a.x + (b.x - a.x) * w, a.y + (b.y - a.y) * w, a.z + (b.z - a.z) * w);

/** The road wheels' turn per steering-wheel turn at a rack travel (the steer table's slope × the rack per steering-wheel radian). */
export function roadPerWheel(table: SteerTable, p: VehicleProblem, rack: number): number {
  const n = table.rack.length;
  if (n < 2 || !p.steering) return 0;
  const x = Math.max(table.rack[0]!, Math.min(table.rack[n - 1]!, rack));
  const k = Math.min(n - 2, Math.max(0, Math.floor(((x - table.rack[0]!) / (table.rack[n - 1]! - table.rack[0]!)) * (n - 1))));
  const slope = Math.abs((table.eff[k + 1]! - table.eff[k]!) / ((table.rack[k + 1]! - table.rack[k]!) || 1)); // rad per mm
  return (slope * inputPerRev(rack, p.steering)) / (2 * Math.PI);
}
