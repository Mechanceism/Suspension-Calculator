// Round 16, R3 (the user: the Corner goals didn't reach the Tests optimizer; a goal for the front tires only, or the left
// ones, the same kind more than once): whole-car goals with a scope (the corners they are about), each row scored on
// its own, and Corner goals kept for each design by the whole-car optimizer.
import { describe, it, expect } from 'vitest';
import {
  evaluateVehicle, vehicleGoalValue, vehicleObjective, optimizeVehicle,
  type TireForceModel, type VehicleProblem, type VehicleVariable,
} from '../src/core';
import { sampleCorner, goalValue } from '../src/core/optimize/corner';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import {
  newRow, carGoalsOf, cornerGoalsOf, goalOf, withGoal, goalConflicts, scopeText, rowCovers, type GoalRow,
} from '../src/app/goalList';
import { defaultDesign, defaultOptimizerSetup, pickDesign, rootOf, type AppState } from '../src/app/store';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';
import { buildProblem, buildVehicleProblem } from '../src/app/optimizer';
import { slow } from './slow';

const profile = { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const des = { geometry: geom, profile, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12 };
const NONE = { antiRollBar: { kind: 'none' as const }, heaveSpring: { kind: 'none' as const } };
const base: VehicleProblem = {
  designs: { FL: des, RL: des },
  roots: { FL: 'FL', FR: 'FL', RL: 'RL', RR: 'RL' },
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: NONE, rear: NONE },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50,
  cases: { lateralG: 1, brakingG: 1, accelG: 0 },
  goals: [], variables: [],
};
const geoms = { FL: geom, RL: geom };

describe('a whole-car goal with a scope (R3)', () => {
  it('grip and contact area: the tires in scope summed; all four = front + rear', () => {
    const e = evaluateVehicle(base, geoms)!;
    for (const kind of ['grip', 'contactArea'] as const) {
      const all = vehicleGoalValue(kind, base, e)!;
      const front = vehicleGoalValue(kind, base, e, ['FL', 'FR'])!;
      const rear = vehicleGoalValue(kind, base, e, ['RL', 'RR'])!;
      expect(front + rear).toBeCloseTo(all, 9);
      expect(vehicleGoalValue(kind, base, e, ['FL'])!).toBeLessThan(front);
      expect(vehicleGoalValue(kind, base, e, ['FL', 'FR', 'RL', 'RR'])).toBeCloseTo(all, 12);
    }
  });

  it('inclination: the outside tire of the axles in scope (the cornering case turns one way)', () => {
    const e = evaluateVehicle(base, geoms)!;
    const all = vehicleGoalValue('inclination', base, e)!;
    const f = vehicleGoalValue('inclination', base, e, ['FL'])!, r = vehicleGoalValue('inclination', base, e, ['RR'])!;
    expect((f + r) / 2).toBeCloseTo(all, 9);
    // FL and FR are the same axle: the same outside tire.
    expect(vehicleGoalValue('inclination', base, e, ['FR'])).toBeCloseTo(f, 12);
  });

  it('bump steer: only the designs in scope', () => {
    const toed = { ...geom, tieRod: { ...geom.tieRod, inner: { ...geom.tieRod.inner, y: geom.tieRod.inner.y + 15 } } };
    const p = { ...base, designs: { FL: des, RL: { ...des, geometry: toed } } };
    const e = evaluateVehicle(p, { FL: geom, RL: toed })!;
    const front = vehicleGoalValue('bumpSteer', p, e, ['FL', 'FR'])!, rear = vehicleGoalValue('bumpSteer', p, e, ['RR'])!;
    expect(rear).toBeGreaterThan(front);
    expect(vehicleGoalValue('bumpSteer', p, e)).toBeCloseTo(Math.max(front, rear), 12);
  });

  it('the same kind twice, other corners: each scored on its own', () => {
    const one = vehicleObjective({ ...base, goals: [{ kind: 'inclination', target: -1, weight: 1 }] });
    const two = vehicleObjective({ ...base, goals: [{ kind: 'inclination', target: -1, weight: 1, corners: ['FL', 'FR'] }, { kind: 'inclination', target: -3, weight: 1, corners: ['RL', 'RR'] }] });
    const r1 = one.residuals(one.x0)!, r2 = two.residuals(two.x0)!;
    // (The inclination goal is two residuals here: one row's, then the other's.)
    const n = r1.length;
    expect(r2.length).toBe(2 * n);
    expect(r2.slice(0, n)).toEqual(r1);
    // The rear row's own target: 2° further, 2 / 0.05 tolerance more miss.
    r2.slice(n).forEach((v, i) => expect(v - r1[i]!).toBeCloseTo(2 / 0.05, 6));
  });
});

