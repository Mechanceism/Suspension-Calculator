import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runTest, type SegmentSpec, type VehicleProblem, type TireForceModel, type PlaybackFrame } from '../src/core';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { useApp, vehicleOptimizedPatch } from '../src/app/store';
import { usePlayback, liveFramesFor, endLive, setLiveOn, seekToState } from '../src/app/panels/Playback';
import { liveFor } from '../src/app/panels/TestsPanels';
import type { AppState } from '../src/app/store';
import { ScoreGraph } from '../src/app/panels/ScoreGraph';
import type { TestDesign } from '../src/app/tests';

// Round 10, L4: see it while it computes.
const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const profile = { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const des = { geometry: geom, profile, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12 };
const p: VehicleProblem = {
  designs: { FL: des }, roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' },
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } }, rear: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
};
const geoms = { FL: geom };

/** A fake frame for the playback store tests (what posing the car reads). */
const frame = (t: number): PlaybackFrame => ({
  t, segment: 0, s: t, speed: 10, ay: 0, ax: 0, grade: 0, bank: 0, groundOffset: {}, pos: { x: t, y: 0, z: 0 }, heading: 0, rack: 0,
  severity: 'pass', utilization: { FL: 0.5, FR: 0.5, RL: 0.5, RR: 0.5 }, findings: [],
} as unknown as PlaybackFrame);

