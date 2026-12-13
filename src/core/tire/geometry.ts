/**
 * Tire contact-patch geometry by the slice method (L3, docs/MATH.md § L3).
 *
 * The tire is a solid of revolution about its spin axis. Slice it into disks across the tread
 * (position s along the axle, + outboard). Each disk is a circle of radius R(s) whose plane is cut
 * by the ground in a straight chord. With γ the angle between the axle and the ground plane
 * (n·a = sin γ) and h(s) the height of the slice center above the ground:
 *
 *   h(s) = h₀ + s·sin γ          d(s) = h(s) / cos γ   (center → chord, within the slice plane)
 *   chord   L(s) = 2√(R² − d²)    segment A(s) = R²·acos(d/R) − d√(R² − d²)
 *   area    A = (1/cos γ) ∫ L ds  volume V = ∫ A(s) ds  centroid = L-weighted chord midpoints
 *
 * No case split between "rectangle" (γ = 0) and "ellipse" (γ ≠ 0) patches is needed.
 */
import { type Vec3, add, scale, dot, cross, normalize, addScaled } from '../math/vec3';
import { integrateCosineMap, COS_MAP } from '../math/quadrature';

export interface TireProfile {
  /** Outer (unloaded) radius, mm. */
  readonly radius: number;
  /** Section width, mm. */
  readonly width: number;
  /** Shoulder (edge) radius, mm. 0 = sharp-edged cylinder. */
  readonly shoulderRadius: number;
  /** Rim (bead seat) radius, mm. */
  readonly rimRadius: number;
}

/** Slice radius R(s): flat across the tread, quarter-circle shoulders (radius drops to R − r_e at the edge). */
export function sliceRadius(p: TireProfile, s: number): number {
  const half = p.width / 2;
  const a = Math.abs(s);
  if (a > half) return 0;
  const re = effectiveShoulder(p);
  const flat = half - re;
  if (a <= flat) return p.radius;
  const u = a - flat;
  return p.radius - re + Math.sqrt(Math.max(0, re * re - u * u));
}

const effectiveShoulder = (p: TireProfile) =>
  Math.max(0, Math.min(p.shoulderRadius, p.width / 2, p.radius - p.rimRadius));

const chord = (R: number, d: number) => (Math.abs(d) >= R ? 0 : 2 * Math.sqrt(R * R - d * d));
const segment = (R: number, d: number) =>
  d >= R ? 0 : d <= -R ? Math.PI * R * R : R * R * Math.acos(d / R) - d * Math.sqrt(R * R - d * d);

export interface LocalPatch {
  inContact: boolean;
  /** Contact patch area on the ground, mm². */
  area: number;
  /** Tire volume below the ground plane, mm³. */
  volume: number;
  /** Centroid position along the axle (+ outboard), mm. */
  centroidS: number;
  /** Centroid distance from the axle toward the ground, within the wheel plane, mm. */
  centroidD: number;
  /** Contact extent along the axle, mm. */
  sMin: number;
  sMax: number;
  /** Longest chord (patch length in the rolling direction), mm. */
  length: number;
  /** Deepest point of the tire below the ground, along the ground normal, mm. */
  penetration: number;
  /** The ground reaches the rim radius somewhere (tire bottomed out). */
  bottomedOut: boolean;
}

const NO_CONTACT: LocalPatch = {
  inContact: false, area: 0, volume: 0, centroidS: 0, centroidD: 0, sMin: 0, sMax: 0, length: 0,
  penetration: 0, bottomedOut: false,
};

/**
 * Patch in tire-local terms.
 * @param h0   height of the wheel center above the ground plane (along the ground normal), mm
 * @param tilt n·a = sin γ: the axle's component along the ground normal (0 = axle parallel to ground)
 * @param sampled also sample the patch length, penetration and bottoming (false: those stay 0 / false)
 */
