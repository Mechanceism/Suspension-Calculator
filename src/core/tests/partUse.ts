/**
 * Round 23, step 3: each part's worst load in a test against its own strength (suspension/strength.ts): through the
 * drive, the share of its strength each part uses (strengthUse), the most per part, when and in which segment, with
 * the load then (its sign kept: pulled or pushed, across or along).
 *
 * Cheap enough to run on every corner through the drive: the linkage is solved once per position (travel in 5 mm
 * steps, the rack in 1.5 mm; kept across runs of the same geometry), for the three unit forces at the contact
 * (DoubleWishbone.partLoadBasis); any tire force's part loads there are those combined. Each corner is looked at every
 * 10 ms while its tire's force is within 60 % of the most it has reached, every 50 ms otherwise, and at once when the
 * force has grown by a tenth since it was last looked at (a bump's peak between two looks).
 */
import { call, engine, keepIn, type Kept } from '../../sim/engine';
import type { CornerId } from '../vehicle/vehicle';
import type { PartLoad, PartStrengthSpec } from '../suspension/strength';
import type { AssembledVehicle, VehicleProblem } from '../optimize/vehicle';
import type { Vec3 } from '../math/vec3';

/** One part's worst moment in a run: the share of its strength used (1: at it), when, in which segment, and its load then. */
export interface PartWorst { use: number; t: number; segment: number; load: PartLoad }
/** Each corner's parts' worst moments (round 23: RideMeasures.partUse). */
export type PartUse = Partial<Record<CornerId, Record<string, PartWorst>>>;

/**
 * The tire's force on a corner at a moment (N, in the tire's frame) and its travel (mm) and rack (mm). `force`: the
 * force already in the corner's frame (x outboard, y up, z forward; the optimizer's solved cases), used instead.
 */
export interface PartMomentIn { fx: number; fy: number; load: number; travel: number; rack: number; force?: Vec3 }

/**
 * Round 21 (V6's gap): a steered corner's other rated cases — the tie rod's force turning the wheels at standstill
 * (steeringEffort.ts tieRodParkingForce), per newton of its static load — or none. (Round 23, step 5: here from
 * rideWorld.ts, for the optimizer's part goal too.)
 */
export function steerRatingOf(p: VehicleProblem, asm: AssembledVehicle, id: CornerId, staticLoad: number): ReadonlyMap<string, number> | undefined {
  const r = call<Record<string, number> | null>('steerRatingOf', [p, asm, id, staticLoad]);
  return r ? new Map(Object.entries(r)) : undefined;
}

/** Does this part have a strength of its own (or a factor of its own): judged by *Part under its safety factor*. */
export const ownStrength = (spec: PartStrengthSpec | undefined) => !!spec && (spec.source !== 'estimate' || spec.factor! > 0);

/** A run's tracker of each part's worst use (its estimates by the corners' ratings, as the tests' part check rates parts). */
export function partUseTracker(p: VehicleProblem, asm: AssembledVehicle, staticLoad: Record<CornerId, number>, limit: number) {
  const t = keepIn('partUse', p, asm, staticLoad, limit, true);
  const read = () => call<{ run: PartUse; segment: PartUse }>('partUseRead', [t]);
  return {
    /** The run's worst so far, and the segment's own. */
    run: () => read().run,
    segment: () => read().segment,
    /** Its state, for a drive resumed from here. */
    save: () => keepIn('partUseSave', t),
    restore: (saved: Kept) => { call('partUseRestore', [t, saved]); },
    /** Start a segment's own worst (for its findings). */
    startSegment: () => { call('partUseStart', [t]); },
    /** A step: look at a corner if it's due (or its force grew). */
    step: (id: CornerId, at: PartMomentIn, time: number, segment: number) => { call('partUseStep', [t, id, at, time, segment]); },
  };
}

/** A load in words (N): "pushed 12.4 kN", "across 8.1 kN, along 0.6 kN". */
export const loadText: (l: PartLoad) => string = engine('loadText');
