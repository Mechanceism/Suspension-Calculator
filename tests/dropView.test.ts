import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { rideRun, assembleVehicle, DEFAULT_MF, type VehicleProblem, type TireForceModel, type SegmentSpec } from '../src/core';
import { rideWorld } from '../src/core/tests/rideWorld';
import { course } from '../src/core/tests/course';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { poseAt } from '../src/app/viewport/CourseView';
import { poseMatrix, bodyQuaternion, roadAngles } from '../src/app/viewport/worldPose';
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

// Round 11 (the user's drop test on the world model, played back): the road frame under the car leaned halfway down the
// drop's face under rears still on the flat (the fronts' ground below them counted) — drawn on it, the rears' patches
// lay on a slope that wasn't there; and the car placed from that frame between frames (its place, turn and the heave
// along it each taken between two) bobbed up and down in the air as the frame went from the flat to the face and back.
describe('a flight drawn as the world model has it (round 11)', () => {
  const segs = [seg({ distance: 30, v0: 26.8, v1: 26.8 }), { ...seg({ distance: 6.096, v0: 26.8, v1: 26.8, grade: Math.atan(-1) }), coast: true } as SegmentSpec, seg({ distance: 60, v0: 17.9, v1: 17.9 })];
  const p = base();
  const asm = assembleVehicle(p, { FL: geom })!;
  const r = rideWorld(p, asm, segs, { hz: 24, handling: true });
  const fr = r.frames;
  const pts = course(segs);
  const segStart = [0, 30, 36.096];
  const toScene = (v: readonly number[]) => new THREE.Vector3(v[1]! * 1000, v[2]! * 1000, v[0]! * 1000);
  const IDS = ['FL', 'FR', 'RL', 'RR'] as const;
  it('rolling off the lip, the road frame is the flat under the rears still on it (the ground below the fronts not counted)', () => {
    const edge = fr.filter((f) => f.ride!.tireLoad.FL === 0 && f.ride!.tireLoad.FR === 0 && f.ride!.tireLoad.RL > 0 && f.segment >= 1);
    expect(edge.length).toBeGreaterThan(0);
    let below = 0;
    for (const f of edge) {
      expect(Math.abs(roadAngles(f, f, 0, f.heading)!.grade)).toBeLessThan(0.02);
      expect(Math.abs(f.groundOffset.RL ?? 0)).toBeLessThan(5);
      // The fronts, where their ground is drawn, over the drop below the frame's ground.
      if (f.groundOffset.FL !== undefined) { expect(f.groundOffset.FL).toBeLessThan(-20); below++; }
    }
    expect(below).toBeGreaterThan(0);
  });
  it('rolling over the lip the fronts take no spike (the plane of the face carried back over the lip lifted them)', () => {
    const iLip = fr.findIndex((f) => f.segment === 1);
    const before = fr.slice(Math.max(0, iLip - 40), iLip - 10).map((f) => f.ride!.tireLoad.FL);
    const rest = before.reduce((a, b) => a + b, 0) / before.length;
    const near = fr.slice(iLip - 10, iLip + 10).map((f) => f.ride!.tireLoad.FL);
    expect(Math.max(...near)).toBeLessThan(1.5 * rest);
  });
  it('in the air a flight: drawn at its height, not × the motion factor; the frame the road under the car', () => {
    const air = fr.filter((f) => IDS.every((id) => f.ride!.tireLoad[id] === 0));
    expect(air.length).toBeGreaterThan(10);
    usePlayback.setState({ frames: fr, motion: 5 });
    for (const f of air) {
      expect(f.ride!.lift).toBeDefined();
      expect(shownHeave(f)).toBe(f.ride!.pose.heave);
      // Over the face its 45°, past it the flat.
      expect(Math.abs(roadAngles(f, f, 0, f.heading)!.grade - f.grade)).toBeLessThan(0.02);
    }
    usePlayback.setState({ frames: [], motion: 1 });
  });
  it('between frames the body is where the run has it (its place and turn taken between frames): no bobbing', () => {
    const tLip = fr.find((f) => f.segment === 1)!.t, tEnd = fr.find((f) => f.segment === 2 && f.s > 20)!.t;
    usePlayback.setState({ frames: fr, motion: 1 });
    // The body as drawn: the car's group (on the course at the pose's place and angles; inside it the car's frame, ground
    // at groundY) and in it the body at the pose the 3D car shows — a frame up to two behind the playback time.
    const drawnBody = (t: number, lag: number) => {
      let lo = 0;
      while (lo + 1 < fr.length && fr[lo + 1]!.t <= t) lo++;
      const D = fr[Math.max(0, lo - lag)]!.ride!.pose;
      const at = poseAt(pts, segStart, fr, t, false, { heave: D.heave, pitch: D.pitch, pose: D })!;
      const M = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(-at.grade, at.heading, -at.bank, 'YXZ')).setPosition(at.pos.clone().add(at.offset));
      M.multiply(new THREE.Matrix4().makeTranslation(0, -asm.groundY, 0)).multiply(poseMatrix(D).setPosition(0, D.heave, 0));
      return { at: new THREE.Vector3().setFromMatrixPosition(M), turn: new THREE.Quaternion().setFromRotationMatrix(M), lo };
    };
    let worst = 0, worstTurn = 0, step = 0, prev: THREE.Vector3 | null = null;
    for (let t = tLip - 0.2; t < tEnd; t += 0.002) {
      for (const lag of [0, 1, 2]) {
        const b = drawnBody(t, lag);
        const fa = fr[b.lo]!, fb = fr[Math.min(fr.length - 1, b.lo + 1)]!;
        const u = fb.t > fa.t ? Math.min(1, (t - fa.t) / (fb.t - fa.t)) : 0;
        const want = toScene(fa.world!.p).lerp(toScene(fb.world!.p), u);
        worst = Math.max(worst, b.at.distanceTo(want));
        worstTurn = Math.max(worstTurn, b.turn.angleTo(bodyQuaternion(fa.world!.o).slerp(bodyQuaternion(fb.world!.o), u)));
        if (lag === 0) { if (prev) step = Math.max(step, b.at.distanceTo(prev)); prev = b.at; }
      }
    }
    expect(worst).toBeLessThan(1); // mm
    expect(worstTurn).toBeLessThan(1e-6);
    // Up to ~27 m/s (20 along, falling 6 m): under 55 mm in 2 ms, smoothly (it went up and down by hundreds of mm between frames).
    expect(step).toBeLessThan(60);
    usePlayback.setState({ frames: [], motion: 1 });
  }, 60000);
});
