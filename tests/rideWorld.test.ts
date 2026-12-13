import { describe, it, expect } from 'vitest';
import { assembleVehicle, PROFILES, type TestSegmentSpec, type VehicleProblem, type TireForceModel, type SegmentSpec, type PlaybackFrame } from '../src/core';
import { joinRide, type RideRun, type RideOptions } from '../src/core/tests/ride';
import { rideWorld } from '../src/core/tests/rideWorld';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';

const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const profile = { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const des = { geometry: geom, profile, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12, damping: { bump: 1500, rebound: 2500 } };
const driven = (rear: boolean) => ({ FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: rear ? 'chassis' : 'none' }, RR: { brake: 'outboard', drive: rear ? 'chassis' : 'none' } });
const base = (over: Partial<VehicleProblem> = {}): VehicleProblem => ({
  designs: { FL: des }, roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' }, settings: driven(true),
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } }, rear: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
  ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 },
  steering: { steered: { FL: true, FR: true }, rackLimit: 30, cFactor: 75 },
  ...over,
} as VehicleProblem);
const S = (distance: number, v0: number, v1: number, path = 'straight', radius = 0, extra: Partial<TestSegmentSpec> = {}) => ({ distance, path, radius, grade: 0, bank: 0, v0, v1, ...extra }) as SegmentSpec;
// (M3f2: these runs were checked against the old road-frame model, `rideOn`, until it was removed; how closely they
// agreed is in docs/MATH.md. Now they are checked against what the course asks.)
const run = (segs: SegmentSpec[], o: RideOptions = {}, p = base()) => rideWorld(p, assembleVehicle(p, { FL: geom })!, segs, o);
const G = 9.80665;
const checks = (r: RideRun) => r.findings.map((f) => f.map((x) => x.check).sort());
const IDS = ['FL', 'FR', 'RL', 'RR'] as const;