export function localPatch(p: TireProfile, h0: number, tilt: number, sampled = true): LocalPatch {
  const sinG = Math.max(-0.999999, Math.min(0.999999, tilt));
  const cosG = Math.sqrt(1 - sinG * sinG);
  const half = p.width / 2;
  const re = effectiveShoulder(p);
  const flat = half - re;
  const R0 = p.radius;
  // Slice radius with the shoulder hoisted (the hot path: this runs for every tire force in a vehicle solve).
  const rad = (s: number) => {
    const a = Math.abs(s);
    if (a > half) return 0;
    if (a <= flat) return R0;
    const u = a - flat;
    return R0 - re + Math.sqrt(Math.max(0, re * re - u * u));
  };
  const d = (s: number) => (h0 + s * sinG) / cosG;
  const f = (s: number) => rad(s) - d(s); // > 0 where the slice touches the ground

  // Contact intervals: f's roots in closed form on each piece of the profile (the flat tread is a line, each
  // shoulder a circle arc, d(s) a line), then f's sign between consecutive candidates.
  const cuts: number[] = [-half, half];
  if (flat > 0) cuts.push(-flat, flat);
  const beta = sinG / cosG;
  if (flat > 0 && Math.abs(sinG) > 1e-15) { const s = (R0 * cosG - h0) / sinG; if (s > -flat && s < flat) cuts.push(s); }
  if (re > 0) {
    for (const side of [1, -1]) {
      // s = side·(flat + u), u ∈ [0, re]: √(re² − u²) = α + b·u, with α, b from d(s) − (R − re).
      const alpha = (h0 + side * flat * sinG) / cosG - (R0 - re);
      const b = side * beta;
      const A = 1 + b * b, B = 2 * alpha * b, C = alpha * alpha - re * re;
      const disc = B * B - 4 * A * C;
      if (disc < 0) continue;
      const sq = Math.sqrt(disc);
      for (const u of [(-B - sq) / (2 * A), (-B + sq) / (2 * A)]) {
        if (u > 0 && u < re && alpha + b * u >= -1e-9) cuts.push(side * (flat + u));
      }
    }
  }
  cuts.sort((x, y) => x - y);
  const intervals: [number, number][] = [];
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a = cuts[k]!, b = cuts[k + 1]!;
    if (!(b - a > 1e-12)) continue;
    // (Each piece integrated on its own, as before: the integrand has a kink where the shoulder starts.)
    if (f((a + b) / 2) > 0) intervals.push([a, b]);
  }
  if (intervals.length === 0) return NO_CONTACT;

  let sumL = 0, sumA = 0, sumLs = 0, sumLd = 0;
  // (integrateCosineMap inlined: this is the vehicle solve's innermost loop.)
  const { c: mapC, k: mapK } = COS_MAP;
  for (const [a, b] of intervals) {
    const halfAB = (b - a) / 2;
    for (let i = 0; i < mapC.length; i++) {
      const s = a + halfAB * mapC[i]!;
      const jac = halfAB * mapK[i]!;
      const R = rad(s);
      const ds = d(s);
      const L = chord(R, ds);
      sumL += L * jac; sumA += segment(R, ds) * jac; sumLs += L * s * jac; sumLd += L * ds * jac;
    }
  }

  // Patch length, penetration and bottoming from samples across the contact range.
  const sMin = intervals[0]![0];
  const sMax = intervals[intervals.length - 1]![1];
  let length = 0;
  let penetration = 0;
  let bottomedOut = false;
  // (Skipped for a force that needs only the area and volume: `sampled` false leaves these 0 / false.)
  for (let i = 0; sampled && i <= 64; i++) {
    const s = sMin + ((sMax - sMin) * i) / 64;
    const R = rad(s);
    length = Math.max(length, chord(R, d(s)));
    penetration = Math.max(penetration, R * cosG - (h0 + s * sinG));
    if (d(s) < p.rimRadius) bottomedOut = true;
  }

  return {
    inContact: sumL > 0,
    area: sumL / cosG,
    volume: sumA,
    centroidS: sumL > 0 ? sumLs / sumL : 0,
    centroidD: sumL > 0 ? sumLd / sumL : 0,
    sMin, sMax, length, penetration, bottomedOut,
  };
}

/** Round 11, M3c2: a patch on the real road (roadPatch). */
export interface RoadPatch {
  /** The patch on the road (area, volume, penetration, extent: as LocalPatch; centroidD unused). */
  patch: LocalPatch;
  /** The same slices on the base plane alone (the road's rise taken away): for the difference from the table. */
  flat: LocalPatch;
  /** tan of the force's lean in the wheel plane: + = back toward −x (a rise ahead pushes the wheel back). */
  lean: number;
  /** The contact point in the wheel plane (mm): along the rolling direction (x) and down from the center (y). */
  x: number;
  y: number;
}

