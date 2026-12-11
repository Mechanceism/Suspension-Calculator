/**
 * Dimension variables in the app (round 9, K2; the math in src/core/optimize/keyDims.ts). Each key dimension is
 * Known (locked: nothing moves it), Find (free for the vehicle / Tests optimizer within a min–max: a range key in
 * the vehicle optimizer's free values) or Not sure (neither: left as it is, the points under it free or not as
 * they are). The upper frame width can instead be linked to the lower: the same, or an offset from it (the offset
 * itself Known or Find). Everything is stored where the rest is — locks, the free ranges — plus the links.
 */
import { CORNER_IDS, isLeft, type CornerId } from '../core/vehicle/vehicle';
import { DIM_LABEL, KEY_DIMS, dimensionMoves, dimPoint, geometryDimValue, offeredDims, frameGroups, type KeyDim } from '../core/optimize/keyDims';
import { getPoint } from '../core/optimize/corner';
import { lockKeys } from './locks';
import { STATE_KEY } from './anchors';
import { mergedCorners, rootOf, toGeometry, type AppState, type Field, type CornerLinks, type PointKey } from './store';

export { DIM_LABEL };

const KEY_OF = Object.fromEntries(Object.entries(STATE_KEY).map(([k, id]) => [id, k])) as Record<string, PointKey>;

export const DIM_HINT: Record<KeyDim, string> = {
  frameLower: 'Where the frame’s lower arm pivots sit across the car (their mean). Moving it moves the pivots in or out together; the arms get longer or shorter.',
  frameUpper: 'Where the frame’s upper arm pivots sit across the car (MacPherson, twist beam, leaf spring: the strut / spring top).',
  frameOffset: 'Upper frame width − lower (negative: the upper is narrower).',
  track: 'Wheel center to wheel center. Moving it moves the wheel and upright out or in; the frame stays, so the arms get longer or shorter.',
  wheelbase: 'Front axle to rear axle. The CG stays at the same share of it, so the weight split doesn’t change.',
  groundClearance: 'The frame bottom above the ground at rest at the lower axle (the ride height; the rake between the axles is kept). The springs’ preload is fitted to it.',
};
/** The whole car's dimensions (on the front design's key). */
export const CAR_DIMS: readonly KeyDim[] = ['wheelbase', 'groundClearance'];
export const DIM_DEFAULT_SPAN: Record<KeyDim, number> = { frameLower: 50, frameUpper: 50, frameOffset: 30, track: 50, wheelbase: 100, groundClearance: 25 };

/** The free-range key of a dimension variable: `FL.dim.frameLower` (the car's on FL). */
export const dimRangeKey = (root: CornerId, d: KeyDim) => `${CAR_DIMS.includes(d) ? 'FL' : root}.dim.${d}`;
export function parseDimRangeKey(key: string): { root: CornerId; dim: KeyDim } | null {
  const [root, mid, d] = key.split('.');
  return (CORNER_IDS as string[]).includes(root!) && mid === 'dim' && (KEY_DIMS as readonly string[]).includes(d ?? '') ? { root: root as CornerId, dim: d as KeyDim } : null;
}
/** The lock (Known) of a dimension: wheelbase and track use the existing ones (the wheel centers' X / the wheelbase). */
export const dimLockKey = (root: CornerId, d: KeyDim) =>
  d === 'wheelbase' ? 'vehicle.wheelbase' : d === 'groundClearance' ? 'vehicle.groundClearance' : d === 'track' ? lockKeys.point(root, 'wheelCenter', 0) : `${root}.dim.${d}`;

export type FrameLink = { kind: 'same' | 'offset'; offset: Field };
export type DimState = 'known' | 'find' | 'unsure' | 'linked';

/** A design is mirrored when a corner on the other side uses it: its widths are then left-to-right distances. */
export const isMirrored = (links: CornerLinks, root: CornerId) => CORNER_IDS.some((id) => rootOf(id, links) === root && isLeft(id) !== isLeft(root));

type S = Pick<AppState, 'locks' | 'vehicleOptimizer' | 'frameLinks' | 'links'>;
export function dimState(s: S, root: CornerId, d: KeyDim): DimState {
  if (d === 'frameUpper' && s.frameLinks[root]) return 'linked';
  if (s.locks[dimLockKey(root, d)]) return 'known';
  return s.vehicleOptimizer.ranges[dimRangeKey(root, d)] ? 'find' : 'unsure';
}

