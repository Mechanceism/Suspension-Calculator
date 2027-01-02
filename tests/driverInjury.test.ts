import { describe, expect, it } from 'vitest';
import { rideRun, DEFAULT_MF, PROFILES, CHECK_META, type VehicleProblem, type TireForceModel, type TestSegmentSpec, type CheckProfile, type Finding } from '../src/core';
import { newSpine, spineStep, dynamicResponse, riskCriterion, injuryDirection } from '../src/core/tests/injury';
import { injuryFinding } from '../src/core/tests/ride';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { useApp, VEHICLE_META, baseDesign, defaultDesign } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { serializeProject, importProject } from '../src/app/project';
import { slow } from './slow';

// Round 11, M4c: driver injury — Brinkley's dynamic response model (NASA/TM-2013-217380-REV1) on the seat's felt
// acceleration; a Fail past the limits for about 5 % risk, a Warning past those for about 0.5 %.
const g = 9.81;
const run = (A: [number, number, number], seconds: number, h = 0.002) => {
  const s = newSpine();
  let peak: [number, number, number] = [0, 0, 0];
  spineStep(s, [0, 0, 0], h);
  for (let t = 0; t < seconds; t += h) {
    spineStep(s, A, h);
    const dr = dynamicResponse(s);
    peak = peak.map((p, k) => (Math.abs(dr[k]!) > Math.abs(p) ? dr[k]! : p)) as [number, number, number];
  }
  return { s, peak };
};

describe('Brinkley\'s model (round 11, M4c)', () => {
  it('at rest the spine carries 1 g: a dynamic response of 1, settled from the first step', () => {
    const s = newSpine();
    for (let n = 0; n < 500; n++) spineStep(s, [0, 0, g], 0.002);
    expect(dynamicResponse(s)[2]).toBeCloseTo(1, 9);
    expect(dynamicResponse(s)[0]).toBe(0);
  });

  it('a step of acceleration overshoots as a damped spring: peak = (1 + e^(−ζπ/√(1−ζ²))) × A/g, with ωn and ζ by the sign', () => {
    // Up (z > 0): ζ 0.224. 10 g → 14.86.
    const up = run([0, 0, 10 * g], 0.2).peak[2];
    // (Read at the 2 ms steps' ends: within 0.05 of the peak between them.)
    expect(up).toBeCloseTo(10 * (1 + Math.exp((-0.224 * Math.PI) / Math.sqrt(1 - 0.224 ** 2))), 1);
    // Forward braking (x < 0): ζ 0.04, eyeballs out — the belt barely damps.
    const back = run([-5 * g, 0, 0], 0.2).peak[0];
    expect(back).toBeCloseTo(-5 * (1 + Math.exp((-0.04 * Math.PI) / Math.sqrt(1 - 0.04 ** 2))), 1);
  });

  it('exact for an acceleration held through each step: the same pulse at 2 ms and 0.1 ms steps gives the same response', () => {
    const pulse = (h: number) => {
      const s = newSpine();
      spineStep(s, [0, 0, 0], h);
      let peak = 0;
      for (let t = 0; t < 0.3 - 1e-12; t += h) { spineStep(s, [0, 0, t < 0.01 - 1e-12 ? 30 * g : 0], h); peak = Math.max(peak, dynamicResponse(s)[2]); }
      return peak;
    };
    expect(pulse(0.0001)).toBeCloseTo(pulse(0.002), 1);
    // A 10 ms, 30 g hit (Δv ≈ 2.9 m/s): a short pulse — the response is ≈ ωn·Δv/g, under the 30 g a long one would reach.
    expect(pulse(0.002)).toBeGreaterThan(10);
    expect(pulse(0.002)).toBeLessThan(30);
  });

  it('the risk criterion: β = √Σ (DR / limit)², each limit by the sign; the 5 % vertical limit is 18', () => {
    expect(riskCriterion([0, 0, 1], 'medium').limit).toBe(18);
    expect(riskCriterion([0, 0, 18], 'medium').beta).toBeCloseTo(1, 12);
    const b = riskCriterion([20, 0, 9], 'medium');
    expect(b.beta).toBeCloseTo(Math.SQRT1_2, 12);
    // Braking (eyeballs out) is weaker than accelerating: −35 vs 40 at 5 %.
    expect(riskCriterion([-35, 0, 0], 'medium')).toEqual({ beta: 1, axis: 'x', dr: -35, limit: -35 });
    expect(riskCriterion([0, -10, 2], 'low').axis).toBe('y');
    expect(injuryDirection('z', 3)).toMatch(/down into the seat/);
    expect(injuryDirection('x', -3)).toMatch(/forward into the belts/);
  });
});