/**
 * Round 11, M3c2 (docs/MATH.md § Tests, the tire on the real road): the slice patch on a road that is not flat. The
 * tire's slices across the width (midpoints: `nt` across the flat tread, `nsh` across each shoulder, where the radius
 * falls) are each cut, not by a straight ground line, but by the road under them: `nx` points along the rolling
 * direction x on the slice's circle (y = √(R² − x²) down), buried by t = y − d(s) + rise / cos γ (d(s) as localPatch,
 * to the base plane; rise: the road above it, along its normal) where t > 0. Chord, segment area, area, volume and
 * penetration as localPatch, by the trapezoid rule with the crossings interpolated: a ridge narrower than the patch is
 * straddled, a pothole bridged where the circle does not reach its floor. The rise is asked for on a grid (3 across the
 * width, along every `step` mm, 5–49 points) and interpolated between; the points along are at least twice the grid's.
 *
 * The force's direction: the buried outline's own (−∂V/∂c of the overlap: a rise ahead adds ∫ tan θ dx and leans it
 * back): lean = Σ w ∫ tan θ dx / Σ w L. Only points the road can reach are sampled: |x| up to where the circle is `up`
 * (the road's most rise) above the base plane.
 *
 * @param h0   wheel center's height above the base plane, along its normal, mm
 * @param tilt n·a, as localPatch
 * @param rise the road's height above the base plane (along its normal, mm) at the ground point s along the axle, x along
 *             the rolling direction, d(s) down in the wheel plane from the center (mm)
 * @param up   the most the road rises above the base plane, mm
 * @param step the grid's spacing along, mm (a sixth of the road's shortest shape)
 */