describe('Corner goals kept by the whole-car optimizer (R3)', () => {
  const camberGain = (g: typeof geom) => goalValue('camberGain', sampleCorner(g, { droop: -50, bump: 50, samples: 9, goals: [{ kind: 'camberGain', target: 0, weight: 1 }] })!)!;

  it('a design goal adds its residuals, scored from that design’s own sweep', () => {
    const plain = vehicleObjective(base);
    const p = { ...base, designGoals: [{ root: 'FL' as const, goal: { kind: 'camberGain' as const, target: -3, weight: 1 } }] };
    const o = vehicleObjective(p);
    expect(o.residuals(o.x0)!.length).toBe(plain.residuals(plain.x0)!.length + 9);
  });

  it('moves the free points toward it, and reports it before and after', () => {
    const vars: VehicleVariable[] = [{ root: 'FL', point: 'ucaOut', axis: 0, lo: geom.uca.out.x - 25, hi: geom.uca.out.x + 25 }];
    const start = camberGain(geom);
    const target = start - 1;
    const p: VehicleProblem = { ...base, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, tableSamples: 9, variables: vars, maxIterations: 6,
      designGoals: [{ root: 'FL', goal: { kind: 'camberGain', target, weight: 1 } }] };
    const r = optimizeVehicle(p);
    const rep = r.designGoals![0]!;
    expect(rep.root).toBe('FL');
    expect(rep.before).toBeCloseTo(start, 6);
    // Toward the target, until the free point reaches its range's end.
    expect(rep.after!).toBeLessThan(start - 0.1);
    expect(r.variables[0]!.atLimit).toBe(true);
    expect(camberGain(r.geometries.FL!)).toBeCloseTo(rep.after!, 6);
  }, slow(180_000));
});

