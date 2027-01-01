/**
 * Test playback (Phase A): the car driven through the test frame by frame (every 0.1 s), each frame a
 * steady state. Play / pause, scrub, speed; a top-view map of the track colored by Pass / Warning /
 * Fail. Each frame poses the 3D car (the Vehicle view's accelerations, grade, bank, wheel bumps and the
 * steering the turn needs). Space plays / pauses.
 * Also the track map shown while building a test (from the segments alone, no run needed).
 */
import { useEffect, useMemo, useRef } from 'react';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { PlaybackFrame } from '../../core/tests/run';
import { trackPath } from '../../core/tests/segments';
import type { Severity } from '../../core/tests/checks';
import { CORNER_IDS } from '../../core/vehicle/vehicle';
import { autoSwitchNames } from '../autoSwitches';
import { useApp } from '../store';
import type { TestDesign } from '../tests';
import { useRun, runForUser } from './TestsPanels';
import { useLoop } from '../testOptimize';
import { useDisplay } from '../units';
import { playbackShown } from '../optimizeMenuStore';
import { fmt } from './FieldRows';
import { Local, Val } from './UnitText';
import { Slider } from './Slider';
import { setRunShowing } from '../live/liveLink';

export interface PlaybackState {
  testId: string | null;
  frames: PlaybackFrame[];
  computing: boolean;
  error: string | null;
  playing: boolean;
  t: number;
  rate: number;
  /** Design used (stale if it changed). */
  from: unknown;
  /** Display only: body motion and wheel travel × this (to see small motions). */
  motion: number;
  /** Round 10, L4: the frames are still coming in (a run of this test is working them out). */
  live: boolean;
  /** While live and not playing: the car is shown at the newest frame (it follows the run as it computes). */
  follow: boolean;
  /** Round 10, L4e: the live frames are of a design the optimize loop is trying (the car is drawn as the design kept so far). */
  liveTried: boolean;
  /** Round 10, L4e: runs stream into the playback as they compute — Run / Play (and Run all), and the optimize loop's runs. */
  liveOnRun: boolean;
  liveOnOptimize: boolean;
  /**
   * Compare (Tests): other runs played alongside these frames (the other cars compared, as ghosts, each on its own
   * clock) — the playback runs on to the end of the longest while `frames` are still these. Null: none.
   */
  alongside: { frames: PlaybackFrame[]; ghosts: AlongsideRun[]; end: number } | null;
  /**
   * Round 40: while an optimizer works out its next design, the last one driven is played over and over (a drive takes a
   * moment, the step between two of them far longer: the car stood at the start all that time). It gives way to the next
   * drive. `rest`: the user paused it, so it stays where it was put until played or the next run.
   */
  replay: boolean;
  rest: boolean;
}
/** Compare: one of the other cars' runs, played alongside (its ghost car; its color and name). */
export interface AlongsideRun { frames: PlaybackFrame[]; color: string; label: string }
/** Compare: a ghost car's default color (the first snapshot's), in the 3D views and on the track map — apart from the grip colors' yellow → red. */
export const GHOST_COLOR = '#b48cff';
const LIVE_KEY = { run: 'susp.liveRun', optimize: 'susp.liveOptimize' } as const;
const loadLive = (which: keyof typeof LIVE_KEY) => { try { return localStorage.getItem(LIVE_KEY[which]) !== '0'; } catch { return true; } };
export const usePlayback = create<PlaybackState>(() => ({
  testId: null, frames: [], computing: false, error: null, playing: false, t: 0, rate: 1, from: null, motion: 1, live: false, follow: false, liveTried: false,
  liveOnRun: loadLive('run'), liveOnOptimize: loadLive('optimize'), alongside: null, replay: false, rest: false,
}));
// Round 27, P10 (the user: "if a test is run, don't try to send all the updated poses to fusion ... If the run is
// paused then update fusion in the pose it is in"): playing, or following a run as it computes, holds Fusion's poses.
const showingRun = (p: PlaybackState) => p.playing || (p.live && p.follow);
usePlayback.subscribe((p, q) => { if (showingRun(p) !== showingRun(q)) setRunShowing(showingRun(p)); });

/** Round 10, L4e: turn the live view on / off for Run or for Optimize (remembered). */
export function setLiveOn(which: 'run' | 'optimize', on: boolean) {
  usePlayback.setState(which === 'run' ? { liveOnRun: on } : { liveOnOptimize: on });
  try { localStorage.setItem(LIVE_KEY[which], on ? '1' : '0'); } catch { /* private mode */ }
}

export const frameAt = (frames: PlaybackFrame[], t: number) => {
  let lo = 0, hi = frames.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (frames[m]!.t <= t) lo = m; else hi = m - 1; }
  return frames[lo];
};

/**
 * The time the panels show (round 37): while playing, the frame's own, so they're drawn again with each of the car's
 * positions (25 a second) rather than each frame of the screen. Past the last frame (a ghost still driving), 25 a second too.
 */
