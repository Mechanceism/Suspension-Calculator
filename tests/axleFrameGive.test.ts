// Round 18, S14 (GOALS): "an axle's frame gives way as one when it is on its bump stop and its tires push past the rating
// (the trophy truck's and pickup's rear)" — S7's frame giving way was for corners on their own tables only.
import { describe, it, expect } from 'vitest';
import { assembleVehicle } from '../src/core';
import type { VehicleProblem } from '../src/core/optimize/vehicle';
import { worldCar } from '../src/core/tests/world';
import { surfaceMap, type SurfaceSegment } from '../src/core/tests/surface';
import { CORNER_IDS } from '../src/core/vehicle/vehicle';
import { carProfileDesign } from '../src/app/carProfiles';
import { buildVehicleProblem } from '../src/app/optimizer';
import type { AppState } from '../src/app/store';
import { slow } from './slow';

const flat: SurfaceSegment[] = [{ distance: 400, path: 'straight', radius: 0, grade: 0, bank: 0 }];
const geoms = (p: VehicleProblem) => Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));

/** A flat drop of `h` m, followed 1.5 s, the frame giving at `giveX` × each tire's static load (null: never). */
const drop = (profile: string, h: number, giveX: number | null) => {
  const p = buildVehicleProblem(carProfileDesign(profile) as unknown as AppState).problem;
  const c = worldCar(p, assembleVehicle(p, geoms(p) as never)!, surfaceMap(flat));
  const st = c.place(10);
  if (giveX !== null) c.setFrameGive(Object.fromEntries(CORNER_IDS.map((id) => [id, giveX * c.staticLoad[id]])));
  const z0 = st.p[2];
  st.p = [st.p[0], st.p[1], z0 + h];
  st.v = [0, 0, 0]; st.w = [0, 0, 0]; st.qd = [0, 0, 0, 0];
  let back = -Infinity, bottom = Infinity, bottomN = 0;
  for (let n = 1; n * 0.002 < 1.5; n++) {
    c.step(st, 0.002);
    const z = st.p[2] - z0;
    if (z < bottom) { bottom = z; bottomN = n; }
    if (n > bottomN + 10 && z > back) back = z;
  }
  return { gave: c.frameGave(), back };
};

describe('round 18, S14: a solid axle’s frame gives way as one', () => {
  for (const [profile, h] of [['trophy', 3], ['pickup', 1.5]] as const) {
    it(`${profile}: its rear axle's wheels give way together, by the same amount, taking the energy`, () => {
      const stiff = drop(profile, h, null), give = drop(profile, h, 3);
      expect(stiff.gave.RL.mm).toBe(0);
      expect(give.gave.RL.mm).toBeGreaterThan(1);
      // As one: both wheels of the axle pushed up the same.
      expect(give.gave.RR.mm).toBeCloseTo(give.gave.RL.mm, 9);
      expect(give.gave.RL.J).toBeGreaterThan(0);
      expect(give.gave.RR.J).toBeGreaterThan(0);
      // Less of the landing comes back.
      expect(give.back).toBeLessThan(stiff.back);
    }, slow(120000));
  }
});
