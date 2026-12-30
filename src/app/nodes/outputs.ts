/**
 * Round 24, Y3: the characteristics the node view shows on the nodes that set them, and how much each of a design's
 * points moves each one (its sensitivity, shown on hover). All at the design position: travel 0, straight ahead, the
 * corner's own kinematics (as the Corner results with no load), so they don't depend on the motion bar.
 */
import { toGeometry, resolvedCorner, type DesignState, type EditableGeometry, type PointKey, type Axle } from '../store';
import { DoubleWishbone, type CornerState } from '../../core/suspension/doubleWishbone';
import { characteristics, deg } from '../../core/suspension/characteristics';
import { springLength, secondLength, secondForceAt } from '../../core/suspension/spring';
import type { CornerId } from '../../core/vehicle/vehicle';

export type OutputKey = 'kpi' | 'caster' | 'scrub' | 'trail' | 'camberGain' | 'bumpSteer' | 'rcHeight' | 'rcMigration' | 'motionRatio' | 'wheelRate';

export const OUTPUT_META: Record<OutputKey, { label: string; unit: string; digits: number; hint: string }> = {
  kpi: { label: 'KPI', unit: '°', digits: 2, hint: 'Kingpin inclination, + = top inboard' },
  caster: { label: 'Caster', unit: '°', digits: 2, hint: '+ = top rearward' },
  scrub: { label: 'Scrub radius', unit: 'mm', digits: 1, hint: '+ = the steering axis meets the ground inboard of the contact patch' },
  trail: { label: 'Mechanical trail', unit: 'mm', digits: 1, hint: '+ = the steering axis meets the ground ahead of the contact patch' },
  camberGain: { label: 'Camber gain', unit: '°/mm', digits: 4, hint: 'Camber change per mm of bump' },
  bumpSteer: { label: 'Bump steer', unit: '°/mm', digits: 4, hint: 'Toe change per mm of bump (+ = in)' },
  rcHeight: { label: 'Roll center height', unit: 'mm', digits: 1, hint: 'Above the ground, with the opposite corner mirrored' },
  rcMigration: { label: 'Roll center migration', unit: 'mm/mm', digits: 2, hint: 'Roll center height change per mm of heave' },
  motionRatio: { label: 'Motion ratio', unit: '', digits: 3, hint: 'Spring mm per wheel mm' },
  wheelRate: { label: 'Wheel rate', unit: 'N/mm', digits: 1, hint: 'Spring rate × motion ratio² (the spring alone)' },
};

export type DesignOutputs = Partial<Record<OutputKey, number>>;

/** Half the travel step the gains are taken over, mm (as the Corner results). */
const H = 0.5;
const ok = (s: CornerState) => s.solve.status === 'converged';
const put = (out: DesignOutputs, k: OutputKey, v: number | null | undefined) => { if (v !== null && v !== undefined && Number.isFinite(v)) out[k] = v; };

const cache = new Map<string, DesignOutputs | null>();
const remember = <T>(map: Map<string, T>, key: string, v: T) => { if (map.size > 80) map.delete(map.keys().next().value!); map.set(key, v); return v; };

/** A corner design's characteristics at the design position (null: its linkage can't hold the wheel there). */
export function outputsOf(g: EditableGeometry, springRate: number): DesignOutputs | null {
  const key = JSON.stringify([g, springRate]);
  if (cache.has(key)) return cache.get(key)!;
  let out: DesignOutputs | null = null;
  try {
    const corner = new DoubleWishbone(toGeometry(g));
    const st = corner.design();
    if (ok(st)) {
      out = {};
      const c = characteristics(st);
      put(out, 'kpi', deg(c.kpi)); put(out, 'caster', deg(c.caster));
      put(out, 'scrub', c.scrubRadius); put(out, 'trail', c.mechanicalTrail);
      put(out, 'rcHeight', c.rollCenterHeight);
      const minus = corner.solve({ travel: -H, rack: 0 }, st.poses), plus = corner.solve({ travel: H, rack: 0 }, st.poses);
      if (ok(minus) && ok(plus)) {
        const cm = characteristics(minus), cp = characteristics(plus);
        put(out, 'camberGain', (deg(cp.camber) - deg(cm.camber)) / (2 * H));
        put(out, 'bumpSteer', (deg(cp.toe) - deg(cm.toe)) / (2 * H));
        if (cp.rollCenterHeight !== null && cm.rollCenterHeight !== null) put(out, 'rcMigration', (cp.rollCenterHeight - cm.rollCenterHeight) / (2 * H));
        const lm = springLength(minus), lp = springLength(plus), dy = plus.points.contact.y - minus.points.contact.y;
        if (lm !== null && lp !== null && Math.abs(dy) > 1e-9) {
          const mr = -(lp - lm) / dy;
          put(out, 'motionRatio', mr);
          // (Round 38, step 6: a second spring's as it is there: just touching, half of it.)
          const l1 = secondLength(minus), l2 = secondLength(plus);
          const second = l1 !== null && l2 !== null ? ((secondForceAt(corner.geometry, l2) - secondForceAt(corner.geometry, l1)) / dy) * (-(l2 - l1) / dy) : 0;
          put(out, 'wheelRate', springRate * mr * mr + second);
        }
      }
    }
  } catch { out = null; }
  return remember(cache, key, out);
}