describe('the rule (round 11, M4c)', () => {
  it('a Fail past 1× the 5 % limits, warns past 1× the 0.5 % limits, in every profile', () => {
    expect(PROFILES.default.checks.driverInjury).toEqual({ severity: 'fail', threshold: 1, threshold2: 1 });
    expect(CHECK_META.driverInjury.label).toBe('Driver injury');
    for (const p of Object.values(PROFILES)) expect(p.checks.driverInjury).toBeDefined();
  });

  it('the finding: past the 5 % limits with the rule\'s severity, else past the 0.5 % ones a Warning, else nothing', () => {
    const set = PROFILES.default.checks.driverInjury!;
    const pk = (beta: number, dr: number, limit: number) => ({ beta, axis: 'z' as const, dr, limit, t: 2.34 });
    const out: Finding[] = [];
    injuryFinding(set, pk(1.1, 19.8, 18), pk(1.3, 19.8, 15.2), out);
    expect(out).toEqual([{ check: 'driverInjury', severity: 'fail', t: 2.34, text: 'Driver injury: thrown down into the seat (the spine compressed) at 2.3 s, a dynamic response of 19.8 (the limit for about 5 % risk of injury: 18.0); all directions together 1.10× their limits' }]);
    out.length = 0;
    injuryFinding(set, pk(0.9, 16.2, 18), pk(1.07, 16.2, 15.2), out);
    expect(out[0]!.severity).toBe('warn');
    expect(out[0]!.text).toBe('Driver shaken hard: thrown down into the seat (the spine compressed) at 2.3 s, a dynamic response of 16.2, past 15.2 (about 0.5 % risk of injury; all directions together 1.07× those limits, 0.90× the 5 % ones)');
    out.length = 0;
    injuryFinding(set, pk(0.5, 9, 18), pk(0.6, 9, 15.2), out);
    injuryFinding({ ...set, severity: 'pass' }, pk(2, 36, 18), pk(2.4, 36, 15.2), out);
    expect(out).toEqual([]);
  });
});

const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const base = (seat?: VehicleProblem['seat']): VehicleProblem => ({
  designs: { FL: { geometry: geom, profile: { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 }, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12, damping: { bump: 1500, rebound: 2500 } } },
  roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' },
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, ...(seat ? { seat } : {}), wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } }, rear: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
  steering: { steered: { FL: true, FR: true }, rackLimit: 30, cFactor: 75 },
  ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 },
  tireGrip: DEFAULT_MF,
});
const seg = (o: Partial<TestSegmentSpec>): TestSegmentSpec => ({ distance: 30, v0: 20, v1: 20, path: 'straight', radius: 0, grade: 0, bank: 0, ...o });
// The crest jump (+10 % to −10 % at 72 km/h) with parts that don't break; the injury rule's thresholds set low to read its peak.
const rules = (threshold: number, threshold2 = 0.001): CheckProfile => ({ ...PROFILES.default.checks, partOverload: { severity: 'pass' }, driverInjury: { severity: 'fail', threshold, threshold2 } });
const jump = (c: CheckProfile, seat?: VehicleProblem['seat']) =>
  rideRun(base(seat), { FL: geom }, [seg({ grade: 0.1, checks: c }), seg({ distance: 40, grade: -0.1, checks: c })], { hz: 50 });
