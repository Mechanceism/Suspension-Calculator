/** Round 47: a corner's geometry tuned — caster, trail, side-view pivot tilt, pivot heights (src/app/carProfiles.ts, src/examples/sampleLayouts.ts). */
import { vec3, type Vec3 } from '../math/vec3';
import type { DoubleWishboneGeometry } from './doubleWishbone';

/**
 * Round 47 (the user: "check all the characteristics of the presets … make them more realistic"): the sample layouts
 * have the kingpin upright in side view (no caster, no trail) and level pivots (no anti-dive or anti-squat), which a real
 * car of each class has. Applied in the car's own frame (mm, degrees), after the layout is scaled to it.
 */
export interface AxleTune {
  /** Caster (°): the upright — its outer joints, the tie rod's outer end, what is mounted on it — turned in side view about the wheel centre, its top back. */
  caster?: number;
  /** The upright's joints moved forward along the car (mm): more mechanical trail (less: back). */
  trail?: number;
  /** Each arm's inner pivot axis tilted in side view (°, its front end up): anti-dive in front, anti-squat behind. */
  tilt?: number;
  /** The lower / upper arm's inner pivots and the tie rod's inner end moved up (mm). */
  lcaIn?: number; ucaIn?: number; tieIn?: number;
  /**
   * Round 47, B11: more kingpin inclination (°): a wishbone's upper ball joint turned inboard about the lower one, in front
   * view (the steering axis' top in; the scrub radius smaller).
   */
  kpi?: number;
}

/** The geometry with a tune applied (see AxleTune). */
export function tuneGeometry(g: DoubleWishboneGeometry, t: AxleTune | undefined): DoubleWishboneGeometry {
  if (!t) return g;
  const c = g.wheel.center, th = ((t.caster ?? 0) * Math.PI) / 180, dz = t.trail ?? 0;
  // (Top back: a point above the centre moves to −Z.)
  const up = (p: Vec3): Vec3 => {
    const y = p.y - c.y, z = p.z - c.z;
    return vec3(p.x, c.y + y * Math.cos(th) + z * Math.sin(th), c.z + z * Math.cos(th) - y * Math.sin(th) + dz);
  };
  const tan = Math.tan(((t.tilt ?? 0) * Math.PI) / 180);
  const arm = (a: DoubleWishboneGeometry['uca'], dy: number, upright: boolean): DoubleWishboneGeometry['uca'] => {
    const mz = (a.fwd.z + a.aft.z) / 2;
    const pv = (p: Vec3) => vec3(p.x, p.y + dy + (p.z - mz) * tan, p.z);
    return { ...a, fwd: pv(a.fwd), aft: pv(a.aft), out: upright ? up(a.out) : a.out, ...(a.out2 ? { out2: upright ? up(a.out2) : a.out2 } : {}) };
  };
  const kind = g.kind ?? 'doubleWishbone';
  // (The upright's points: a wishbone's or a strut's; a MacPherson strut's top turns with it — it is the steering axis' top.)
  const upright = kind === 'doubleWishbone' || kind === 'macpherson' || kind === 'multilink';
  const mac = kind === 'macpherson';
  const tieIn = t.tieIn ?? 0;
  // (The kingpin: the upper ball joint about the lower one, top inboard — −x on the left corner these are drawn as.)
  const lca = arm(g.lca, t.lcaIn ?? 0, upright);
  const k = kind === 'doubleWishbone' ? ((t.kpi ?? 0) * Math.PI) / 180 : 0;
  const lean = (p: Vec3): Vec3 => {
    const o = lca.out, dx = p.x - o.x, dy = p.y - o.y;
    return vec3(o.x + dx * Math.cos(k) - dy * Math.sin(k), o.y + dx * Math.sin(k) + dy * Math.cos(k), p.z);
  };
  const uca0 = arm(g.uca, t.ucaIn ?? 0, upright);
  const uca = k ? { ...uca0, out: lean(uca0.out), ...(uca0.out2 ? { out2: lean(uca0.out2) } : {}) } : uca0;
  return {
    ...g,
    uca,
    lca,
    tieRod: { inner: vec3(g.tieRod.inner.x, g.tieRod.inner.y + tieIn, g.tieRod.inner.z), outer: upright ? up(g.tieRod.outer) : g.tieRod.outer },
    ...(g.damper ? { damper: { ...g.damper, chassis: mac ? up(g.damper.chassis) : g.damper.chassis, armPoint: upright && g.damper.arm === 'upright' ? up(g.damper.armPoint) : g.damper.armPoint } } : {}),
    ...(g.rocker ? { rocker: { ...g.rocker, pushrodLower: upright && g.rocker.pushrodBody === 'upright' ? up(g.rocker.pushrodLower) : g.rocker.pushrodLower } } : {}),
  };
}
