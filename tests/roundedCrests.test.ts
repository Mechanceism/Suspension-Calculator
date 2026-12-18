// Round 16, R7: rounded crests and dips — each grade change rounded over a length each side.
import { describe, it, expect } from 'vitest';
import { gradeAlong, heightAlong, vertCurvature, course, endGrade, startGrade } from '../src/core';
import { newSegment, segmentSpec, junctionRounding, defaultChecks, ROUNDING_LENGTH, type TestDesign, type TestSegment } from '../src/app/tests';
import { importProject, importTests, serializeProject, FORMAT_VERSION } from '../src/app/project';
import { defaultDesign, pickDesign, useApp, type AppState } from '../src/app/store';

const f = (v: number) => ({ text: String(v), value: v });
const seg = (grade: number, distance = 30, over: Partial<TestSegment> = {}) => newSegment({ grade: f(grade), distance: f(distance), speedStart: f(10), speedEnd: f(10), ...over });
const test = (segments: TestSegment[], rounding?: TestDesign['rounding']): TestDesign =>
  ({ id: 't', name: 't', segments, checks: defaultChecks(), profile: 'default', rank: 1, onFail: 'report', enabled: true, ride: true, handling: false, ...(rounding ? { rounding } : {}) });

describe('rounded crests and dips', () => {
  it('each change takes the smaller setting of its two segments, within their lengths', () => {
    const t = test([seg(10), seg(-10), seg(-10), seg(5, 6)]);
    expect(junctionRounding(t, 0)).toBe(ROUNDING_LENGTH.slight); // default Slight
    expect(junctionRounding(t, 1)).toBe(0); // no change of grade
    expect(junctionRounding({ ...t, rounding: 'none' }, 0)).toBe(0);
    // Large: 10 m, but the last segment is 6 m long (its only rounded end: all of it).
    expect(junctionRounding({ ...t, rounding: 'large' }, 2)).toBe(6);
    // A segment set to None keeps both its edges sharp.
    const ledge = test([seg(0), seg(-50, 4, { rounding: 'none' }), seg(0)], 'large');
    expect([junctionRounding(ledge, 0), junctionRounding(ledge, 1)]).toEqual([0, 0]);
    // Up to the segment's end: half of a segment rounded at both ends.
    const end = test([seg(0, 40), seg(8, 20), seg(0, 40)], 'end');
    expect(junctionRounding(end, 0)).toBe(10);
    // A transition next to it rounds it by itself.
    expect(junctionRounding(test([seg(0), seg(0, 10, { transition: true }), seg(8)]), 0)).toBe(0);
  });

  it('the core spec: halfway grades at the change, the grade continuous and the curvature where it bends', () => {
    const t = test([seg(10), seg(-10)]);
    const [a, b] = t.segments.map((s) => segmentSpec(s, t));
    const g = Math.atan(0.1), L = ROUNDING_LENGTH.slight;
    expect(a!.gradeOut).toEqual({ length: L, to: 0 });
    expect(b!.gradeIn).toEqual({ length: L, from: 0 });
    expect(gradeAlong(a!, a!.distance)).toBeCloseTo(gradeAlong(b!, 0), 12);
    expect(endGrade(a!)).toBeCloseTo(startGrade(b!), 12);
    expect(gradeAlong(a!, 10)).toBeCloseTo(g, 12);
    expect(gradeAlong(a!, a!.distance - L / 2)).toBeCloseTo(g / 2, 12);
    // A crest: the curvature is −Δγ / (2 L) on each side of the change, 0 elsewhere.
    expect(vertCurvature(a!, a!.distance - 1)).toBeCloseTo(-(2 * g) / (2 * L), 12);
    expect(vertCurvature(b!, 1)).toBeCloseTo(-(2 * g) / (2 * L), 12);
    expect(vertCurvature(a!, 10)).toBe(0);
    // The top is lower than the sharp corner (by about L·Δγ / 4), and the road meets the straight grade again past it.
    const sharp = test([seg(10), seg(-10)], 'none');
    const [sa, sb] = sharp.segments.map((s) => segmentSpec(s, sharp));
    const top = heightAlong(a!, a!.distance), sharpTop = heightAlong(sa!, sa!.distance);
    expect(sharpTop - top).toBeCloseTo((L * 2 * g) / 4, 2);
    expect(top + heightAlong(b!, b!.distance)).toBeCloseTo(sharpTop + heightAlong(sb!, sb!.distance), 2);
    // The course drawn and driven over is continuous.
    const pts = course([a!, b!], 0.5);
    const steps = pts.slice(1).map((p, i) => Math.abs(p.z - pts[i]!.z));
    expect(Math.max(...steps)).toBeLessThan(0.06);
  });

  it('saved with the test and the segment; files from before open with None', () => {
    const t = { ...test([seg(10), seg(-10, 30, { rounding: 'none' })], 'large'), name: 'Hill' };
    useApp.setState({ ...defaultDesign(), tests: [t] } as Partial<AppState>);
    const file = JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'P')));
    expect(file.formatVersion).toBe(FORMAT_VERSION);
    const back = importProject(file).design.tests[0]!;
    expect(back.rounding).toBe('large');
    expect(back.segments[1]!.rounding).toBe('none');
    // An older file: its tests weren't rounded.
    const old = { ...file, formatVersion: 68, tests: file.tests.map((x: Record<string, unknown>) => { const { rounding: _r, ...rest } = x; void _r; return rest; }) };
    expect(importProject(old).design.tests[0]!.rounding).toBe('none');
    expect(importTests({ ...old, format: 'suspension-calculator-tests' }).tests[0]!.rounding).toBe('none');
    // A new file without it (a new test): Slight.
    const now = { ...file, tests: old.tests };
    expect(importProject(now).design.tests[0]!.rounding).toBeUndefined();
    expect(junctionRounding(importProject(now).design.tests[0]!, 0)).toBe(0); // the segment's own None
  });
});
