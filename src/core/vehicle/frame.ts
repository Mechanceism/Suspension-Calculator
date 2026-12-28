/**
 * The frame's bottom and the ground (round 9, K1).
 *
 * The frame bottom of an axle is its lowest frame (chassis-side) mount — an arm's pivot, a spring / strut top,
 * a rocker pivot, a leaf hanger, a Panhard rod's frame end — less an optional offset (a skid plate, a frame rail
 * below the mounts). The static ride height is the frame bottom's height above the ground at rest, per axle.
 * Between the axles the frame is taken as a straight rail from the front bottom point to the rear one, on both
 * sides (the mounts' lateral position), so riding over a crest high-centres it.
 *
 * Ground clearance (shown at rest) is the lowest of the frame bottom and the suspension's low parts (the points
 * that aren't frame mounts: ball joints, the axle, link ends…); the test check (*Frame hits the ground*) judges
 * the frame only — the parts reaching the ground first means they're at their limit too, which is secondary.
 */
import { engine, engineAsking } from '../../sim/engine';
import type { Vec3 } from '../math/vec3';
import type { DoubleWishboneGeometry } from '../suspension/doubleWishbone';
import type { ChassisPose, CornerId } from './vehicle';

export interface NamedPoint { name: string; p: Vec3 }

/** The frame (chassis-side) mounts of a corner's geometry, in its own corner frame. */
export const frameMounts: (g: DoubleWishboneGeometry) => NamedPoint[] = engine('frameMounts');

/** The suspension's other (moving) points of a corner's geometry, corner frame: the "low parts". */
export const movingParts: (g: DoubleWishboneGeometry) => NamedPoint[] = engine('movingParts');

/** One axle's frame bottom point, vehicle frame (mm; x = the mount's distance from the center line). */
export interface FrameBottomPoint { x: number; y: number; z: number; name: string }
export interface FrameRail { front: FrameBottomPoint; rear: FrameBottomPoint; offset: number }

/**
 * The frame rail (round 9, K1): each axle's lowest frame mount less the offset (mm, + = the frame reaches
 * further down than the mounts). An axle with no frame mount found takes the other's height at its own axle.
 */
export const frameRail: (p: { roots: Record<CornerId, CornerId>; wheelbase: number; frameOffset?: number }, geoms: Partial<Record<CornerId, DoubleWishboneGeometry>>) => FrameRail | null = engine('frameRail');

/** The frame bottom's height in the chassis frame at an axle (mm): ride height = this above the ground. */
export const frameBottomY = (rail: FrameRail | null, axle: 'front' | 'rear') => (rail ? rail[axle].y : 0);

/** The lowest moving suspension part over all corners, vehicle frame (design position). */
export const lowestPart: (p: { roots: Record<CornerId, CornerId>; wheelbase: number }, geoms: Partial<Record<CornerId, DoubleWishboneGeometry>>) => (FrameBottomPoint & { corner: CornerId }) | null = engine('lowestPart');

/**
 * The frame's least clearance to the ground (mm; < 0 = into it) at a chassis pose, with the ground's height
 * (world y, mm) at a point of the car's plan (x + left, z along the car, vehicle frame mm). The rail is
 * sampled every eighth of its length on both sides.
 */
export const frameClearance: (rail: FrameRail, pose: ChassisPose, groundAt: (x: number, z: number) => number) => { clearance: number; side: 'left' | 'right'; share: number; x: number; z: number } = engineAsking('frameClearance');

/** Where along the rail, in words ("at the front axle", "between the axles", …). */
export const railPlace: (share: number) => string = engine('railPlace');