const injury = (fs: Finding[][]) => fs.flat().filter((f) => f.check === 'driverInjury');
const reading = (f: Finding) => Number(/dynamic response of ([\d.]+)/.exec(f.text)![1]);

describe('the driver on a crest jump (round 11, M4c)', () => {
  it('the landing is the hardest moment: the spine compressed, its response well past the 1 g at rest but within the limits', () => {
    const r = jump(rules(1));
    const f = injury(r.findings);
    expect(f.every((x) => x.severity === 'warn')).toBe(true);
    const land = f[1]!;
    expect(land.text).toMatch(/^Driver shaken hard: thrown (down into the seat|back into the seat|forward into the belts)/);
    expect(reading(land)).toBeGreaterThan(reading(f[0]!));
    expect(reading(land)).toBeGreaterThan(1.5);
    expect(reading(land)).toBeLessThan(15.2);
  }, slow(60000));

  it('past the threshold it fails; the seat\'s place changes what the driver feels (the body pitches as it lands)', () => {
    const at = jump(rules(0.05));
    expect(injury(at.findings).some((f) => f.severity === 'fail' && /^Driver injury: /.test(f.text))).toBe(true);
    // Nothing else changes: the rule only reads the run.
    const plain = jump({ ...PROFILES.default.checks, partOverload: { severity: 'pass' }, driverInjury: { severity: 'pass' } });
    expect(plain.frames.length).toBe(at.frames.length);
    expect(plain.frames.at(-1)!.t).toBe(at.frames.at(-1)!.t);
    const ahead = jump(rules(1), { ahead: 1200, above: 0 }), behind = jump(rules(1), { ahead: -600, above: 300 });
    const l = (x: typeof at) => reading(injury(x.findings)[1]!);
    expect(l(ahead)).not.toBeCloseTo(l(behind), 1);
  }, slow(120000));
});

describe('the seat in the app (round 11, M4c)', () => {
  it('Whole car → Inputs: the seat ahead of and above the CG, at the CG by default, in the problem and the file', () => {
    expect(VEHICLE_META.seatAhead.label).toMatch(/seat ahead of the CG/);
    // (Round 47, B11: the default car, the FSAE car, has its driver's seat set: low, behind the CG. The generic car's is at the CG.)
    useApp.setState({ vehicle: { ...baseDesign().vehicle } });
    expect(buildVehicleProblem(useApp.getState()).problem.seat).toEqual({ ahead: 0, above: 0 });
    expect(defaultDesign().vehicle.seatAhead.value).toBeLessThan(0);
    expect(defaultDesign().vehicle.seatAbove.value).toBeLessThan(0);
    useApp.getState().setVehicleField('seatAhead', '350');
    useApp.getState().setVehicleField('seatAbove', '120');
    expect(buildVehicleProblem(useApp.getState()).problem.seat).toEqual({ ahead: 350, above: 120 });
    const file = serializeProject(useApp.getState(), 'seat');
    const r = importProject(JSON.parse(JSON.stringify(file)));
    expect(r.design.vehicle.seatAhead.value).toBe(350);
    expect(r.design.vehicle.seatAbove.value).toBe(120);
    // A file from before format 60: the seat at the CG, quietly.
    const old = JSON.parse(JSON.stringify(file)) as { formatVersion: number; vehicle: { fields: Record<string, unknown> } };
    old.formatVersion = 59;
    delete old.vehicle.fields.seatAhead; delete old.vehicle.fields.seatAbove;
    const o = importProject(old);
    expect(o.design.vehicle.seatAhead.value).toBe(0);
    expect(o.warnings.filter((w) => /seat/.test(w))).toEqual([]);
  });
});
