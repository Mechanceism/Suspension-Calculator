import { describe, expect, it } from 'vitest';
import type { PlaybackFrame, TestRun } from '../src/core/tests/run';

// Round 10, L5b (user): in Results → Tests → Dynamic both cars play, each on its own run — Play wasn't reset by
// the row being picked again, and the playback runs on to the slower car's finish.
const frames = (n: number, dt: number, speed: number): PlaybackFrame[] =>
  Array.from({ length: n }, (_, i) => ({ t: i * dt, pos: { x: i * dt * speed, y: 0 }, heading: 0, segment: 0, severity: 'pass', ax: 0, ay: 0, grade: 0, bank: 0, utilization: { FL: 0, FR: 0, RL: 0, RR: 0 } }) as unknown as PlaybackFrame);
const run = (fs: PlaybackFrame[]): TestRun => ({ severity: 'pass', passed: true, states: [], time: fs[fs.length - 1]!.t, distance: 100, segments: [], ride: { frames: fs } } as unknown as TestRun);

describe('Results: both cars played', () => {
  it('the picked row loads the current car, the snapshot alongside to its own end; picking it again keeps playing', async () => {
    const { useApp, defaultDesign } = await import('../src/app/store');
    const { TEST_PRESETS } = await import('../src/app/tests');
    const { useCompare, runKey, compareTests } = await import('../src/app/compare');
    const { pickRow, ghostFrames } = await import('../src/app/panels/ComparePanels');
    const { usePlayback, frameAt } = await import('../src/app/panels/Playback');
    const test = { ...TEST_PRESETS[0]!.make(), id: 't0' };
    useApp.getState().applyDesign({ ...defaultDesign(), tests: [test] } as never, null, null);
    const [row] = compareTests([test], [test]);
    const a = frames(11, 1, 10), b = frames(13, 1, 8); // the snapshot is slower: 12 s against 10 s
    useCompare.setState({ rows: [row!], runs: { [runKey(row!, 'A')]: run(a), [runKey(row!, 'B')]: run(b) } });
    pickRow(row!);
    let p = usePlayback.getState();
    expect(p.frames).toBe(a);
    expect(ghostFrames(row!)).toBe(b);
    expect(p.alongside).toEqual({ frames: a, ghost: b, end: 12 });
    // Playing: the panel picking the same row again (it does as Play starts) leaves it playing where it is.
    usePlayback.setState({ playing: true, t: 4 });
    pickRow(row!);
    p = usePlayback.getState();
    expect(p.playing).toBe(true);
    expect(p.t).toBe(4);
    // Each car where its own run has it: apart at the same time.
    expect(frameAt(p.frames, 4)!.pos.x).toBe(40);
    expect(frameAt(p.alongside!.ghost, 4)!.pos.x).toBe(32);
    // Past the current car's finish the snapshot's still driving.
    expect(frameAt(p.alongside!.ghost, 11.5)!.t).toBe(11);
    expect(frameAt(p.frames, 11.5)!.t).toBe(10);
  });
  it('without a snapshot run there is nothing alongside', async () => {
    const { useCompare, runKey, compareTests } = await import('../src/app/compare');
    const { pickRow } = await import('../src/app/panels/ComparePanels');
    const { usePlayback } = await import('../src/app/panels/Playback');
    const { TEST_PRESETS } = await import('../src/app/tests');
    const test = { ...TEST_PRESETS[0]!.make(), id: 't1' };
    const [row] = compareTests([test], []);
    useCompare.setState({ rows: [row!], runs: { [runKey(row!, 'A')]: run(frames(5, 1, 10)) } });
    pickRow(row!);
    expect(usePlayback.getState().alongside).toBeNull();
  });
});
