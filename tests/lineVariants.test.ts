/**
 * Round 13, O5: the quickest line — the planned line solved a few ways (least curvature, a later or an earlier apex, a
 * shorter way), the quickest by planned time driven; a segment whose car can't hold its line gets a line nearer the
 * road's middle (a ladder rung, like a lower push); plannedLine keeps the lines it solved.
 */
import { describe, expect, it } from 'vitest';
import { plannedLine, lineAt } from '../src/core/tests/line';
import { runTest } from '../src/core';
import { LINE_VARIANTS, LINE_SHARES, planStartOf } from '../src/core/tests/run';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, newSegment, planOption, driverSpeedOf, type TestDesign } from '../src/app/tests';

const mk = (path: 'straight' | 'left' | 'right', distance: number, radius: number, width: number) =>
  newSegment({ path, distance: { text: String(distance), value: distance }, radius: { text: String(radius), value: radius }, width: { text: String(width), value: width } });
// A 90° left of 20 m on an 8 m track between two straights, speeds as maximums.
const R = 20, TURN = (Math.PI / 2) * R;
const test = { id: 't', segments: [mk('straight', 40, 0, 8), mk('left', TURN, R, 8), mk('straight', 40, 0, 8)], speedMode: 'max' } as unknown as TestDesign;
const specs = test.segments.map((s) => segmentSpec(s, test)).map((s) => ({ ...s, v0: 30, v1: 30 }));
const kOver = (line: ReturnType<typeof plannedLine>, a: number, b: number) => {
  let sum = 0, n = 0;
  for (let s = a; s <= b; s += 0.5) { sum += Math.abs(lineAt(line, 40 + s).k); n++; }
  return sum / n;
};

describe('the line’s variants', () => {
  const least = plannedLine(specs, { carWidth: 1.4 });
  it('a later apex straightens the turn’s exit (its curvature moves to the entry); an earlier one the other way', () => {
    const later = plannedLine(specs, { carWidth: 1.4, apex: 0.5 }), earlier = plannedLine(specs, { carWidth: 1.4, apex: -0.5 });
    const h = TURN / 2;
    const tilt = (l: typeof least) => kOver(l, h, TURN) - kOver(l, 0, h); // exit minus entry
    expect(tilt(later)).toBeLessThan(tilt(least) - 1e-4);
    expect(tilt(earlier)).toBeGreaterThan(tilt(least) + 1e-4);
  });
  it('a segment’s share keeps its line nearer the road’s middle there, and only there', () => {
    const shares = [LINE_SHARES[0]!, LINE_SHARES[2]!, LINE_SHARES[0]!];
    const gentler = plannedLine(specs, { carWidth: 1.4, shares });
    const most = (l: typeof least, a: number, b: number) => { let m = 0; for (let s = a; s <= b; s += 0.5) m = Math.max(m, Math.abs(lineAt(l, s).n)); return m; };
    expect(most(gentler, 40, 40 + TURN)).toBeLessThan(most(least, 40, 40 + TURN) * 0.5);
    // Its room: (8 − 1.4) / 2 · (1 − 0.95).
    expect(most(gentler, 40, 40 + TURN)).toBeLessThanOrEqual(3.3 * (1 - LINE_SHARES[2]!) + 1e-6);
    // Away from the turn the line is free to leave the middle again: well out of the turn's band before the straights end.
    expect(Math.abs(lineAt(gentler, 25).n)).toBeGreaterThan(3.3 * (1 - LINE_SHARES[2]!) + 0.2);
  });
  it('the same road and options give the same line, another width another', () => {
    expect(plannedLine(specs, { carWidth: 1.4 })).toEqual(least);
    expect(plannedLine(specs.map((s) => ({ ...s })), { carWidth: 1.4 })).toEqual(least);
    expect(plannedLine(specs, { carWidth: 1.5 })).not.toEqual(least);
  });
});

describe('the run takes the quickest variant', () => {
  const d = { ...defaultDesign(), tests: [] } as unknown as AppState;
  const { problem: p } = buildVehicleProblem(d);
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
  const run = (t: TestDesign, start?: ReturnType<typeof planStartOf>) => {
    const po = planOption(t);
    return runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...po, ...(start ? { plan: { ...po.plan!, start } } : {}) });
  };
  const t = { ...test, segments: test.segments.map((s) => ({ ...s, speedStart: { text: '25', value: 25 }, speedEnd: { text: '25', value: 25 } })) } as TestDesign;
  const auto = run(t);
  it('every segment reports the variant taken; a run started from it keeps it', () => {
    const v = auto.segments[0]!.lineVariant!;
    expect(v).toBeGreaterThanOrEqual(0);
    expect(v).toBeLessThan(LINE_VARIANTS.length);
    expect(auto.segments.every((s) => s.lineVariant === v)).toBe(true);
    const start = planStartOf(auto)!;
    expect(start.some((x) => x?.lineVariant === v)).toBe(true);
    expect(run(t, start).segments[0]!.lineVariant).toBe(v);
  });
  it('one way (as before round 47): the variant taken plans no slower than any other', () => {
    const one = { ...t, oneWay: true } as TestDesign;
    const times = LINE_VARIANTS.map((_, k) => run(one, [{ shape: 'plan', target: t.gripTarget ?? 0.95, lineVariant: k }, null, null]));
    times.forEach((r, k) => expect(r.segments[0]!.lineVariant).toBe(k));
    const best = Math.min(...times.map((r) => r.plannedTime!));
    expect(run(one).plannedTime!).toBeLessThanOrEqual(best + 0.05);
  });
  it('every way (round 47, B9, the default): the drive kept is the quickest of the variants driven', () => {
    const times = LINE_VARIANTS.map((_, k) => run(t, [{ shape: 'plan', target: t.gripTarget ?? 0.95, lineVariant: k }, null, null]).time!);
    expect(auto.time!).toBeLessThanOrEqual(Math.min(...times) + 1e-6);
    expect(auto.lineCheck).toBeUndefined();
  });
  it('the test kept to the road’s center has no variant', () => {
    expect(run({ ...t, centerLine: true }).segments[0]!.lineVariant).toBeUndefined();
  });
  it('a segment failing off its line after everything else tries gentler lines; none cures it, so it is back on the test’s line', () => {
    // The turn narrower than the car (1 m): off the track at any speed, on any line — from the end of the first straight,
    // where the track narrows into it; the run ends there, the turn not reached.
    const narrow = { ...t, segments: t.segments.map((s, i) => (i === 1 ? { ...s, width: { text: '1', value: 1 } } : s)) } as TestDesign;
    const r = run(narrow);
    const s0 = r.segments[0]!;
    expect(r.ended?.segment).toBe(0);
    expect(s0.findings.some((f) => f.check === 'pathError' && f.severity === 'fail')).toBe(true);
    expect(s0.lineTried).toBe(LINE_SHARES.length - 1);
    expect(r.segments.every((s) => s.lineLevel === undefined)).toBe(true);
  });
});
