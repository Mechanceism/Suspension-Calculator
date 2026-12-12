/**
 * The frame bottom of the design in the app (round 9, K1): the core's frame rail (core/vehicle/frame.ts) from the
 * corners as they are now.
 */
import { CORNER_IDS, type CornerId } from '../core/vehicle/vehicle';
import type { DoubleWishboneGeometry } from '../core/suspension/doubleWishbone';
import { frameRail, lowestPart, type FrameRail } from '../core/vehicle/frame';
import { mergedCorners, rootOf, toGeometry, type DesignState } from './store';

/** The roots and geometries of the design's corners. */
export function designGeometries(d: DesignState): { roots: Record<CornerId, CornerId>; geoms: Partial<Record<CornerId, DoubleWishboneGeometry>> } {
  const all = mergedCorners(d);
  const roots = Object.fromEntries(CORNER_IDS.map((id) => [id, rootOf(id, d.links)])) as Record<CornerId, CornerId>;
  const geoms: Partial<Record<CornerId, DoubleWishboneGeometry>> = {};
  for (const id of CORNER_IDS) if (!geoms[roots[id]]) geoms[roots[id]] = toGeometry(all[roots[id]].geom);
  return { roots, geoms };
}

/** The design's frame rail (frame offset included), or null when no corner has a frame mount. */
export function designFrameRail(d: DesignState, offset = d.rideHeight.offset?.value ?? 0): FrameRail | null {
  try {
    const { roots, geoms } = designGeometries(d);
    return frameRail({ roots, wheelbase: d.vehicle.wheelbase.value, frameOffset: offset }, geoms);
  } catch { return null; }
}

/** The lowest moving suspension part of the design (vehicle frame, design position). */
export function designLowestPart(d: DesignState) {
  try {
    const { roots, geoms } = designGeometries(d);
    return lowestPart({ roots, wheelbase: d.vehicle.wheelbase.value }, geoms);
  } catch { return null; }
}