export function roadPatch(p: TireProfile, h0: number, tilt: number, rise: (s: number, x: number, d: number) => number, up: number, step = 50, nt = 5, nsh = 4, nx0 = 25): RoadPatch {
  const sinG = Math.max(-0.999999, Math.min(0.999999, tilt));
  const cosG = Math.sqrt(1 - sinG * sinG);
  const half = p.width / 2, re = effectiveShoulder(p), flat = half - re;
  const D = (s: number) => (h0 + s * sinG) / cosG;
  const lift = Math.max(0, up) / cosG;
  // The reach along x: the widest of the slices' (the tread's, at its lower edge).
  const Ymin = Math.min(D(-half), D(half)) - lift;
  const R0 = p.radius;
  if (Ymin >= R0) return { patch: NO_CONTACT, flat: NO_CONTACT, lean: 0, x: 0, y: h0 / cosG };
  const X = Ymin <= 0 ? 0.999 * R0 : Math.min(0.999 * R0, Math.sqrt(R0 * R0 - Ymin * Ymin));
  const ng = Math.min(49, Math.max(5, Math.ceil((2 * X) / Math.max(step, 1e-3)) + 1));
  const nx = Math.max(nx0, 2 * ng - 1);
  // The rise on the grid: s at −half, 0, +half; x evenly over [−X, X].
  const grid = new Float64Array(3 * ng);
  for (let k = 0; k < 3; k++) {
    const s = (k - 1) * half;
    for (let j = 0; j < ng; j++) grid[k * ng + j] = rise(s, -X + (2 * X * j) / (ng - 1), D(s)) / cosG;
  }
  let L = 0, A = 0, Ls = 0, pen = 0, len = 0, sMin = Infinity, sMax = -Infinity, bottom = false;
  let L0 = 0, A0 = 0, Ls0 = 0, pen0 = 0, len0 = 0, sMin0 = Infinity, sMax0 = -Infinity, bottom0 = false;
  let T = 0, Ax = 0, Ay = 0, At = 0;
  const dx = (2 * X) / (nx - 1);
  const nSl = nt + 2 * nsh;
  for (let i = 0; i < nSl; i++) {
    // Slice center and width: the tread's evenly, then each shoulder's.
    let s: number, w: number;
    if (i < nt) { w = (2 * flat) / nt; s = -flat + (i + 0.5) * w; }
    else { const k = i - nt, side = k < nsh ? -1 : 1, kk = k % nsh; w = re / nsh; s = side * (flat + (kk + 0.5) * w); }
    if (!(w > 0)) continue;
    const R = sliceRadius(p, s);
    if (!(R > 0)) continue;
    const d = D(s);
    if (d - lift >= R) continue;
    // Across-the-width interpolation weights of the grid rows.
    const u = s / half;
    const ka = u < 0 ? 0 : 1, fu = u < 0 ? u + 1 : u;
    let sL = 0, sA = 0, sMax_ = -Infinity, sL0 = 0, sA0 = 0, sMax0_ = -Infinity;
    let pt = 0, pt0 = 0, px = 0;
    for (let j = 0; j < nx; j++) {
      const x = -X + j * dx;
      if (Math.abs(x) >= R) { pt = -1; pt0 = -1; px = x; continue; }
      const y = Math.sqrt(R * R - x * x);
      const gj = ((x + X) / (2 * X)) * (ng - 1);
      const j0 = Math.min(ng - 2, Math.floor(gj)), fj = gj - j0;
      const r0 = grid[ka * ng + j0]! * (1 - fj) + grid[ka * ng + j0 + 1]! * fj;
      const r1 = grid[(ka + 1) * ng + j0]! * (1 - fj) + grid[(ka + 1) * ng + j0 + 1]! * fj;
      const t0 = y - d, t = t0 + r0 + (r1 - r0) * fu;
      if (t > sMax_) sMax_ = t;
      if (t0 > sMax0_) sMax0_ = t0;
      if (j > 0) {
        // The interval [px, x]: its buried part (trapezoid; a crossing interpolated).
        for (let pass = 0; pass < 2; pass++) {
          const ta = pass ? pt0 : pt, tb = pass ? t0 : t;
          if (ta <= 0 && tb <= 0) continue;
          let l: number, a: number, xm: number, tm: number;
          if (ta >= 0 && tb >= 0) { l = dx; a = (dx * (ta + tb)) / 2; xm = px + dx / 2; tm = (ta + tb) / 2; }
          else {
            const xc = px + (dx * ta) / (ta - tb), tp = Math.max(ta, tb);
            l = ta > 0 ? xc - px : x - xc; a = (l * tp) / 2; xm = ta > 0 ? (px + xc) / 2 : (xc + x) / 2; tm = tp / 3;
          }
          if (pass) { sL0 += l; sA0 += a; continue; }
          sL += l; sA += a;
          const yc = Math.sqrt(Math.max(R * R - xm * xm, 1e-9));
          T += (w * l * xm) / yc;
          Ax += w * a * xm; Ay += w * a * (yc - tm); At += w * a;
        }
      }
      pt = t; pt0 = t0; px = x;
    }
    if (sL > 0) {
      L += w * sL; A += w * sA; Ls += w * sL * s; len = Math.max(len, sL); pen = Math.max(pen, sMax_ * cosG);
      sMin = Math.min(sMin, s - w / 2); sMax = Math.max(sMax, s + w / 2);
      if (d - sMax_ < p.rimRadius) bottom = true;
    }
    if (sL0 > 0) {
      L0 += w * sL0; A0 += w * sA0; Ls0 += w * sL0 * s; len0 = Math.max(len0, sL0); pen0 = Math.max(pen0, sMax0_ * cosG);
      sMin0 = Math.min(sMin0, s - w / 2); sMax0 = Math.max(sMax0, s + w / 2);
      if (d - sMax0_ < p.rimRadius) bottom0 = true;
    }
  }
  const out = (l: number, a: number, ls: number, ln: number, pn: number, lo: number, hi: number, b: boolean): LocalPatch => (l > 0 ? {
    inContact: true, area: l / cosG, volume: a, centroidS: ls / l, centroidD: 0, sMin: lo, sMax: hi, length: ln, penetration: pn, bottomedOut: b,
  } : NO_CONTACT);
  return {
    patch: out(L, A, Ls, len, pen, sMin, sMax, bottom),
    flat: out(L0, A0, Ls0, len0, pen0, sMin0, sMax0, bottom0),
    lean: L > 0 ? T / L : 0,
    x: At > 0 ? Ax / At : 0,
    y: At > 0 ? Ay / At : h0 / cosG,
  };
}

export interface Ground {
  readonly point: Vec3;
  /** Up normal (unit). */
  readonly normal: Vec3;
}

export interface ContactPatch extends LocalPatch {
  /** Wheel inclination to the ground normal, same sense as camber (+ = top outboard), rad. */
  inclination: number;
  /** Height of the wheel center above the ground, mm. */
  centerHeight: number;
  /** Patch centroid in world coordinates (null when not in contact). */
  centroid: Vec3 | null;
  /** Closed outline of the patch on the ground, world coordinates. */
  outline: Vec3[];
}

