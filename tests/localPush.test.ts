// Round 12, N8 (user): "anytime the tires are not near the limit of grip, the car could be pushed harder … at about 5 seconds
// all the way to about 9.5 the wheels' grip and load is low … the corner before and the small straight could have been
// accelerated harder into braking harder … a segment can be broken into smaller accelerate and braking chunks if needed.
// The segments were designed to be building blocks for the user, not necessarily the driver's limitation."
// The ladder held the user's sweeper at the hairpin's speed for all its 40 m ("hold the speed": the first way that
// passed). Now the ways and a lower push are tried quickest-planned first, and the driver eases off only over the
// stretch where it went wrong (from a little before it to the segment's end).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { planSpeeds, type PlanCar } from '../src/core/tests/plan';
import { G, type SegmentSpec } from '../src/core/tests/segments';
import { runTest, planStartOf } from '../src/core/tests/run';
import type { AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, planOption, driverSpeedOf, type TestDesign } from '../src/app/tests';
import { importProject } from '../src/app/project';
import { saveResult, readResults } from '../src/app/savedResults';
import { slow } from './slow';

const car: PlanCar = {
  muFront: 1, muRear: 1, frontShare: 0.5, cgHeight: 500, wheelbase: 2500, track: 1500, brakeBias: 0.65, driveSplit: 0,
  brakesFront: true, brakesRear: true, drivenFront: false, drivenRear: true, mass: 1000,
};
const seg = (o: Partial<SegmentSpec>): SegmentSpec => ({ distance: 100, v0: 30, v1: 30, path: 'straight', radius: 0, grade: 0, bank: 0, ...o });
const at = (pl: { s: number[]; v: number[] }, s: number) => pl.v[pl.s.findIndex((x) => x >= s - 1e-9)]!;

describe('the driver eases off over a stretch of a segment, not all of it (N8)', () => {
  // The turn set at 14 m/s (below its 95 % grip, 15.3 m/s: grip left to brake in it); 70 % allows 13.1 m/s.
  const segs = [seg({ distance: 100 }), seg({ distance: 60, path: 'left', radius: 25, v0: 14, v1: 14 }), seg({ distance: 80 })];
  const v70 = Math.sqrt(0.7 * G * 25);

  it('the planner: a stretch from partway in takes its push there only; from 0 (or none) is the whole segment as before', () => {
    const whole = planSpeeds(segs, car, [0.95, 0.7, 0.95]);
    expect(planSpeeds(segs, car, [0.95, 0.7, 0.95], [], { from: [0, 0, 0], base: 0.95 })).toEqual(whole);
    const part = planSpeeds(segs, car, [0.95, 0.7, 0.95], [], { from: [0, 30, 0], base: 0.95 });
    // Before the stretch: the turn at its set speed (the full push allows it); in it: at 70 %, braked down in the turn.
    expect(at(part.plans[1]!, 10)).toBeCloseTo(14, 6);
    expect(v70).toBeLessThan(14);
    for (let k = 0; k < part.plans[1]!.s.length; k++) if (part.plans[1]!.s[k]! >= 30) expect(part.plans[1]!.v[k]!).toBeLessThanOrEqual(v70 + 1e-6);
    for (const v of whole.plans[1]!.v) expect(v).toBeLessThanOrEqual(v70 + 1e-6);
    expect(part.time).toBeLessThan(whole.time - 0.1);
    // A way of taking it (hold the speed) over the stretch only: its lowest speed there, the full push before it.
    // (The straight after it set at 8 m/s: the turn's lowest speed is its end.)
    const slow = [segs[0]!, segs[1]!, seg({ distance: 80, v0: 8, v1: 8 })];
    const hold = planSpeeds(slow, car, [0.95, 0.95, 0.95], ['plan', 'hold', 'plan'], { from: [0, 30, 0], base: 0.95 });
    expect(at(hold.plans[1]!, 10)).toBeCloseTo(14, 6);
    for (let k = 0; k < hold.plans[1]!.s.length; k++) if (hold.plans[1]!.s[k]! >= 30) expect(hold.plans[1]!.v[k]!).toBeLessThanOrEqual(8 + 1e-6);
    const holdAll = planSpeeds(slow, car, [0.95, 0.95, 0.95], ['plan', 'hold', 'plan']);
    // (Its first point is the one before's end, braked for it.)
    for (const v of holdAll.plans[1]!.v.slice(1)) expect(v).toBeLessThanOrEqual(8 + 1e-6);
  });

  const file = () => JSON.parse(readFileSync(new URL('./fixtures/hairpinSpin.susp.json', import.meta.url), 'utf8'));
  it('the user\'s Autocross (simple): the sweeper pushed a little less, not held at the hairpin\'s speed; quicker than 14.83 s', () => {
    const { design } = importProject(file());
    const d = design as unknown as AppState;
    const { problem: p } = buildVehicleProblem(d);
    const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
    const t = { ...(d.tests[0]! as TestDesign), centerLine: true }; // (The case as found, on the road's center: round 13, O4's planned line drives it otherwise.)
    const r = runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t), plan: { ...planOption(t).plan!, o11: false }, catchSlides: false, feet: false }); // (O6, O10, O11: the driver and the ladder as the case was found, before it caught slides, a person's feet and the push kept — with O11 the sweeper keeps 95 %, its turn at 97 % speed)
    expect(r.passed).toBe(true);
    expect(r.ended).toBeUndefined();
    expect(r.time!).toBeLessThan(14); // (14.83 s before N8)
    const sweeper = r.segments[2]!;
    expect(sweeper.approach).toBe('plan');
    expect(sweeper.gripTarget!).toBeGreaterThan(0.85);
    expect(sweeper.gripTarget!).toBeLessThan(0.95);
    expect(at(sweeper.plan!, 20)).toBeGreaterThan(12); // (held at 9.2 m/s before)
    expect(sweeper.findings.find((f) => f.check === 'gripTarget')!.text).toMatch(/at 95 % it failed over time \(also tried: [a-z ,;]+\)$/);
    // The hairpin slowed down over its end only (for the exit), and that is carried into a run started from this one.
    const hp = r.segments[3]!;
    expect(hp.pushFrom!).toBeGreaterThan(5);
    expect(hp.pushFrom!).toBeLessThan(20);
    expect(planStartOf(r)![3]).toMatchObject({ from: hp.pushFrom });
    // Saved with the results and read back.
    const back = readResults(JSON.parse(JSON.stringify({ x: saveResult('x', r) })));
    expect(back.x!.segments[3]!.pushFrom).toBeCloseTo(hp.pushFrom!, 9);
    expect(back.x!.segments[2]!.pushFrom).toBeUndefined();
  }, slow(300000));
});
