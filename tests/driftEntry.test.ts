// Round 18, S9: a drift's steady state worked out ahead, the ways into it, and drift turns planned at its speed.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { runTest, DEFAULT_STYLE_VALUES } from '../src/core';
import { assembleVehicle, type VehicleProblem } from '../src/core/optimize/vehicle';
import { planCarOf } from '../src/core/tests/run';
import { driftCarOf, driftCarWith, driftPlan, driftSteady, driftText, canDrift, driftAim, LOCK_SHARE, type DriftCar } from '../src/core/tests/driftSteady';
import { kickShare } from '../src/core/tests/worldDriver';
import { driverNumbers } from './driverNumbers';
import { techniqueText } from '../src/core/tests/ride';
import { mfLateral, mfPeaks } from '../src/core/tire/magicFormula';
import { G, DRIFT_ENTRIES, type DriftEntry } from '../src/core/tests/segments';
import { baseDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { FORMAT_VERSION, serializeProject, importProject } from '../src/app/project';
import { TEST_PRESETS, segmentSpec, planOption, driverSpeedOf, newSegment, type TestDesign } from '../src/app/tests';
import { slow } from './slow';
import { withGenericTires } from './genericTires';

const { KICK_MIN, CLUTCH_TIME, ENTRY_LEAD } = driverNumbers;

const geoms = (p: VehicleProblem) => Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));
// (Round 47, B11: the presets on their generic tires, as these drifts were set up on; the drift is what's tested.)
const problemOf = (id?: string) => buildVehicleProblem((id ? withGenericTires(id) : baseDesign()) as unknown as AppState).problem;
const carOf = (p: VehicleProblem): DriftCar => {
  const asm = assembleVehicle(p, geoms(p) as never)!;
  return driftCarOf(p, asm, planCarOf(p, asm, 0.95, [])!);
};
const runIt = (p: VehicleProblem, t: TestDesign) =>
  runTest(p, geoms(p) as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t) });
const v = (x: number) => ({ text: String(x), value: x });
const MPH = 0.44704, DEG = Math.PI / 180;
const turn = (driftAngle: number, driftEntry: DriftEntry): TestDesign => ({
  ...TEST_PRESETS[0]!.make(), id: 'd', style: 'drift', styleValues: { ...DEFAULT_STYLE_VALUES, driftAngle, driftEntry },
  segments: [newSegment({ name: 'Turn', path: 'left', radius: v(15), distance: v(50), speedStart: v(20 * MPH), speedEnd: v(20 * MPH) })],
});

describe('the steady drift (S9)', () => {
  it('balances: no yaw moment, the speed steady, the rears on their limit, the fronts within theirs', () => {
    // (The balance without the aero and rolling resistance; those are checked below.)
    const c = driftCarWith(carOf(problemOf('formula')), { noDrag: true }), R = 15, beta = 15 * DEG;
    const d = driftSteady(c, R, beta);
    expect(canDrift(d)).toBe(true);
    if (!canDrift(d)) return;
    const m = c.mass, L = c.wheelbase, a = c.toFront, b = L - a, ac = d.v ** 2 / R;
    const ax = ac * Math.sin(beta), ay = ac * Math.cos(beta), dc = d.countersteer;
    const FyF = (m * ay * b) / (L * Math.cos(dc));
    // Across the car: the rears' and fronts' side forces turn it; about the CG they cancel.
    expect(d.rearSide + FyF * Math.cos(dc)).toBeCloseTo(m * ay, 3);
    expect(FyF * Math.cos(dc) * a).toBeCloseTo(d.rearSide * b, 3);
    // Along it: the push and the countersteered fronts' forward share make the acceleration's forward part.
    expect(d.push + FyF * Math.sin(dc)).toBeCloseTo(m * ax, 3);
    // The rears on their friction ellipse at their slip angle and load.
    const Nr = (m * (G * a + ax * c.cgHeight)) / L;
    const alphaR = Math.atan(Math.tan(beta) + b / (R * Math.cos(beta)));
    const inp = { fz: Nr / 2, ...(c.rear.pressure !== undefined ? { pressure: c.rear.pressure } : {}) };
    const px = 2 * mfPeaks(c.rear.grip, inp).x, py = 2 * Math.abs(mfLateral(c.rear.grip, alphaR, inp));
    expect(Math.hypot(d.push / px, d.rearSide / py)).toBeCloseTo(1, 4);
    expect(d.frontUse).toBeGreaterThan(0);
    expect(d.frontUse).toBeLessThanOrEqual(1);
    // More angle: more countersteer and more push.
    const d2 = driftSteady(c, R, 17 * DEG);
    expect(canDrift(d2) && d2.countersteer > d.countersteer && d2.push > d.push).toBe(true);
    expect(driftText(d)).toMatch(/^a 15° drift held at \d+ km\/h: \d+° of countersteer, the rears pushing \d+\.\d kN$/);
    expect(d.resist).toBe(0);
    // S11: with its wings the formula car's drift is quicker (downforce on the loads) and pushes against the drag too.
    const w = driftSteady(carOf(problemOf('formula')), R, beta);
    expect(canDrift(w) && w.v > d.v && w.resist > 0 && w.push > w.resist).toBe(true);
  });

  it("says why a car can't hold it: no driven rears, the fronts, the steering's lock — and the most it holds", () => {
    expect(driftText(driftPlan(carOf(problemOf('road')), 15, 25 * DEG))).toBe("this car can't hold a 25° drift here: it has no driven rear wheels to hold it with");
    // The default car's fronts would need more than their grip (the forward acceleration's load moves to the rears).
    const def = driftPlan(carOf(problemOf()), 15, 25 * DEG);
    expect(canDrift(def)).toBe(false);
    expect(driftText(def)).toMatch(/the front tires can't hold the nose in \(they'd need 1\.\d\d× their grip\) \(it holds \d° at \d+ km\/h: too little to aim for\)/);
    // The formula car at 25°: more countersteer than its steering has.
    const f = driftPlan(carOf(problemOf('formula')), 15, 25 * DEG);
    expect(driftText(f)).toMatch(/it needs \d+° of countersteer and the steering stops at \d+°/);
    expect(!canDrift(f) && f.most && f.most.beta < 25 * DEG).toBe(true);
    // S11: the driver aims for the most it holds there (5° or more).
    expect(driftAim(f)).toBe(!canDrift(f) ? f.most : null);
    expect(driftText(f)).toMatch(/; the driver aims for a \d+° drift held at \d+ km\/h/);
    expect(driftAim(def)).toBeNull();
    // Too weak an engine for the push.
    const weak = driftSteady(driftCarWith(carOf(problemOf('formula')), { push: 100 }), 15, 15 * DEG);
    expect(driftText(weak)).toMatch(/the engine can't push the rears past their grip at \d+ km\/h/);
  });
});

