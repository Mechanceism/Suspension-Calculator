/**
 * Road surface for test segments: a seeded random height map (rough / lumpy road) plus placed bumps and
 * potholes. Heights are in mm, positions in m: s along the segment (from its start), y across the road
 * (+ = left of the car's center line).
 *
 * Height map: smooth value noise (3 octaves) of feature size `scale`, limited to rough patches by a
 * second, coarser noise (`coverage` = share of the road that is rough), times `maxHeight`. The same seed
 * always gives the same road.
 */
import { engine } from '../../sim/engine';
import type { CornerId } from '../vehicle/vehicle';

export interface RoughSurface {
  seed: number;
  /** Largest bump height / pothole depth, mm. */
  maxHeight: number;
  /** Typical bump size and spacing, m (smaller = more, closer bumps). */
  scale: number;
  /** Share of the road that is rough, 0–1. */
  coverage: number;
}

export interface RoadFeature {
  kind: 'bump' | 'pothole';
  /** Start, m from the segment start. */
  at: number;
  /** Length along the road, m. */
  length: number;
  /** Height (bump) or depth (pothole), mm (positive). */
  height: number;
  /** Which wheel track it is under. */
  side: 'left' | 'right' | 'both';
}

/** Rough-surface height, mm, at (s, y) in m. */
export const roughHeight: (r: RoughSurface, s: number, y: number) => number = engine('roughHeight');

/** Height of placed features at (s, y), mm. */
export const featureHeight: (fs: RoadFeature[], s: number, y: number) => number = engine('featureHeight');

export interface RoadSpec { rough?: RoughSurface | null; features?: RoadFeature[] }

/** The road's height at (s, y), mm: its rough surface and its bumps / potholes. */
export const roadHeight: (r: RoadSpec, s: number, y: number) => number = engine('roadHeight');
/** … at many places at once. */
export const roadHeights: (r: RoadSpec, at: (readonly [number, number])[]) => number[] = engine('roadHeights');

/**
 * Ground height under each wheel with the front axle at s (m along the segment). Rear wheels are a
 * wheelbase behind (if that is before the segment start, they're on the previous road: taken as flat).
 */
export const wheelHeights: (r: RoadSpec, s: number, wheelbase: number, halfTrack: number) => Record<CornerId, number> = engine('wheelHeights');

/**
 * Positions along a segment worth checking as steady states: the highest and lowest wheel and the
 * largest diagonal twist (warp), scanning every 0.1 m. Empty for a smooth road.
 */
export const worstRoadSpots: (r: RoadSpec, length: number, wheelbase: number, halfTrack: number) => number[] = engine('worstRoadSpots');
