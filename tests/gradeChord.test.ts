import { describe, expect, it } from 'vitest';
import { rideRun } from '../src/core/tests/rideWorld';
import type { AppState } from '../src/app/store';
import { defaultDesign } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import type { SegmentSpec } from '../src/core/tests/segments';
import { slow } from './slow';

// Over a change of grade the car pitches as its wheelbase passes it, so both axles stay on the road as drawn
// (user review 6: past a crest the rear sank into the road while the grade eased over a fixed 0.3 s).
describe('grade over a hill: the slope between the axles', () => {
  it('keeps the rear axle on the road through a 6 % up / 6 % down hill', () => {
    const p = buildVehicleProblem(defaultDesign() as unknown as AppState).problem;
    const geoms = Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry]));
    const seg = (o: Partial<SegmentSpec>): SegmentSpec => ({ distance: 30, v0: 10, v1: 10, path: 'straight', radius: 0, grade: 0, bank: 0, ...o });
    const g = Math.atan(0.06);
    const segs = [seg({}), seg({ grade: g }), seg({ grade: -g }), seg({})];
    const run = rideRun(p, geoms, segs, { hz: 50 });
    // (M3f2: this was checked on the old road-frame model, the car placed by the frame's grade, pivoted about its front axle
    // with its rear on the road by the chord between them. The world car's tires are on the road by their own contact.)
    // On each slope the body sits along it: its nose-up slope in the world the road's (the body frame's forward axis).
    const slope = (f: (typeof run.frames)[number]) => { const [w, x, y, z] = f.world!.o; return 2 * (w * z - x * y); };
    const mid = run.frames.filter((f) => f.s > 8 && f.s < 28);
    expect(mid.length).toBeGreaterThan(100);
    for (const f of mid) expect(Math.abs(slope(f) - Math.tan(f.grade))).toBeLessThan(0.005);
    // Over the sharp crest at 10 m/s the rears leave the road a moment (a 12 % kink in the road) and land back.
    const dt = run.frames[1]!.t - run.frames[0]!.t;
    const off = run.frames.filter((f) => f.ride!.tireLoad.RL <= 1 && f.ride!.tireLoad.RR <= 1).length * dt;
    expect(off).toBeGreaterThan(0);
    expect(off).toBeLessThan(0.3);
    const end = run.frames.at(-1)!.ride!.tireLoad, rest = run.frames[0]!.ride!.tireLoad;
    for (const id of ['RL', 'RR'] as const) expect(Math.abs(end[id] / rest[id] - 1)).toBeLessThan(0.02);
  }, slow(120000));
});
