/**
 * Dimension variables (round 9, K2): one number the optimizer moves that moves a group of points together, so a
 * design can be searched in the terms people decide it in — frame width, track, wheelbase, ground clearance.
 *
 * - **Frame width, lower / upper** (per design): the lateral position of the frame's arm pivots (corner frame x,
 *   + outboard). Lower: the lower arm's (link's, leaf hanger's) frame mounts; upper: the upper arm's, or the
 *   strut / spring top where there is no upper arm. The value is their mean x — per corner, or the whole
 *   left-to-right distance (2x) when the design is mirrored to the other side (`mirror`). Moving it moves those
 *   points in x by the same amount; points mounted on that arm (the damper's or pushrod's lower mount) keep
 *   their share of the way along it, so the arm gets longer or shorter.
 * - **Upper linked to lower**: the upper frame width = lower + offset (offset 0 = *same as*). The offset is
 *   fixed (`link` on the lower variable) or a variable of its own (`frameOffset`).
 * - **Track** (independent designs): the wheel and everything on the upright move in x (half track per corner,
 *   or the whole track when mirrored); arm-mounted points keep their share along the arm; frame points stay.
 * - **Wheelbase** and **ground clearance** are the whole car's (problemAt, vehicle.ts): the wheelbase with the
 *   CG at the same share of it; ground clearance = the lower axle's ride height (frame bottom above ground) with
 *   the rake (front − rear) kept.
 */
import type { DoubleWishboneGeometry } from '../suspension/doubleWishbone';
import { isBeam } from '../suspension/doubleWishbone';
import type { HardpointId, Variable } from './corner';
import type { Vec3 } from '../math/vec3';

export const KEY_DIMS = ['frameLower', 'frameUpper', 'frameOffset', 'track', 'wheelbase', 'groundClearance'] as const;
export type KeyDim = (typeof KEY_DIMS)[number];
/** The dimensions in words. */
export const DIM_LABEL: Record<KeyDim, string> = {
  frameLower: 'Frame width, lower', frameUpper: 'Frame width, upper', frameOffset: 'Upper frame offset from lower',
  track: 'Track (hub to hub)', wheelbase: 'Wheelbase', groundClearance: 'Ground clearance (frame bottom)',
};
export const dimPoint = (d: KeyDim) => `dim:${d}` as const;
export const keyDimOf = (point: string): KeyDim | null => {
  if (!point.startsWith('dim:')) return null;
  const d = point.slice(4);
  return (KEY_DIMS as readonly string[]).includes(d) ? (d as KeyDim) : null;
};
/** Dimensions of a design's geometry (the rest are the whole car's). */
export const GEOMETRY_DIMS: readonly KeyDim[] = ['frameLower', 'frameUpper', 'frameOffset', 'track'];

const at = (g: DoubleWishboneGeometry, id: HardpointId): Vec3 | undefined => {
  switch (id) {
    case 'ucaFwd': return g.uca.fwd; case 'ucaAft': return g.uca.aft; case 'ucaOut': return g.uca.out; case 'ucaOut2': return g.uca.out2;
    case 'lcaFwd': return g.lca.fwd; case 'lcaAft': return g.lca.aft; case 'lcaOut': return g.lca.out; case 'lcaOut2': return g.lca.out2;
    case 'trOuter': return g.tieRod.outer; case 'wheelCenter': return g.wheel.center;
    case 'damperChassis': return g.damper?.chassis; case 'damperArm': return g.damper?.armPoint;
    case 'pushrodLower': return g.rocker?.pushrodLower;
    default: return undefined;
  }
};

/** A frame-width group: the frame points it moves, and the arm they are the pivots of (its mounted points follow). */
export interface FrameGroup { points: HardpointId[]; arm: 'uca' | 'lca' | null }

/** The lower and upper frame-width groups of a design (null where it has none). */
export function frameGroups(g: DoubleWishboneGeometry): { lower: FrameGroup | null; upper: FrameGroup | null } {
  const k = g.kind ?? 'doubleWishbone';
  const has = (ids: HardpointId[]) => ids.filter((id) => at(g, id) && Number.isFinite(at(g, id)!.x));
  const grp = (ids: HardpointId[], arm: FrameGroup['arm']): FrameGroup | null => { const p = has(ids); return p.length ? { points: p, arm } : null; };
  switch (k) {
    case 'doubleWishbone':
    case 'multilink':
      return { lower: grp(['lcaFwd', 'lcaAft'], 'lca'), upper: grp(['ucaFwd', 'ucaAft'], 'uca') };
    case 'macpherson':
    case 'singleArm':
    case 'beamLeaf':
      return { lower: grp(['lcaFwd', 'lcaAft'], 'lca'), upper: grp(['damperChassis'], null) };
    case 'twistBeam':
      return { lower: grp(['lcaFwd'], 'lca'), upper: grp(['damperChassis'], null) };
    case 'beam4':
    case 'beam3':
    case 'beamWatts':
      return { lower: grp(['lcaFwd'], 'lca'), upper: grp(['ucaFwd'], 'uca') };
    default:
      return { lower: null, upper: null };
  }
}

/** Whether the design's track can be a variable (independent suspensions: the wheel on its own upright). */
export const hasTrack = (g: DoubleWishboneGeometry) => {
  const k = g.kind ?? 'doubleWishbone';
  return !isBeam(k) && k !== 'rigid' && k !== 'custom';
};

/** Which dimensions a design offers. */
export function offeredDims(g: DoubleWishboneGeometry): KeyDim[] {
  const f = frameGroups(g);
  return [...(f.lower ? ['frameLower' as const] : []), ...(f.upper ? ['frameUpper' as const] : []), ...(f.lower && f.upper ? ['frameOffset' as const] : []), ...(hasTrack(g) ? ['track' as const] : [])];
}

