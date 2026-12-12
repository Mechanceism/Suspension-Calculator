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

/** Round 9, K3: how to measure each dimension on a real car (the Key dimensions page). */
export const DIM_MEASURE: Record<KeyDim, string> = {
  frameLower: 'Car on level ground. Find the lower arm’s inner pivots (its front and rear bushes) on both sides. Drop a plumb line from the middle of each bush onto masking tape on the floor and mark it; the width is the distance across the car between the two sides’ marks (take the front and rear bushes’ average). For one corner on its own, measure from the car’s centerline instead.',
  frameUpper: 'As the lower, at the upper arm’s inner pivots. On a strut (MacPherson) or where there is no upper arm, measure across the car between the strut top mounts’ centers (or the spring tops).',
  frameOffset: 'The upper frame width minus the lower (negative when the upper pivots sit closer together).',
  track: 'Wheels straight, car on level ground. Drop a plumb line from each hub’s center (or mark each tire tread’s center line on the floor) and measure across the axle between them. Tread center to tread center and hub to hub agree within a few mm unless there is a lot of camber.',
  wheelbase: 'Wheels straight. Drop a plumb line from the front and rear hub centers on one side, mark the floor, and measure between the marks. Do both sides and take the average (they often differ by a few mm).',
  groundClearance: 'Car at rest on level ground, loaded as it usually is (driver aboard, or the same weight). Measure from the ground up to the frame’s lowest point near the lower axle. The app keeps the difference between the front and rear ride heights (the rake) as it is.',
};

export interface DimItem { root: CornerId; d: KeyDim; key: string }

/** Every key dimension the car offers: each design's own (frame widths, track), then the whole car's. */
export function allDims(s: AppState): DimItem[] {
  const roots = CORNER_IDS.filter((id) => rootOf(id, s.links) === id);
  return roots.flatMap((root) => dimsOf(s, root).map((d) => ({ root, d, key: dimRangeKey(root, d) })));
}

/** Added to the page: listed by the user, or Known / Find / linked (those are set, so they count anyway). */
export const isAdded = (s: AppState, root: CornerId, d: KeyDim) =>
  s.keyDims.includes(dimRangeKey(root, d)) || dimState(s, root, d) !== 'unsure';

/** The page's status line counts: known, to find, estimated (added but Not sure), linked, not added. */
export function dimCounts(s: AppState) {
  const n = { known: 0, find: 0, estimated: 0, linked: 0, notAdded: 0 };
  for (const { root, d } of allDims(s)) {
    const st = dimState(s, root, d);
    if (st === 'known') n.known++;
    else if (st === 'find') n.find++;
    else if (st === 'linked') n.linked++;
    else if (isAdded(s, root, d)) n.estimated++;
    else n.notAdded++;
  }
  // Round 9, K4: measured key dimensions (Measure tool → Add as key dimension).
  for (const d of s.dimensions) {
    if (!d.key) continue;
    if (d.role === 'find') n.find++;
    else if (d.role === 'watch') n.estimated++;
    else n.known++;
  }
  return n;
}

/** A suggested state for a dimension under a use case, and why. */
export interface DimSuggestion { d: KeyDim; state: 'known' | 'find'; why: string }
type UC = 'track' | 'road' | 'offroad' | 'drift' | 'towing' | 'drag';
const FRAME_FIND: DimSuggestion[] = [
  { d: 'frameLower', state: 'find', why: 'the arm lengths set the camber gain and roll center: let the optimizer place them' },
  { d: 'frameUpper', state: 'find', why: 'with the lower, sets the camber curve' },
];
/** Round 9, K3: which dimensions to add for each use case (and the default, none chosen). */
export const USE_CASE_DIMS: Record<UC | 'none', DimSuggestion[]> = {
  none: [
    { d: 'wheelbase', state: 'known', why: 'usually fixed by the chassis or the rules' },
    { d: 'track', state: 'known', why: 'usually fixed by the chassis, the rules or the width you can have' },
    ...FRAME_FIND,
  ],
  track: [
    { d: 'track', state: 'known', why: 'set by the class rules or the widest you can run' },
    { d: 'wheelbase', state: 'known', why: 'set by the chassis or the rules' },
    { d: 'groundClearance', state: 'find', why: 'as low as the course allows lowers the CG; the optimizer trades it against travel' },
    ...FRAME_FIND,
  ],
  road: [
    { d: 'wheelbase', state: 'known', why: 'set by the body and cabin' },
    { d: 'track', state: 'known', why: 'set by the body width' },
    { d: 'groundClearance', state: 'known', why: 'speed bumps, driveways and snow: pick it and keep it' },
    ...FRAME_FIND,
  ],
  offroad: [
    { d: 'groundClearance', state: 'known', why: 'the obstacles you need to clear' },
    { d: 'wheelbase', state: 'known', why: 'short for tight trails and breakover, long for stability' },
    { d: 'track', state: 'find', why: 'wider is steadier on slopes, narrower fits the trail: let the optimizer weigh it' },
    ...FRAME_FIND,
  ],
  drift: [
    { d: 'track', state: 'known', why: 'set by the body and the wheels you run' },
    { d: 'wheelbase', state: 'known', why: 'set by the chassis' },
    { d: 'groundClearance', state: 'find', why: 'lower helps the transitions; the optimizer keeps enough travel' },
    ...FRAME_FIND,
  ],
  towing: [
    { d: 'wheelbase', state: 'known', why: 'set by the chassis; longer tows steadier' },
    { d: 'track', state: 'known', why: 'set by the body width' },
    { d: 'groundClearance', state: 'known', why: 'the hitch height and loaded sag decide it' },
    ...FRAME_FIND,
  ],
  drag: [
    { d: 'wheelbase', state: 'known', why: 'set by the chassis or the class' },
    { d: 'track', state: 'known', why: 'set by the body and the tires' },
    { d: 'groundClearance', state: 'find', why: 'the launch squat and weight transfer depend on it' },
    ...FRAME_FIND,
  ],
};

/** The points a frame width is measured at (their mean is the width; empty for the other dimensions). */
export function framePointKeys(s: AppState, root: CornerId, d: KeyDim): PointKey[] {
  if (d !== 'frameLower' && d !== 'frameUpper') return [];
  const f = frameGroups(toGeometry(mergedCorners(s)[root].geom));
  return (d === 'frameLower' ? f.lower : f.upper)?.points.map((id) => KEY_OF[id]).filter((k): k is PointKey => !!k) ?? [];
}

/** Short names for the drawing. */
export const DIM_SHORT: Record<KeyDim, string> = {
  frameLower: 'Lower frame', frameUpper: 'Upper frame', frameOffset: 'Offset', track: 'Track', wheelbase: 'Wheelbase', groundClearance: 'Clearance',
};
