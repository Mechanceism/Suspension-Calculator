import { describe, expect, it } from 'vitest';
import { rideRun, PROFILES, type SegmentSpec, type TestSegmentSpec } from '../src/core';
import { carProfileDesign } from '../src/app/carProfiles';
import type { AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';

// Round 6 follow-up (the riding mower on the user's Drop test): at walking pace off a 45° slope it pivoted on its
// rear wheels, turned past 90° before its front tires found the slope, then was thrown ~2.3 m over the lip and went
// on tumbling. In the air the center of mass now keeps its own horizontal speed, each axle's ground is looked up
// where the pitch puts it, a round tire meets a lip's edge or a slope as a circle, and the road's push on it acts
// at the contact patch (along the slope too); a car whose CG goes over its front or rear wheels ends the run.
const mower = () => buildVehicleProblem(carProfileDesign('mower') as unknown as AppState).problem;
const geomsOf = (p: ReturnType<typeof mower>) => Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry]));
// (Its parts set not to break, round 11 M4a: the tumble is the test.)
const UNBROKEN = { ...PROFILES.default.checks, partOverload: { severity: 'pass' as const } };
const seg = (o: Partial<TestSegmentSpec>): TestSegmentSpec => ({ distance: 20, v0: 2.5, v1: 2.5, path: 'straight', radius: 0, grade: 0, bank: 0, checks: UNBROKEN, ...o });
const S45 = Math.SQRT1_2;

describe('the mower rolls off a 45° slope at walking pace', () => {
  const segs = [seg({}), { ...seg({ distance: 6.096, grade: Math.atan(-1) }), coast: true } as SegmentSpec, seg({})];
  const p = mower();
  const r = rideRun(p, geomsOf(p) as never, segs, { hz: 40, handling: true, driverSpeed: true });
  // The front axle's height over the lip (m): the road under it plus the pose's heave (with the flight's height).
  const roadZ = (f: { segment: number; s: number }) => (f.segment === 0 ? 0 : f.segment === 1 ? -f.s * S45 : -6.096 * S45);
  it('never above the lip (it was thrown 2.3 m up), never past 90° nose down while it runs', () => {
    let up = -Infinity, pitch = 0;
    for (const f of r.frames.filter((f) => f.segment >= 1)) {
      up = Math.max(up, roadZ(f) + f.ride!.pose.heave / 1000);
      pitch = Math.max(pitch, f.ride!.pose.pitch - f.grade);
    }
    expect(up).toBeLessThan(0.5);
    expect(pitch).toBeLessThan(Math.PI / 2);
  });
  it('down the slope it speeds up as the drop allows (the road pushes along it), not more', () => {
    // On the world model (M3f2) it goes over its nose 1.7 m down the face (it reached the bottom at 5+ m/s on the old
    // road-frame model): checked where it got to, its speed what the drop so far allows (and the 0.5 m it may fall on).
    const last = r.frames.filter((f) => f.segment >= 1).at(-1)!;
    const drop = last.segment === 1 ? last.s * S45 : 6.096 * S45;
    expect(last.speed).toBeGreaterThan(3);
    expect(last.speed).toBeLessThan(Math.sqrt(2.5 ** 2 + 2 * 9.81 * (drop + 0.5)) + 0.5);
  });
  it('a crash at the bottom ends the run (flipped end over end), it does not tumble on', () => {
    if (r.ended) {
      expect(r.ended.why).toBe('rolledOver');
      expect(r.findings[r.ended.segment]!.some((f) => f.check === 'rollover' && f.severity === 'fail')).toBe(true);
    }
    const last = r.frames[r.frames.length - 1]!;
    expect(Math.abs(last.ride!.pose.pitch - last.grade)).toBeLessThan(Math.PI / 2);
  });
});