/** The dimensions a design offers (its own; the car's are offered once, on the front design). */
export function dimsOf(s: AppState, root: CornerId): KeyDim[] {
  const own = offeredDims(toGeometry(mergedCorners(s)[root].geom)).filter((d) => d !== 'frameOffset');
  return [...own, ...(root === rootOf('FL', s.links) ? CAR_DIMS : [])];
}

/** The design ride heights or the set ones (for ground clearance); `design` from designRideHeight. */
export function rideNow(s: Pick<AppState, 'rideHeight'>, design: { front: number; rear: number } | null) {
  return s.rideHeight.on ? { front: s.rideHeight.front.value, rear: s.rideHeight.rear.value } : design;
}

/** A dimension's value now (mm). */
export function dimValueNow(s: AppState, root: CornerId, d: KeyDim, design?: { front: number; rear: number } | null): number {
  if (d === 'wheelbase') return s.vehicle.wheelbase.value;
  if (d === 'groundClearance') { const r = rideNow(s, design ?? null); return r ? Math.min(r.front, r.rear) : NaN; }
  return geometryDimValue(toGeometry(mergedCorners(s)[root].geom), d, isMirrored(s.links, root));
}

/** The default Find range: ± a span about the value now. */
export function dimDefaultRange(value: number, d: KeyDim): { lo: Field; hi: Field } {
  const r = (x: number) => Number(x.toFixed(1));
  const lo = r(value - DIM_DEFAULT_SPAN[d]), hi = r(value + DIM_DEFAULT_SPAN[d]);
  return { lo: { text: String(lo), value: lo }, hi: { text: String(hi), value: hi } };
}

/**
 * The store changes for a dimension's state: Known locks it (and drops its range), Find frees it with a range
 * (and unlocks it), Not sure does neither. (The upper frame width's link is set with `setFrameLink`.)
 */
export function dimStatePatch(s: AppState, root: CornerId, d: KeyDim, state: Exclude<DimState, 'linked'>, value: number) {
  const key = dimRangeKey(root, d), lock = dimLockKey(root, d);
  const { [key]: _drop, ...rest } = s.vehicleOptimizer.ranges; void _drop;
  const ranges = state === 'find' ? { ...rest, [key]: s.vehicleOptimizer.ranges[key] ?? dimDefaultRange(value, d) } : rest;
  const locks = { ...s.locks };
  if (state === 'known') locks[lock] = true; else delete locks[lock];
  return { vehicleOptimizer: { ...s.vehicleOptimizer, ranges }, locks };
}

/**
 * The point moves that set a design's geometry dimension to a value (mm, its own terms; `link`: the lower's
 * moves carry the upper along at this offset) — the store updates for setDesignPoints.
 */
export function dimSetMoves(s: AppState, root: CornerId, d: KeyDim, value: number, link?: number): { key: PointKey; axis: 0; value: number }[] {
  const g = toGeometry(mergedCorners(s)[root].geom);
  const mirror = isMirrored(s.links, root);
  const vars = [{ point: dimPoint(d), axis: 0 as const, lo: value, hi: value, mirror, ...(link !== undefined ? { link } : {}) }];
  const moves = dimensionMoves(g, vars, [value]);
  return [...moves].filter(([id]) => KEY_OF[id]).map(([id, dx]) => ({ key: KEY_OF[id]!, axis: 0 as const, value: getPoint(g, id)!.x + dx }));
}
/** The link's offset as a number (same: 0). */
export const linkOffset = (link: FrameLink) => (link.kind === 'same' ? 0 : link.offset.value);

/** The upper frame width a link gives (mm): the lower's + the offset. */
export function linkedUpper(s: AppState, root: CornerId, link: FrameLink) {
  return dimValueNow(s, root, 'frameLower') + linkOffset(link);
}

/** Does this design's upper frame group exist (a link can be set)? */
export const canLink = (s: AppState, root: CornerId) => { const f = frameGroups(toGeometry(mergedCorners(s)[root].geom)); return !!(f.lower && f.upper); };
