import { describe, it, expect } from 'vitest';
import { assembleVehicle, type VehicleProblem, type TireForceModel } from '../src/core';
import { worldCar, type WorldEval } from '../src/core/tests/world';
import { worldDriver, type DriverSegment, type WorldDriverOptions } from '../src/core/tests/worldDriver';
import { surfaceMap, type SurfaceSegment } from '../src/core/tests/surface';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';

const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const profile = { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const des = { geometry: geom, profile, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12, damping: { bump: 1500, rebound: 2500 } };
const base = (over: Partial<VehicleProblem> = {}): VehicleProblem => ({
  designs: { FL: des }, roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' },
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } }, rear: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
  ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 },
  ...over,
} as VehicleProblem);

type Seg = SurfaceSegment & DriverSegment;
const S = (distance: number, v0: number, v1: number, path = 'straight', radius = 0, extra: Partial<Seg> = {}) => ({ distance, path, radius, grade: 0, bank: 0, v0, v1, ...extra }) as Seg;
type Step = ReturnType<ReturnType<typeof worldDriver>['command']>;
const H = 0.002;
/** Drive the course from `at` m at u0 m/s for up to maxT s (or to 3 m before its end), calling `each` every step. */
const drive = (segs: Seg[], at: number, u0: number, opts: WorldDriverOptions, each: (r: Step, e: WorldEval, t: number) => void, maxT = 30, p = base()) => {
  const asm = assembleVehicle(p, { FL: geom })!;
  const map = surfaceMap(segs);
  const c = worldCar(p, asm, map);
  const st = c.place(at);
  st.v = [u0 * Math.cos(segs[0]!.grade), 0, u0 * Math.sin(segs[0]!.grade)];
  const drv = worldDriver(c, p, asm, map, segs, opts);
  let last: WorldEval | null = null;
  for (let n = 0; n < maxT / H; n++) {
    const r = drv.command(st, last, H);
    last = c.step(st, H, r.drive);
    each(r, last, n * H);
    if (r.on.total > map.length - 3) break;
  }
  return drv;
};
const anyAtLimit = (e: WorldEval) => Object.values(e.tires).some((t) => t.atLimit);

