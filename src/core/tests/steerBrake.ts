/**
 * Round 24, W10: the steering brake (a lever braking the wheel on the inside of the turn, to pivot the car).
 *
 * The user: "Note that a steering brake on a locked diff miht require a warning since it would act like a handbrake
 * instead". A wheel tied to the other on its axle — both driven from the chassis through a locked differential, or
 * braked before the differential (a transaxle brake) — can't be braked alone: braking it brakes both, as a handbrake.
 */
import { engine } from '../../sim/engine';
import type { CornerId } from '../vehicle/vehicle';
import type { VehicleProblem } from '../optimize/vehicle';

/** Whether the corner's wheel is tied to the other on its axle (a locked differential driving both, or a transaxle brake). */
export const tiedToPartner: (p: Pick<VehicleProblem, 'settings' | 'diff'>, id: CornerId) => boolean = engine('tiedToPartner');

/** The corners a steering brake brakes that are tied to the other wheel on their axle (it would act as a handbrake there). */
export const steerBrakeTied: (p: Pick<VehicleProblem, 'settings' | 'diff' | 'steerBrakes'>) => CornerId[] = engine('steerBrakeTied');
