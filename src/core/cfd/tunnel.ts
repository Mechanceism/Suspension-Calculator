/**
 * Round 32, C1: the wind tunnel's frame and the car's pose in it.
 *
 * The car's frame (the app's): mm, x to the car's left, y up, z forward, the front axle at z = 0, the ground at
 * y = groundY at the design ride height. The tunnel's (OpenFOAM's): m, X downstream (the car's rearward at no yaw),
 * Y to the car's right, Z up, the road at Z = 0, the front axle at X = 0. (−z, −x, y) is a rotation (no mirror), so
 * the car's left-handed-looking frame stays right-handed: x × y = z in both.
 *
 * Each condition poses the car before it goes in:
 *  - ride heights (ground to the body's origin at each axle, mm) move the body (not the wheels: they stay on the
 *    road) by the change from the design at each axle — a rise and a pitch (about the floor at the front axle);
 *  - roll (°, + = the left side up) turns the body about the car's centre line at the floor's height at the front axle;
 *  - yaw (°, the car's motion to the left of its heading: the air meets it from the left front) turns the whole car
 *    about the vertical through the wheelbase's middle, its heading to the right of upstream. The air and the road
 *    both move downstream (+X) at the speed: the car's motion through still air, over the road.
 * Forces come back in the tunnel's frame and are turned into the car's heading axes (yaw undone, not the pose).
 */
import { apply, applyDir, compose, rotation, translation, type P3, type Xform } from './mesh';

export interface CfdCondition {
  /** Ride heights at the front and rear axle (mm, the ground to the body's origin, as the sweep plan writes them). */
  rhF: number;
  rhR: number;
  /** Degrees. */
  yaw: number;
  roll: number;
  /** m/s. */
  speed: number;
}

export interface CfdDesign {
  wheelbase: number;
  /** The design's ride heights (mm, as rhF / rhR). */
  rhF: number;
  rhR: number;
  /** The ground in the car's frame at the design (mm, = −rhF at the front axle). */
  groundY: number;
  /** The floor's height above the ground at the front axle (mm), the roll axis's height. */
  floorF?: number;
}

const deg = Math.PI / 180;

/** The car's frame (mm) to the tunnel's at no yaw (m): (x, y, z) ↦ (−z, −x, y − groundY) / 1000. */
export function carToTunnel0(groundY: number): Xform {
  const k = 1 / 1000;
  return { R: [[0, 0, -k], [-k, 0, 0], [0, k, 0]], t: [0, 0, -groundY * k] };
}

/** The body's pose for a condition, in the car's frame (mm): its rise and pitch from the ride heights, then its roll. */
export function bodyPose(d: CfdDesign, c: CfdCondition): Xform {
  const dF = c.rhF - d.rhF, dR = c.rhR - d.rhR;
  // A point at z rises by dF + (dF − dR)·z / wb: a turn about x (sin a = (dR − dF) / wb at the front axle), then up by dF.
  // (About the floor at the front axle, so the floor there rises by exactly dF.)
  const floorY = d.groundY + (d.floorF ?? 0);
  const a = Math.asin(Math.max(-1, Math.min(1, (dR - dF) / d.wheelbase)));
  const pitch = compose(translation([0, dF, 0]), rotation(0, a, [0, floorY, 0]));
  const axisY = floorY + dF;
  return compose(rotation(2, c.roll * deg, [0, axisY, 0]), pitch);
}

/** The whole car's yaw in the tunnel (m): about the vertical through the wheelbase's middle, by −yaw. */
export function yawInTunnel(d: CfdDesign, c: CfdCondition): Xform {
  return rotation(2, -c.yaw * deg, [d.wheelbase / 2000, 0, 0]);
}

export interface TunnelFrame {
  /** A body point (car frame, mm, design pose) into the tunnel (m), posed. */
  body: (p: P3) => P3;
  /** A wheel's point (it stays on the road): yaw only. */
  wheel: (p: P3) => P3;
  /** A direction of the car (its heading axes) into the tunnel. */
  dir: (d: P3) => P3;
  /** A point fixed to the car's heading and the road (the reference point): yaw only. */
  point: (p: P3) => P3;
  /** A tunnel vector back into the car's heading axes. */
  toCar: (v: P3) => P3;
}

export function tunnelFrame(d: CfdDesign, c: CfdCondition): TunnelFrame {
  const base = carToTunnel0(d.groundY);
  const yaw = yawInTunnel(d, c);
  const road = compose(yaw, base);
  const body = compose(road, bodyPose(d, c));
  // R is orthogonal up to the 1/1000: its transpose × 1000 undoes the directions.
  const Rt = (v: P3): P3 => [0, 1, 2].map((j) => (road.R[0][j]! * v[0] + road.R[1][j]! * v[1] + road.R[2][j]! * v[2]) * 1000) as P3;
  return {
    body: (p) => apply(body, p),
    wheel: (p) => apply(road, p),
    dir: (v) => { const r = applyDir(road, v); return [r[0] * 1000, r[1] * 1000, r[2] * 1000]; },
    point: (p) => apply(road, p),
    toCar: Rt,
  };
}

/**
 * Forces and moments (tunnel frame, N and N·m about the reference point) as the six coefficient areas in the car's
 * heading axes (aeroTable.ts): CdA + rearward, CsA + left, ClA + up, CmRollA about forward, CmPitchA about left,
 * CmYawA about up; force = q·area, moment = q·area·m.
 */
export function sixFromForces(frame: TunnelFrame, F: P3, M: P3, rho: number, speed: number) {
  const q = 0.5 * rho * speed * speed;
  const f = frame.toCar(F), m = frame.toCar(M);
  return { CdA: -f[2] / q, CsA: f[0] / q, ClA: f[1] / q, CmRollA: m[2] / q, CmPitchA: m[0] / q, CmYawA: m[1] / q };
}
