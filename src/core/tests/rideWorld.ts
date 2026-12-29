/**
 * Round 11, M3e2: the run on the world model.
 *
 * `rideWorld` drives a test and returns its `RideRun` on the 3D world model (world.ts; since M3f2 the only one, the old
 * road-frame model `rideOn` removed; `rideRun` here assembles the car and calls it): the car
 * is a body moving over the course (surface.ts), its tires on the road under them, driven by the world driver
 * (worldDriver.ts). What the old model had to stitch together — the road frame turning under the car, taking off and
 * landing, the planar handling model beside the ride — is one motion here.
 *
 * Each step (2 ms) the driver reads the car on the course and asks the wheels for steer, drive and brake; the car steps
 * on (RK4). A segment ends when the front axle passes its end (the lookup's distance along the course). Every check
 * (10 ms) the state is read back as the steady solve's result (`car.result`, in the road's plane under the car) and
 * judged by the rules and spells the old model used too (ride.ts: instantChecks, spellBook, landingPeaks, kickback, the
 * segment notes). The driver always steers (the car only follows a turn if its wheels are steered); with `handling` off
 * (the user, 2026-12-12) the driving checks — off the line, sideslip, spin, full lock — aren't reported and the run
 * doesn't end off course. Without `driverSpeed` the set speeds are held exactly (the driver's stiff speed control).
 *
 * A segment's held bumps (`SegmentSpec.bumps`: a block or a hole under single wheels, the whole segment) raise the road under
 * those tires from the segment's start (M3e3), as the old model's ground offsets. Round 11, M4a: each eases on
 * over its tire's patch length and the reach at which its tread first meets the edge (the tire envelopes a step edge).
 *
 * Towing (M3f): the trailer is a body of the world model (world.ts); the run reads its articulation (its heading against
 * the car's, in the road's plane) and its sway — against a kinematic trailer driven by the same hitch (its axle never
 * slipping sideways: ψ̇_k = v_hitch · n_k / L_t), the slow part of the difference taken off by a 1 s low pass, as the old
 * sway model (trailerSway.ts) — and the hitch's load from the trailer's force on the car.
 *
 * The run is the engine's: sim/src/ride_world.rs.
 */
import { call, engine, engineAsking } from '../../sim/engine';
import { assembleVehicle, type VehicleProblem, type AssembledVehicle } from '../optimize/vehicle';
import type { DoubleWishboneGeometry } from '../suspension/doubleWishbone';
import type { CornerId } from '../vehicle/vehicle';
import type { Finding } from './checks';
import type { TestSegmentSpec } from './run';
import { rideFrom, type RideOptions, type RideRun, type WorstPart } from './ride';
import { steerRatingOf } from './partUse';

// (Round 23, step 5: moved to partUse.ts, so the optimizer's part goal rates parts as the tests do.)
export { steerRatingOf };

/** Round 11, M4b: a corner at a moment: its tire's force (along its heading, to its left, its load; N), travel (mm) and the rack (mm). */
export interface PartMoment { fx: number; fy: number; load: number; travel: number; rack: number }

/** Round 18, S7: an energy in words: "24 J", "1.23 kJ", "12.3 kJ". */
export const energyText = (J: number) => (J < 1000 ? `${J.toFixed(0)} J` : `${(J / 1000).toFixed(J < 10000 ? 2 : 1)} kJ`);
/** Round 18, S7: each corner whose frame gave way this segment (from `before` to `after`): the energy it took, about how far it bent. */
export function frameFindings(severity: Finding['severity'], x: number, before: Record<CornerId, { mm: number; J: number }>, after: Record<CornerId, { mm: number; J: number }>, when: Partial<Record<CornerId, number>>, out: Finding[]): void {
  out.push(...call<Finding[]>('frameFindings', [severity, x, before, after, when]));
}

/**
 * Round 11, M4b: the corner's part furthest past its own rating at a moment (its force there ÷ its largest over the 1-2-3
 * cases at the design position, × the rating's safety factor limit ÷ 3), or null: no parts known (solid axles, the twist
 * beam) or the linkage doesn't solve there.
 */
export const worstPart: (p: VehicleProblem, asm: AssembledVehicle, id: CornerId, at: PartMoment, staticLoad: number, limit: number) => (WorstPart & { past: WorstPart[] }) | null = engine('worstPart');

/** A test over time on a car from its design (assembled here): `rideWorld`, or the error if the geometry can't be assembled. */
export function rideRun(
  p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, segments: TestSegmentSpec[], o: RideOptions = {},
): RideRun {
  const asm = assembleVehicle(p, geometries);
  if (!asm) return { frames: [], findings: segments.map(() => []), metrics: { liftTime: 0, bumpStopTime: 0, loadVariation: 0, heaveAccRms: 0, duration: 0 }, error: 'The suspension geometry cannot be assembled.' };
  return rideWorld(p, asm, segments, o);
}

/** Round 13, O2: the car's width over its tires (track + the widest tire, m), as a run measures it; null if it can't be assembled. */
export const carWidthOf: (p: VehicleProblem) => number | null = engine('carWidthOf');

const drive = engineAsking<(p: VehicleProblem, asm: AssembledVehicle, segments: TestSegmentSpec[], o: RideOptions) => Parameters<typeof rideFrom>[0]>('rideWorld');
/** The run on the world model. */
export const rideWorld = (p: VehicleProblem, asm: AssembledVehicle, segments: TestSegmentSpec[], o: RideOptions = {}): RideRun => rideFrom(drive(p, asm, segments, o));
