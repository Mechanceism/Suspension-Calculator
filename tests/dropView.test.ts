import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { rideRun, DEFAULT_MF, type VehicleProblem, type TireForceModel, type SegmentSpec } from '../src/core';
import { course } from '../src/core/tests/course';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { poseAt } from '../src/app/viewport/CourseView';
import { usePlayback, shownHeave } from '../src/app/panels/Playback';

// Round 6 follow-up (Drop test, played back): the car was placed on the road between frames but posed by the frame
// before — off the drop the road falls ~1 m between frames under it, so it sank into the ground and snapped back up
// each frame. Drawn now, its height goes smoothly, as the run has it.
const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const base = (): VehicleProblem => ({
  designs: { FL: { geometry: geom, profile: { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 }, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12, damping: { bump: 1500, rebound: 2500 } } },
  roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' },
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } }, rear: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
  steering: { steered: { FL: true, FR: true }, rackLimit: 30, cFactor: 75 },
  ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 },
  tireGrip: DEFAULT_MF,
});
const seg = (o: Partial<SegmentSpec>): SegmentSpec => ({ distance: 30, v0: 20, v1: 20, path: 'straight', radius: 0, grade: 0, bank: 0, ...o });

describe('a flight drawn as the run has it', () => {
  const segs = [seg({ distance: 30, v0: 26.8, v1: 26.8 }), { ...seg({ distance: 6.096, v0: 26.8, v1: 26.8, grade: Math.atan(-1) }), coast: true } as SegmentSpec, seg({ distance: 60, v0: 17.9, v1: 17.9 })];
  // The app's playback rate (24 frames a second): ~1.1 m of road between frames at 60 mph.
  const r = rideRun(base(), { FL: geom }, segs, { hz: 24, handling: true });
  const fr = r.frames;
  const pts = course(segs);
  const segStart = [0, 30, 36.096];
  // The front axle's height (mm) as drawn: the road point, lifted by the drawn heave along the car's up.
  const drawn = (t: number, motion: number) => {
    usePlayback.setState({ frames: fr, motion });
    const at = poseAt(pts, segStart, fr, t)!;
    let lo = 0;
    while (lo + 1 < fr.length && fr[lo + 1]!.t <= t) lo++;
    const up = new THREE.Vector3(0, shownHeave(fr[lo]!), 0).applyEuler(new THREE.Euler(-at.grade, at.heading, -at.bank, 'YXZ'));
    return at.pos.y + at.offset.y + up.y;
  };
  it('off the lip and down past the slope: no drop into the ground and snap back up between frames', () => {
    const tLip = fr.find((f) => f.segment === 1)!.t;
    for (const motion of [1, 3]) {
      let prev = drawn(tLip - 0.1, motion), worst = 0;
      for (let t = tLip - 0.1; t < tLip + 0.6; t += 0.002) {
        const z = drawn(t, motion);
        worst = Math.max(worst, Math.abs(z - prev));
        prev = z;
      }
      // Falling at most ~6 m/s here: ≤ 12 mm in 2 ms (it jumped ~1 m at each frame).
      expect(worst).toBeLessThan(20);
    }
  });
  it('with the drawn model a frame or two behind the playback time (the app redraws it later): still no jumps', () => {
    // The body on screen has an older frame's heave (it is redrawn after the playback moves on); the placement on the
    // road is matched to it, so the body's height doesn't flicker by the ~1 m the road falls between frames.
    const tLip = fr.find((f) => f.segment === 1)!.t;
    usePlayback.setState({ frames: fr, motion: 1 });
    const at = (t: number, lag: number) => {
      let lo = 0;
      while (lo + 1 < fr.length && fr[lo + 1]!.t <= t) lo++;
      const shown = shownHeave(fr[Math.max(0, lo - lag)]!);
      const p = poseAt(pts, segStart, fr, t, false, { heave: shown, pitch: fr[Math.max(0, lo - lag)]!.ride!.pose.pitch })!;
      const up = new THREE.Vector3(0, shown, 0).applyEuler(new THREE.Euler(-p.grade, p.heading, -p.bank, 'YXZ'));
      return p.pos.y + p.offset.y + up.y;
    };
    for (const lag of [1, 2]) {
      let worst = 0;
      for (let t = tLip - 0.1; t < tLip + 0.6; t += 0.002) worst = Math.max(worst, Math.abs(at(t, lag) - at(t, 0)));
      expect(worst).toBeLessThan(1e-6);
    }
    usePlayback.setState({ frames: [], motion: 1 });
  });
  it('the run ends at the end of the road, not where the plan would have (the flight put the car ahead of it)', () => {
    // Round 6 follow-up: with set speeds each segment lasted its planned time, so a car the flight carried ahead ran
    // past the end of the road (8 m in the user's test) and was drawn sitting at the end, shaking.
    const last = fr[fr.length - 1]!;
    expect(last.segment).toBe(2);
    expect(last.s).toBeLessThanOrEqual(60 + 0.5);
    expect(last.s).toBeGreaterThan(59);
    for (const f of fr) expect(f.s).toBeLessThanOrEqual(segs[f.segment]!.distance + 0.5);
  });
  it('in the air the car is drawn at its height, not thrown higher by the motion factor', () => {
    const air = fr.filter((f) => (f.ride!.lift ?? 0) > 1000);
    expect(air.length).toBeGreaterThan(3);
    usePlayback.setState({ frames: fr, motion: 5 });
    for (const f of air) expect(shownHeave(f)).toBe(f.ride!.pose.heave);
    // On the ground: × the factor about the first frame.
    const g = fr[3]!, h0 = fr[0]!.ride!.pose.heave;
    expect(shownHeave(g)).toBeCloseTo(h0 + 5 * (g.ride!.pose.heave - h0), 9);
    usePlayback.setState({ frames: [], motion: 1 });
  });
});