export const shownTime = ({ playing, frames, t }: Pick<PlaybackState, 'playing' | 'frames' | 't'>) => {
  const end = frames[frames.length - 1]?.t;
  return !playing || end === undefined ? t : t < end ? frameAt(frames, t)!.t : Math.max(end, Math.floor(t * 25) / 25);
};

/** Each frame's pose object, kept so the 3D view can reuse what it built for that frame. */
type RideView = { pose: NonNullable<PlaybackFrame['ride']>['pose']; travel: NonNullable<PlaybackFrame['ride']>['travel']; air?: { speed: number; sideslip: number } };
/** Per motion factor, each frame's pose object (kept so the 3D view can reuse what it built for that frame). */
const rideViews = new Map<number, WeakMap<PlaybackFrame, RideView>>();
/** A pose drawn × the motion factor → the frame's own pose (the 3D car's pose object is the one rideViewOf made). */
const truePoses = new WeakMap<object, RideView['pose']>();
/** The pose the run had for a pose drawn (itself when drawn as it is). */
export const truePoseOf = (drawn: RideView['pose']): RideView['pose'] => truePoses.get(drawn) ?? drawn;

/**
 * A frame's body pose and wheel travels for the display: × the motion factor about the run's first frame
 * (display only, to see small motions; the results are the real ones).
 */
export function rideViewOf(f: PlaybackFrame): RideView | undefined {
  if (!f.ride) return undefined;
  const k = Math.max(1, usePlayback.getState().motion);
  let m = rideViews.get(k);
  if (!m) { m = new WeakMap(); rideViews.set(k, m); }
  let rv = m.get(f);
  if (!rv) {
    const r0 = usePlayback.getState().frames[0]?.ride ?? f.ride;
    const x = (v: number, v0: number) => v0 + k * (v - v0);
    // (Round 30, A4: the frame's speed and sideslip, for the aero drawn on the car.)
    const air = { speed: f.speed, sideslip: ((f.handling?.sideslip ?? 0) * Math.PI) / 180 };
    rv = k === 1 ? { pose: f.ride.pose, travel: f.ride.travel, air, ...(f.racks ? { racks: f.racks } : {}) } : {
      pose: { heave: shownHeave(f), roll: x(f.ride.pose.roll, r0.pose.roll), pitch: shownPitch(f), ...(f.ride.pose.twist !== undefined ? { twist: x(f.ride.pose.twist, r0.pose.twist ?? 0) } : {}) },
      travel: Object.fromEntries(Object.entries(f.ride.travel).map(([id, v]) => [id, x(v, r0.travel[id as keyof typeof r0.travel])])) as RideView['travel'],
      air, ...(f.racks ? { racks: f.racks } : {}),
    };
    if (rv.pose !== f.ride.pose) truePoses.set(rv.pose, f.ride.pose);
    m.set(f, rv);
  }
  return rv;
}

/**
 * The heave the 3D car is drawn with for a frame (mm): × the motion factor about the run's first frame — except in
 * the air, drawn as it is (round 6: the factor is for the suspension's small motions, not to throw the car higher).
 */
export function shownHeave(f: PlaybackFrame): number {
  if (!f.ride) return 0;
  if (f.ride.lift !== undefined) return f.ride.pose.heave;
  const k = Math.max(1, usePlayback.getState().motion);
  const h0 = (usePlayback.getState().frames[0]?.ride ?? f.ride).pose.heave;
  return h0 + k * (f.ride.pose.heave - h0);
}
/** The pitch drawn for a frame (rad): × the motion factor about the first frame — not in the air (a flight's pitch is the world's). */
export function shownPitch(f: PlaybackFrame): number {
  if (!f.ride) return 0;
  if (f.ride.lift !== undefined) return f.ride.pose.pitch;
  const k = Math.max(1, usePlayback.getState().motion);
  const p0 = (usePlayback.getState().frames[0]?.ride ?? f.ride).pose.pitch;
  return p0 + k * (f.ride.pose.pitch - p0);
}

/** What posing the 3D car for a frame sets (the Vehicle view's sliders and road) — also a ghost car's pose (Compare). */
export function framePatch(f: PlaybackFrame) {
  const rv = rideViewOf(f);
  return {
    lateralG: Number(f.ay.toFixed(3)),
    longitudinalG: Number(f.ax.toFixed(3)),
    roadGrade: Number((Math.tan(f.grade) * 100).toFixed(2)),
    roadBank: Number(((f.bank * 180) / Math.PI).toFixed(2)),
    wheelBumps: { FL: 0, FR: 0, RL: 0, RR: 0, ...f.groundOffset },
    rack: Number((f.rack ?? 0).toFixed(2)),
    testView: null,
    rideView: rv ?? null,
    gripView: f.utilization,
    loadView: f.ride?.tireLoad ?? f.tireLoad ?? null,
    spinView: f.wheelRotation ?? null,
  };
}
/** Pose the 3D car for a frame, in one store update. */
function applyFrame(f: PlaybackFrame) {
  missed = false;
  useApp.setState(framePatch(f));
}
/** A frame came in while a design was being looked at (another tab): the car there isn't moved by it. */
let missed = false;
const applyIfShown = (f: PlaybackFrame) => { if (playbackShown()) applyFrame(f); else missed = true; };
/** Back where the run is shown: the car as the playback has it now. */
export function catchUp() {
  const { frames, t } = usePlayback.getState(), f = missed && frames.length ? frameAt(frames, t) : undefined;
  if (f) applyFrame(f);
}

