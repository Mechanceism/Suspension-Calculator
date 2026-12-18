/**
 * Round 17, R11a: a torsion bar by its own geometry — the bar held on the chassis turning about the lateral axis, its
 * arm's tip and a drop link of fixed length to the mount — against the lever model (rise ÷ arm length).
 */
import { describe, it, expect } from 'vitest';
import { assembleVehicle, solveCase, DEFAULT_MF, vec3, type DoubleWishboneGeometry, type Vec3 } from '../src/core';
import { barArmAngle, sharedForce, type BarEnds } from '../src/core/vehicle/vehicle';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING, SAMPLE_BEAM4 } from '../src/examples/sampleLayouts';
import { defaultDesign } from '../src/app/store';
import { serializeProject, importProject } from '../src/app/project';
import { toAxleShared } from '../src/app/optimizer';

const C = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const NONE = { kind: 'none' as const };
const barRate = 15e3 * (180 / Math.PI);
const lever = 120;
const mount = vec3(450, 41.5, 60);

function car(front: DoubleWishboneGeometry, frontBar: { antiRollBar: unknown }, dropLink: Vec3 | null) {
  const gas = { kind: 'gas' as const, volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
  const d = (geometry: DoubleWishboneGeometry) => ({ geometry, profile: { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 }, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 15 });
  return {
    designs: { FL: d(front), RL: d(C) }, roots: { FL: 'FL', FR: 'FL', RL: 'RL', RR: 'RL' } as const,
    settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } } as const,
    mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
    shared: { front: { ...frontBar, heaveSpring: NONE }, rear: { antiRollBar: NONE, heaveSpring: NONE } },
    dropLinks: { front: dropLink, rear: null }, droop: 40, bump: 40, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [], tireGrip: DEFAULT_MF,
  };
}
// The lever model's layout: the drop link straight up from the mount to the arm's tip, the arm level, reaching forward.
const level = (m: Vec3, l = lever, up = 150): BarEnds => ({ pivot: vec3(m.x, m.y + up, m.z - l), tip: vec3(m.x, m.y + up, m.z) });

describe('torsion bar geometry (round 17, R11a)', () => {
  it('barArmAngle: 0 at the design mount; a level arm on a vertical link turns by the rise ÷ the arm', () => {
    const e = level(mount);
    expect(barArmAngle(e, mount, mount)!.angle).toBeCloseTo(0, 12);
    const r = barArmAngle(e, mount, vec3(mount.x, mount.y + 1, mount.z))!;
    expect(Math.abs(r.angle)).toBeCloseTo(1 / lever, 5);
    expect(Math.abs(r.dM.y)).toBeCloseTo(1 / lever, 5);
    // A drop link leaning 45° sideways: the tip still moves straight up with the mount (the lean is across its motion).
    const lean: BarEnds = { pivot: vec3(mount.x + 150, mount.y + 150, mount.z - lever), tip: vec3(mount.x + 150, mount.y + 150, mount.z) };
    expect(Math.abs(barArmAngle(lean, mount, mount)!.dM.y) * lever).toBeCloseTo(1, 3);
  });

  it('with the lever model\'s layout it is the lever model (roll and load transfer the same in a turn)', () => {
    const turn = (bar: unknown) => {
      const p = car(C, { antiRollBar: bar }, mount);
      const asm = assembleVehicle(p as never, { FL: C, RL: C })!;
      const r = solveCase(p as never, asm, { name: 't', kind: 'state', g: 0.6, lateralG: 0.6, brakingG: 0, accelG: 0 })!.result;
      expect(r.converged).toBe(true);
      return { roll: r.pose.roll, front: r.corners.FR.tireLoad - r.corners.FL.tireLoad };
    };
    const lv = turn({ kind: 'torsionBar', barRate, lever });
    const geo = turn({ kind: 'torsionBar', barRate, lever, ends: level(mount) });
    const none = turn(NONE);
    expect(Math.abs(lv.front - none.front)).toBeGreaterThan(20);
    expect(geo.roll).toBeCloseTo(lv.roll, 3);
    expect(Math.abs(geo.front - lv.front)).toBeLessThan(0.03 * Math.abs(lv.front - none.front));
  });

  it('an arm tilted 45° turns 1 / cos 45° as far per mm of the link: twice the rate at the wheel; a longer arm softer by its square', () => {
    const p = car(C, { antiRollBar: NONE }, mount);
    const asm = assembleVehicle(p as never, { FL: C, RL: C })!;
    const FL = asm.corners.find((c) => c.id === 'FL')!, FR = asm.corners.find((c) => c.id === 'FR')!;
    const rate = (ends?: BarEnds) => -sharedForce(FL, FR, { antiRollBar: { kind: 'torsionBar', barRate, lever, ...(ends ? { ends } : {}) }, heaveSpring: NONE }, 1, -1) / 2;
    const straight = rate(level(mount));
    expect(straight).toBeCloseTo(rate(), 1);
    // The arm tilted 45° (its tip up and forward of the pivot): the tip moves at 45° to the vertical link, so it turns
    // 1 / cos 45° as far for the same rise, and the bar's rate at the wheel goes by its square (toward a toggle at 90°).
    const k = lever / Math.SQRT2;
    const tilted: BarEnds = { pivot: vec3(mount.x, mount.y + 150 - k, mount.z - k), tip: vec3(mount.x, mount.y + 150, mount.z) };
    expect(rate(tilted) / straight).toBeCloseTo(2, 1);
    // A longer arm: softer by its square.
    expect(rate(level(mount, 2 * lever)) / straight).toBeCloseTo(0.25, 2);
  });

  it('on a solid axle (mounts on the axle) as the lever model too', () => {
    const wx = SAMPLE_BEAM4.wheel.center.x;
    const m = vec3(0.6 * wx, SAMPLE_BEAM4.wheel.center.y, SAMPLE_BEAM4.wheel.center.z);
    const turn = (bar: unknown) => {
      const p = car(SAMPLE_BEAM4, { antiRollBar: bar }, m);
      const asm = assembleVehicle(p as never, { FL: SAMPLE_BEAM4, RL: C })!;
      return solveCase(p as never, asm, { name: 't', kind: 'state', g: 0.6, lateralG: 0.6, brakingG: 0, accelG: 0 })!.result.pose.roll;
    };
    expect(turn({ kind: 'torsionBar', barRate, lever: 250, ends: level(m, 250) })).toBeCloseTo(turn({ kind: 'torsionBar', barRate, lever: 250 }), 3);
  });

  it('the app: on from the lever model keeps the rate; saved and read back; into the problem', () => {
    const d = defaultDesign();
    const sh = { ...d.shared.front, antiRollBar: 'torsionBar' as const, barEnds: { pivot: [450, 191.5, -40].map((v) => ({ text: String(v), value: v })), tip: [450, 191.5, 60].map((v) => ({ text: String(v), value: v })) } as never };
    const a = toAxleShared(sh).antiRollBar;
    expect(a.kind === 'torsionBar' && a.ends).toEqual({ pivot: vec3(450, 191.5, -40), tip: vec3(450, 191.5, 60) });
    const file = JSON.parse(JSON.stringify(serializeProject({ ...d, shared: { ...d.shared, front: sh } } as never, 'S')));
    expect(importProject(file).design.shared.front.barEnds!.tip.map((f) => f.value)).toEqual([450, 191.5, 60]);
    expect(importProject(file).design.shared.rear.barEnds).toBeUndefined();
  });
});
