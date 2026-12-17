import { describe, it, expect, beforeEach } from 'vitest';
import { hashText, runKey, recallRun, rememberRun, clearRuns, runMemoStats, runBytes, runMemoBudget, RUN_MEMO_SHARE } from '../src/app/runMemo';
import { RAM_CAP_GB } from '../src/app/workerPool';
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

  it('a run remembered comes back with its playback frames (round 14: the memory cap), counted as reused', () => {
    expect(recallRun('a')).toBeUndefined();
    const r = run(13.35);
    rememberRun('a', r);
    const back = recallRun('a')!;
    expect(back.time).toBe(13.35);
    expect(back.ride!.frames.length).toBe(2);
    const st = runMemoStats();
    expect(st).toMatchObject({ size: 1, hits: 1 });
    expect(st.bytes).toBe(runBytes(r));
    clearRuns();
    expect(runMemoStats()).toEqual({ size: 0, hits: 0, bytes: 0 });
  });

  it('within a byte budget (a share of the memory cap): the least recently used go first; one too big for it is not kept', () => {
    expect(runMemoBudget()).toBe(RAM_CAP_GB * 2 ** 30 * RUN_MEMO_SHARE);
    const one = runBytes(run(0));
    const budget = one * 3 + 20; // (a run with time -1 takes a few bytes more than one with 0)
    for (let i = 0; i < 3; i++) rememberRun(`k${i}`, run(i), budget);
    expect(recallRun('k0')!.time).toBe(0); // used: now the most recent
    rememberRun('new', run(-1), budget);
    expect(runMemoStats().size).toBe(3);
    expect(recallRun('k1')).toBeUndefined(); // the oldest unused went
    expect(recallRun('k0')!.time).toBe(0);
    expect(recallRun('new')!.time).toBe(-1);
    expect(runMemoStats().bytes).toBeLessThanOrEqual(budget);
    rememberRun('huge', run(5), one - 1);
    expect(recallRun('huge')).toBeUndefined();
    // A frame more takes more.
    const longer = run(1); longer.ride!.frames.push({ t: 2 } as never);
    expect(runBytes(longer)).toBeGreaterThan(runBytes(run(1)));
  });
});