type RunEntry = ReturnType<typeof useRun.getState>['results'][string] | undefined;

/**
 * The playback frames of a test's last run (round 10, L3: Run = Play), when that run is of the design and the test as
 * they are now: the ride's over time, else the state-to-state ones the run recorded. Null: none to replay.
 */
export function runFrames(entry: RunEntry, test: TestDesign, s = useApp.getState()): PlaybackFrame[] | null {
  if (!entry) return null;
  const e = entry.from;
  if (e.geom !== s.geom || e.corners !== s.corners || e.settings !== s.settings || e.vehicle !== s.vehicle) return null;
  if (entry.test !== undefined && entry.test !== test) return null;
  const f = entry.result.ride?.frames ?? entry.result.frames;
  return f?.length ? f : null;
}

/**
 * Load a run's frames into the playback (from the start, not posing the car until played or scrubbed). After the
 * run streamed in (L4), it stays where it was: playing on, or at the newest frame it followed.
 */
function loadFrames(test: TestDesign, frames: PlaybackFrame[]) {
  const s = useApp.getState();
  const p = usePlayback.getState();
  const keep = p.live && p.testId === test.id;
  const end = frames[frames.length - 1]?.t ?? 0;
  usePlayback.setState({
    // (Streamed in: of the design the run was of — an optimizer's try shows as an old run once it's done.)
    testId: test.id, frames, from: keep ? p.from : { geom: s.geom, corners: s.corners, test }, computing: false, error: null, live: false, follow: false, liveTried: false,
    ...(keep ? { t: p.follow ? end : Math.min(p.t, end) } : { t: 0, playing: false }),
  });
  if (keep) { const f = frameAt(frames, usePlayback.getState().t); if (f) applyIfShown(f); }
}

/**
 * Round 10, L4 — see the run while it computes: where a run of this test sends its frames as they're worked out
 * (over time), when it is the test the playback shows (the active one); undefined for any other test.
 * Not playing, the car follows the newest frame; playing, it plays on as they come (waiting at the newest).
 * L4e: `design` — the design the run is of (an optimizer's try: `tried`); default the app's.
 */
