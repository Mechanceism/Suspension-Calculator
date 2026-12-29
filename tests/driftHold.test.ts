// Round 17, R12c: the driver holds the drift the handbrake starts (the Drift style's drift angle).
import { describe, expect, it } from 'vitest';
import { runTest, DEFAULT_STYLE_VALUES } from '../src/core';
import { driverNumbers } from './driverNumbers';
import type { VehicleProblem } from '../src/core/optimize/vehicle';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { TEST_PRESETS, segmentSpec, planOption, driverSpeedOf, newSegment, type TestDesign } from '../src/app/tests';
import { slow } from './slow';

const { DRIFT_GAIN } = driverNumbers;

const problem = () => buildVehicleProblem(defaultDesign() as unknown as AppState).problem;
const geoms = (p: VehicleProblem) => Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));
const runIt = (p: VehicleProblem, t: TestDesign) =>
  runTest(p, geoms(p) as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t) });
const v = (x: number) => ({ text: String(x), value: x });
const MPH = 0.44704;
const turn = (style: TestDesign['style'], driftAngle = DEFAULT_STYLE_VALUES.driftAngle): TestDesign => ({
  ...TEST_PRESETS[0]!.make(), id: 'd', style, styleValues: { ...DEFAULT_STYLE_VALUES, driftAngle },
  segments: [newSegment({ name: 'Turn', path: 'left', radius: v(15), distance: v(50), speedStart: v(20 * MPH), speedEnd: v(20 * MPH) })],
});

describe('holding a drift (R12c)', () => {
  it('holds the slide the handbrake leaves in a tight turn, and finishes it', () => {
    expect(DRIFT_GAIN).toBe(0.5);
    const p = problem();
    for (const angle of [15, 25]) {
      const r = runIt(p, turn('drift', angle));
      expect(r.ended).toBeUndefined();
      const m = /held a drift \((\d+\.\d) s at (\d+)° on average/.exec(r.segments[0]!.technique ?? '');
      expect(m).not.toBeNull();
      expect(Number(m![1])).toBeGreaterThan(0.3);
      expect(Number(m![2])).toBeGreaterThan(5); // past a normal turn's sideslip
      expect(Number(m![2])).toBeLessThan(2 * angle);
    }
  }, slow(300000));

  it('only in the Drift style', () => {
    const r = runIt(problem(), turn('none'));
    expect(r.segments[0]!.technique ?? '').not.toMatch(/held a drift/);
  }, slow(300000));
});