const meanX = (g: DoubleWishboneGeometry, ids: HardpointId[]) => ids.reduce((a, id) => a + at(g, id)!.x, 0) / ids.length;

/** A geometry dimension's value (mm): per corner, or ×2 (left to right) when mirrored. NaN where the design has none. */
export function geometryDimValue(g: DoubleWishboneGeometry, d: KeyDim, mirror = false): number {
  const m = mirror ? 2 : 1;
  const f = frameGroups(g);
  switch (d) {
    case 'frameLower': return f.lower ? m * meanX(g, f.lower.points) : NaN;
    case 'frameUpper': return f.upper ? m * meanX(g, f.upper.points) : NaN;
    case 'frameOffset': return f.lower && f.upper ? m * (meanX(g, f.upper.points) - meanX(g, f.lower.points)) : NaN;
    case 'track': return hasTrack(g) ? m * g.wheel.center.x : NaN;
    default: return NaN;
  }
}

/** Points mounted on an arm (the damper's / pushrod's lower mount) and their share of the way from its pivots (0) to its outer end (1), in x. */
function armMounted(g: DoubleWishboneGeometry, arm: 'uca' | 'lca'): { id: HardpointId; share: number }[] {
  const a = arm === 'uca' ? g.uca : g.lca;
  if (!a?.out) return [];
  const xp = a.aft && Number.isFinite(a.aft.x) ? (a.fwd.x + a.aft.x) / 2 : a.fwd.x;
  const span = a.out.x - xp;
  const out: { id: HardpointId; share: number }[] = [];
  const add = (id: HardpointId, p: Vec3 | undefined) => { if (p) out.push({ id, share: Math.abs(span) > 1 ? (p.x - xp) / span : 0.5 }); };
  if (g.damper && g.damper.arm === arm) add('damperArm', g.damper.armPoint);
  if (g.rocker && g.rocker.pushrodBody === arm) add('pushrodLower', g.rocker.pushrodLower);
  return out;
}

/** The upright's points (they move with the wheel when the track changes). */
function uprightPoints(g: DoubleWishboneGeometry): HardpointId[] {
  const ids: HardpointId[] = ['wheelCenter', 'ucaOut', 'lcaOut', 'trOuter'];
  if (g.uca.out2) ids.push('ucaOut2');
  if (g.lca.out2) ids.push('lcaOut2');
  if (g.damper?.arm === 'upright') ids.push('damperArm');
  if (g.rocker?.pushrodBody === 'upright') ids.push('pushrodLower');
  return ids.filter((id) => at(g, id));
}

/**
 * The x moves (mm, corner frame) the geometry dimension variables among `vars` make at `x`, from the base
 * geometry `g` (each variable's change from its value in `g`). Summed per point; the caller adds them to the
 * points (after the point variables).
 */
export function dimensionMoves(g: DoubleWishboneGeometry, vars: Variable[], x: number[]): Map<HardpointId, number> {
  const moves = new Map<HardpointId, number>();
  const add = (id: HardpointId, dx: number) => { if (dx) moves.set(id, (moves.get(id) ?? 0) + dx); };
  const idx = (d: KeyDim) => vars.findIndex((v) => v.point === dimPoint(d));
  const iL = idx('frameLower'), iU = idx('frameUpper'), iO = idx('frameOffset'), iT = idx('track');
  if (iL < 0 && iU < 0 && iO < 0 && iT < 0) return moves;
  const f = frameGroups(g);
  const per = (i: number) => (vars[i]!.mirror ? 2 : 1);
  const moveFrame = (grp: FrameGroup | null, d: number) => {
    if (!grp || !d) return;
    for (const id of grp.points) add(id, d);
    if (grp.arm) for (const m of armMounted(g, grp.arm)) add(m.id, d * (1 - m.share));
  };
  const L0 = (i: number) => geometryDimValue(g, 'frameLower', !!vars[i]?.mirror);
  if (iL >= 0) moveFrame(f.lower, (x[iL]! - L0(iL)) / per(iL));
  // The upper: linked to the lower (lower + offset), or its own.
  const linked = iO >= 0 || (iL >= 0 && vars[iL]!.link !== undefined);
  if (linked && f.upper) {
    const ref = iO >= 0 ? iO : iL;
    const L = iL >= 0 ? x[iL]! : L0(ref);
    const O = iO >= 0 ? x[iO]! : vars[iL]!.link!;
    moveFrame(f.upper, (L + O - geometryDimValue(g, 'frameUpper', !!vars[ref]!.mirror)) / per(ref));
  } else if (iU >= 0) moveFrame(f.upper, (x[iU]! - geometryDimValue(g, 'frameUpper', !!vars[iU]!.mirror)) / per(iU));
  if (iT >= 0 && hasTrack(g)) {
    const d = (x[iT]! - geometryDimValue(g, 'track', !!vars[iT]!.mirror)) / per(iT);
    if (d) {
      for (const id of uprightPoints(g)) add(id, d);
      for (const arm of ['uca', 'lca'] as const) for (const m of armMounted(g, arm)) if (!uprightPoints(g).includes(m.id)) add(m.id, d * m.share);
    }
  }
  return moves;
}

/** The frame points a geometry dimension moves (for the packaging check: the frame pivots against the tire). */
export function framePointsOf(g: DoubleWishboneGeometry, d: KeyDim): HardpointId[] {
  const f = frameGroups(g);
  return d === 'frameLower' ? f.lower?.points ?? [] : d === 'frameUpper' || d === 'frameOffset' ? f.upper?.points ?? [] : [];
}
