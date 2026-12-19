// Round 18, S9: a drift's steady state worked out ahead, the ways into it, and drift turns planned at its speed.
import { describe, expect, it } from 'vitest';
import { runTest, DEFAULT_STYLE_VALUES } from '../src/core';
import { assembleVehicle, type VehicleProblem } from '../src/core/optimize/vehicle';
import { planCarOf } from '../src/core/tests/run';
import { driftCarOf, driftPlan, driftSteady, driftText, canDrift, type DriftCar } from '../src/core/tests/driftSteady';
import { mfLateral, mfPeaks } from '../src/core/tire/magicFormula';
import { G, DRIFT_ENTRIES, type DriftEntry } from '../src/core/tests/segments';
import { defaultDesign, type AppState } from '../src/app/store';
import { carProfileDesign } from '../src/app/carProfiles';
import { buildVehicleProblem } from '../src/app/optimizer';
import { FORMAT_VERSION, serializeProject, importProject } from '../src/app/project';
import { TEST_PRESETS, segmentSpec, planOption, driverSpeedOf, newSegment, type TestDesign } from '../src/app/tests';

const geoms = (p: VehicleProblem) => Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));
const problemOf = (id?: string) => buildVehicleProblem((id ? carProfileDesign(id) : defaultDesign()) as unknown as AppState).problem;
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
    const c = carOf(problemOf('formula')), R = 15, beta = 15 * DEG;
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
    const d2 = driftSteady(c, R, 20 * DEG);
    expect(canDrift(d2) && d2.countersteer > d.countersteer && d2.push > d.push).toBe(true);
    expect(driftText(d)).toMatch(/^a 15° drift held at \d+ km\/h: \d+° of countersteer, the rears pushing \d+\.\d kN$/);
  });

  it("says why a car can't hold it: no driven rears, the fronts, the steering's lock — and the most it holds", () => {
    expect(driftText(driftPlan(carOf(problemOf('road')), 15, 25 * DEG))).toBe("this car can't hold a 25° drift here: it has no driven rear wheels to hold it with");
    // The default car's fronts would need more than their grip (the forward acceleration's load moves to the rears).
    const def = driftPlan(carOf(problemOf()), 15, 25 * DEG);
    expect(canDrift(def)).toBe(false);
    expect(driftText(def)).toMatch(/the front tires can't hold the nose in \(they'd need 1\.\d\d× their grip\) \(it holds \d+° at \d+ km\/h\)/);
    // The formula car at 25°: more countersteer than its steering has.
    const f = driftPlan(carOf(problemOf('formula')), 15, 25 * DEG);
    expect(driftText(f)).toMatch(/it needs \d+° of countersteer and the steering stops at \d+°/);
    expect(!canDrift(f) && f.most && f.most.beta < 25 * DEG).toBe(true);
    // Too weak an engine for the push.
    const weak = driftSteady({ ...carOf(problemOf('formula')), drive: () => 100 }, 15, 15 * DEG);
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
  }, 300000);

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
  }, 300000);

  it('powering over starts one too; the handbrake stays the default', () => {
    const r = runIt(problemOf('supercar'), turn(25, 'power'));
    expect(r.ended).toBeUndefined();
    expect(r.segments[0]!.technique ?? '').toMatch(/powered over into the turn .*held a drift|held a drift .*powered over into the turn/);
    expect(DRIFT_ENTRIES).toEqual(['handbrake', 'flick', 'clutch', 'power']);
    expect(DEFAULT_STYLE_VALUES.driftEntry).toBeUndefined();
  }, 300000);

  it('saves and reads the way in (format 73)', () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(73);
    const d = defaultDesign();
    const t = { ...TEST_PRESETS[0]!.make(), id: 'x', style: 'drift' as const, styleValues: { ...DEFAULT_STYLE_VALUES, driftEntry: 'clutch' as const } };
    const trip = (x: unknown) => importProject(JSON.parse(JSON.stringify(serializeProject(x as never, 'S')))).design;
    expect(trip({ ...d, tests: [t] }).tests[0]!.styleValues?.driftEntry).toBe('clutch');
    expect(trip({ ...d, tests: [{ ...t, styleValues: { ...DEFAULT_STYLE_VALUES } }] }).tests[0]!.styleValues?.driftEntry).toBeUndefined();
  });
});
