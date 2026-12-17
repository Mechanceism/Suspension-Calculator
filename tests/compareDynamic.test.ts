import { describe, expect, it } from 'vitest';
import type { PlaybackFrame, TestRun } from '../src/core/tests/run';

// Round 10, L5b (user): in Results → Tests → Dynamic both cars play, each on its own run — Play wasn't reset by
// the row being picked again, and the playback runs on to the slower car's finish. L5e: any cars ticked — the first
// driven, the others alongside, each in its color.
const frames = (n: number, dt: number, speed: number): PlaybackFrame[] =>
  Array.from({ length: n }, (_, i) => ({ t: i * dt, pos: { x: i * dt * speed, y: 0 }, heading: 0, segment: 0, severity: 'pass', ax: 0, ay: 0, grade: 0, bank: 0, utilization: { FL: 0, FR: 0, RL: 0, RR: 0 } }) as unknown as PlaybackFrame);
const run = (fs: PlaybackFrame[]): TestRun => ({ severity: 'pass', passed: true, states: [], time: fs[fs.length - 1]!.t, distance: 100, segments: [], ride: { frames: fs } } as unknown as TestRun);
/** Runs set for a row, each marked as of its car as it is now (round 15, Q7: a run counts while its car is unchanged). */
const setRuns = async (row: { key: string }, byCar: Record<string, TestRun>) => {
  const { useCompare, carPrint } = await import('../src/app/compare');
  const { comparedCars, useSnapshots } = await import('../src/app/snapshots');
  const all = [...comparedCars({ ...useSnapshots.getState(), currentOn: true, shown: useSnapshots.getState().list.map((x) => x.id) })];
  const key = (id: string) => `${row.key}|${id}`;
  useCompare.setState({ rows: [row as never], runs: Object.fromEntries(Object.entries(byCar).map(([id, r]) => [key(id), r])), ranWith: Object.fromEntries(Object.keys(byCar).map((id) => [key(id), carPrint(all.find((c) => c.id === id)!)])) });
};

const setup = async (id: string) => {
  const { useApp, defaultDesign } = await import('../src/app/store');
  const { TEST_PRESETS } = await import('../src/app/tests');
  const { useSnapshots, compareWithProfile, CURRENT, DEFAULT_CAR_ID } = await import('../src/app/snapshots');
  const test = { ...TEST_PRESETS[0]!.make(), id };
  useApp.getState().applyDesign({ ...defaultDesign(), tests: [test] } as never, null, null);
  useSnapshots.setState({ list: [], shown: [], currentOn: true, currentListed: true });
  const other = compareWithProfile(DEFAULT_CAR_ID)!; // (runs on the current tests)
  return { test, other, CURRENT };
};