export function liveFramesFor(test: TestDesign, design?: { geom: unknown; corners: unknown }, tried = false): ((from: number, frames: PlaybackFrame[]) => void) | undefined {
  const s = useApp.getState();
  const shown = s.tests.find((t) => t.id === s.activeTestId) ?? s.tests[0];
  if (shown?.id !== test.id) return undefined;
  const from = { geom: (design ?? s).geom, corners: (design ?? s).corners, test };
  let started = false;
  // Round 24: the frames come every 100 ms, and each update re-renders the page (the car posed and solved, the 3D
  // view, the track map): on a slow machine that took longer than 100 ms, so the page never caught up and clicks
  // waited seconds. The frames are gathered here and shown at most once per `gap`, which grows with how long the
  // last update took to draw (twice it), so the page always has time between for clicks.
  let frames: PlaybackFrame[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let gap = 0;
  // Something else took the playback over since (another test, a finished run's frames, or another run of this test).
  const lost = () => { const p = usePlayback.getState(); return started && (p.testId !== test.id || !p.live || p.from !== from); };
  const flush = () => {
    timer = null;
    if (lost()) return;
    const p = usePlayback.getState();
    const last = frames[frames.length - 1];
    if (!last) return;
    const follow = started ? p.follow : !p.playing || p.replay;
    const taken = !started && p.replay ? { playing: false, replay: false } : {};
    started = true;
    const t0 = performance.now();
    usePlayback.setState({ testId: test.id, frames, from, live: true, liveTried: tried, follow, error: null, ...taken, ...(follow ? { t: last.t } : p.t > last.t ? { t: last.t } : {}) });
    if (follow) applyIfShown(last);
    // (React draws the update before the next task: measured from there.)
    setTimeout(() => { gap = Math.min(2000, 2 * (performance.now() - t0)); }, 0);
  };
  return (at, fs) => {
    if (lost()) return;
    // (Of the run as it stands: the frames from `at` on replaced.)
    frames = [...frames.slice(0, at), ...fs];
    if (timer) return;
    if (!started) flush();
    else timer = setTimeout(flush, gap);
  };
}

/**
 * Round 10 (L4 review): a segment or state picked in the results — the car goes there on the course: the playback
 * moves (paused) to the frame of that segment at the state's place along it (`at`, m); else the one driven most like
 * the state (its lateral / longitudinal g), nearest its share of the way through (`part`, 0–1: the sample's place
 * among the segment's samples) — mid-corner for a corner's state, not where it turns in. The car keeps the state's
 * pose. False: no frames of this test to place it by (not run yet).
 */
export function seekToState(testId: string, segment: number, part: number, state: { ay: number; ax: number; at?: number }): boolean {
  const p = usePlayback.getState();
  if (p.testId !== testId || p.live) return false;
  const inSeg = p.frames.filter((f) => f.segment === segment);
  if (!inSeg.length) return false;
  const at = state.at;
  const cost = (f: PlaybackFrame, i: number) => Math.abs(f.ay - state.ay) + Math.abs(f.ax - state.ax) + 0.1 * Math.abs(i / Math.max(1, inSeg.length - 1) - part);
  const f = at !== undefined
    ? inSeg.reduce((a, b) => (Math.abs(b.s - at) < Math.abs(a.s - at) ? b : a))
    : inSeg.reduce((best, f, i) => (cost(f, i) < cost(best.f, best.i) ? { f, i } : best), { f: inSeg[0]!, i: 0 }).f;
  usePlayback.setState({ t: f.t, playing: false, follow: false });
  return true;
}

/** A run that streamed into the playback ended: its frames replace the live ones; stopped or failed, they go. */
export function endLive(test: TestDesign, frames: PlaybackFrame[] | null | undefined) {
  const p = usePlayback.getState();
  if (!p.live || p.testId !== test.id) return;
  if (frames?.length) loadFrames(test, frames);
  else usePlayback.setState({ frames: [], live: false, liveTried: false, follow: false, playing: false, t: 0 });
}

/**
 * Play's frames: the last run's (Run = Play); without an up-to-date run, the test is run first (one calculation) —
 * playing as its frames stream in (L4; over time — state to state they come at the end). `streamed`: they did, and
 * the playback is already where it should be (playing on, or paused there).
 */
async function computeFrames(test: TestDesign): Promise<{ frames: PlaybackFrame[]; streamed: boolean }> {
  const none = { frames: [], streamed: false };
  let frames = runFrames(useRun.getState().results[test.id], test);
  if (frames) return { frames, streamed: false };
  usePlayback.setState({ computing: true, error: null, testId: test.id, frames: [], t: 0, playing: true, live: false, follow: false, replay: false });
  try {
    const [r] = await runForUser([test]);
    if (!r) { usePlayback.setState({ computing: false, playing: false, error: useRun.getState().error }); return none; }
    frames = runFrames(useRun.getState().results[test.id], test);
    if (!frames) {
      usePlayback.setState({ computing: false, playing: false, frames: [], error: useRun.getState().results[test.id]?.result.ride?.error ?? 'The run has no frames to play (the geometry could not be assembled).' });
      return none;
    }
    const p = usePlayback.getState();
    const streamed = p.testId === test.id && p.frames === frames;
    if (!streamed) { loadFrames(test, frames); applyFrame(frames[0]!); }
    usePlayback.setState({ computing: false });
    return { frames, streamed };
  } catch (e) {
    usePlayback.setState({ computing: false, playing: false, error: e instanceof Error ? e.message : String(e) });
    return none;
  }
}

/** How long the car rests at the end of a drive before it is played again (ms). */
const REPLAY_WAIT = 600;

const SEV_COLOR: Record<string, string> = { pass: '#5cdc6a', warn: '#ffb703', fail: '#ff5c5c' };

/** Top view of the track, colored by result, with the car. */
function TrackMap({ frames, current, ghosts = [] }: { frames: PlaybackFrame[]; current: PlaybackFrame | undefined; ghosts?: { frame: PlaybackFrame; color: string; label: string }[] }) {
  const box = useMemo(() => {
    const xs = frames.map((f) => f.pos.x), ys = frames.map((f) => f.pos.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const span = Math.max(maxX - minX, maxY - minY, 1);
    return { minX, minY, span, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
  }, [frames]);
  const W = 150, H = 110, pad = 8;
  const k = Math.min((W - 2 * pad) / box.span, (H - 2 * pad) / box.span);
  const px = (x: number) => W / 2 + (x - box.cx) * k;
  const py = (y: number) => H / 2 - (y - box.cy) * k;
  // The path and the colored line driven don't change while playing: built once per run, not per tick.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const track = useMemo(() => (frames.length ? (
    <>
      {frames[0]!.handling && (
        <polyline points={frames.map((f) => `${px(f.handling!.path.x).toFixed(1)},${py(f.handling!.path.y).toFixed(1)}`).join(' ')} fill="none" stroke="#8a93a3" strokeWidth={1} strokeDasharray="3 2" />
      )}
      {frames.slice(1).map((f, i) => (
        <line key={i} x1={px(frames[i]!.pos.x)} y1={py(frames[i]!.pos.y)} x2={px(f.pos.x)} y2={py(f.pos.y)} stroke={SEV_COLOR[f.severity]} strokeWidth={3} strokeLinecap="round" />
      ))}
    </>
  ) : null), [frames, box]);
  if (!frames.length) return null;
  return (
    <svg className="track-map" viewBox={`0 0 ${W} ${H}`} aria-label="Track map: the line driven, colored by result (grey: the path)">
      {track}
      {ghosts.map(({ frame: ghost, color, label }) => (
        // Compare: another car where its own run has it now.
        <g key={label} transform={`translate(${px(ghost.pos.x)},${py(ghost.pos.y)}) rotate(${(-ghost.heading * 180) / Math.PI})`} opacity={0.9}>
          <title>{label}'s car (its own run)</title>
          <polygon points="7,0 -5,-4 -5,4" fill={color} stroke="#16191e" strokeWidth={1} />
        </g>
      ))}
      {current && (
        <g transform={`translate(${px(current.pos.x)},${py(current.pos.y)}) rotate(${(-current.heading * 180) / Math.PI})`}>
          <polygon points="7,0 -5,-4 -5,4" fill="#ffffff" stroke="#16191e" strokeWidth={1} />
          {current.handling?.trailer && (
            // The trailer behind the hitch, turned by its articulation (not to scale).
            <g transform={`translate(-5,0) rotate(${-current.handling.trailer.articulation})`}>
              <line x1={0} y1={0} x2={-7} y2={0} stroke="#ffffff" strokeWidth={1.2} />
              <rect x={-17} y={-3.5} width={10} height={7} fill={current.handling.trailer.sway > 5 ? '#e5534b' : '#c9d1d9'} stroke="#16191e" strokeWidth={0.8} />
            </g>
          )}
        </g>
      )}
    </svg>
  );
}

