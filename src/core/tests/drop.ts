/**
 * Round 11, M4d: the drop height — the highest flat drop the car takes with nothing broken and the driver unhurt.
 *
 * The world car (world.ts) is set level in its rest pose (its wheels at their static travel) over level ground, raised H
 * and let go from a standstill: it falls (its wheels drooping as their springs push them down), lands on its four tires
 * and is followed for a while after. Each step is judged as a run judges it (rideWorld.ts): each corner's force at its
 * tire against its static load, past *Part overloaded*'s rating (4.5×) part by part against their own ratings (a break),
 * (round 18, S7: and the frame giving way past *Frame gave way*'s 6× at a wheel on its bump travel stop) and the driver on the seat by Brinkley's model against the limits for about 5 % risk of injury. The height is found by
 * dropping from heights in turn: doubling from 10 cm until one fails (to 3 m at most), then halving the gap to 1 cm.
 */
import { engine } from '../../sim/engine';
import type { VehicleProblem, AssembledVehicle } from '../optimize/vehicle';
import type { DoubleWishboneGeometry } from '../suspension/doubleWishbone';
import type { CornerId } from '../vehicle/vehicle';
import type { Axis } from './injury';
import { energyText } from './rideWorld';

/** One drop. */
export interface DropOutcome {
  /** How far it was raised, m. */
  height: number;
  /** The body's speed down when its first tire touched, m/s (0: it never did). */
  landing: number;
  /** The first part past its own rating (a corner without parts of its own: its rating, part null): which, × its rating, the force at its tire (× its static load), when (s from letting go). */
  broke: { id: CornerId; part: string | null; ratio: number; r: number; t: number } | null;
  /** The driver past the limits for about 5 % risk (β > 1): the axis that gives the most, its dynamic response and limit, when. */
  hurt: { beta: number; axis: Axis; dr: number; limit: number; t: number } | null;
  /** Round 18, S7: the first corner whose frame gave way at its bump travel stop (past *Frame gave way*'s rating): by the end of the drop, how far it bent (mm) and the energy it took (J); when it began. */
  bent?: { id: CornerId; mm: number; J: number; t: number } | null;
  /** The most force at a tire (× its static load) and where. */
  peak: { r: number; id: CornerId };
  /** The driver's most β against the 5 % limits. */
  beta: number;
  /** The simulation became unstable (counts as a fail). */
  unstable?: boolean;
}

export interface DropHeight {
  /** The highest drop with nothing broken and the driver unhurt, m (to 1 cm). */
  height: number;
  /** None failed up to the search's top: `height` is the top. */
  above: boolean;
  /** The drop at `height`. */
  at: DropOutcome;
  /** The lowest drop found to fail (what limits it), or null with `above`. */
  past: DropOutcome | null;
}
/** The drop height, or why there is none (the car doesn't rest on all four tires: a tire's force can't be rated against its static load). */
export type DropResult = DropHeight | { why: string };

export interface DropOptions {
  /** The rating a corner breaks at (× its static load), default *Part overloaded*'s 4.5×. */
  breakAt?: number;
  /** Round 18, S7: the rating the frame gives way at, at a wheel on its bump travel stop (× its static load), default *Frame gave way*'s 6×; null: it never gives. */
  giveAt?: number | null;
  /** The highest drop tried, m (default 3). */
  top?: number;
  /** The search's resolution, m (default 0.01). */
  res?: number;
  /** How long after the first touch it is followed, s (default 1). */
  after?: number;
  /** Time step, s (default 0.002, as a run). */
  dt?: number;
}

/** The drop height of a car (assembled). */
export const dropHeight: (p: VehicleProblem, asm: AssembledVehicle, o?: DropOptions) => DropResult = engine('dropHeight');

/**
 * Round 16, R4: the *Survives a drop* goal's real check — one drop of a design from H (followed through, not stopped
 * at the first fail, for the margin): whether nothing broke and the driver was unhurt, and how close it came (`used`:
 * the larger of the most force at a tire against the break rating and the driver's β; ≥ 1 near or past a limit).
 */
export interface DropCheck {
  height: number;
  passes: boolean;
  used: number;
  outcome: DropOutcome | null;
  /** Why it couldn't be dropped (doesn't rest on all four tires, can't be assembled). */
  why?: string;
}
export const dropCheck: (p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, H: number, o?: DropOptions) => DropCheck = engine('dropCheck');

/** The check in words: "passes (62 % of the limits: FL 2.8× its static load, driver 0.31)" or what failed. */
export function dropCheckText(c: DropCheck): string {
  if (c.why) return `not driven: ${c.why}`;
  const d = c.outcome!;
  const peak = `${d.peak.id} ${d.peak.r.toFixed(1)}× its static load, driver ${d.beta.toFixed(2)} of the injury limit`;
  if (c.passes) return `passes (${Math.round(100 * c.used)} % of the limits: ${peak})`;
  if (d.unstable) return 'fails (the simulation went unstable)';
  if (d.broke) return `fails: ${d.broke.id}${d.broke.part ? ` ${d.broke.part}` : ''} broke (${d.broke.ratio.toFixed(2)}× its rating, ${d.broke.t.toFixed(2)} s)${d.hurt ? ', and the driver is hurt' : ''}`;
  if (d.bent) return `fails: the ${d.bent.id} frame gave way at its bump travel stop (${energyText(d.bent.J)}, about ${d.bent.mm.toFixed(0)} mm, ${d.bent.t.toFixed(2)} s)${d.hurt ? ', and the driver is hurt' : ''}`;
  return `fails: the driver is hurt (β ${d.hurt!.beta.toFixed(2)}, ${d.hurt!.t.toFixed(2)} s)`;
}

/**
 * R4: the Survives-a-drop goal's calibration for a design: its real drop height and the energy estimate's factor that
 * matches it (dropEnergy.ts). null: no drop height (it can't be assembled or doesn't rest on all four) or no energy.
 */
export const dropCalibrationOf: (p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, o?: DropOptions) => { k: number; real: number } | null = engine('dropCalibrationOf');

/** The drop height of a design (assembled here), or null if its geometry can't be assembled. */
export const dropHeightOf: (p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, o?: DropOptions) => DropResult | null = engine('dropHeightOf');
