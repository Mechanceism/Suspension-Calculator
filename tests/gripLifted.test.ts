import { describe, expect, it } from 'vitest';
import { assembleVehicle } from '../src/core';
import { vehicleInputOf } from '../src/core/optimize/vehicle';
import { CORNER_IDS, solveVehicle, vehicleAt, U_MAX } from '../src/core/vehicle/vehicle';
import { carProfileDesign } from '../src/app/carProfiles';
import type { AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { gripRows } from '../src/app/resultRows';

// Round 15 (Q12): a snapshot car posed by its playback frame showed "Most grip use (any tire) 2059396500000 %" in
// Compare â†’ Results. The frame's pose had lifted tires, still asked for their share of the braking / cornering
// force, against a grip floored at 1e-9 N.
const roadCar = () => {
  const p = buildVehicleProblem(carProfileDesign('road') as unknown as AppState).problem;
  const asm = assembleVehicle(p, Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry])) as never)!;
  return { p, asm };
};
const posed = (lat: number, brake: number, raise: number) => {
  const { p, asm } = roadCar();
  const vin = vehicleInputOf(p, asm, { lateralG: lat, brakingG: brake, accelG: 0 });
  const r = solveVehicle(vin, {});
  const travel = Object.fromEntries(CORNER_IDS.map((id) => [id, r.corners[id].travel])) as Record<(typeof CORNER_IDS)[number], number>;
  return { rest: r, at: vehicleAt(vin, { ...r.pose, heave: r.pose.heave + raise }, travel) };
};

describe('grip use with tires off the ground (Q12)', () => {
  it('a lifted tire asked for force: its grip use is capped (1000 %), not 10Â¹â° %', () => {
    for (const [lat, brake, raise] of [[0, 0.6, 6.5], [0.6, 0.6, 11], [1, 0.6, 17]] as const) {
      const { at } = posed(lat, brake, raise);
      expect(CORNER_IDS.some((id) => at.corners[id].tireLoad < 1)).toBe(true);
      for (const id of CORNER_IDS) expect(at.grip!.corners[id].utilization).toBeLessThanOrEqual(U_MAX);
      expect(at.grip!.maxUtilization).toBeLessThanOrEqual(U_MAX);
      expect(at.grip!.passed).toBe(false);
    }
  });

  it('Results: grip use of the tires on the ground, and which are off it', () => {
    const { rest, at } = posed(0, 0.6, 5);
    // Resting: one row, the worst tire, nothing off the ground.
    const r0 = gripRows(rest);
    expect(r0.map((x) => x.label)).toEqual(['Most grip use (any tire)']);
    expect(r0[0]!.value).toBeCloseTo(100 * rest.grip!.maxUtilization, 9);
    // The rear off the ground: the fronts' use, the rear named.
    expect(at.corners.RL.tireLoad).toBe(0);
    expect(at.corners.FL.tireLoad).toBeGreaterThan(25);
    const r1 = gripRows(at);
    expect(r1[0]!.value).toBeCloseTo(100 * Math.max(at.grip!.corners.FL.utilization, at.grip!.corners.FR.utilization), 9);
    expect(r1[0]!.value!).toBeLessThan(1000);
    expect(r1[1]).toMatchObject({ label: 'Off the ground', text: 'RL, RR' });
    // All four off: no number.
    const all = gripRows(posed(0, 0.6, 7).at);
    expect(all[0]).toMatchObject({ text: 'all off the ground', value: undefined });
    expect(all[1]!.text).toBe('FL, FR, RL, RR');
  });
});
