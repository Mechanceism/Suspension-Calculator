/**
 * Round 13, O9: the road is drawn at the width the run takes — the course type's or the segment's, else the *Off the
 * line* lane as a share of the car's width — not at a view setting (150 % of the car before, while the run's lane was
 * 200 %: the track's edges drawn in O8b sat outside the road).
 */
import { describe, expect, it } from 'vitest';
import { runTrackWidths, segmentSpec, TEST_PRESETS, type TestDesign } from '../src/app/tests';
import { offCourseLimit } from '../src/core/tests/ride';
import { laneShare, PROFILES } from '../src/core/tests/checks';

const preset = (label: string) => ({ ...TEST_PRESETS.find((x) => x.label.startsWith(label))!.make(), id: 't' }) as TestDesign;

describe('the road drawn at the run’s width (O9)', () => {
  it('without a course type: the Off the line lane (by default twice the car’s width)', () => {
    const t = { ...preset('Autocross (simple)'), course: { ...preset('Autocross (simple)').course!, on: false } };
    const w = runTrackWidths(t, 1.6);
    expect(w.length).toBe(t.segments.length);
    t.segments.forEach((s, i) => {
      const lane = laneShare((segmentSpec(s, t).checks ?? PROFILES.default.checks).pathError?.threshold);
      expect(w[i]).toBeCloseTo(lane * 1.6, 9);
    });
    // The default lane: 200 %.
    expect(laneShare(PROFILES.default.checks.pathError?.threshold)).toBe(2);
  });
  it('with a course type: its width, for any car (the car off course at its edges is the same width the run uses)', () => {
    const t0 = preset('Autocross (simple)');
    const t = { ...t0, course: { ...t0.course!, on: true } };
    const narrow = runTrackWidths(t, 1.2), wide = runTrackWidths(t, 1.8);
    expect(narrow).toEqual(wide);
    t.segments.forEach((s, i) => {
      const sg = segmentSpec(s, t);
      expect(narrow[i]).toBeCloseTo(sg.trackWidth!, 9);
      // The run's off-course limit has the car's center at the track's edge plus half the car.
      expect(offCourseLimit(1.2, 2, sg.trackWidth)).toBeCloseTo((narrow[i]! + 1.2) / 2, 9);
    });
  });
});
