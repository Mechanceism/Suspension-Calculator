import { describe, it, expect, beforeEach } from 'vitest';
import { hashText, runKey, recallRun, rememberRun, clearRuns, runMemoStats, RUN_MEMO_MAX } from '../src/app/runMemo';
import type { TestRun } from '../src/core/tests/run';

const run = (time: number): TestRun => ({ severity: 'pass', passed: true, states: [], segments: [], time, ride: { frames: [{ t: 0 } as never, { t: 1 } as never], metrics: {} as never }, frames: [{ t: 0 } as never] } as unknown as TestRun);

describe('round 14, P2: no design driven twice', () => {
  beforeEach(() => clearRuns());

  it('the key is the run\'s inputs: the same car, segments and options give the same key; the frames asked for don\'t count', () => {
    const problem = { designs: { FL: { x: 1 } }, mass: 600 }, segs = [{ distance: 50 }];
    const k = runKey(problem, segs, { onFail: 'report', ride: true });
    expect(runKey({ designs: { FL: { x: 1 } }, mass: 600 }, [{ distance: 50 }], { onFail: 'report', ride: true })).toBe(k);
    expect(runKey(problem, segs, { onFail: 'report', ride: true, frames: true })).toBe(k);
    // Any change of the car, the segments or the options: another key.
    expect(runKey({ designs: { FL: { x: 1.000001 } }, mass: 600 }, segs, { onFail: 'report', ride: true })).not.toBe(k);
    expect(runKey(problem, [{ distance: 51 }], { onFail: 'report', ride: true })).not.toBe(k);
    expect(runKey(problem, segs, { onFail: 'report', ride: true, laneCarWidth: 1.5 })).not.toBe(k);
    expect(hashText('abc')).toBe(hashText('abc'));
    expect(hashText('abc')).not.toBe(hashText('abd'));
  });

  it('a run remembered comes back (without its playback frames), counted as reused', () => {
    expect(recallRun('a')).toBeUndefined();
    const r = run(13.35);
    rememberRun('a', r);
    const back = recallRun('a')!;
    expect(back.time).toBe(13.35);
    expect(back.ride!.frames).toEqual([]);
    expect((back as { frames?: unknown }).frames).toBeUndefined();
    // The caller's result is untouched.
    expect(r.ride!.frames.length).toBe(2);
    expect(runMemoStats()).toEqual({ size: 1, hits: 1 });
    clearRuns();
    expect(runMemoStats()).toEqual({ size: 0, hits: 0 });
  });

  it('at most RUN_MEMO_MAX runs: the least recently used goes first', () => {
    for (let i = 0; i < RUN_MEMO_MAX; i++) rememberRun(`k${i}`, run(i));
    expect(recallRun('k0')!.time).toBe(0); // used: now the most recent
    rememberRun('new', run(-1));
    expect(runMemoStats().size).toBe(RUN_MEMO_MAX);
    expect(recallRun('k1')).toBeUndefined(); // the oldest unused went
    expect(recallRun('k0')!.time).toBe(0);
    expect(recallRun('new')!.time).toBe(-1);
  });
});
