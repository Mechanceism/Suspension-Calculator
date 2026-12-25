import { describe, it, expect } from 'vitest';
import { sweepPlan, sweepCsv, DEFAULT_SWEEP } from '../src/core/vehicle/aeroSweep';
import { parseAero } from '../src/core/vehicle/aero';
import { tableAxes } from '../src/core/vehicle/aeroTable';

// Round 30, A5: the sweep plan for a CFD project, and its CSV read back as aero version 2.
const car = { rideHeight: { front: 120, rear: 140 }, wheelbase: 2600, bump: 40, droop: 60, speed: 27.8, topSpeed: 60 };

describe('the aero sweep plan (round 30, A5)', () => {
  it('covers the design, the ride heights through half the travel, yaw and roll to one side, and the speeds', () => {
    const rows = sweepPlan(car);
    expect(rows[0]).toMatchObject({ rhF: 120, rhR: 140, yaw: 0, roll: 0, speed: 27.8, why: 'design' });
    const rh = rows.filter((r) => r.why === 'ride heights');
    expect(rh.length).toBe(8);
    expect(new Set(rh.map((r) => r.rhF))).toEqual(new Set([100, 120, 150]));
    expect(new Set(rh.map((r) => r.rhR))).toEqual(new Set([120, 140, 170]));
    expect(rows.filter((r) => r.why === 'yaw').map((r) => r.yaw)).toEqual([2.5, 5, 10]);
    expect(rows.some((r) => r.yaw === 5 && r.rhF === 100 && r.rhR === 120)).toBe(true);
    expect(rows.filter((r) => r.why === 'roll').map((r) => r.roll)).toEqual([1, 2]);
    expect(rows.filter((r) => r.why === 'speed').map((r) => r.speed)).toEqual([13.9, 60]);
    expect(rows.every((r) => r.yaw >= 0 && r.roll >= 0)).toBe(true);
    // No run twice.
    expect(new Set(rows.map((r) => [r.rhF, r.rhR, r.yaw, r.roll, r.speed].join())).size).toBe(rows.length);
    // Without a faster test, no speed runs.
    expect(sweepPlan({ ...car, topSpeed: undefined }).some((r) => r.why === 'speed')).toBe(false);
    expect(sweepPlan(car, { ...DEFAULT_SWEEP, rollMax: 0 }).some((r) => r.roll)).toBe(false);
  });

  it('its CSV, filled in, imports as version 2 with every run a sample', () => {
    const rows = sweepPlan(car);
    const csv = sweepCsv(rows, car, 'test car');
    const lines = csv.trim().split('\n');
    const head = lines.find((l) => !l.startsWith('#'))!;
    const body = lines.slice(lines.indexOf(head) + 1);
    expect(body.length).toBe(rows.length);
    // Fill in: CdA 0.5 + 0.01 × yaw, ClA −1.
    const cols = head.split(',');
    const filled = [head, ...body.map((l) => {
      const c = l.split(',');
      c[cols.indexOf('CdA')] = String(0.5 + 0.01 * Number(c[cols.indexOf('yaw')]));
      c[cols.indexOf('ClA')] = '-1';
      return c.join(',');
    })].join('\n');
    const r = parseAero(filled, 'cfd');
    expect(r.errors).toEqual([]);
    const t = r.model!.six!.body!;
    expect(t.samples.length).toBe(rows.length);
    expect(t.ref).toEqual({ x: 0, y: 0, z: -1300 });
    expect(tableAxes(t).map((a) => a.key)).toEqual(['rhF', 'rhR', 'yaw', 'roll', 'speed']);
    expect(t.samples.find((s) => s.at.yaw === 10)!.CdA).toBeCloseTo(0.6, 9);
  });
});
