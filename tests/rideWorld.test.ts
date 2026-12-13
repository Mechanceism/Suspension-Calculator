import { describe, it, expect } from 'vitest';
import { assembleVehicle, type VehicleProblem, type TireForceModel, type SegmentSpec, type PlaybackFrame } from '../src/core';
import { rideOn, joinRide, type RideRun, type RideOptions } from '../src/core/tests/ride';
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
const S = (distance: number, v0: number, v1: number, path = 'straight', radius = 0, extra: Partial<SegmentSpec> = {}) => ({ distance, path, radius, grade: 0, bank: 0, v0, v1, ...extra }) as SegmentSpec;
const both = (segs: SegmentSpec[], o: RideOptions = {}, p = base()) => {
  const asm = assembleVehicle(p, { FL: geom })!;
  return { old: rideOn(p, asm, segs, o), world: rideWorld(p, asm, segs, o), p, asm };
};
const checks = (r: RideRun) => r.findings.map((f) => f.map((x) => x.check).sort());
const IDS = ['FL', 'FR', 'RL', 'RR'] as const;

describe('the run on the world model (round 11, M3e2)', () => {
  it('drives simple courses as rideOn does: a straight, a turn with the driver steering, braking on the pedals', () => {
    const cases: [SegmentSpec[], RideOptions][] = [
      [[S(30, 15, 15)], {}],
      [[S(15, 12, 12), S(60, 12, 12, 'left', 25)], { handling: true }],
      [[S(20, 15, 15), S(30, 15, 5)], { handling: true, driverSpeed: true }],
    ];
    for (const [segs, o] of cases) {
      const { old, world } = both(segs, o);
      expect(world.error).toBeUndefined();
      expect(world.ended).toBeUndefined();
      // The same (no) findings, the segments' times within 0.5 %.
      expect(checks(world)).toEqual(checks(old));
      segs.forEach((_, i) => expect(Math.abs(world.times![i]! / old.times![i]! - 1)).toBeLessThan(0.005));
      // At the end: the same body pose, travels and loads, speed and lateral g.
      const a = old.frames.at(-1)!, b = world.frames.at(-1)!;
      expect(Math.abs(b.ride!.pose.roll - a.ride!.pose.roll)).toBeLessThan(2e-4);
      expect(Math.abs(b.ride!.pose.pitch - a.ride!.pose.pitch)).toBeLessThan(2e-4);
      expect(Math.abs(b.ride!.pose.heave - a.ride!.pose.heave)).toBeLessThan(0.2);
      for (const id of IDS) {
        expect(Math.abs(b.ride!.travel[id] - a.ride!.travel[id])).toBeLessThan(0.1);
        expect(Math.abs(b.ride!.tireLoad[id] / a.ride!.tireLoad[id] - 1)).toBeLessThan(0.005);
      }
      expect(Math.abs(b.speed - a.speed)).toBeLessThan(0.05);
      expect(Math.abs(b.ay - a.ay)).toBeLessThan(0.005);
      // On the same place on the course, heading the same way (within the slip the world car turns with).
      expect(Math.hypot(b.pos.x - a.pos.x, b.pos.y - a.pos.y)).toBeLessThan(0.05);
      expect(Math.abs(b.heading - a.heading)).toBeLessThan(0.04);
      if (o.handling) expect(Math.abs(world.metrics.maxPathError! - old.metrics.maxPathError!)).toBeLessThan(0.03);
    }
  });

  it('a rough road and a crest jump: the same checks; in the air on its own motion (no flight model)', () => {
    const rough = both([S(40, 14, 14, 'straight', 0, { road: { rough: { seed: 7, maxHeight: 40, scale: 1.5, coverage: 1 } } })]);
    expect(checks(rough.world)).toEqual(checks(rough.old));
    expect(Math.abs(rough.world.metrics.liftTime / rough.old.metrics.liftTime - 1)).toBeLessThan(0.05);
    expect(Math.abs(rough.world.metrics.loadVariation / rough.old.metrics.loadVariation - 1)).toBeLessThan(0.05);
    expect(Math.abs(rough.world.metrics.heaveAccRms / rough.old.metrics.heaveAccRms - 1)).toBeLessThan(0.1);
    // Over the crest (+14° to −14°) at 72 km/h the car flies (≈ 1.5 s) and lands: wheel lift, airborne, as the old model.
    const crest = both([S(20, 20, 20, 'straight', 0, { grade: 0.25 }), S(90, 20, 20, 'straight', 0, { grade: -0.25 })], { handling: true });
    // The landing (≈ 30 m down the slope) is hard: both models find the same landing checks. (Besides: the old model's
    // planar driver loses the line as it lands, Off the line; the world car's steering takes the landing's jolt, Kickback.)
    const landing = ['airborne', 'blowout', 'bottoming', 'frameGround', 'impact', 'tireOverload', 'wheelLift'];
    for (const r of [crest.world, crest.old]) expect(checks(r)[1]).toEqual(expect.arrayContaining(landing));
    // All four tires off the road at some frame, then back on it.
    const air = crest.world.frames.findIndex((f) => IDS.every((id) => f.ride!.tireLoad[id] === 0));
    expect(air).toBeGreaterThan(0);
    // Lands (front first, as the old model: the rear tires kick off the crest's edge and the car turns nose-down in the
    // air) and drives on.
    const back = crest.world.frames.findIndex((f, k) => k > air && IDS.some((id) => f.ride!.tireLoad[id] > 300));
    expect(back).toBeGreaterThan(air);
    expect(crest.world.frames[back]!.ride!.tireLoad.FL).toBeGreaterThan(300);
    // What follows a landing this hard (≈ 40° nose-down to the slope) is chaotic: landing on its nose and braking downhill on
    // the fronts alone it may go over (as here, since round 11's crest contact; a milder ±0.20 crest spun off the course
    // before it too). The run goes on past the landing.
    const end = crest.world.ended;
    if (end) expect(end.t).toBeGreaterThan(crest.world.frames[back]!.t + 0.5);
  });

  it('rolls over as rideOn does; stuck when it can\'t climb (it rolls back)', () => {
    const roll = both([S(10, 14, 14), S(40, 14, 14, 'left', 15)], { handling: true }, base({ cg: { x: 0, height: 900, z: -0.47 * 1550 } } as Partial<VehicleProblem>));
    expect(roll.world.ended?.why).toBe('rolledOver');
    expect(roll.old.ended?.why).toBe('rolledOver');
    expect(roll.world.ended!.segment).toBe(1);
    expect(roll.world.metrics.rollMargin!.margin).toBeLessThan(0);
    expect(roll.world.findings[1]!.some((f) => f.check === 'rollover' && f.severity === 'fail')).toBe(true);
    // No powered wheels up a 20 % grade: the old model holds it at a crawl, the world car rolls back; both stuck.
    const stuck = both([S(30, 5, 5, 'straight', 0, { grade: 0.2 })], { handling: true, driverSpeed: true }, base({ settings: driven(false) } as Partial<VehicleProblem>));
    expect(stuck.old.ended?.why).toBe('stuck');
    expect(stuck.world.ended?.why).toBe('stuck');
    expect(stuck.world.ended!.text).toContain('rolled back');
    expect(stuck.world.findings[0]!.some((f) => f.check === 'speedNotReached' && f.severity === 'fail')).toBe(true);
  });

  it('not steered by a driver: the world driver still steers, the driving checks aren\'t reported, the run isn\'t ended off course', () => {
    // Within the grip: it follows the turn as the old model's path does.
    const ok = both([S(15, 12, 12), S(60, 12, 12, 'left', 25)]);
    expect(checks(ok.world)).toEqual(checks(ok.old));
    const a = ok.old.frames.at(-1)!, b = ok.world.frames.at(-1)!;
    expect(Math.hypot(b.pos.x - a.pos.x, b.pos.y - a.pos.y)).toBeLessThan(0.3);
    expect(b.handling).toBeUndefined();
    expect(ok.world.metrics.maxPathError).toBeUndefined();
    // 2.2 g asked of the path: the old model forces it and rolls over; the world car's tires give what they can, so it
    // slides wide (understeer) and drives on.
    const far = both([S(10, 18, 18), S(40, 18, 18, 'left', 15)]);
    expect(far.old.ended?.why).toBe('rolledOver');
    expect(far.world.ended).toBeUndefined();
    const found = checks(far.world).flat();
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
