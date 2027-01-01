/**
 * Round 40, the user's trial: after a test is run the tests' optimizer opens at its goals, the tests' own goals are on from
 * the start, and the car is seen driving the course while the optimizer works (in the Optimize tab and in the Tests tab).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { PlaybackFrame } from '../src/core';
import { defaultDesign, useApp } from '../src/app/store';
import { newRow, starterGoals, TEST_KINDS, timeWeightOf, withGoal } from '../src/app/goalList';
import { buildVehicleProblem } from '../src/app/optimizer';
import { importProject, serializeProject } from '../src/app/project';
import { driveShown, pickRow, playbackShown, showAllGoals, showDrive, showGoalView, useGoalView, useOptimizeMenu } from '../src/app/optimizeMenuStore';
import { useLoop } from '../src/app/testOptimize';
import { useTestsGoals, watchTestsLoop } from '../src/app/optimizeRuns';
import { useTestView } from '../src/app/viewport/CourseView';
import { liveFramesFor, usePlayback } from '../src/app/panels/Playback';
import { installWorkspacePoses, resetWorkspacePoses } from '../src/app/workspacePose';
import type { TestDesign } from '../src/app/tests';

const test = (id: string) => ({ id, name: id, segments: [] }) as unknown as TestDesign;
const frame = (t: number, ay: number): PlaybackFrame => ({
  t, segment: 0, s: t, speed: 10, ay, ax: 0, grade: 0, bank: 0, groundOffset: {}, pos: { x: t, y: 0, z: 0 }, heading: 0, rack: 0,
  severity: 'pass', utilization: { FL: 0.5, FR: 0.5, RL: 0.5, RR: 0.5 }, findings: [],
} as unknown as PlaybackFrame);

describe('the tests’ own goals', () => {
  it('are on in a new project, the time with a weight of 1; off or deleted, the time counts nothing', () => {
    const rows = starterGoals();
    expect(rows.filter((r) => TEST_KINDS.includes(r.kind)).map((r) => r.on)).toEqual([true, true, true]);
    expect(timeWeightOf(rows)).toBe(1);
    expect(timeWeightOf(withGoal(rows, 'testTime', { on: false }))).toBe(0);
    expect(timeWeightOf(rows.filter((r) => r.kind !== 'testTime'))).toBe(0);
  });

  it('an older file had them off while a run counted them: on, the time at the 1 it counted; a deleted one stays deleted', () => {
    const d = defaultDesign(), f5 = { text: '5', value: 5 };
    const goals = [newRow('roll', undefined, false), newRow('testReserve', undefined, false), { ...newRow('testTime', undefined, false), weight: f5 }];
    const file = JSON.parse(JSON.stringify(serializeProject({ ...d, vehicleOptimizer: { ...d.vehicleOptimizer, goals } }, 'x')));
    const at = (v: number) => importProject({ ...file, formatVersion: v }).design.vehicleOptimizer.goals;
    expect(at(98).map((g) => [g.kind, g.on])).toEqual([['roll', false], ['testReserve', true], ['testTime', true]]);
    expect(at(98)[2]!.weight.value).toBe(1);
    // A new file's off stays off.
    expect(at(99).map((g) => g.on)).toEqual([false, false, false]);
  });

  it('count for nothing on the fixed load cases', () => {
    useApp.setState({ tests: [] });
    const s = useApp.getState(), goals = starterGoals(), without = goals.filter((g) => !TEST_KINDS.includes(g.kind));
    const kinds = (rows: typeof goals) => buildVehicleProblem({ ...s, vehicleOptimizer: { ...s.vehicleOptimizer, caseSource: undefined, goals: rows } } as typeof s).problem.goals;
    expect(kinds(goals)).toEqual(kinds(without));
  });
});

describe('the car on the course while the optimizer works', () => {
  beforeEach(() => {
    useApp.setState({ tests: [test('a'), test('b')], activeTestId: 'a', workspace: 'optimize' });
    useOptimizeMenu.setState({ tab: 'tests' });
    useGoalView.setState({ on: true, picked: null, all: false, drive: false });
    useTestView.setState({ mode: 'static' });
    usePlayback.setState({ testId: null, frames: [], playing: false, live: false, follow: false, t: 0, liveOnOptimize: true });
    useTestsGoals.setState({ result: null, way: null, earlier: null });
    useLoop.setState({ running: false, mode: null, outcome: null });
  });

  it('is shown when a run starts, in both tabs, on a test the run is on', () => {
    const stop = watchTestsLoop();
    useLoop.setState({ running: true, mode: 'improve', scope: ['b'] });
    expect(driveShown()).toBe(true);
    expect(useTestView.getState().mode).toBe('dynamic');
    expect(useApp.getState().activeTestId).toBe('b');
    stop();
  });

  it('isn’t with Live: Optimize off, nor for the spring and damper rates', () => {
    const stop = watchTestsLoop();
    usePlayback.setState({ liveOnOptimize: false });
    useLoop.setState({ running: true, mode: 'improve', scope: 'all' });
    expect(driveShown()).toBe(false);
    useLoop.setState({ running: false, mode: null });
    usePlayback.setState({ liveOnOptimize: true });
    useLoop.setState({ running: true, mode: 'rates', scope: 'all' });
    expect(driveShown()).toBe(false);
    stop();
  });

  it('trying separate front and rear designs after a run keeps its result, and ends back at its chart', () => {
    const stop = watchTestsLoop(), result = { goals: [] } as unknown as NonNullable<ReturnType<typeof useTestsGoals.getState>['result']>;
    useTestsGoals.setState({ result });
    useLoop.setState({ running: true, mode: 'improve', scope: 'all', outcome: 'done' as never });
    expect(useTestsGoals.getState().result).toBe(result);
    expect(driveShown()).toBe(true);
    useLoop.setState({ running: false });
    expect(useTestsGoals.getState().result).toBe(result);
    expect(driveShown()).toBe(false);
    expect(useGoalView.getState().all).toBe(true);
    stop();
  });

  it('the last drive replayed gives way to the next one; what the user plays doesn’t', () => {
    const t = useApp.getState().tests[0]!, pb = () => usePlayback.getState();
    usePlayback.setState({ testId: t.id, frames: [frame(0, 0), frame(5, 0)], t: 3, playing: true, replay: true });
    liveFramesFor(t, undefined, true)!(0, [frame(0, 0.1), frame(0.1, 0.2)]);
    expect([pb().playing, pb().replay, pb().follow, pb().live, pb().t]).toEqual([false, false, true, true, 0.1]);
    usePlayback.setState({ live: false, follow: false, playing: true, replay: false, t: 0.05 });
    liveFramesFor(t, undefined, true)!(0, [frame(0, 0.1), frame(0.1, 0.2)]);
    expect([pb().playing, pb().follow, pb().t]).toEqual([true, false, 0.05]);
    // Paused: it stays so until the next run.
    usePlayback.setState({ rest: true, playing: false });
    const stop = watchTestsLoop();
    useLoop.setState({ running: true, mode: 'improve', scope: 'all' });
    expect(pb().rest).toBe(false);
    stop();
  });

  it('gives way to a goal clicked, the chart or the 3D view', () => {
    for (const go of [() => pickRow('goals', 'x'), () => showAllGoals(), () => showGoalView(false)]) {
      showDrive();
      expect(playbackShown()).toBe(true);
      go();
      expect(playbackShown()).toBe(false);
    }
    // Another optimizer's page isn't the course.
    showDrive();
    useOptimizeMenu.setState({ tab: 'vehicle' });
    expect(playbackShown()).toBe(false);
  });

  it('drives there only: a design looked at in another tab isn’t moved, and the course catches up when shown again', () => {
    showDrive();
    installWorkspacePoses(); resetWorkspacePoses();
    const g = () => useApp.getState();
    useApp.setState({ lateralG: 0 });
    const live = liveFramesFor(g().tests[0]!, undefined, false)!;
    live(0, [frame(0, 0.2), frame(0.1, 0.3)]);
    expect(g().lateralG).toBeCloseTo(0.3, 9);
    g().set('workspace', 'vehicle');
    const looked = g().lateralG;
    usePlayback.setState({ frames: [frame(0, 0.2), frame(0.1, 0.8)], t: 0.1 });
    expect(g().lateralG).toBe(looked);
    const again = liveFramesFor(g().tests[0]!, undefined, false)!;
    again(0, [frame(0, 0.2), frame(0.1, 0.9)]);
    expect(g().lateralG).toBe(looked);
    g().set('workspace', 'tests');
    expect(g().lateralG).toBeCloseTo(0.9, 9);
    g().set('workspace', 'optimize'); // the same run, on the same side
    expect(g().lateralG).toBeCloseTo(0.9, 9);
    showAllGoals();
    expect(g().lateralG).toBe(looked);
  });
});
