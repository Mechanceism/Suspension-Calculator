/**
 * Basic car profiles: whole-car starting points (File → New from car profile). The numbers are in carProfileData.ts,
 * the design is built in profileDesign.ts (round 47, B10: the default car is the FSAE profile's, built the same way);
 * here a profile's design gets its locks: the car's size is the profile's.
 */
import { wizardKeys } from './locks';
import { tuneGeometry, type AxleTune } from '../core/suspension/tune';
import { CAR_PROFILES, type CarProfileSpec } from './carProfileData';
import { profileDesign, scaleGeometry, type DesignState } from './store';

export { tuneGeometry, type AxleTune, scaleGeometry };
export { CAR_PROFILES, type CarProfileSpec, type AxleSpec } from './carProfileData';

/** The whole design for a profile. */
export function carProfileDesign(id: string, spec?: CarProfileSpec): DesignState {
  const p = spec ?? CAR_PROFILES.find((c) => c.id === id) ?? CAR_PROFILES[0]!;
  const d = profileDesign(p);
  return {
    ...d,
    // The car's size is the profile's: track and wheelbase locked (the wheel centers' X and Z), shown as "car
    // profile" in the Locks tab and unlocked like any lock (round 4). Ride height stays free.
    ...((): Pick<DesignState, 'locks' | 'wizardLocks'> => {
      const keys = wizardKeys.size(['FL', 'RL']);
      return { locks: { ...d.locks, ...Object.fromEntries(keys.map((k) => [k, true])) }, wizardLocks: { ...d.wizardLocks, ...Object.fromEntries(keys.map((k) => [k, 'profile' as const])) } };
    })(),
  };
}