describe('the driver in the world frame (round 11, M3d)', () => {
  it('follows a turn off the course lookup, through the steering kinematics, at its set speed; the distance along is the lookup\'s', () => {
    const p = base({ steering: { steered: { FL: true, FR: true }, rackLimit: 30, cFactor: 75 } } as Partial<VehicleProblem>);
    let maxE = 0, steadyE = 0, worstU = 0, run = 0, start = NaN, prev = NaN, toe = 0;
    const segs = new Set<number>();
    drive([S(20, 12, 12), S(60, 12, 12, 'left', 40), S(15, 12, 12)], 2, 12, {}, (r) => {
      segs.add(r.on.segment);
      maxE = Math.max(maxE, Math.abs(r.on.eY));
      if (r.on.segment === 1 && r.on.s > 25) {
        steadyE = Math.max(steadyE, Math.abs(r.on.eY));
        worstU = Math.max(worstU, Math.abs(r.on.u - 12));
        toe = Math.max(toe, (r.drive.steer?.FL ?? 0) - (r.drive.steer?.FR ?? 0));
      }
      if (Number.isNaN(start)) start = r.on.total;
      else run += r.on.u * H;
      prev = r.on.total;
    }, 30, p);
    expect([...segs]).toEqual([0, 1, 2]);
    expect(maxE).toBeLessThan(0.15);
    // (≈ 5 cm with the steering kinematics' toe in the turn; the handling model's driver: within 0.1 m.)
    expect(steadyE).toBeLessThan(0.08);
    // On its own speed: the tires' cornering drag (unknown to the driver) costs a little speed.
    expect(worstU).toBeLessThan(0.08);
    // The steering kinematics: the inner (left) wheel steered more.
    expect(toe).toBeGreaterThan(5e-5);
    // The front axle's distance along the course by the lookup: what its speed covered.
    expect(Math.abs((prev - start) / run - 1)).toBeLessThan(0.01);
  });

  it('brakes for a slower target and speeds up again on the car\'s own speed; held exactly, a stiff speed control', () => {
    for (const exact of [false, true]) {
      let worst = 0, limit = 0;
      drive([S(40, 15, 7), S(40, 7, 12), S(5, 12, 12)], 2, 15, { exact }, (r, e, t) => {
        if (t > 0.5) worst = Math.max(worst, Math.abs(r.on.u - r.note.set));
        if (anyAtLimit(e)) limit++;
      });
      // (Round 13, O10: the feet's lag — the move between the pedals, the squeeze — 0.24 m/s at worst; 0.2 at once.)
      expect(worst).toBeLessThan(exact ? 0.01 : 0.3);
      expect(limit).toBe(0);
    }
  });

  it('slows for a tight bend ahead the plan does not slow for (down its braking curve) and stays on the course', () => {
    let uIn = 0, maxE = 0, slowed = 0;
    drive([S(50, 20, 20), S(30, 20, 20, 'left', 15)], 2, 20, {}, (r) => {
      if (r.on.segment === 1 && uIn === 0) uIn = r.on.u;
      if (r.on.segment === 1) maxE = Math.max(maxE, Math.abs(r.on.eY));
      if (r.note.slowed) slowed++;
    });
    // 0.95 μ g R at μ ≈ 1.08: ≈ 12 m/s.
    expect(uIn).toBeGreaterThan(11);
    expect(uIn).toBeLessThan(12.7); // (O10: 12.5, the feet's lag at the start of the braking; 12.3 at once)
    expect(slowed * H).toBeGreaterThan(1);
    expect(maxE).toBeLessThan(0.6);
  });

  it('through an S-bend it comes back onto the line', () => {
    let maxE = 0, end = 0;
    drive([S(15, 14, 14), S(25, 14, 14, 'left', 30), S(25, 14, 14, 'right', 30), S(40, 14, 14)], 2, 14, {}, (r) => {
      maxE = Math.max(maxE, Math.abs(r.on.eY));
      end = Math.abs(r.on.eY) + Math.abs(r.on.ePsi);
    });
    expect(maxE).toBeLessThan(0.5);
    expect(end).toBeLessThan(0.01);
  });

  it('up a 10 % grade it holds its speed: the grade in the push it asks', () => {
    for (const exact of [false, true]) {
      let worst = 0;
      drive([S(40, 10, 10, 'straight', 0, { grade: 0.1 })], 2, 10, { exact }, (r, e, t) => { if (t > 1) worst = Math.max(worst, Math.abs(r.on.u - 10)); });
      expect(worst).toBeLessThan(exact ? 0.002 : 0.02);
    }
  });

  it('launching, the pedal driver keeps within the tires\' grip; held exactly the tires give what they can (wheelspin)', () => {
    const res = [false, true].map((exact) => {
      let limit = 0, held = 0, u = 0;
      drive([S(40, 0, 20)], 0.5, 0, { exact }, (r, e) => { if (anyAtLimit(e)) limit++; if (r.note.held) held++; u = r.on.u; }, 2);
      return { limit: limit * H, held: held * H, u };
    });
    expect(res[0]!.limit).toBeLessThan(0.2);
    expect(res[0]!.held).toBeGreaterThan(0.2);
    expect(res[1]!.limit).toBeGreaterThan(0.5);
    expect(res[1]!.held).toBe(0);
    for (const r of res) expect(r.u).toBeGreaterThan(10);
  });

  it('the driving styles: the handbrake into a turn, the line-lock at the launch, left-foot braking into a turn', () => {
    // Drift: pulled for 0.5 s entering the turn, the rears at their grip.
    let hb = 0, rearHeld = 0;
    drive([S(25, 12, 12, 'straight', 0, { style: 'drift' }), S(20, 12, 12, 'left', 25, { style: 'drift' })], 2, 12, {}, (r, e) => {
      if (r.note.tech === 'hb') { hb++; if (e.tires.RL.atLimit && e.tires.RR.atLimit) rearHeld++; }
    });
    expect(hb * H).toBeCloseTo(0.5, 2);
    expect(rearHeld / hb).toBeGreaterThan(0.9);
    // Drag: 1.5 s held on the front brakes, the rears driven; it doesn't go anywhere, then launches.
    let ll = 0, moved = 0, s0 = NaN, both = 0, u = 0;
    drive([S(40, 0, 25, 'straight', 0, { style: 'drag' })], 0, 0, {}, (r) => {
      if (Number.isNaN(s0)) s0 = r.on.s;
      if (r.note.tech === 'll') {
        ll++; moved = Math.max(moved, Math.abs(r.on.s - s0));
        if ((r.drive.brake?.FL ?? 0) > 0 && (r.drive.drive?.RL ?? 0) > 0 && !(r.drive.drive?.FL)) both++;
      }
      u = r.on.u;
    }, 2.5);
    expect(ll * H).toBeCloseTo(1.5, 2);
    expect(both).toBe(ll);
    expect(moved).toBeLessThan(0.05);
    expect(u).toBeGreaterThan(3);
    // Rally: braking into the turn with the throttle on — the rears driven and braked at once.
    let lfb = 0, rears = 0;
    drive([S(25, 18, 10, 'straight', 0, { style: 'rally' }), S(15, 10, 10, 'left', 20, { style: 'rally' })], 2, 18, {}, (r) => {
      if (r.note.tech === 'lfb') { lfb++; if ((r.drive.drive?.RL ?? 0) > 0 && (r.drive.brake?.RL ?? 0) > 0) rears++; }
    });
    expect(lfb * H).toBeGreaterThan(0.3);
    expect(rears).toBe(lfb);
  });
});
