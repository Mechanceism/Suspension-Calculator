import { describe, expect, it, vi } from 'vitest';
import type { PlaybackFrame, TestRun } from '../src/core/tests/run';

// Round 15, Q7 (user): "adding a new vehicle when the other vehicles were already added and tested means that comparing
// the new vehicle with the other tests makes all the vehicles go through all the tests again too when only the new
// vehicle needs the test run". Q4: a Total row; Q3: a segment clicked moves the playhead there.
const ran: string[] = [];
vi.mock('../src/app/optimizer', async (orig) => {
  const m = await orig<typeof import('../src/app/optimizer')>();
  return {
    ...m,
    runTestJob: (p: { vehicle?: { mass?: number } }, segments: { name?: string }[]) => ({
      cancel() {},
      done: Promise.resolve().then((): TestRun => {
        ran.push(segments[0]?.name ?? '?');
        return { severity: 'pass', passed: true, states: [], time: 10, distance: 100, segments: [] };
      }),
    }),
  };
});

import { useSnapshots, comparedCars, compareWithProfile, compareWithBase, setShown, CURRENT, DEFAULT_CAR_ID } from '../src/app/snapshots';

const setup = async () => {
  const { useApp, defaultDesign } = await import('../src/app/store');
  const { TEST_PRESETS } = await import('../src/app/tests');
  const tests = TEST_PRESETS.slice(0, 2).map((t, i) => ({ ...t.make(), id: `t${i}` }));
  useApp.getState().applyDesign({ ...defaultDesign(), tests } as never, null, null);
  useSnapshots.setState({ list: [], shown: [], currentOn: true, currentListed: true, order: [] });
  const { useCompare } = await import('../src/app/compare');
  useCompare.setState({ runs: {}, ranWith: {} });
  ran.length = 0;
};

describe('round 15, Q7: Results runs only what is missing', () => {
  it('a car ticked after the others were run: only its runs are driven; the others kept', async () => {
    const { runCompare, useCompare } = await import('../src/app/compare');
    const { missingRuns, runOf } = await import('../src/app/panels/ComparePanels');
    await setup();
    const p = compareWithProfile(DEFAULT_CAR_ID)!;
    await runCompare(comparedCars());
    expect(ran).toHaveLength(4); // 2 cars × 2 tests
    expect(missingRuns(comparedCars())).toEqual([]);
    // Nothing missing: nothing driven.
    ran.length = 0;
    await runCompare(comparedCars());
    expect(ran).toHaveLength(0);
    expect(useCompare.getState().total).toBe(0);
    // A third car ticked: its two runs, the others' kept.
    const base = compareWithBase()!;
    const cars = comparedCars();
    expect(missingRuns(cars).map((m) => m.car.id)).toEqual([base.id, base.id]);
    await runCompare(cars);
    expect(ran).toHaveLength(2);
    expect(useCompare.getState().total).toBe(2);
    for (const row of useCompare.getState().rows) for (const c of cars) expect(runOf(row, c)?.time).toBe(10);
    // Unticked and ticked again: still up to date (a snapshot never changes).
    setShown(p.id, false); setShown(p.id, true);
    expect(missingRuns(comparedCars())).toEqual([]);
  });

  it('the current design changed: its runs are stale and run again, the others kept', async () => {
    const { useApp } = await import('../src/app/store');
    const { runCompare } = await import('../src/app/compare');
    const { missingRuns } = await import('../src/app/panels/ComparePanels');
    await setup();
    compareWithProfile(DEFAULT_CAR_ID);
    await runCompare(comparedCars());
    ran.length = 0;
    useApp.setState({ vehicle: { ...useApp.getState().vehicle, mass: { text: '350', value: 350 } } });
    expect(missingRuns(comparedCars()).map((m) => m.car.id)).toEqual([CURRENT, CURRENT]);
    await runCompare(comparedCars());
    expect(ran).toHaveLength(2);
    expect(missingRuns(comparedCars())).toEqual([]);
  });

  it('all: every car on every test again', async () => {
    const { runCompare, useCompare } = await import('../src/app/compare');
    await setup();
    compareWithProfile(DEFAULT_CAR_ID);
    await runCompare(comparedCars());
    ran.length = 0;
    await runCompare(comparedCars(), { all: true });
    expect(ran).toHaveLength(4);
    expect(useCompare.getState().total).toBe(4);
  });
});

