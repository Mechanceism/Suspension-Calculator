/**
 * Round 30, A5: a sweep plan for a CFD project (or a wind tunnel) — the conditions to run so an aero version 2 file
 * covers what the car does: its ride heights through its travel, yaw (its sideslip) and roll, and its speeds. Sparse,
 * as version 2 reads any sampled list: each condition swept from the design on its own, the ride heights as a 3 × 3
 * grid, and yaw with the ride heights at their ends (a car low in a turn). One side only: the file is read mirrored.
 *
 * The CSV has the importer's own columns: run the conditions, fill in the six components (and, per part, a row each
 * with its name in `part`), and import it.
 */
import { AERO_COMPONENTS } from './aeroTable';

export interface SweepCar {
  /** The design ride height at each axle (mm, the ground to the body's origin height there). */
  rideHeight: { front: number; rear: number };
  wheelbase: number;
  /** Most travel to cover (mm): the ride heights from − bump to + droop about the design. */
  bump: number;
  droop: number;
  /** The speeds (m/s): the reference, and the fastest the tests reach. */
  speed: number;
  topSpeed?: number;
}

export interface SweepOptions {
  /** The most yaw (°) and roll (°) to sample. */
  yawMax: number;
  rollMax: number;
  /** The share of the travel the ride heights sweep (0–1): the body seldom uses all of it at speed. */
  travelShare: number;
}

export const DEFAULT_SWEEP: SweepOptions = { yawMax: 10, rollMax: 2, travelShare: 0.5 };

export interface SweepRow { rhF: number; rhR: number; yaw: number; roll: number; speed: number; why: string }

const r1 = (v: number) => Math.round(v * 10) / 10;

export function sweepPlan(car: SweepCar, o: SweepOptions = DEFAULT_SWEEP): SweepRow[] {
  const low = (rh: number) => r1(rh - car.bump * o.travelShare), high = (rh: number) => r1(rh + car.droop * o.travelShare);
  const F = [low(car.rideHeight.front), r1(car.rideHeight.front), high(car.rideHeight.front)];
  const R = [low(car.rideHeight.rear), r1(car.rideHeight.rear), high(car.rideHeight.rear)];
  const v = r1(car.speed);
  const rows: SweepRow[] = [];
  const add = (rhF: number, rhR: number, yaw: number, roll: number, speed: number, why: string) => {
    if (!rows.some((x) => x.rhF === rhF && x.rhR === rhR && x.yaw === yaw && x.roll === roll && x.speed === speed)) rows.push({ rhF, rhR, yaw, roll, speed, why });
  };
  add(F[1]!, R[1]!, 0, 0, v, 'design');
  for (const f of F) for (const r of R) add(f, r, 0, 0, v, 'ride heights');
  const yaws = [o.yawMax * 0.25, o.yawMax * 0.5, o.yawMax].map(r1).filter((y) => y > 0);
  for (const y of yaws) add(F[1]!, R[1]!, y, 0, v, 'yaw');
  const half = yaws[1] ?? yaws[0];
  if (half !== undefined) { add(F[0]!, R[0]!, half, 0, v, 'yaw, low'); add(F[2]!, R[2]!, half, 0, v, 'yaw, high'); }
  for (const rl of [o.rollMax / 2, o.rollMax].map(r1).filter((x) => x > 0)) add(F[1]!, R[1]!, 0, rl, v, 'roll');
  if (half !== undefined && o.rollMax > 0) add(F[1]!, R[1]!, half, r1(o.rollMax / 2), v, 'yaw and roll');
  if (car.topSpeed && car.topSpeed > car.speed * 1.2) {
    add(F[1]!, R[1]!, 0, 0, r1(car.speed / 2), 'speed');
    add(F[1]!, R[1]!, 0, 0, r1(car.topSpeed), 'speed');
  }
  return rows;
}

/** The plan as the importer's CSV, the components left for the CFD to fill in. */
export function sweepCsv(rows: SweepRow[], car: SweepCar, name: string): string {
  const head = ['rhF', 'rhR', 'yaw', 'roll', 'speed', ...AERO_COMPONENTS, 'part', 'refX', 'refY', 'refZ'];
  return [
    `# Aero sweep plan for ${name} (Suspension Calculator, aero version 2). ${rows.length} runs.`,
    '# Frame: x to the car\'s left, y up, z forward (mm); the front axle at z = 0, the rear at z = ' + (-car.wheelbase) + '.',
    '# rhF / rhR: ride heights at the front and rear axle, mm above the ground (absolute). yaw: deg, the air from the car\'s left front.',
    '# roll: deg, + = left side up. speed: m/s. Moving ground and spinning wheels at the speed, as on the road.',
    '# Fill in CdA (+ rearward), CsA (+ left), ClA (+ up), CmRollA (+ lifts the left), CmPitchA (+ nose down), CmYawA (+ nose left),',
    '# areas in m² and moments in m³ (force = q·area, moment = q·area·m), about refX / refY / refZ (mm; refY above the ground).',
    '# For each part (front wing, rear wing, floor…), copy the rows with its name in "part" and its own components and point.',
    '# Then import this file in the Aero panel. Rows still empty read as 0: fill each one in, or take it out.',
    head.join(','),
    ...rows.map((r) => [r.rhF, r.rhR, r.yaw, r.roll, r.speed, ...AERO_COMPONENTS.map(() => ''), '', 0, 0, r1(-car.wheelbase / 2)].join(',')),
  ].join('\n') + '\n';
}
