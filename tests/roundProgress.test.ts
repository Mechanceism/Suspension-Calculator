/**
 * Round 10, L4b: each optimize round shows a progress bar — the points' optimizer (its iterations), then each step
 * driven (its streamed frames' time ÷ the test's last driven time).
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PlaybackFrame } from '../src/core';
import { roundPart } from '../src/app/testOptimize';
import { frameStream, RoundBar, useRun } from '../src/app/panels/TestsPanels';
import type { TestDesign } from '../src/app/tests';

const frame = (t: number) => ({ t }) as PlaybackFrame;

describe('round 10 L4b: round progress', () => {
  it('the optimizer fills its share of the bar, then each step its third of the rest', () => {
    expect(roundPart(0.75, { iteration: 0, of: 25 })).toBe(0);
    expect(roundPart(0.75, { iteration: 10, of: 25 })).toBeCloseTo(0.3, 9);
    expect(roundPart(0.75, { iteration: 25, of: 25 })).toBeCloseTo(0.75, 9);
    // (An optimizer that stops early hands straight on to the steps.)
    expect(roundPart(0.75, { step: 0, of: 3, part: 0 })).toBeCloseTo(0.75, 9);
    expect(roundPart(0.75, { step: 1, of: 3, part: 0.5 })).toBeCloseTo(0.75 + 0.25 * 0.5, 9);
    expect(roundPart(0.75, { step: 2, of: 3, part: 1 })).toBeCloseTo(1, 9);
    // Never past the ends, and the share is kept sensible.
    expect(roundPart(0.75, { iteration: 40, of: 25 })).toBeCloseTo(0.75, 9);
    expect(roundPart(2, { iteration: 25, of: 25 })).toBeCloseTo(0.95, 9);
    expect(roundPart(0, { step: 0, of: 3, part: 0 })).toBeCloseTo(0.05, 9);
    // Monotone through the round.
    const seq = [
      ...Array.from({ length: 26 }, (_, i) => roundPart(0.6, { iteration: i, of: 25 })),
      ...[0, 1, 2].flatMap((step) => [0, 0.25, 0.5, 1].map((part) => roundPart(0.6, { step, of: 3, part }))),
    ];
    for (let i = 1; i < seq.length; i++) expect(seq[i]!).toBeGreaterThanOrEqual(seq[i - 1]! - 1e-12);
  });

  it("a run's progress is its newest frame's time over the test's last driven time, and doesn't go back", () => {
    const test = { id: 'p', name: 'P', segments: [] } as unknown as TestDesign;
    const before = useRun.getState().results;
    // No earlier run: nothing to measure by, and no stream asked for.
    expect(frameStream(undefined, test, () => {})).toBeUndefined();
    useRun.setState({ results: { ...before, p: { result: { time: 20 } as never, from: '' as never, test, ranAt: '' } } });
    const got: number[] = [];
    const live: number[] = [];
    const stream = frameStream((from) => live.push(from), test, (p) => got.push(p))!;
    stream(0, [frame(0), frame(5)]);
    stream(2, [frame(10)]);
    stream(0, [frame(4)]); // a ladder rewind: the bar stays
    stream(1, [frame(30)]);
    expect(got).toEqual([0.25, 0.5, 1]);
    // The playback still gets every batch.
    expect(live).toEqual([0, 2, 0, 1]);
    // Playback only (no progress asked): the stream is the playback's.
    expect(frameStream(() => {}, test)).toBeTypeOf('function');
    useRun.setState({ results: before });
  });

  it('the bar shows the part done and what the round is doing', () => {
    const html = renderToStaticMarkup(createElement(RoundBar, { progress: { part: 0.42, label: 'Driving the ½ step (2 of 3) · 40 %' } }));
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="42"');
    expect(html).toContain('width:42%');
    expect(html).toContain('Driving the ½ step (2 of 3)');
  });
});