/** A design's characteristics (the design a corner uses). */
export const cornerOutputs = (d: DesignState, id: CornerId) => { const c = resolvedCorner(d, id); return outputsOf(c.geom, c.spring.springRate.value); };

/**
 * An axle's roll stiffness, N·m/°, at the body (≈): the two corners' wheel rates and the anti-roll bar (its rate at
 * the wheel, or a torsion bar by its lever model: rate ÷ arm length²) over the track. The Vehicle results work it out
 * from the whole car in a turn; this is the springs' share as built, so it can be shown on the axle's node.
 */
export function axleRollStiffness(d: DesignState, axle: Axle): number | null {
  const ids: CornerId[] = axle === 'front' ? ['FL', 'FR'] : ['RL', 'RR'];
  const outs = ids.map((id) => cornerOutputs(d, id));
  const half = ids.map((id) => {
    try { const st = new DoubleWishbone(toGeometry(resolvedCorner(d, id).geom)).design(); return ok(st) ? Math.abs(characteristics(st).halfTrack) : null; } catch { return null; }
  });
  if (outs.some((o) => o?.wheelRate === undefined) || half.some((h) => h === null)) return null;
  const kw = (outs[0]!.wheelRate! + outs[1]!.wheelRate!) / 2;
  const t = half[0]! + half[1]!;
  const sh = d.shared[axle];
  const kb = sh.antiRollBar === 'wheelRate' ? sh.arbRate.value
    : sh.antiRollBar === 'torsionBar' && sh.lever.value > 0 ? (sh.barRate.value * 1000 * (180 / Math.PI)) / sh.lever.value ** 2 : 0;
  return ((kw / 2 + kb) * t * t * (Math.PI / 180)) / 1000;
}

export interface Sensitivity { point: PointKey; axis: 0 | 1 | 2; perMm: number }

const sensCache = new Map<string, Partial<Record<OutputKey, Sensitivity[]>> | null>();

/**
 * How much each coordinate of the given points moves each characteristic, per mm (central differences, ±0.5 mm),
 * the largest first. Worked out on hover, once per design.
 */
export function sensitivities(g: EditableGeometry, springRate: number, points: readonly PointKey[]): Partial<Record<OutputKey, Sensitivity[]>> | null {
  const key = JSON.stringify([g, springRate, points]);
  if (sensCache.has(key)) return sensCache.get(key)!;
  const base = outputsOf(g, springRate);
  if (!base) return remember(sensCache, key, null);
  const moved = (k: PointKey, axis: 0 | 1 | 2, by: number): EditableGeometry => {
    const p = g.points[k];
    const f = p[axis];
    const np = [...p] as typeof p;
    np[axis] = { ...f, text: String(f.value + by), value: f.value + by };
    return { ...g, points: { ...g.points, [k]: np } };
  };
  const out: Partial<Record<OutputKey, Sensitivity[]>> = {};
  for (const k of points) {
    for (const axis of [0, 1, 2] as const) {
      const a = outputsOf(moved(k, axis, -H), springRate), b = outputsOf(moved(k, axis, H), springRate);
      if (!a || !b) continue;
      for (const o of Object.keys(base) as OutputKey[]) {
        if (a[o] === undefined || b[o] === undefined) continue;
        const perMm = (b[o]! - a[o]!) / (2 * H);
        if (!Number.isFinite(perMm)) continue;
        (out[o] ??= []).push({ point: k, axis, perMm });
      }
    }
  }
  for (const o of Object.keys(out) as OutputKey[]) out[o]!.sort((p, q) => Math.abs(q.perMm) - Math.abs(p.perMm));
  return remember(sensCache, key, out);
}