describe('Results: the cars played', () => {
  it('the picked row loads the first car, the others alongside to their own end; picking it again keeps playing', async () => {
    const { useCompare, runKey } = await import('../src/app/compare');
    const { pickRow, carFrames, compareRows } = await import('../src/app/panels/ComparePanels');
    const { usePlayback, frameAt } = await import('../src/app/panels/Playback');
    const { comparedCars } = await import('../src/app/snapshots');
    const { other, CURRENT } = await setup('t0');
    const [row] = compareRows();
    expect(row!.from).toEqual([CURRENT, other.id]);
    const a = frames(11, 1, 10), b = frames(13, 1, 8); // the other car is slower: 12 s against 10 s
    await setRuns(row!, { [CURRENT]: run(a), [other.id]: run(b) });
    pickRow(row!);
    let p = usePlayback.getState();
    expect(p.frames).toBe(a);
    expect(carFrames(row!, comparedCars()[1]!)).toBe(b);
    expect(p.alongside).toEqual({ frames: a, ghosts: [{ frames: b, color: other.color, label: '② Default car' }], end: 12 });
    // Playing: the panel picking the same row again (it does as Play starts) leaves it playing where it is.
    usePlayback.setState({ playing: true, t: 4 });
    pickRow(row!);
    p = usePlayback.getState();
    expect(p.playing).toBe(true);
    expect(p.t).toBe(4);
    // Each car where its own run has it: apart at the same time.
    expect(frameAt(p.frames, 4)!.pos.x).toBe(40);
    expect(frameAt(p.alongside!.ghosts[0]!.frames, 4)!.pos.x).toBe(32);
    // Past the current car's finish the other's still driving.
    expect(frameAt(p.alongside!.ghosts[0]!.frames, 11.5)!.t).toBe(11);
    expect(frameAt(p.frames, 11.5)!.t).toBe(10);
  });

  it('three cars: two alongside, on to the slowest; the current design unticked, the first other is driven (L5e)', async () => {
    const { useCompare, runKey } = await import('../src/app/compare');
    const { pickRow, compareRows } = await import('../src/app/panels/ComparePanels');
    const { usePlayback } = await import('../src/app/panels/Playback');
    const { compareWithProfile, setShown } = await import('../src/app/snapshots');
    const { CAR_PROFILES } = await import('../src/app/carProfiles');
    const { other, CURRENT } = await setup('t2');
    const third = compareWithProfile(CAR_PROFILES[0]!.id)!;
    expect(third.color).not.toBe(other.color);
    const [row] = compareRows();
    const a = frames(11, 1, 10), b = frames(13, 1, 8), c = frames(16, 1, 6);
    await setRuns(row!, { [CURRENT]: run(a), [other.id]: run(b), [third.id]: run(c) });
    pickRow(row!);
    let p = usePlayback.getState();
    expect(p.frames).toBe(a);
    expect(p.alongside!.ghosts.map((g) => [g.frames, g.color])).toEqual([[b, other.color], [c, third.color]]);
    expect(p.alongside!.end).toBe(15);
    // The current design unticked: the default car is driven, the profile alongside.
    setShown(CURRENT, false);
    pickRow(compareRows()[0]!);
    p = usePlayback.getState();
    expect(p.frames).toBe(b);
    expect(p.alongside!.ghosts.map((g) => g.frames)).toEqual([c]);
    // One car alone: nothing alongside.
    setShown(third.id, false);
    pickRow(compareRows()[0]!);
    expect(usePlayback.getState().frames).toBe(b);
    expect(usePlayback.getState().alongside).toBeNull();
  });

  // Round 15 (user): the reference is chosen without moving the car; it is the car driven (drawn solid).
  it('the reference is the car driven, wherever its column; choosing another keeps the playhead', async () => {
    const { pickRow, compareRows } = await import('../src/app/panels/ComparePanels');
    const { usePlayback } = await import('../src/app/panels/Playback');
    const { makeReference, comparedCars, refFirst } = await import('../src/app/snapshots');
    const { other, CURRENT } = await setup('t3');
    const [row] = compareRows();
    const a = frames(11, 1, 10), b = frames(13, 1, 8);
    await setRuns(row!, { [CURRENT]: run(a), [other.id]: run(b) });
    pickRow(row!);
    usePlayback.setState({ t: 4 });
    makeReference(other.id);
    expect(comparedCars().map((c) => c.id)).toEqual([CURRENT, other.id]);
    expect(refFirst(comparedCars()).map((c) => c.id)).toEqual([other.id, CURRENT]);
    pickRow(compareRows()[0]!);
    const p = usePlayback.getState();
    expect(p.frames).toBe(b);
    expect(p.alongside!.ghosts.map((g) => g.frames)).toEqual([a]);
    expect(p.t).toBe(4);
    makeReference(CURRENT);
  });

  it('without the other car’s run there is nothing alongside', async () => {
    const { useCompare, runKey } = await import('../src/app/compare');
    const { pickRow, compareRows } = await import('../src/app/panels/ComparePanels');
    const { usePlayback } = await import('../src/app/panels/Playback');
    const { CURRENT } = await setup('t1');
    const [row] = compareRows();
    await setRuns(row!, { [CURRENT]: run(frames(5, 1, 10)) });
    pickRow(row!);
    expect(usePlayback.getState().alongside).toBeNull();
  });
});
