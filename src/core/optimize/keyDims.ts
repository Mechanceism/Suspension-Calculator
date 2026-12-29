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
import { call, engine } from '../../sim/engine';
import type { DoubleWishboneGeometry } from '../suspension/doubleWishbone';
import type { HardpointId, Variable } from './corner';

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

/** A frame-width group: the frame points it moves, and the arm they are the pivots of (its mounted points follow). */
export interface FrameGroup { points: HardpointId[]; arm: 'uca' | 'lca' | null }

/** The lower and upper frame-width groups of a design (null where it has none). */
export const frameGroups: (g: DoubleWishboneGeometry) => { lower: FrameGroup | null; upper: FrameGroup | null } = engine('frameGroups');

/** Which dimensions a design offers. */
export const offeredDims: (g: DoubleWishboneGeometry) => KeyDim[] = engine('offeredDims');

/** A geometry dimension's value (mm): per corner, or ×2 (left to right) when mirrored. NaN where the design has none. */
export const geometryDimValue: (g: DoubleWishboneGeometry, d: KeyDim, mirror?: boolean) => number = engine('geometryDimValue');

/**
 * The x moves (mm, corner frame) the geometry dimension variables among `vars` make at `x`, from the base
 * geometry `g` (each variable's change from its value in `g`). Summed per point; the caller adds them to the
 * points (after the point variables).
 */
export const dimensionMoves = (g: DoubleWishboneGeometry, vars: Variable[], x: number[]): Map<HardpointId, number> => new Map(call<[HardpointId, number][]>('dimensionMoves', [g, vars, x]));
