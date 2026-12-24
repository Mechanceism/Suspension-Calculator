/**
 * Round 24, W10: the steering brake (a lever braking the wheel on the inside of the turn, to pivot the car).
 *
 * The user: "Note that a steering brake on a locked diff miht require a warning since it would act like a handbrake
 * instead". A wheel tied to the other on its axle — both driven from the chassis through a locked differential, or
 * braked before the differential (a transaxle brake) — can't be braked alone: braking it brakes both, as a handbrake.
 */
import { isFront, isLeft, type CornerId } from '../vehicle/vehicle';
import type { VehicleProblem } from '../optimize/vehicle';

/** The other wheel on the corner's axle. */
const partner = (id: CornerId): CornerId => (isFront(id) ? (isLeft(id) ? 'FR' : 'FL') : isLeft(id) ? 'RR' : 'RL');

/** Whether the corner's wheel is tied to the other on its axle (a locked differential driving both, or a transaxle brake). */
export function tiedToPartner(p: Pick<VehicleProblem, 'settings' | 'diff'>, id: CornerId): boolean {
  const o = partner(id);
  if (p.settings[id]?.brake === 'driveline') return true;
  const diff = isFront(id) ? p.diff?.front : p.diff?.rear;
  return diff === 'locked' && p.settings[id]?.drive === 'chassis' && p.settings[o]?.drive === 'chassis';
}

/** The corners a steering brake brakes that are tied to the other wheel on their axle (it would act as a handbrake there). */
export function steerBrakeTied(p: Pick<VehicleProblem, 'settings' | 'diff' | 'steerBrakes'>): CornerId[] {
  const set = new Set<CornerId>();
  for (const b of p.steerBrakes ?? []) for (const id of b.corners) if (tiedToPartner(p, id)) set.add(id);
  return (['FL', 'FR', 'RL', 'RR'] as CornerId[]).filter((id) => set.has(id));
}
