import { describe, expect, it } from 'vitest';
import { solveVehicle, liftedUnexpectedly, CORNER_IDS } from '../src/core/vehicle/vehicle';
import { assembleVehicle, vehicleInputOf } from '../src/core/optimize/vehicle';
import { worldCar } from '../src/core/tests/world';
import { surfaceMap } from '../src/core/tests/surface';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';

// After round 11, M4d: the solid-axle examples' springs reach their free length about 36 mm below the design ride
// height, and the rest solve's first steps overshot into where no spring pushes and wandered to a "stoppie" (pitched
// 67°, the rear axle hanging at full droop with no load). The rest pose now starts from the heave that carries the car level.
const carOf = (preset: string) => {
  const p = buildVehicleProblem(defaultDesign(preset) as unknown as AppState).problem;
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry])) as never;
  return { p, asm: assembleVehicle(p, geoms)! };
};
const FLAT = surfaceMap([{ distance: 40, path: 'straight', radius: 0, grade: 0, bank: 0 }]);

describe('the solid-axle examples rest on all four tires', () => {
  for (const preset of ['A3', 'A4', 'AW', 'AS']) {
    it(preset, () => {
      const { p, asm } = carOf(preset);
      const input = vehicleInputOf(p, asm, { lateralG: 0, brakingG: 0, accelG: 0 });
      const r = solveVehicle(input);
      expect(r.converged).toBe(true);
      expect(liftedUnexpectedly(input, r)).toBe(false);
      expect(Math.abs(r.pose.pitch)).toBeLessThan(0.01);
      expect(Math.abs(r.pose.roll)).toBeLessThan(0.01);
      expect(r.pose.heave).toBeGreaterThan(25);
      expect(r.pose.heave).toBeLessThan(40);
      const W = CORNER_IDS.reduce((s, id) => s + r.corners[id]!.tireLoad, 0);
      for (const id of CORNER_IDS) {
        expect(r.corners[id]!.status).toBe('ok');
        expect(r.corners[id]!.tireLoad / (W / 4)).toBeGreaterThan(0.8);
        expect(r.corners[id]!.tireLoad / (W / 4)).toBeLessThan(1.2);
      }
      // The world car (the runs, the drop height) the same: no corner unloaded.
      const car = worldCar(p, asm, FLAT);
      for (const id of CORNER_IDS) expect(car.staticLoad[id] / (W / 4)).toBeGreaterThan(0.8);
    });
  }
});
