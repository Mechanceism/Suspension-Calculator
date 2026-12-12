import { describe, it, expect } from 'vitest';
import { gripColor, gripColorsFor, tireGripUse, tireLoadRatio, tireColors, loadColor, GRIP_STOPS, GRIP_OVER, LOAD_STOPS } from '../src/app/gripColors';
import type { VehicleModel } from '../src/app/useVehicle';

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

describe('tire grip-use colours (round 10, L2)', () => {
  it('runs grey → yellow → orange through the stops, red from 100 %', () => {
    expect(gripColor(0)).toBe(GRIP_STOPS[0]!.color);
    expect(gripColor(0.6)).toBe(GRIP_STOPS[1]!.color);
    expect(gripColor(0.9)).toBe(GRIP_STOPS[2]!.color);
    expect(gripColor(0.99)).toBe(GRIP_STOPS[2]!.color);
    expect(gripColor(1)).toBe(GRIP_OVER);
    expect(gripColor(3.5)).toBe(GRIP_OVER);
  });

  it('blends linearly between stops', () => {
    const mid = rgb(gripColor(0.3)!), a = rgb(GRIP_STOPS[0]!.color), b = rgb(GRIP_STOPS[1]!.color);
    mid.forEach((v, i) => expect(Math.abs(v - (a[i]! + b[i]!) / 2)).toBeLessThanOrEqual(0.5));
    const q = rgb(gripColor(0.75)!), c = rgb(GRIP_STOPS[2]!.color);
    q.forEach((v, i) => expect(Math.abs(v - (b[i]! + c[i]!) / 2)).toBeLessThanOrEqual(0.5));
  });

  it('shows nothing for a tire with no grip use (in the air, no number)', () => {
    for (const u of [NaN, undefined, null, -0.1, Infinity]) expect(gripColor(u)).toBeNull();
  });

  it('colours each corner, or nothing when no corner has a number', () => {
    const c = gripColorsFor({ FL: 0, FR: 1.2, RL: NaN })!;
    expect(c).toEqual({ FL: GRIP_STOPS[0]!.color, FR: GRIP_OVER, RL: null, RR: null });
    expect(gripColorsFor({ FL: NaN, FR: NaN, RL: NaN, RR: NaN })).toBeNull();
    expect(gripColorsFor(null)).toBeNull();
  });

  it('takes the playback frame first, else the solved car, dropping unloaded tires', () => {
    const corner = (load: number) => ({ tireLoad: load });
    const model = {
      result: {
        corners: { FL: corner(3000), FR: corner(10), RL: corner(2500), RR: corner(2500) },
        grip: { corners: { FL: { utilization: 0.5 }, FR: { utilization: 0.2 }, RL: { utilization: 1.1 }, RR: { utilization: NaN } } },
      },
    } as unknown as VehicleModel;
    const u = tireGripUse(model, null)!;
    expect(u.FL).toBe(0.5);
    expect(u.FR).toBeNaN(); // 10 N: off the ground
    expect(u.RL).toBe(1.1);
    expect(u.RR).toBeNaN();
    const frame = { FL: 0.1, FR: 0.2, RL: 0.3, RR: 0.4 };
    expect(tireGripUse(model, frame)).toBe(frame);
    expect(tireGripUse(null, null)).toBeNull();
    expect(tireGripUse({ result: { corners: {} } } as unknown as VehicleModel, null)).toBeNull();
  });

  it('colours load against the load at rest: blue at half or less (lifted), grey at rest, orange from 1.5x', () => {
    expect(loadColor(0)).toBe(LOAD_STOPS[0]!.color);
    expect(loadColor(0.5)).toBe(LOAD_STOPS[0]!.color);
    expect(loadColor(-0.2)).toBe(LOAD_STOPS[0]!.color);
    expect(loadColor(1)).toBe(LOAD_STOPS[1]!.color);
    expect(loadColor(1.5)).toBe(LOAD_STOPS[2]!.color);
    expect(loadColor(3.4)).toBe(LOAD_STOPS[2]!.color);
    expect(loadColor(NaN)).toBeNull();
    // A quarter heavier: midway between grey and orange.
    const m = rgb(loadColor(1.25)!), a = rgb(LOAD_STOPS[1]!.color), b = rgb(LOAD_STOPS[2]!.color);
    m.forEach((v, i) => expect(Math.abs(v - (a[i]! + b[i]!) / 2)).toBeLessThanOrEqual(0.5));
  });

  it('load ratios from the solved car or the frame, so the outside tires differ from the inside ones', () => {
    const model = {
      staticLoads: { FL: 2000, FR: 2000, RL: 1500, RR: 0 },
      result: { corners: { FL: { tireLoad: 600 }, FR: { tireLoad: 3400 }, RL: { tireLoad: 400 }, RR: { tireLoad: 2600 } }, grip: { corners: { FL: { utilization: 0.8 }, FR: { utilization: 0.8 }, RL: { utilization: 0.8 }, RR: { utilization: 0.8 } } } },
    } as unknown as VehicleModel;
    const r = tireLoadRatio(model, null)!;
    expect(r.FL).toBeCloseTo(0.3);
    expect(r.FR).toBeCloseTo(1.7);
    expect(r.RR).toBeNaN(); // no load at rest known
    expect(tireLoadRatio(model, { FL: 4000, FR: 0, RL: 1500, RR: 1 })!.FL).toBe(2);
    // Same grip use everywhere: one colour by grip; by load the left and right differ.
    const g = tireColors('grip', model, null)!, l = tireColors('load', model, null)!;
    expect(g.FL).toBe(g.FR);
    expect(l.FL).not.toBe(l.FR);
    // A playback frame without loads shows none (not the solved car's).
    expect(tireColors('load', model, { use: { FL: 0.5, FR: 0.5, RL: 0.5, RR: 0.5 }, load: null })).toBeNull();
    expect(tireColors('grip', model, { use: { FL: 0.5, FR: 0.5, RL: 0.5, RR: 0.5 }, load: null })!.FL).toBe(gripColor(0.5));
  });
});
