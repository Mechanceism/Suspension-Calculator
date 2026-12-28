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
import { engine, engineAsking } from '../../sim/engine';
import { type Vec3, add, scale, dot, cross, normalize, addScaled } from '../math/vec3';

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
export const sliceRadius: (p: TireProfile, s: number) => number = engine('sliceRadius');

const chord = (R: number, d: number) => (Math.abs(d) >= R ? 0 : 2 * Math.sqrt(R * R - d * d));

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

/**
 * Patch in tire-local terms.
 * @param h0   height of the wheel center above the ground plane (along the ground normal), mm
 * @param tilt n·a = sin γ: the axle's component along the ground normal (0 = axle parallel to ground)
 * @param sampled also sample the patch length, penetration and bottoming (false: those stay 0 / false)
 */
export const localPatch: (p: TireProfile, h0: number, tilt: number, sampled?: boolean) => LocalPatch = engine('localPatch');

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
export const roadPatch: (p: TireProfile, h0: number, tilt: number, rise: (s: number, x: number, d: number) => number, up: number, step?: number) => RoadPatch = engineAsking('roadPatch');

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
export const patchSamples: (center: Vec3, spinAxis: Vec3, ground: Ground, p: TireProfile, nS?: number, nT?: number) => { points: Vec3[]; weights: number[] } = engine('patchSamples');

/** Air volume of the tire (annulus between rim and tread, following the shoulder profile), mm³. */
export const airVolume: (p: TireProfile) => number = engine('airVolume');
