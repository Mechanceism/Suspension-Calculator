// Round 16, R8: the driving styles' values as settings (handbrake time, left-foot throttle share, line-lock time).
import { describe, expect, it } from 'vitest';
import { runTest, DEFAULT_STYLE_VALUES } from '../src/core';
import type { VehicleProblem } from '../src/core/optimize/vehicle';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { TEST_PRESETS, segmentSpec, planOption, driverSpeedOf, newSegment, type TestDesign } from '../src/app/tests';
import { serializeProject, importProject } from '../src/app/project';
import { slow } from './slow';
import { withGenericTires } from './genericTires';

// (Round 47, B11: the default car, the FSAE car, on its generic tires: the pulls' lengths as set up on them.)
const problem = () => buildVehicleProblem(withGenericTires('fsae') as unknown as AppState).problem;
const geoms = (p: VehicleProblem) => Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));
const runIt = (p: VehicleProblem, t: TestDesign) =>
  runTest(p, geoms(p) as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t) });
const v = (x: number) => ({ text: String(x), value: x });
const MPH = 0.44704;

describe('the driving styles\' values', () => {
  it('go with the segments that use a style; saved and read back', () => {
    const t: TestDesign = { ...TEST_PRESETS[0]!.make(), id: 't', style: 'drift', styleValues: { handbrake: 0.8, leftFoot: 0.4, lineLock: 2, driftAngle: 30 } };
    expect(segmentSpec(t.segments[0]!, t).styleValues).toEqual({ handbrake: 0.8, leftFoot: 0.4, lineLock: 2, driftAngle: 30 });
    expect(segmentSpec(t.segments[0]!, { ...t, style: 'none' }).styleValues).toBeUndefined();
    expect(segmentSpec(t.segments[0]!, { ...t, styleValues: undefined }).styleValues).toBeUndefined(); // the core's defaults
    expect(DEFAULT_STYLE_VALUES).toEqual({ handbrake: 0.5, leftFoot: 0.3, lineLock: 1.5, driftAngle: 25 });
    const d = defaultDesign();
    const file = JSON.parse(JSON.stringify(serializeProject({ ...d, tests: [t] } as never, 'S')));
    expect(importProject(file).design.tests[0]!.styleValues).toEqual({ handbrake: 0.8, leftFoot: 0.4, lineLock: 2, driftAngle: 30 });
    file.tests[0].styleValues = { handbrake: -1, leftFoot: 'x', lineLock: 3 };
    expect(importProject(file).design.tests[0]!.styleValues).toEqual({ handbrake: 0.5, leftFoot: 0.3, lineLock: 3, driftAngle: 25 });
  });

  it('the line-lock holds as long as set', () => {
    const p = problem();
    const t: TestDesign = {
      ...TEST_PRESETS[0]!.make(), id: 'd', style: 'drag',
      segments: [newSegment({ name: 'Launch', distance: v(30), speedStart: v(0), speedEnd: v(40 * MPH) })],
    };
    expect(runIt(p, t).segments[0]!.technique).toMatch(/line-lock burnout before the launch \(1\.5 s/);
    expect(runIt(p, { ...t, styleValues: { ...DEFAULT_STYLE_VALUES, lineLock: 0.8 } }).segments[0]!.technique).toMatch(/line-lock burnout before the launch \(0\.8 s/);
    expect(runIt(p, { ...t, styleValues: { ...DEFAULT_STYLE_VALUES, lineLock: 0 } }).segments[0]!.technique ?? '').not.toMatch(/line-lock/);
  }, slow(240000));

  it('the handbrake is pulled as long as set', () => {
    const p = problem();
    const t: TestDesign = {
      // (Speeds as maximums: grip only lowered *In* until the run spun in the turn, cutting the pull short — round 18's
      // order of the ladder's ways; the pull's length is what's tested here.)
      ...TEST_PRESETS[0]!.make(), id: 'h', style: 'drift', speedMode: 'max',
      segments: [
        newSegment({ name: 'In', distance: v(40), speedStart: v(35 * MPH), speedEnd: v(25 * MPH) }),
        newSegment({ name: 'Turn', path: 'left', radius: v(20), distance: v(30), speedStart: v(25 * MPH), speedEnd: v(25 * MPH) }),
      ],
    };
    const secs = (r: ReturnType<typeof runIt>) => Number(/handbrake into the turn \((\d+\.\d) s/.exec(r.segments.map((s) => s.technique ?? '').join(' '))?.[1] ?? NaN);
    const short = secs(runIt(p, t));
    const long = secs(runIt(p, { ...t, styleValues: { ...DEFAULT_STYLE_VALUES, handbrake: 1.2 } }));
    expect(short).toBeCloseTo(0.5, 1);
    expect(long).toBeGreaterThan(short + 0.4);
  }, slow(240000));
});
