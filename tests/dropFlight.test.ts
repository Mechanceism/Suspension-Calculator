import { describe, expect, it } from 'vitest';
import { rideRun, DEFAULT_MF, PROFILES, type TestSegmentSpec, type VehicleProblem, type TireForceModel, type SegmentSpec } from '../src/core';
import { horizAlong, heightAlong } from '../src/core/tests/segments';
import { course } from '../src/core/tests/course';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';

// Round 6 (bug report, "Drop test"): off a steep drop the car flies as a thrown body over the ground — it was
// carried down the slope in the road's frame, its rear wheels driven into the slope, then thrown high up.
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
// (Its parts set not to break, round 11 M4a: the landing off 4.3 m loads its tires past their rating — the flight is the test.)
const UNBROKEN = { ...PROFILES.default.checks, partOverload: { severity: 'pass' as const } };
const seg = (o: Partial<TestSegmentSpec>): TestSegmentSpec => ({ distance: 30, v0: 20, v1: 20, path: 'straight', radius: 0, grade: 0, bank: 0, checks: UNBROKEN, ...o });
const DROP = Math.atan(-1); // −100 %: 45° down
const LEN = 6.096; // 20 ft: 4.31 m down

describe('the course over the ground', () => {
  it('a slope covers its length × cos(grade) of ground; a transition ∫cos', () => {
    expect(horizAlong(seg({ distance: LEN, grade: DROP }), LEN)).toBeCloseTo(LEN * Math.cos(DROP), 12);
    const t = seg({ distance: 20, grade: 0.1, gradeEnd: -0.1 });
    // Symmetric crest: the same ground as a level road of the chord's length, (sin 0.1 − sin −0.1) / 0.01.
    expect(horizAlong(t, 20)).toBeCloseTo((Math.sin(0.1) - Math.sin(-0.1)) / 0.01, 9);
    const pts = course([seg({ distance: 10 }), seg({ distance: LEN, grade: DROP }), seg({ distance: 10 })]);
    const end = pts[pts.length - 1]!;
    expect(end.x).toBeCloseTo(20 + LEN * Math.cos(DROP), 6); // was 20 + 6.096: the drop drawn at 35°, not 45°
    expect(end.z).toBeCloseTo(heightAlong(seg({ distance: LEN, grade: DROP }), LEN), 9);
  });
});

// The user's Drop Test (flat at 60 mph, 20 ft of −100 %, coasting, then flat): with the driver on the pedals, and with
// the speeds held as set (the run's distance set by time — the user's own test).
describe.each([['the driver on the pedals', true], ['the speeds held as set', false]])('off a drop the car flies as a thrown body (%s)', (_label, driverSpeed) => {
  const r = rideRun(base(), { FL: geom }, [seg({ distance: 30, v0: 26.8, v1: 26.8 }), { ...seg({ distance: LEN, v0: 26.8, v1: 26.8, grade: DROP }), coast: true } as SegmentSpec, seg({ distance: 60, v0: 17.9, v1: 17.9 })], { hz: 100, handling: true, driverSpeed });
  const fr = r.frames;
  const down = (f: (typeof fr)[number]) => Object.values(f.ride!.tireLoad).some((l) => l > 1);
  const lip = fr.findIndex((f) => f.segment === 1);
  const touch = fr.findIndex((f, k) => k > lip && f.segment === 2 && down(f));
  const atStatic = Math.max(...Object.values(fr[0]!.ride!.tireLoad));
  // Off the lip at 26.8 m/s on the pedals; with the speeds held the world driver brakes before the drop to meet the flat's
  // 17.9 m/s (it can't brake in the air), off the lip at 19.7 m/s (round 11, M3f2: the old model held 26.8 to the lip).
  const u0 = fr[lip + 5]!.speed;
  it('in the air: its own speed over the ground, carried past the slope (no wheel driven into it)', () => {
    expect(lip).toBeGreaterThan(0);
    expect(touch).toBeGreaterThan(lip);
    const air = fr.slice(lip + 5, touch);
    expect(air.length).toBeGreaterThan(20);
    expect(u0).toBeGreaterThan(driverSpeed ? 26.5 : 19);
    for (const f of air) expect(f.speed).toBeCloseTo(u0, 1);
    // Until it lands nothing loads a tire much (the rear rolls off the lip): before, the rear hit the slope at 40+ kN.
    const worst = Math.max(...fr.slice(lip, touch).map((f) => Math.max(...Object.values(f.ride!.tireLoad))));
    expect(worst).toBeLessThan(3 * atStatic);
  });
  it('lands where a thrown body would: ≈ u·√(2h/g) past the lip, 4.3 m down', () => {
    const f = fr[touch]!;
    const S = (f.segment === 2 ? 30 + LEN : 30) + f.s;
    const X = 30 + LEN * Math.cos(DROP) + (S - 30 - LEN);
    const tFall = Math.sqrt((2 * LEN * Math.sin(-DROP)) / 9.80665);
    expect(X - 30).toBeGreaterThan(0.85 * u0 * tFall);
    expect(X - 30).toBeLessThan(1.15 * u0 * tFall);
    expect(S).toBeGreaterThan(30 + LEN);
  });
  it('a hard landing doesn\'t throw it higher than it fell from (the travel limit takes energy, not gives it)', () => {
    // The body's height over the road after the landing (it was thrown 12 m up, tumbling, before).
    const after = fr.slice(touch).map((f) => f.ride!.pose.heave / 1000);
    expect(Math.max(...after)).toBeLessThan(LEN * Math.sin(-DROP));
    expect(r.findings.flat().some((x) => /Infinity/.test(x.text))).toBe(false);
    // A wheel off the ground uses no share of grip (it showed as 10¹² %).
    const bad = fr.flatMap((f) => Object.entries(f.utilization).filter(([, u]) => Number.isFinite(u) && u >= 100).map(([id, u]) => `${f.t.toFixed(2)} ${id} ${u.toExponential(2)} load ${f.ride!.tireLoad[id as "FL"].toFixed(0)}`));
    expect(bad).toEqual([]);
    expect(r.findings.flat().some((x) => x.check === 'impact')).toBe(true);
  });
});