/** World-space contact patch for a wheel at `center` with outboard unit spin axis `spinAxis`. */
export function contactPatch(center: Vec3, spinAxis: Vec3, ground: Ground, p: TireProfile, outlineSamples = 40): ContactPatch {
  const a = normalize(spinAxis);
  const n = normalize(ground.normal);
  const sinG = dot(n, a);
  const cosG = Math.sqrt(Math.max(1e-12, 1 - sinG * sinG));
  const h0 = dot(n, add(center, scale(ground.point, -1)));
  const local = localPatch(p, h0, sinG);
  const inclination = -Math.asin(Math.max(-1, Math.min(1, sinG)));
  // In-plane "down" direction and rolling direction.
  const u = normalize(addScaled(scale(n, -1), a, sinG));
  const t = cross(a, u);
  const at = (s: number, dist: number) => addScaled(addScaled(center, a, s), u, dist);
  if (!local.inContact) return { ...local, inclination, centerHeight: h0, centroid: null, outline: [] };
  const left: Vec3[] = [];
  const right: Vec3[] = [];
  for (let i = 0; i <= outlineSamples; i++) {
    const s = local.sMin + ((local.sMax - local.sMin) * i) / outlineSamples;
    const ds = (h0 + s * sinG) / cosG;
    const halfL = chord(sliceRadius(p, s), ds) / 2;
    const m = at(s, ds);
    left.push(addScaled(m, t, halfL));
    right.push(addScaled(m, t, -halfL));
  }
  const outline = [...left, ...right.reverse(), left[0]!];
  return { ...local, inclination, centerHeight: h0, centroid: at(local.centroidS, local.centroidD), outline };
}

/**
 * Area-weighted sample points over the contact patch (world coordinates), for integrals such as
 * the parking scrub torque. Weights sum to the patch area.
 */
export function patchSamples(
  center: Vec3, spinAxis: Vec3, ground: Ground, p: TireProfile, nS = 40, nT = 16,
): { points: Vec3[]; weights: number[] } {
  const a = normalize(spinAxis);
  const n = normalize(ground.normal);
  const sinG = dot(n, a);
  const cosG = Math.sqrt(Math.max(1e-12, 1 - sinG * sinG));
  const h0 = dot(n, add(center, scale(ground.point, -1)));
  const local = localPatch(p, h0, sinG);
  const points: Vec3[] = [];
  const weights: number[] = [];
  if (!local.inContact) return { points, weights };
  const u = normalize(addScaled(scale(n, -1), a, sinG));
  const t = cross(a, u);
  const ds = (local.sMax - local.sMin) / nS;
  for (let i = 0; i < nS; i++) {
    const s = local.sMin + (i + 0.5) * ds;
    const d = (h0 + s * sinG) / cosG;
    const L = chord(sliceRadius(p, s), d);
    if (L <= 0) continue;
    const m = addScaled(addScaled(center, a, s), u, d);
    for (let j = 0; j < nT; j++) {
      const v = -L / 2 + ((j + 0.5) * L) / nT;
      points.push(addScaled(m, t, v));
      weights.push(((L / nT) * ds) / cosG);
    }
  }
  return { points, weights };
}

/** Air volume of the tire (annulus between rim and tread, following the shoulder profile), mm³. */
export function airVolume(p: TireProfile): number {
  const key = `${p.radius},${p.width},${p.shoulderRadius},${p.rimRadius}`;
  const hit = AIR_VOLUMES.get(key);
  if (hit !== undefined) return hit;
  const v = computeAirVolume(p);
  if (AIR_VOLUMES.size > 64) AIR_VOLUMES.delete(AIR_VOLUMES.keys().next().value!);
  AIR_VOLUMES.set(key, v);
  return v;
}

/** Air volumes by profile (a tire force needs it every call; a profile has few distinct values). */
const AIR_VOLUMES = new Map<string, number>();

function computeAirVolume(p: TireProfile): number {
  const half = p.width / 2;
  const re = effectiveShoulder(p);
  const pieces: [number, number][] = [[-half, -(half - re)], [-(half - re), half - re], [half - re, half]];
  let v = 0;
  for (const [a, b] of pieces) {
    if (!(b > a)) continue;
    v += integrateCosineMap(a, b, 1, (s, out) => {
      const R = sliceRadius(p, s);
      out[0] = Math.PI * Math.max(0, R * R - p.rimRadius * p.rimRadius);
    })[0]!;
  }
  return v;
}
