import { CAR_PROFILES, carProfileDesign } from '../src/app/carProfiles';

/**
 * A preset car on the generic tire values every preset had before round 47, B11 (grip 1.0, no relaxation length…).
 * For tests of a feature — a drift, a handbrake pull, the page's jobs — that were set up around how a car drove on
 * those, not tests of the car's own tires. `rigid`: its frame too, as it was (no twist).
 */
export const withGenericTires = (id: string, rigid = false) =>
  carProfileDesign(id, { ...CAR_PROFILES.find((c) => c.id === id)!, tireParts: undefined, ...(rigid ? { frameTwist: undefined } : {}) });