describe('the one goal list (R3)', () => {
  const split = { frontPair: true, rearPair: true, rearFromFront: false }; // a front and a rear design
  const rootIn = (id: Parameters<typeof rootOf>[0]) => rootOf(id, split);
  const f = (v: number) => ({ text: String(v), value: v });

  it('the whole-car optimizer: car goals with their corners, kinematic goals for each design in scope', () => {
    const rows: GoalRow[] = [
      newRow('lltd'),
      newRow('grip', ['FL', 'FR']),
      { ...newRow('camberGain', ['RL', 'RR']), target: f(-0.4) },
      { ...newRow('roll'), on: false },
    ];
    const { goals, designGoals } = carGoalsOf(rows, rootIn);
    expect(goals.map((g) => [g.kind, g.corners ?? 'all'])).toEqual([['grip', ['FL', 'FR']], ['lltd', 'all']]); // (in the kinds' order, whatever the list's)
    expect(designGoals).toEqual([{ root: 'RL', goal: { kind: 'camberGain', target: -0.4, weight: 1, want: 'exactly' } }]);
    // All corners: one goal for each design.
    expect(carGoalsOf([newRow('kpi')], rootIn).designGoals.map((d) => d.root)).toEqual(['FL', 'RL']);
  });

  it('the Corner optimizer: the rows covering its design, in their Corner meaning (inclination → the outside wheel in roll)', () => {
    const rows = [newRow('inclination', ['FL', 'FR']), newRow('camberGain', ['RL']), newRow('lltd'), newRow('bumpSteer')];
    expect(cornerGoalsOf(rows, 'FL', rootIn).map((g) => g.kind)).toEqual(['rollCamber', 'bumpSteer']);
    expect(cornerGoalsOf(rows, 'RL', rootIn).map((g) => g.kind)).toEqual(['bumpSteer', 'camberGain']);
  });

  it('scope text, the all-corners row, and conflicts (one design asked two values)', () => {
    expect([scopeText(newRow('grip')), scopeText(newRow('grip', ['RL', 'RR'])), scopeText(newRow('grip', ['FR', 'FL'])), scopeText(newRow('grip', ['FL', 'RR']))])
      .toEqual(['All', 'Rear', 'Front', 'FL RR']);
    expect(scopeText(newRow('lltd', ['FL']))).toBe('All'); // the car's own: no corners
    const front = newRow('grip', ['FL']);
    expect(goalOf([front], 'grip')).toBeUndefined(); // only an all-corners row
    const rows = withGoal([front], 'grip', { on: true });
    expect(rows.length).toBe(2);
    expect(rowCovers(rows[1]!, 'RR')).toBe(true);
    const a = { ...newRow('kpi', ['FL']), target: f(10) }, b = { ...newRow('kpi', ['FR']), target: f(12) }, c = { ...newRow('kpi', ['RL']), target: f(14) };
    // FL and FR share the front design: two targets for one design; the rear is on its own.
    expect(goalConflicts([a, b, c], rootIn)).toEqual([{ a: a.id, b: b.id, root: 'FL' }]);
    expect(goalConflicts([a, { ...b, target: f(10) }], rootIn)).toEqual([]);
  });

  it('the app hands both optimizers the list', () => {
    const d = defaultDesign();
    d.links = split;
    d.corners.RL = d.corners.FL;
    d.vehicleOptimizer.goals = [newRow('bumpSteer', ['RL', 'RR']), newRow('camberGain')];
    d.vehicleOptimizer.ranges['FL.ucaFwd.y'] = { lo: f(250), hi: f(300) };
    const v = buildVehicleProblem(d as AppState).problem;
    expect(v.goals.map((g) => [g.kind, g.corners])).toEqual([['bumpSteer', ['RL', 'RR']]]);
    expect(v.designGoals!.map((g) => `${g.root} ${g.goal.kind}`)).toEqual(['FL camberGain', 'RL camberGain']);
    d.optimizer = { FL: defaultOptimizerSetup() };
    expect(buildProblem({ ...d, activeCorner: 'FL' } as AppState).problem.goals.map((g) => g.kind)).toEqual(['camberGain']);
    expect(buildProblem({ ...d, activeCorner: 'RR' } as AppState).problem.goals.map((g) => g.kind).sort()).toEqual(['bumpSteer', 'camberGain']);
  });

  it('saved as rows (format 67) and read back the same', () => {
    const d = pickDesign(defaultDesign());
    d.vehicleOptimizer.goals = [newRow('grip', ['FL', 'FR']), { ...newRow('kpi', ['RL', 'RR']), range: true, lo: f(8), hi: f(12) }, { ...newRow('lltd'), on: false }];
    const file = JSON.parse(JSON.stringify(serializeProject(d, 'x')));
    expect(file.formatVersion).toBe(FORMAT_VERSION);
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(67);
    expect(file.vehicleOptimizer.goals.map((g: { kind: string; corners?: string[] }) => [g.kind, g.corners ?? 'all'])).toEqual([['grip', ['FL', 'FR']], ['kpi', ['RL', 'RR']], ['lltd', 'all']]);
    const r = importProject(file);
    expect(r.warnings).toEqual([]);
    expect(r.design.vehicleOptimizer.goals).toEqual(d.vehicleOptimizer.goals);
  });

  it('an older file: the whole-car goals switched on (all corners), then each design’s Corner goals for its corners', () => {
    const d = pickDesign(defaultDesign());
    const file = JSON.parse(JSON.stringify(serializeProject(d, 'old')));
    file.formatVersion = 66;
    file.links = split;
    const g = (on: boolean, v: number) => ({ on, target: f(v), weight: f(2) });
    file.vehicleOptimizer.goals = { grip: g(true, 0), lltd: g(false, 50), steeringEffort: g(true, 4) };
    const corner = (goals: Record<string, unknown>) => ({ ...JSON.parse(JSON.stringify(file.vehicleOptimizer)), goals, rollAngle: f(2), rackCheck: f(0), keepClose: f(0.01), rollLoadFactor: f(1.4) });
    file.optimizer = { FL: corner({ rollCamber: g(true, -1.5), bumpSteer: g(false, 0) }), RL: corner({ camberGain: g(true, -0.6) }) };
    const r = importProject(file);
    expect(r.warnings).toContain('Upgraded from file format 66 to 67.');
    // (Round 39: the kinds it didn't have as rows too, off; round 40: the tests' own on.)
    const rows = r.design.vehicleOptimizer.goals.filter((x) => !x.id.startsWith('all:'));
    expect(r.design.vehicleOptimizer.goals.filter((x) => x.id.startsWith('all:')).every((x) => x.on === ['testPass', 'testReserve', 'testTime'].includes(x.kind))).toBe(true);
    expect(rows.map((x) => [x.kind, x.corners ?? 'all', x.target.value, x.weight.value, x.on])).toEqual([
      ['grip', 'all', 0, 2, true],
      ['inclination', ['FL', 'FR'], -1.5, 2, true],
      ['steeringEffort', 'all', 4, 2, true],
      ['camberGain', ['RL', 'RR'], -0.6, 2, true],
    ]);
    expect(rows.find((x) => x.kind === 'steeringEffort')!.lo?.value).toBe(2); // its default lower limit
    expect(r.design.optimizer.FL).toBeDefined();
    expect('goals' in r.design.optimizer.FL!).toBe(false);
  });
});
