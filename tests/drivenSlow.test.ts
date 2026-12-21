import { describe, expect, it } from 'vitest';
import { rideRun, type SegmentSpec } from '../src/core';
import { carProfileDesign } from '../src/app/carProfiles';
import type { AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { slow } from './slow';

// Round 6 follow-up (the riding mower on the Drop test, Grip only, played without a run of it): driven to a plan
// made for 60 mph, the mower (9 km/h) ran out of the segment's step cap — a few times its planned time — 18 m short
// of the lip and was put at the next segment's start: it jumped to the drop. A driven segment now lasts until the
// car covers it; only a car that stops making progress ends the run (stuck).
const mower = () => buildVehicleProblem(carProfileDesign('mower') as unknown as AppState).problem;
const geomsOf = (p: ReturnType<typeof mower>) => Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry]));
const seg = (o: Partial<SegmentSpec>): SegmentSpec => ({ distance: 60, v0: 26.8, v1: 26.8, path: 'straight', radius: 0, grade: 0, bank: 0, ...o });
const along = (f: { segment: number; s: number }, segs: SegmentSpec[]) => segs.slice(0, f.segment).reduce((a, sg) => a + sg.distance, 0) + f.s;

describe('a driven segment lasts until the car covers it', () => {
  it('the mower set to 60 mph: driven at its own top speed to the end, no jump to the next segment', () => {
    const p = mower();
    const segs = [seg({ distance: 60, v0: 0, v1: 26.8 }), seg({ distance: 30 })];
    const r = rideRun(p, geomsOf(p) as never, segs, { hz: 10, handling: true, driverSpeed: true });
    expect(r.ended).toBeUndefined();
    const fr = r.frames;
    // At ~2.5 m/s: at most ~0.3 m between frames 0.1 s apart (it jumped 18 m).
    let worst = 0;
    for (let k = 1; k < fr.length; k++) worst = Math.max(worst, along(fr[k]!, segs) - along(fr[k - 1]!, segs));
    expect(worst).toBeLessThan(1);
    const last = fr[fr.length - 1]!;
    expect(last.segment).toBe(1);
    expect(along(last, segs)).toBeGreaterThan(89);
    // ~90 m at ≤ 9 km/h: over 35 s (the old cap allowed 23 s for the first segment).
    expect(last.t).toBeGreaterThan(35);
  }, slow(120000));
  it('a car that cannot move (no driven wheels, from standstill) is stuck: the run ends there, did not finish', () => {
    const p = mower();
    for (const id of ['FL', 'FR', 'RL', 'RR'] as const) p.settings[id] = { ...p.settings[id], drive: 'none' };
    const segs = [seg({ distance: 40, v0: 0, v1: 10 })];
    const r = rideRun(p, geomsOf(p) as never, segs, { hz: 10, handling: true, driverSpeed: true });
    expect(r.ended?.why).toBe('stuck');
    expect(r.findings[0]!.some((f) => f.severity === 'fail' && /Stuck/.test(f.text))).toBe(true);
    expect(r.ended!.t).toBeLessThan(10);
  }, slow(120000));
});