describe('round 15, Q4: the Total row', () => {
  const r = (time: number | undefined, offCourse = false): TestRun => ({ severity: 'pass', passed: true, states: [], time, distance: 1, segments: offCourse ? [{ findings: [{ check: 'offCourse', severity: 'fail', text: '' }] }] : [] } as unknown as TestRun);
  const row = (name: string, from: string[]) => ({ key: name, name, from, test: {} as never, tests: {} });
  const dnf = (x: TestRun) => x.segments.some((s) => s.findings.some((f) => f.check === 'offCourse'));
  it("each car's times summed over the tests every car has; none with why", async () => {
    const { totalOf } = await import('../src/app/panels/ComparePanels');
    const rows = [row('A', ['1', '2']), row('B', ['1', '2']), row('C', ['1'])];
    const t = totalOf(rows, [[r(10), r(11)], [r(20), r(19.5)], [r(5), r(5)]], 2, dnf)!;
    expect(t.of).toBe(2);
    expect(t.names).toEqual(['A', 'B']);
    expect(t.cars.map((c) => c.sum)).toEqual([30, 30.5]);
    const u = totalOf(rows, [[r(10), undefined], [r(20), r(19, true)], [r(5), r(5)]], 2, dnf)!;
    expect(u.cars[0]!.sum).toBe(30);
    expect(u.cars[1]).toEqual({ sum: undefined, why: ['A: not run', 'B: did not finish'] });
    expect(totalOf(rows, [[r(10), r(undefined)], [r(1), r(1)], []], 2, dnf)!.cars[1]!.why).toEqual(['A: no time']);
  });
  it('none with fewer than two tests every car has', async () => {
    const { totalOf } = await import('../src/app/panels/ComparePanels');
    expect(totalOf([row('A', ['1', '2']), row('C', ['1'])], [[r(1), r(1)], [r(1), r(1)]], 2, dnf)).toBeNull();
  });
});

describe('round 15, Q3: a segment clicked moves the playhead there', () => {
  it("to the reference car's first frame of the segment, paused, the car posed there", async () => {
    const { useCompare, runKey, carPrint } = await import('../src/app/compare');
    const { seekToSegment, compareRows } = await import('../src/app/panels/ComparePanels');
    const { usePlayback } = await import('../src/app/panels/Playback');
    const { useApp } = await import('../src/app/store');
    await setup();
    const [row] = compareRows();
    const frames = Array.from({ length: 30 }, (_, i) => ({ t: i * 0.5, pos: { x: i, y: 0 }, heading: 0, segment: Math.floor(i / 10), severity: 'pass', ax: 0, ay: i === 20 ? 0.4 : 0, grade: 0, bank: 0, utilization: { FL: 0, FR: 0, RL: 0, RR: 0 } }) as unknown as PlaybackFrame);
    const run = { severity: 'pass', passed: true, states: [], time: 14.5, distance: 30, segments: [], ride: { frames } } as unknown as TestRun;
    const k = runKey(row!, CURRENT);
    useCompare.setState({ runs: { [k]: run }, ranWith: { [k]: carPrint(comparedCars()[0]!) } });
    usePlayback.setState({ playing: true });
    expect(seekToSegment(row!, 2)).toBe(true);
    const p = usePlayback.getState();
    expect(p.t).toBe(10);
    expect(p.playing).toBe(false);
    expect(useApp.getState().lateralG).toBe(0.4);
    // A segment the run never reached: nowhere to go.
    expect(seekToSegment(row!, 7)).toBe(false);
  });
});
