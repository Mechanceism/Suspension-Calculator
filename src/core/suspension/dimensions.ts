/**
 * Held dimensions: distances, ΔX/ΔY/ΔZ or view angles between two hardpoints that the user has fixed,
 * like dimensions in a CAD sketch. Each is held either at a travel position (0 = static ride
 * height) or permanently (a part dimension: only meaningful when it can't change through travel,
 * e.g. a distance between two points of the same rigid part).
 *
 * resolveDimensions moves the free coordinates as little as possible so every held dimension is met
 * after an edit (the edited coordinates and locked coordinates stay put).
 */
import { call, engine } from '../../sim/engine';
import { vec3, type Vec3 } from '../math/vec3';
import { viewAngle, type ViewAngle } from '../math/dimension';
import type { DoubleWishboneGeometry } from './doubleWishbone';
import { getPoint, type HardpointId } from '../optimize/corner';

export type DimMeasure = 'distance' | 'dx' | 'dy' | 'dz' | ViewAngle;
export const DIM_MEASURES: DimMeasure[] = ['distance', 'dx', 'dy', 'dz', 'front', 'side', 'top', 'slope'];
export const isAngleMeasure = (m: DimMeasure) => m === 'front' || m === 'side' || m === 'top' || m === 'slope';

export interface DimensionSpec {
  a: HardpointId;
  b: HardpointId;
  measure: DimMeasure;
  /** mm or degrees. */
  value: number;
  /** Travel (mm, wheel center) where it is held; null = permanent (held in the design itself). */
  travel: number | null;
}

export function measureValue(a: Vec3, b: Vec3, m: DimMeasure): number {
  switch (m) {
    case 'distance': return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    case 'dx': return b.x - a.x;
    case 'dy': return b.y - a.y;
    case 'dz': return b.z - a.z;
    default: return viewAngle(a, b, m);
  }
}

/** Current value of a held dimension for this geometry (null = can't be evaluated). */
export const dimensionValue: (g: DoubleWishboneGeometry, d: DimensionSpec) => number | null = engine('dimensionValue');

/** Tolerance of a held dimension (what counts as "met"). */
export const dimensionTolerance = (d: DimensionSpec) => (isAngleMeasure(d.measure) ? 0.01 : 0.01);

export interface ResolveResult {
  geometry: DoubleWishboneGeometry;
  /** Coordinates that moved, with new values. */
  moved: { point: HardpointId; axis: 0 | 1 | 2; value: number }[];
  /** Indices of dimensions still not met. */
  violated: number[];
}

/**
 * Meet every held dimension by moving the free coordinates of the points involved as little as
 * possible. `fixed` (just edited) and `locked` coordinates don't move.
 */
export const resolveDimensions = (g: DoubleWishboneGeometry, dims: DimensionSpec[], isFixed: (p: HardpointId, axis: 0 | 1 | 2) => boolean): ResolveResult =>
  call('resolveDimensions', [g, dims, dims.flatMap((d) => [d.a, d.b]).flatMap((p) => ([0, 1, 2] as const).filter((axis) => isFixed(p, axis)).map((axis) => `${p}.${axis}`))]);

export const pointOf = (g: DoubleWishboneGeometry, id: HardpointId): Vec3 => getPoint(g, id) ?? vec3(NaN, NaN, NaN);
