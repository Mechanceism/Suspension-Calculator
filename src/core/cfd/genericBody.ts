/**
 * Round 32, C2: a body made from the app's sizes, for a CFD run with no model of the car — a closed, rounded shell
 * over the wheelbase and tracks (flat sides, rounded ends, a flat floor at the ride height) and four wheels (closed
 * cylinders). In the car's frame (mm: x left, y up, z forward, the front axle at z = 0), at the design pose: the
 * case writer poses it for each condition.
 *
 * The wheels stand slightly into the road (2 % of their radius), as a loaded tire's flat does: a wheel only touching
 * the ground makes a knife-edge the mesher can't fill.
 */
import { capTris, closedCheck, flipped, gridTris, volume, type P3, type Surface, type Tri } from './mesh';

export interface BodyWheel {
  /** The corner (FL, FR, RL, RR) and where its wheel is (mm, car frame). */
  id: string;
  center: P3;
  radius: number;
  width: number;
}

export interface GenericBodyInput {
  wheelbase: number;
  /** The ground's height in the car's frame at the design ride height (mm, below the body's origin: negative). */
  groundY: number;
  wheels: BodyWheel[];
  /** The floor's height above the ground at the front and rear axle (mm). */
  floor: { front: number; rear: number };
  /** The body's sizes (absent: from the wheelbase and tracks, as a small road car). */
  frontOverhang?: number;
  rearOverhang?: number;
  /** Half the body's width (mm); absent: to the wheels' outer faces. */
  halfWidth?: number;
  /** The roof above the ground (mm); absent: the floor + 0.7 × the width. */
  roof?: number;
  /** Smoothness: points around a section, and sections along the body. */
  around?: number;
  along?: number;
}

export interface WheelSpin {
  /** The wheel's patch name, its centre (car frame, mm), its spin axis (the car's left, +x) and its rolling radius (mm). */
  name: string;
  center: P3;
  axis: P3;
  radius: number;
}

export interface CarShape {
  /** Every part, closed; wheels named `wheel_<corner>`. */
  parts: Surface[];
  /** The parts that spin with the road, and how. */
  wheels: WheelSpin[];
}

/** Into the road by this share of a wheel's radius. */
export const WHEEL_SINK = 0.02;

/** A closed surface's triangles facing outward: the side strip as built, its caps turned to match. */
function closedOutward(name: string, sides: Tri[], capA: P3[], capB: P3[]): Surface {
  for (const fa of [false, true]) for (const fb of [false, true]) {
    const s = { name, tris: [...sides, ...capTris(capA, fa), ...capTris(capB, fb)] };
    if (closedCheck(s, 1e-6).flipped === 0) return volume(s) < 0 ? { name, tris: flipped(s.tris) } : s;
  }
  throw new Error(`${name}: its surface doesn't close`);
}

/** Superellipse section points: half-width w, centre height yc, half-height hh, exponent n (2 = ellipse, larger = boxier). */
function section(z: number, w: number, yc: number, hh: number, n: number, around: number): P3[] {
  const e = 2 / n;
  const pw = (v: number) => Math.sign(v) * Math.abs(v) ** e;
  return Array.from({ length: around }, (_, j) => {
    const th = (2 * Math.PI * j) / around;
    return [w * pw(Math.cos(th)), yc + hh * pw(Math.sin(th)), z] as P3;
  });
}

export function genericBody(i: GenericBodyInput): CarShape {
  const wb = i.wheelbase;
  const outer = Math.max(...i.wheels.map((w) => Math.abs(w.center[0]) + w.width / 2));
  const W = i.halfWidth ?? outer;
  const fo = i.frontOverhang ?? 0.25 * wb, ro = i.rearOverhang ?? 0.3 * wb;
  const floorAt = (z: number) => i.groundY + i.floor.front + ((i.floor.front - i.floor.rear) * z) / wb;
  const roof = i.groundY + (i.roof ?? Math.max(i.floor.front, i.floor.rear) + 0.7 * 2 * W);
  const zNose = fo, zTail = -wb - ro;
  const around = i.around ?? 48, along = i.along ?? 40;
  // Along the body: cosine spacing (closer at the ends, where it rounds), not quite to the ends (the caps close them).
  const ts = Array.from({ length: along }, (_, k) => 0.5 - 0.5 * Math.cos((Math.PI * (k + 0.5)) / along));
  const end = (t: number, p: number) => (1 - Math.abs(2 * t - 1) ** p) ** (1 / p);
  const rows = ts.map((t) => {
    const z = zTail + t * (zNose - zTail);
    const g = end(t, 6);
    const bottom = floorAt(z) + (1 - end(t, 3)) * 0.3 * (roof - floorAt(z));
    // The top: lower over the bonnet (the front third), the roof behind it, falling to the tail.
    const hump = 0.8 + 0.2 * Math.sin(Math.PI * Math.min(1, Math.max(0, (1 - t) * 1.2)));
    const top = bottom + Math.max(10, (roof - bottom) * end(t, 4) * hump);
    return section(z, Math.max(5, W * g), (top + bottom) / 2, (top - bottom) / 2, 4, around);
  });
  const body = closedOutward('body', gridTris(rows, true), rows[0]!, rows.at(-1)!);

  const wheels: Surface[] = [], spins: WheelSpin[] = [];
  for (const w of i.wheels) {
    const name = `wheel_${w.id}`;
    // On the road: the centre at the radius less the sink above the ground.
    const c: P3 = [w.center[0], i.groundY + w.radius * (1 - WHEEL_SINK), w.center[2]];
    const n = 48;
    const ring = (x: number): P3[] => Array.from({ length: n }, (_, j) => {
      const th = (2 * Math.PI * j) / n;
      return [x, c[1] + w.radius * Math.sin(th), c[2] + w.radius * Math.cos(th)] as P3;
    });
    const a = ring(c[0] - w.width / 2), b = ring(c[0] + w.width / 2);
    wheels.push(closedOutward(name, gridTris([a, b], true), a, b));
    spins.push({ name, center: c, axis: [1, 0, 0], radius: w.radius * (1 - WHEEL_SINK) });
  }
  return { parts: [body, ...wheels], wheels: spins };
}