/**
 * `compare` (Results): the frames are the compare runs' (picked there), maybe of another design than the current
 * one — Play only plays them (it never works the current design's test out), and the Tests tab's runs aren't brought in.
 */
export function PlaybackBar({ test, compare = false }: { test: TestDesign | null; compare?: boolean }) {
  const pb = usePlayback(useShallow((s) => ({ ...s, t: shownTime(s) })));
  const geom = useApp((s) => s.geom);
  const corners = useApp((s) => s.corners);
  const disp = useDisplay();
  const raf = useRef(0);
  // When the animation last advanced: kept across the effect's restarts (a run streaming in brings new frames every
  // 100 ms; restarting the clock each time lost the time between, so it played slower than real time).
  const lastTick = useRef<number | null>(null);
  const frames = pb.testId === test?.id ? pb.frames : [];
  // (A run alongside that takes longer — Compare's ghost: on to its finish.)
  const total = frames.length ? Math.max(frames[frames.length - 1]!.t, pb.alongside?.frames === frames ? pb.alongside.end : 0) : 0;
  const cur = frames.length ? frameAt(frames, pb.t) : undefined;
  const stale = useMemo(() => {
    const f = pb.from as { geom: unknown; corners: unknown; test?: unknown } | null;
    // The car or the test (segments, options) changed since the frames were computed.
    // (Not while live: a run is working them out now — an optimizer's try is of another design on purpose.)
    return !pb.live && !!f && pb.testId === test?.id && (f.geom !== geom || f.corners !== corners || (f.test !== undefined && f.test !== test));
  }, [pb.from, pb.testId, pb.live, test, geom, corners]);
  // Run = Play (round 10, L3): a finished run of this test (▶ Run test, Run all, ▶ in the list) brings its frames in,
  // so Play replays it rather than working it out again. (While Play itself is running the test, it loads them.)
  const entry = useRun((r) => (test ? r.results[test.id] : undefined));
  useEffect(() => {
    if (!test || !entry || compare) return;
    const f = runFrames(entry, test);
    const p = usePlayback.getState();
    if (f && !p.computing && !(p.testId === test.id && p.frames === f)) loadFrames(test, f);
  }, [entry, test, compare]);

  // Round 40: an optimizer at work, and no drive coming in: the last one is played again, from its start, until the next.
  const optimizing = useLoop((l) => l.running) && !compare;
  const idle = optimizing && pb.liveOnOptimize && !pb.live && !pb.computing && !pb.playing && !pb.rest && frames.length > 1;
  useEffect(() => {
    if (!idle) return;
    const wait = setTimeout(() => usePlayback.setState({ t: 0, playing: true, follow: false, replay: true }), REPLAY_WAIT);
    return () => clearTimeout(wait);
  }, [idle, frames]);
  useEffect(() => { if (!optimizing && usePlayback.getState().replay) usePlayback.setState({ playing: false, replay: false }); }, [optimizing]);

  // Animation: advance time; pose the car when the frame changes.
  useEffect(() => {
    if (!pb.playing) { lastTick.current = null; return; }
    if (!frames.length) return;
    let last = lastTick.current ?? performance.now();
    let lastFrame: PlaybackFrame | undefined;
    let ended = 0;
    const tick = (now: number) => {
      const st = usePlayback.getState();
      let t = st.t + (Math.max(0, now - last) / 1000) * st.rate;
      last = lastTick.current = now;
      // (At the newest frame of a run still streaming in: wait there for more.)
      if (t < total) ended = 0;
      else if (st.replay && !st.live) { ended ||= now; t = now - ended < REPLAY_WAIT ? total : 0; }
      else { t = total; if (!st.live) usePlayback.setState({ playing: false }); }
      usePlayback.setState({ t });
      const f = frameAt(frames, t);
      if (f && f !== lastFrame) { lastFrame = f; applyFrame(f); }
      if (usePlayback.getState().playing) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [pb.playing, frames, total]);

  // (Round 38: the Switches that work by themselves: what each has passed on now, in words.)
  const designSwitches = useApp((s) => s.switches);
  const switching = !!frames[0]?.switches;
  const switchNames = useMemo(() => (switching && designSwitches ? autoSwitchNames(useApp.getState()) : []), [switching, designSwitches]);

  const play = async () => {
    if (!test) return;
    usePlayback.setState({ replay: false, rest: false });
    // Paused while Play's run streams in: play on.
    if (usePlayback.getState().computing) { if (frames.length) usePlayback.setState({ playing: true, follow: false }); return; }
    let fs = frames;
    if (compare) { if (!fs.length) return; }
    else if (!fs.length || stale) {
      // (A run is going — the optimize loop's: Play plays what's there rather than stopping it to run again.)
      if (useRun.getState().running) { if (fs.length) usePlayback.setState({ playing: true, follow: false }); return; }
      const c = await computeFrames(test);
      if (c.streamed) return;
      fs = c.frames;
    }
    if (!fs.length) return;
    usePlayback.setState({ follow: false });
    const st = usePlayback.getState();
    if (st.t >= (fs[fs.length - 1]?.t ?? 0)) usePlayback.setState({ t: 0 });
    usePlayback.setState({ playing: true });
  };
  const pause = () => usePlayback.setState({ playing: false, replay: false, rest: true });
  // Space plays / pauses (not while typing in a field).
  const toggle = useRef<() => void>(() => {});
  toggle.current = () => {
    if (usePlayback.getState().playing) pause();
    else void play();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' && e.key !== ' ') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      const typing = t && (t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT'
        || (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range' && (t as HTMLInputElement).type !== 'checkbox'));
      if (typing || document.querySelector('.modal')) return;
      e.preventDefault();
      // A focused button would also click on Space: keep it to play / pause.
      if (t && t.tagName === 'BUTTON') t.blur();
      toggle.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const seek = (t: number) => {
    usePlayback.setState({ t, playing: false, follow: false, replay: false, rest: true });
    const f = frameAt(frames, t);
    if (f) applyFrame(f);
  };

  return (
    <div className="motion-bar playback-bar">
      <TrackMap frames={frames} current={cur} ghosts={pb.alongside?.frames === frames ? pb.alongside.ghosts.flatMap((g) => { const frame = frameAt(g.frames, pb.t); return frame ? [{ frame, color: g.color, label: g.label }] : []; }) : []} />
      <div className="playback-main">
        <div className="jm-row">
          {pb.computing && !frames.length
            ? <button disabled><span className="spinner" /> Running the test…</button>
            : !pb.playing
            ? <button onClick={() => void play()} disabled={!test || (compare && !frames.length)} title={compare && !frames.length ? 'Run the cars on the tests first (left)' : `${pb.live ? 'Play the run as it is worked out' : frames.length && !stale ? 'Play the last run' : 'Run the test (results and playback in one go), playing it as it goes'} (Space)`}>▶ Play</button>
            : <button onClick={pause} title="Pause (Space)">❚❚ Pause</button>}
          <Slider min={0} max={total || 1} step={0.05} value={Math.min(pb.t, total)} disabled={!frames.length} onChange={seek} className="playback-slider" />
          <span className="mono small-text">{fmt(Math.min(pb.t, total), 1)} / {fmt(total, 1)} s</span>
          <select value={pb.rate} onChange={(e) => usePlayback.setState({ rate: Number(e.target.value) })} title="Playback speed">
            {[0.25, 0.5, 1, 2].map((r) => <option key={r} value={r}>{r}×</option>)}
          </select>
          <select value={pb.motion} title="Display only: body roll, pitch, heave and wheel travel exaggerated in the playback so small motions show (the results are the real ones)"
            onChange={(e) => { usePlayback.setState({ motion: Number(e.target.value) }); const f = frames.length ? frameAt(frames, usePlayback.getState().t) : undefined; if (f) applyFrame(f); }}>
            {[1, 2, 5, 10].map((m) => <option key={m} value={m}>{m === 1 ? 'Motion: real' : `Motion ×${m}`}</option>)}
          </select>
          <span className="live-opts small-text" title="Show the run in the playback while it computes (the test the playback shows). Off: the frames come at the end (Run), or not at all (Optimize).">
            <span className="muted">Live:</span>
            <label className="check-label"><input type="checkbox" checked={pb.liveOnRun} onChange={(e) => setLiveOn('run', e.target.checked)} /> Run</label>
            <label className="check-label"><input type="checkbox" checked={pb.liveOnOptimize} onChange={(e) => setLiveOn('optimize', e.target.checked)} /> Optimize</label>
          </span>
        </div>
        {cur && test ? (
          <div className="small-text playback-hud">
            {pb.live && (pb.liveTried
              ? <span className="muted" title="The optimizer is driving a design it's trying: the frames come in as it goes. The car is drawn as the design kept so far, moving as the tried one does."><span className="spinner" /> optimizer trying a design · </span>
              : <span className="muted" title="The run is still working the test out: the frames come in as it goes (a segment it has to drive again goes back)"><span className="spinner" /> running · </span>)}
            <b>{cur.segment + 1}. {test.segments[cur.segment]?.name}</b> · {disp.format(cur.speed, 'm/s', 0)} · lateral {fmt(cur.ay, 2)} g · long. {fmt(cur.ax, 2)} g
            {cur.rack ? <> · rack <Val v={cur.rack} unit="mm" digits={1} /></> : ''}
            {cur.ride ? ` · roll ${fmt((cur.ride.pose.roll * 180) / Math.PI, 2)}° · pitch ${fmt((cur.ride.pose.pitch * 180) / Math.PI, 2)}°` : ''}
            {cur.switches?.map((i, k) => <span key={k} title="What the Switch passes on at this moment"> · switch{cur.switches!.length > 1 ? ` ${k + 1}` : ''}: {switchNames[k]?.[i] ?? `input ${i + 1}`}</span>)}
            {cur.handling && (
              <span title="Handling (driver steering): distance off the path (+ = left of it), sideslip angle (where the car points vs where it goes) and the road-wheel steer angle">
                {' · off line '}<span className={Math.abs(cur.handling.pathError) > 1 ? 'bad-text' : Math.abs(cur.handling.pathError) > 0.5 ? 'warn-text' : ''}><Val v={cur.handling.pathError} unit="m" digits={2} /></span>
                {' · sideslip '}<span className={Math.abs(cur.handling.sideslip) > 12 ? 'bad-text' : Math.abs(cur.handling.sideslip) > 6 ? 'warn-text' : ''}>{fmt(cur.handling.sideslip, 1)}°</span>
                {` · steer ${fmt(cur.handling.steer, 1)}°`}{cur.handling.atLock ? <span className="warn-text"> (full lock)</span> : null}
              </span>
            )}
            {' · grip '}{CORNER_IDS.map((id) => (
              // (A tire off the ground has no grip use: "off", not a blank percentage.)
              Number.isFinite(cur.utilization[id])
                ? <span key={id} className={cur.utilization[id] > 1 ? 'bad-text' : cur.utilization[id] > 0.9 ? 'warn-text' : ''}> {id} {fmt(cur.utilization[id] * 100, 0)}%</span>
                : <span key={id} title="Off the ground (or no load on it): no grip in use"> {id} off</span>
            ))}
            {cur.handling?.trailer && <span title="Trailer: articulation (its heading vs the car's) and sway (its swing about the line it would follow without tire slip)"> · trailer {fmt(cur.handling.trailer.articulation, 1)}° · sway <span className={cur.handling.trailer.sway > 5 ? 'bad-text' : cur.handling.trailer.sway > 2.5 ? 'warn-text' : ''}>{fmt(cur.handling.trailer.sway, 1)}°</span></span>}
            {cur.brakeTemp && <span title="Brake fade: rotor temperature front / rear"> · brakes {disp.format(cur.brakeTemp.front, '°C', 0)} / {disp.format(cur.brakeTemp.rear, '°C', 0)}</span>}
            {cur.tireTemp && <span title={`Tire tread temperature, front / rear (the axle's mean). Each tire: ${(['FL', 'FR', 'RL', 'RR'] as const).map((id) => `${id} tread ${disp.format(cur.tireTemp![id].tread, '°C', 0)}, air ${disp.format(cur.tireTemp![id].air, '°C', 0)}${cur.tireTemp![id].pressure !== undefined ? `, ${disp.format(cur.tireTemp![id].pressure!, 'kPa', 0)}` : ''}`).join(' · ')}`}> · tires {disp.format((cur.tireTemp.FL.tread + cur.tireTemp.FR.tread) / 2, '°C', 0)} / {disp.format((cur.tireTemp.RL.tread + cur.tireTemp.RR.tread) / 2, '°C', 0)}</span>}
            {cur.findings.length > 0 && <span style={{ color: SEV_COLOR[cur.severity] }}> · {cur.findings[0]}</span>}
            {stale && <span className="warn-text" title="The design or the test changed since this run: Play runs it again"> · old run</span>}
          </div>
        ) : (
          <div className="small-text muted">
            {pb.error ? `Playback failed: ${pb.error}` : stale ? 'The design or the test changed since this run: Play runs it again.' : 'Play (or Space) replays the last run of the test, or runs it first: over time (body motion, wheel hop, dampers) when the test has Ride over time on, otherwise state to state.'}
          </div>
        )}
      </div>
    </div>
  );
}

const MAP_COLORS = ['#8ab4f8', '#c3a6ff', '#7fd1c7', '#f2a7c3', '#e6c07b'];

/**
 * Top view of a test while building it: each segment drawn from its distance, path and radius, chained
 * from the start (white dot). Click a segment to edit it. Colored by the last run's result when it's
 * current, otherwise by segment; bumps / potholes are marked, rough road is dashed.
 */
export function SegmentMap({ test, selected, onSelect, severities }: {
  test: TestDesign; selected: string | null; onSelect: (id: string) => void; severities?: (Severity | undefined)[];
}) {
  const disp = useDisplay();
  const paths = useMemo(() => trackPath(test.segments.map((sg) => ({
    distance: Math.max(sg.distance.value, 0), path: sg.path, radius: Math.max(sg.radius.value, 0.1),
  }))), [test.segments]);
  const pts = paths.flat();
  if (!pts.length) return null;
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const W = 300, H = 150, pad = 14;
  const k = Math.min((W - 2 * pad) / Math.max(maxX - minX, 1), (H - 2 * pad) / Math.max(maxY - minY, 1));
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const px = (x: number) => W / 2 + (x - cx) * k;
  const py = (y: number) => H / 2 - (y - cy) * k;
  const d = (ps: { x: number; y: number }[]) => ps.map((p, i) => `${i ? 'L' : 'M'}${px(p.x).toFixed(1)},${py(p.y).toFixed(1)}`).join(' ');
  // Scale bar: a round length about a quarter of the width.
  const target = (W / 4) / k;
  const mag = 10 ** Math.floor(Math.log10(Math.max(target, 1e-6)));
  const bar = [1, 2, 5, 10].map((m) => m * mag).reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) ? b : a));
  const at = (seg: number, sAlong: number) => {
    const ps = paths[seg]!;
    const total = test.segments[seg]!.distance.value || 1;
    const idx = Math.min(ps.length - 1, Math.max(0, Math.round((sAlong / total) * (ps.length - 1))));
    return ps[idx]!;
  };
  const end = pts[pts.length - 1]!;
  return (
    <svg className="segment-map" viewBox={`0 0 ${W} ${H}`} aria-label="Track map of the test">
      {paths.map((ps, i) => {
        const seg = test.segments[i]!;
        const sev = severities?.[i];
        const color = sev ? SEV_COLOR[sev] : MAP_COLORS[i % MAP_COLORS.length];
        const sel = seg.id === selected;
        const mid = ps[Math.floor(ps.length / 2)]!;
        return (
          <g key={seg.id} className="seg-path" onClick={() => onSelect(seg.id)}>
            <title>{`${i + 1}. ${seg.name}`}</title>
            <path d={d(ps)} stroke="transparent" strokeWidth={12} fill="none" />
            {sel && <path d={d(ps)} stroke="#ffffff" strokeWidth={7} strokeLinecap="round" fill="none" opacity={0.85} />}
            <path d={d(ps)} stroke={color} strokeWidth={sel ? 4 : 3} strokeLinecap="round" fill="none" strokeDasharray={seg.rough.on ? '4 3' : undefined} />
            {seg.features.map((f) => {
              const p = at(i, f.at.value);
              return <circle key={f.id} cx={px(p.x)} cy={py(p.y)} r={3} fill={f.kind === 'bump' ? '#ffb703' : '#4cc9f0'} stroke="#16191e" strokeWidth={0.8} />;
            })}
            <text x={px(mid.x)} y={py(mid.y) - 6} className="seg-map-num" textAnchor="middle">{i + 1}</text>
          </g>
        );
      })}
      <circle cx={px(0)} cy={py(0)} r={4} fill="#ffffff" stroke="#16191e" strokeWidth={1}><title>Start</title></circle>
      <g transform={`translate(${px(end.x)},${py(end.y)}) rotate(${(-end.heading * 180) / Math.PI})`}>
        <polygon points="6,0 -4,-4 -4,4" fill="#ffffff" stroke="#16191e" strokeWidth={0.8} />
      </g>
      <g transform={`translate(${W - pad - bar * k},${H - 6})`}>
        <line x1={0} y1={0} x2={bar * k} y2={0} stroke="#9aa3ad" strokeWidth={1.5} />
        <text x={(bar * k) / 2} y={-3} className="seg-map-scale" textAnchor="middle">{disp.format(bar, 'm', 0)}</text>
      </g>
    </svg>
  );
}