describe('See it while it computes (round 10, L4)', () => {
  it('a run over time hands each frame on as it is recorded; put together they are the run\'s frames', () => {
    const R = 15;
    const segs: SegmentSpec[] = [
      { distance: 30, v0: 0, v1: 15, path: 'straight', radius: 0, grade: 0, bank: 0 },
      { distance: (Math.PI * R) / 2, v0: 15, v1: 15, path: 'left', radius: R, grade: 0, bank: 0 },
      { distance: 30, v0: 15, v1: 15, path: 'straight', radius: 0, grade: 0, bank: 0 },
    ];
    // As the worker puts them together: a frame at index i replaces what was from there on.
    const live: PlaybackFrame[] = [];
    let calls = 0, gaps = 0;
    const run = runTest(p, geoms, segs, {
      // (Round 13, O10: with the feet the last drive here is an O7 trial the ladder doesn't keep — the page then takes the
      // run's own frames, below — so the pedals as when the case was made.)
      onFail: 'report', ride: true, handling: true, driverSpeed: true, plan: { gripTarget: 0.95 }, feet: false,
      onFrame: (f, i) => { calls++; if (i > live.length) gaps++; live.length = Math.min(live.length, i); live[i] = f; },
    });
    const frames = run.ride!.frames;
    expect(frames.length).toBeGreaterThan(50);
    expect(gaps).toBe(0);
    expect(calls).toBeGreaterThanOrEqual(frames.length);
    expect(live.length).toBe(frames.length);
    expect(live.map((f) => [f.t, f.speed, f.segment])).toEqual(frames.map((f) => [f.t, f.speed, f.segment]));
  });

  it('the playback follows the frames as they come, goes back with them, and ends with the run\'s', () => {
    // (Round 24, W12: after the first, the frames are shown at most once per gap — twice the last update's drawing
    // time — so the timers are run here.)
    vi.useFakeTimers();
    try { follows(); } finally { vi.useRealTimers(); }
  });
  const follows = () => {
    const test = { id: 'live-test', name: 'Live', segments: [] } as unknown as TestDesign;
    useApp.setState({ tests: [test], activeTestId: test.id });
    usePlayback.setState({ testId: null, frames: [], playing: false, live: false, follow: false, t: 0 });
    // Only the test the playback shows streams.
    expect(liveFramesFor({ ...test, id: 'other' })).toBeUndefined();
    const push = liveFramesFor(test)!;
    push(0, [frame(0), frame(0.1), frame(0.2)]);
    let pb = usePlayback.getState();
    expect(pb.live && pb.follow).toBe(true);
    expect(pb.frames.length).toBe(3);
    expect(pb.t).toBe(0.2); // not playing: at the newest frame (the first frames at once)
    push(3, [frame(0.3)]);
    push(4, [frame(0.4)]);
    // (W12: the two gathered, shown together after the gap.)
    expect(usePlayback.getState().frames.length).toBe(3);
    vi.runAllTimers();
    expect(usePlayback.getState().frames.map((f) => f.t)).toEqual([0, 0.1, 0.2, 0.3, 0.4]);
    // A segment driven again: back from index 2.
    push(2, [frame(0.2)]);
    vi.runAllTimers();
    pb = usePlayback.getState();
    expect(pb.frames.map((f) => f.t)).toEqual([0, 0.1, 0.2]);
    expect(pb.t).toBe(0.2);
    // The run's own frames replace them; the playback stays at the end it followed.
    const final = [0, 0.1, 0.2, 0.3, 0.4, 0.5].map(frame);
    endLive(test, final);
    pb = usePlayback.getState();
    expect(pb.live).toBe(false);
    expect(pb.frames).toBe(final);
    expect(pb.t).toBe(0.5);
    // Playing: it plays on (not moved to the newest); a stopped run takes its frames away.
    usePlayback.setState({ testId: null, frames: [], playing: true, live: false, follow: false, t: 0 });
    const push2 = liveFramesFor(test)!;
    push2(0, [frame(0), frame(0.1)]);
    expect(usePlayback.getState().follow).toBe(false);
    expect(usePlayback.getState().t).toBe(0);
    endLive(test, null);
    expect(usePlayback.getState().frames).toEqual([]);
    expect(usePlayback.getState().playing).toBe(false);
    // (W12: a frame still waiting when the run ends isn't shown after it.)
    usePlayback.setState({ testId: null, frames: [], playing: false, live: false, follow: false, t: 0 });
    const push3 = liveFramesFor(test)!;
    push3(0, [frame(0)]);
    push3(1, [frame(0.1)]);
    endLive(test, final);
    vi.runAllTimers();
    expect(usePlayback.getState().frames).toBe(final);
  };

  it('L4e: Run and Optimize each have their own live switch; a tried design streams as such and ends as an old run', () => {
    const test = { id: 'live-test', name: 'Live', segments: [] } as unknown as TestDesign;
    useApp.setState({ tests: [test], activeTestId: test.id });
    usePlayback.setState({ testId: null, frames: [], playing: false, live: false, follow: false, t: 0 });
    setLiveOn('run', true); setLiveOn('optimize', true);
    const tried = { ...useApp.getState(), geom: { ...useApp.getState().geom } } as AppState;
    // Run / Play (with frames) streams; a run without frames (not Run) doesn't; the optimizer's runs do, a try too.
    expect(liveFor(test, true, false, undefined)).toBeDefined();
    expect(liveFor(test, false, false, undefined)).toBeUndefined();
    expect(liveFor(test, false, true, undefined)).toBeDefined();
    expect(liveFor(test, false, true, tried)).toBeDefined();
    // Each switch on its own.
    setLiveOn('optimize', false);
    expect(liveFor(test, false, true, tried)).toBeUndefined();
    expect(liveFor(test, true, false, undefined)).toBeDefined();
    setLiveOn('run', false); setLiveOn('optimize', true);
    expect(liveFor(test, true, false, undefined)).toBeUndefined();
    expect(liveFor(test, false, true, tried)).toBeDefined();
    expect(usePlayback.getState().liveOnRun).toBe(false);
    setLiveOn('run', true);
    // A tried design: marked as such while it streams; done, its frames are of that design (an old run now).
    liveFor(test, false, true, tried)!(0, [frame(0), frame(0.1)]);
    expect(usePlayback.getState().liveTried).toBe(true);
    endLive(test, [frame(0), frame(0.1), frame(0.2)]);
    const pb = usePlayback.getState();
    expect(pb.liveTried).toBe(false);
    expect((pb.from as { geom: unknown }).geom).toBe(tried.geom);
    expect((pb.from as { geom: unknown }).geom).not.toBe(useApp.getState().geom);
  });

  it('a segment or state picked in the results puts the car there on the course (the playback moves to it)', () => {
    // Segment 0: 0–0.4 s; segment 1 (a corner): lateral g building to 0.9 and back.
    const fr = (t: number, segment: number, s: number, ay: number) => ({ ...frame(t), segment, s, ay });
    const frames = [fr(0, 0, 0, 0), fr(0.2, 0, 2, 0), fr(0.4, 0, 4, 0), fr(0.6, 1, 0, 0.2), fr(0.8, 1, 2, 0.6), fr(1.0, 1, 4, 0.9), fr(1.2, 1, 6, 0.9), fr(1.4, 1, 8, 0.5)];
    usePlayback.setState({ testId: 'seek', frames, t: 0, playing: true, live: false, follow: false });
    // By its place along the segment.
    expect(seekToState('seek', 1, 0, { ay: 0.9, ax: 0, at: 2.1 })).toBe(true);
    expect(usePlayback.getState().t).toBe(0.8);
    expect(usePlayback.getState().playing).toBe(false);
    // No place: where it was driven most like the state (mid-corner, not the turn-in) — the later of two for a later sample.
    seekToState('seek', 1, 0, { ay: 0.9, ax: 0 });
    expect(usePlayback.getState().t).toBe(1.0);
    seekToState('seek', 1, 1, { ay: 0.9, ax: 0 });
    expect(usePlayback.getState().t).toBe(1.2);
    // Another test's frames, or none of that segment: not moved.
    expect(seekToState('other', 1, 0, { ay: 0, ax: 0 })).toBe(false);
    expect(seekToState('seek', 5, 0, { ay: 0, ax: 0 })).toBe(false);
    expect(usePlayback.getState().t).toBe(1.2);
  });

  it('a step the optimize loop tries is a copy of the design: working it out changes nothing', () => {
    const s0 = useApp.getState();
    const x = s0.geom.points.lcaOut[0].value + 5;
    const patch = vehicleOptimizedPatch(s0, [{ root: 'FL', key: 'lcaOut', axis: 0, value: x }]);
    expect(useApp.getState().geom).toBe(s0.geom);
    expect(patch.geom.points.lcaOut[0].value).toBeCloseTo(x, 2);
    useApp.getState().applyVehicleOptimized([{ root: 'FL', key: 'lcaOut', axis: 0, value: x }]);
    expect(useApp.getState().geom.points).toEqual(patch.geom.points);
    useApp.getState().undoVehicleOptimized();
    expect(useApp.getState().geom.points).toEqual(s0.geom.points);
  });

  it('the score graph draws every design tried and the kept one as a line', () => {
    const html = renderToStaticMarkup(createElement(ScoreGraph, { points: [
      { t: 0, score: 5, kept: true }, { t: 40, score: 6, kept: false }, { t: 50, score: 4.2, kept: false }, { t: 55, score: 4.2, kept: true }, { t: 90, score: 4.5, kept: false },
    ], now: 100 }));
    expect(html).toContain('Design kept');
    expect(html).toContain('best 4.20 · 5 designs driven');
    // (Kept view, the default: the tried design at 6 is past the kept line's scale, a mark at the edge — L4c.)
    expect(html.match(/<circle/g)).toHaveLength(4);
    expect(html.match(/class="pt-off"/g)).toHaveLength(1);
    expect(html).toMatch(/class="pt-line" d="M[^"]*H[^"]*V[^"]*H/);
  });
});