describe('the run on the world model (round 11, M3e2)', () => {
  it('drives simple courses: a straight, a turn with the driver steering, braking on the pedals', () => {
    // A straight at 15 m/s: nothing found, 2 s, the speed held, level.
    const st = run([S(30, 15, 15)]);
    expect(st.error).toBeUndefined();
    expect(st.ended).toBeUndefined();
    expect(checks(st)).toEqual([[]]);
    expect(Math.abs(st.times![0]! / 2 - 1)).toBeLessThan(0.005);
    const a = st.frames.at(-1)!;
    expect(Math.abs(a.speed - 15)).toBeLessThan(0.05);
    expect(Math.abs(a.ride!.pose.roll)).toBeLessThan(1e-3);
    // A 25 m left turn at 12 m/s, steered: its lateral g, on the line, the turn at its distance ÷ speed.
    const turn = run([S(15, 12, 12), S(60, 12, 12, 'left', 25)], { handling: true });
    expect(turn.ended).toBeUndefined();
    expect(checks(turn)).toEqual([[], []]);
    const b = turn.frames.at(-1)!;
    expect(Math.abs(b.ay / (144 / 25 / G) - 1)).toBeLessThan(0.03);
    expect(turn.metrics.maxPathError!).toBeLessThan(0.3); // 0.22 m (the driver settling into the turn)
    expect(Math.abs(turn.times![1]! / 5 - 1)).toBeLessThan(0.01);
    // Braking 15 → 5 m/s over 30 m on the pedals: at 5 m/s at the end, in about 30 m ÷ 10 m/s.
    const br = run([S(20, 15, 15), S(30, 15, 5)], { handling: true, driverSpeed: true });
    expect(br.ended).toBeUndefined();
    expect(Math.abs(br.frames.at(-1)!.speed - 5)).toBeLessThan(0.2);
    expect(Math.abs(br.times![1]! / 3 - 1)).toBeLessThan(0.05);
  });

  it('a rough road and a crest jump: the checks; in the air on its own motion (no flight model)', () => {
    const rough = run([S(40, 14, 14, 'straight', 0, { road: { rough: { seed: 7, maxHeight: 40, scale: 1.5, coverage: 1 } } })]);
    expect(rough.ended).toBeUndefined();
    expect(rough.metrics.liftTime).toBeGreaterThan(0);
    expect(rough.metrics.loadVariation).toBeGreaterThan(0.1);
    expect(rough.metrics.heaveAccRms).toBeGreaterThan(0.5);
    // Over the crest (+14° to −14°) at 72 km/h the car flies (≈ 1.5 s) and lands: wheel lift, airborne.
    // (Its parts set not to break, round 11 M4a: the landing loads its tires past their rating, and the landing checks are
    // about the whole landing.)
    const unbroken = { ...PROFILES.default.checks, partOverload: { severity: 'pass' as const } };
    const crest = run([S(20, 20, 20, 'straight', 0, { grade: 0.25, checks: unbroken }), S(90, 20, 20, 'straight', 0, { grade: -0.25, checks: unbroken })], { handling: true });
    // The landing (≈ 30 m down the slope) is hard.
    const landing = ['airborne', 'blowout', 'bottoming', 'frameGround', 'impact', 'tireOverload', 'wheelLift'];
    expect(checks(crest)[1]).toEqual(expect.arrayContaining(landing));
    // All four tires off the road at some frame, then back on it.
    const air = crest.frames.findIndex((f) => IDS.every((id) => f.ride!.tireLoad[id] === 0));
    expect(air).toBeGreaterThan(0);
    // Lands front first (the rear tires kick off the crest's edge and the car turns nose-down in the air) and drives on.
    const back = crest.frames.findIndex((f, k) => k > air && IDS.some((id) => f.ride!.tireLoad[id] > 300));
    expect(back).toBeGreaterThan(air);
    expect(crest.frames[back]!.ride!.tireLoad.FL).toBeGreaterThan(300);
    // What follows a landing this hard (≈ 40° nose-down to the slope) is chaotic: landing on its nose and braking downhill on
    // the fronts alone it may go over. The run goes on past the landing.
    const end = crest.ended;
    if (end) expect(end.t).toBeGreaterThan(crest.frames[back]!.t + 0.5);
  });

  it('rolls over; stuck when it can\'t climb (it rolls back)', () => {
    const roll = run([S(10, 14, 14), S(40, 14, 14, 'left', 15)], { handling: true }, base({ cg: { x: 0, height: 900, z: -0.47 * 1550 } } as Partial<VehicleProblem>));
    expect(roll.ended?.why).toBe('rolledOver');
    expect(roll.ended!.segment).toBe(1);
    expect(roll.metrics.rollMargin!.margin).toBeLessThan(0);
    expect(roll.findings[1]!.some((f) => f.check === 'rollover' && f.severity === 'fail')).toBe(true);
    // No powered wheels up a 20 % grade: the car rolls back; stuck.
    const stuck = run([S(30, 5, 5, 'straight', 0, { grade: 0.2 })], { handling: true, driverSpeed: true }, base({ settings: driven(false) } as Partial<VehicleProblem>));
    expect(stuck.ended?.why).toBe('stuck');
    expect(stuck.ended!.text).toContain('rolled back');
    expect(stuck.findings[0]!.some((f) => f.check === 'speedNotReached' && f.severity === 'fail')).toBe(true);
  });

  it('not steered by a driver: the world driver still steers, the driving checks aren\'t reported, the run isn\'t ended off course', () => {
    // Within the grip: it ends where the car steered by a driver does.
    const ok = run([S(15, 12, 12), S(60, 12, 12, 'left', 25)]);
    const steered = run([S(15, 12, 12), S(60, 12, 12, 'left', 25)], { handling: true });
    expect(checks(ok)).toEqual([[], []]);
    const a = steered.frames.at(-1)!, b = ok.frames.at(-1)!;
    expect(Math.hypot(b.pos.x - a.pos.x, b.pos.y - a.pos.y)).toBeLessThan(0.3);
    expect(b.handling).toBeUndefined();
    expect(ok.metrics.maxPathError).toBeUndefined();
    // 2.2 g asked of the path: the tires give what they can, so it slides wide (understeer) and drives on.
    const far = run([S(10, 18, 18), S(40, 18, 18, 'left', 15)]);
    expect(far.ended).toBeUndefined();
    const found = checks(far).flat();
    expect(found).toContain('understeer');
    for (const c of ['pathError', 'spin', 'offCourse']) expect(found).not.toContain(c);
  });

  it('resumes from a segment\'s checkpoint as it ran; frames carry the world pose, streamed as recorded', () => {
    const p = base();
    const asm = assembleVehicle(p, { FL: geom })!;
    const segs = [S(15, 12, 12), S(25, 12, 12, 'left', 30), S(20, 12, 8)];
    const o: RideOptions = { handling: true, driverSpeed: true };
    const seen: number[] = [];
    const full = rideWorld(p, asm, segs, { ...o, onFrame: (_f, k) => seen.push(k) });
    expect(seen).toEqual(full.frames.map((_, k) => k));
    expect(full.checkpoints!.length).toBe(4);
    const cp = full.checkpoints![1]!;
    const part = rideWorld(p, asm, segs, { ...o, resume: cp });
    const tail = full.frames.slice(cp.frameCount);
    expect(part.frames.length).toBe(tail.length);
    const same = (x: PlaybackFrame, y: PlaybackFrame) => Math.abs(x.t - y.t) < 1e-9 && Math.abs(x.s - y.s) < 1e-9 && IDS.every((id) => Math.abs(x.ride!.tireLoad[id] - y.ride!.tireLoad[id]) < 1e-6);
    expect(part.frames.every((f, k) => same(f, tail[k]!))).toBe(true);
    const joined = joinRide(full, part, 1);
    expect(joined.times).toEqual(full.times);
    expect(checks(joined)).toEqual(checks(full));
    // The world pose: the body origin over the course (its position, a unit quaternion); the frame's position its foot on the road.
    for (const f of full.frames) {
      expect(f.world).toBeDefined();
      expect(Math.abs(Math.hypot(...f.world!.o) - 1)).toBeLessThan(1e-9);
      expect(Math.abs(f.world!.p[2] - f.pos.z - (f.ride!.pose.heave - asm.groundY) / 1000)).toBeLessThan(0.01);
    }
  });
});