describe('into the drift and through it (S9)', () => {
  it('plans a drift turn at the drift speed and reports the plan', () => {
    const p = problemOf('formula');
    const r = runIt(p, turn(15, 'clutch'));
    const s = r.segments[0]!;
    const d = driftSteady(carOf(p), 15, 15 * DEG);
    expect(canDrift(d)).toBe(true);
    if (!canDrift(d)) return;
    expect(s.drift).toBe(driftText(d));
    // 50 m at about the drift's speed (the plan's own time: the turn's speed capped there).
    expect(s.plannedTime).toBeGreaterThan(50 / (d.v * 1.03));
    expect(s.plannedTime).toBeLessThan(50 / (d.v * 0.9));
  }, slow(300000));

  it('the clutch kick starts a drift the formula car holds through the turn', () => {
    const r = runIt(problemOf('formula'), turn(15, 'clutch'));
    expect(r.ended).toBeUndefined();
    const t = r.segments[0]!.technique ?? '';
    expect(t).toMatch(/clutch kick into the turn \(the rears spun up\) to start the slide/);
    const m = /held a drift \((\d+\.\d) s at (\d+)° on average/.exec(t);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThan(1.5);
    expect(Number(m![2])).toBeGreaterThan(8);
    expect(Number(m![2])).toBeLessThan(20);
  }, slow(300000));

  it('powering over starts one too; the handbrake stays the default', () => {
    const r = runIt(problemOf('supercar'), turn(25, 'power'));
    expect(r.ended).toBeUndefined();
    expect(r.segments[0]!.technique ?? '').toMatch(/powered over into the turn .*held a drift|held a drift .*powered over into the turn/);
    expect(DRIFT_ENTRIES).toEqual(['handbrake', 'clutch', 'power']);
    expect(DEFAULT_STYLE_VALUES.driftEntry).toBeUndefined();
  }, slow(300000));

  // S11: the user's car (the Visceral 2 — its file's car, the test's road a drift turn).
  it("the user's Visceral 2 holds a drift through a handbrake entry, at 15° and 25° (it aims for the most it holds)", () => {
    const d = importProject(JSON.parse(readFileSync(new URL('./fixtures/betweenGates.susp.json', import.meta.url), 'utf8'))).design as unknown as AppState;
    const p = buildVehicleProblem(d).problem;
    for (const a of [15, 25]) {
      const r = runIt(p, turn(a, 'handbrake'));
      expect(r.ended).toBeUndefined();
      const m = /held a drift \((\d+\.\d) s at (\d+)° on average/.exec(r.segments[0]!.technique ?? '');
      expect(m).not.toBeNull();
      expect(Number(m![1])).toBeGreaterThan(1.5);
      expect(Number(m![2])).toBeGreaterThan(8);
    }
  }, slow(600000));

  // Round 21, V5: the kick sized to what the steering's lock catches.
  it('the catch: the largest sideslip the full lock holds, past the angle aimed for', () => {
    for (const id of ['formula', undefined]) {
      const c = carOf(problemOf(id));
      const h = driftAim(driftPlan(c, 15, 15 * DEG));
      if (!h) continue;
      expect(h.catch).toBeGreaterThan(h.beta);
      // At the catch the steady drift needs no more than the whole lock; a step past it, more (or it can't be held).
      const at = driftSteady(driftCarWith(c, { lock: c.lock! / LOCK_SHARE }), 15, h.catch!);
      expect(canDrift(at) && at.countersteer <= c.lock! + 1e-9).toBe(true);
      expect(canDrift(driftSteady(driftCarWith(c, { lock: c.lock! / LOCK_SHARE }), 15, h.catch! + 0.5 * DEG))).toBe(false);
    }
  });

  it('kickShare: any spin when the lock catches its swing, less as the catch shrinks, under KICK_MIN the handbrake', () => {
    const per = (ay: number, L: number) => (ay / L) * (0.5 * CLUTCH_TIME ** 2 + CLUTCH_TIME * ENTRY_LEAD);
    expect(kickShare(5, 2, per(5, 2) * 1.01)).toBe(Infinity);
    expect(kickShare(5, 2, undefined)).toBe(Infinity);
    // The share's swing lands on the catch: α·(½T² + T·lead) with α = (a_y / L)(1 − √(1 − s²)).
    const s = kickShare(5.3, 1.83, 22 * DEG);
    expect(per(5.3, 1.83) * (1 - Math.sqrt(1 - s * s))).toBeCloseTo(22 * DEG, 9);
    expect(s).toBeGreaterThan(KICK_MIN);
    expect(kickShare(5.3, 1.83, 8 * DEG)).toBeLessThan(KICK_MIN);
    // Said in the results.
    const tech = { hbPulls: 1, hbTime: 0.2, lfb: 0, ll: 0, swapped: 1 };
    expect(techniqueText(tech, problemOf('formula'))).toMatch(/the handbrake in place of the clutch kick asked for into the turn \(even a gentle kick would swing the rear past what the steering's lock can catch\)/);
  });

  it("the user's Visceral 2: its clutch kick held to what its lock catches, at 15° and 25°, finishes the turn", () => {
    const d = importProject(JSON.parse(readFileSync(new URL('./fixtures/betweenGates.susp.json', import.meta.url), 'utf8'))).design as unknown as AppState;
    const p = buildVehicleProblem(d).problem;
    for (const a of [15, 25]) {
      const r = runIt(p, turn(a, 'clutch'));
      expect(r.ended).toBeUndefined();
      const t = r.segments[0]!.technique ?? '';
      expect(t).toMatch(/clutch kick into the turn \(the rears spun up, held to the swing the steering's lock can catch\)/);
      expect(t).toMatch(/held a drift \(\d+\.\d s/);
    }
  }, slow(600000));

  it("a car that can't hold one takes the handbrake in (R12c's way), not the kick, and says why", () => {
    const r = runIt(problemOf(), turn(25, 'clutch'));
    expect(r.ended).toBeUndefined();
    const s = r.segments[0]!;
    expect(s.drift).toMatch(/^this car can't hold a 25° drift here: .*too little to aim for\)$/);
    expect(s.technique ?? '').not.toMatch(/clutch kick/);
    expect(s.technique ?? '').toMatch(/handbrake into the turn/);
  }, slow(300000));

  it('saves and reads the way in (format 73)', () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(73);
    const d = baseDesign();
    const t = { ...TEST_PRESETS[0]!.make(), id: 'x', style: 'drift' as const, styleValues: { ...DEFAULT_STYLE_VALUES, driftEntry: 'clutch' as const } };
    const trip = (x: unknown) => importProject(JSON.parse(JSON.stringify(serializeProject(x as never, 'S')))).design;
    expect(trip({ ...d, tests: [t] }).tests[0]!.styleValues?.driftEntry).toBe('clutch');
    expect(trip({ ...d, tests: [{ ...t, styleValues: { ...DEFAULT_STYLE_VALUES } }] }).tests[0]!.styleValues?.driftEntry).toBeUndefined();
    // (S11: the flick, dropped, reads as the handbrake.)
    expect(trip({ ...d, tests: [{ ...t, styleValues: { ...DEFAULT_STYLE_VALUES, driftEntry: 'flick' as never } }] }).tests[0]!.styleValues?.driftEntry).toBeUndefined();
  });
});
