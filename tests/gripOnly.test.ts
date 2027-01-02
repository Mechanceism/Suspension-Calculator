import { describe, expect, it } from 'vitest';
import { planSpeeds, type PlanCar } from '../src/core/tests/plan';
import { G, type SegmentSpec } from '../src/core/tests/segments';
import { rideScore } from '../src/core/tests/score';
import { TEST_PRESETS, planOption } from '../src/app/tests';
import { defaultDesign } from '../src/app/store';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';

const car: PlanCar = {
  muFront: 1, muRear: 1, frontShare: 0.5, cgHeight: 500, wheelbase: 2500, track: 1500, brakeBias: 0.65, driveSplit: 0,
  brakesFront: true, brakesRear: true, drivenFront: false, drivenRear: true, mass: 1000,
};
const seg = (o: Partial<SegmentSpec>): SegmentSpec => ({ distance: 100, v0: 10, v1: 10, path: 'straight', radius: 0, grade: 0, bank: 0, ...o });

// Round 4 (F6): grip only — no set-speed caps; the grip limits the turns, braking and accelerating (round 13, O5b: and,
// without a powertrain, the straights too — the top speed that capped them is gone).
describe('grip only', () => {
  it('the set speeds are not caps: turns at the grip, straights as far as the grip takes them, the start and the end kept', () => {
    const segs = [seg({ v0: 0, distance: 200 }), seg({ distance: 60, path: 'left', radius: 30 }), seg({ distance: 200 }), seg({ distance: 40, v1: 0 })];
    const capped = planSpeeds(segs, car, [0.95, 0.95, 0.95, 0.95]);
    const free = planSpeeds(segs, car, [0.95, 0.95, 0.95, 0.95], [], { gripOnly: {} });
    for (const pl of capped.plans) for (const v of pl.v) expect(v).toBeLessThanOrEqual(10 + 1e-6);
    // The turn at its grip: √(0.95 μ g R) ≈ 16.7 m/s, above the set 10.
    const vTurn = Math.sqrt(0.95 * G * 30);
    expect(Math.max(...free.plans[1]!.v)).toBeCloseTo(vTurn, 1);
    // No top speed (O5b): the straight after the turn speeds up until it must brake for the stop — well past the 30 m/s
    // a top speed of the highest set speed's kind would have held it to; never more than the grip allows from the turn's exit.
    const top = Math.max(...free.plans[2]!.v);
    expect(top).toBeGreaterThan(30);
    expect(top).toBeLessThan(Math.sqrt(vTurn * vTurn + 2 * 0.95 * G * 200) + 1e-6);
    // It starts at the first segment's start speed and stops at the end; faster than capped.
    expect(free.plans[0]!.v[0]).toBe(0);
    expect(free.plans[3]!.v[free.plans[3]!.v.length - 1]).toBeCloseTo(0, 6);
    expect(free.time).toBeLessThan(capped.time - 5);
  });

  it('a segment the ladder drives at its set speeds keeps them as caps; the others stay at their grip (F11)', () => {
    const segs = [seg({ v0: 0, distance: 200 }), seg({ distance: 60, path: 'left', radius: 30 }), seg({ distance: 200 }), seg({ distance: 40, v1: 0 })];
    const free = planSpeeds(segs, car, [0.95, 0.95, 0.95, 0.95], [], { gripOnly: {} });
    const capped = planSpeeds(segs, car, [0.95, 0.95, 0.95, 0.95], [], { gripOnly: { capped: [false, true, false, false] } });
    for (const v of capped.plans[1]!.v) expect(v).toBeLessThanOrEqual(10 + 1e-6);
    expect(Math.max(...free.plans[1]!.v)).toBeGreaterThan(15);
    expect(Math.max(...capped.plans[2]!.v)).toBeGreaterThan(25); // the straight after it is still free
    expect(capped.time).toBeGreaterThan(free.time);
  });

  it('the lap presets are grip only, without a top speed (O5b); saved and read back; an older file’s top speed dropped (format 66)', () => {
    for (const label of ['Autocross (simple)', 'Autocross (complex)', 'Balanced']) expect(TEST_PRESETS.find((x) => x.label.startsWith(label))!.make().speedMode).toBe('grip');
    expect(TEST_PRESETS.find((x) => x.label.startsWith('Pothole'))!.make().speedMode).toBe('max');
    const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Balanced'))!.make(), id: 'b' };
    expect(planOption(t).plan).toEqual({ gripTarget: 0.95, back: 2, line: true, gripOnly: true, compare: true }); // (back: round 12, N7; line: round 13, O4; compare: round 47, B9)
    expect(planOption(t, false).plan).toEqual({ gripTarget: 0.95, back: 2, ladder: false, line: true, gripOnly: true, compare: true });
    const d = defaultDesign();
    d.tests = [t];
    const file = JSON.parse(JSON.stringify(serializeProject(d, 'G')));
    expect(file.formatVersion).toBe(FORMAT_VERSION);
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(66);
    const back = importProject(file).design.tests[0]!;
    expect(back.speedMode).toBe('grip');
    // A format-65 file with a top speed: read, the top speed dropped.
    const old = { ...file, formatVersion: 65, tests: file.tests.map((x: object) => ({ ...x, topSpeed: { text: '40', value: 40 } })) };
    const read = importProject(old).design.tests[0]!;
    expect(read.speedMode).toBe('grip');
    expect('topSpeed' in read).toBe(false);
  });

  it('wheel lift is noted, not scored', () => {
    const m = { liftTime: 0, bumpStopTime: 0.1, loadVariation: 0.2, heaveAccRms: 1, maxPathError: 0.3, maxSideslip: 2 } as Parameters<typeof rideScore>[0];
    expect(rideScore({ ...m!, liftTime: 3 })).toBe(rideScore(m));
  });
});
