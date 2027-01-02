import { describe, it, expect } from 'vitest';
import { defaultDesign, baseDesign, defaultOptimizerSetup, type AppState, type DesignState } from '../src/app/store';
import { newRow, withEveryGoal, withGoal } from '../src/app/goalList';
import { buildProblem as buildProblem0, buildVehicleProblem as buildVehicleProblem0, varKey } from '../src/app/optimizer';
import { onlyPicked } from './onlyPicked';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';
// Round 18, S1: written when only the picked coordinates were free.
const buildVehicleProblem = (s: Parameters<typeof buildVehicleProblem0>[0], o?: Parameters<typeof buildVehicleProblem0>[1]) => buildVehicleProblem0(onlyPicked(s), o);
// Round 18, S1: written when only the picked coordinates were free.
const buildProblem = (s: Parameters<typeof buildProblem0>[0]) => buildProblem0(onlyPicked(s));

const f = (v: number) => ({ text: String(v), value: v });

function withSetup(d: DesignState): DesignState {
  const o = defaultOptimizerSetup();
  o.ranges[varKey('trInner', 1)] = { lo: f(80), hi: f(120) };
  o.ranges[varKey('trOuter', 1)] = { lo: f(80), hi: f(120) };
  o.ranges[varKey('ucaFwd', 0)] = { lo: f(100), hi: f(200) };
  o.rackCheck = f(20);
  d.optimizer = { FL: o };
  d.vehicleOptimizer.goals = [newRow('bumpSteer')];
  return d;
}

describe('optimizer setup (app)', () => {
  it('builds a problem from the active design; locked coordinates are skipped and locked arm dimensions held', () => {
    const d = withSetup(defaultDesign());
    d.locks = { 'FL.point.trOuter.y': true, 'FL.derived.uca.length': true };
    const b = buildProblem(d as AppState);
    expect(b.blockers).toEqual([]);
    expect(b.skippedLocked).toEqual(['trOuter.y']);
    expect(b.problem.variables.map((v) => `${v.point}.${v.axis}`).sort()).toEqual(['trInner.1', 'ucaFwd.0']);
    expect(b.problem.holds).toEqual([{ arm: 'uca', which: 'length' }]);
    expect(b.problem.goals.map((g) => g.kind)).toEqual(['bumpSteer']);
    expect(b.problem.rackPositions).toEqual([-20, 20]); // FL steers by default
    expect(b.problem.droop).toBeLessThan(0);
  });

  it('a part lock removes all of its coordinates; nothing left blocks the run', () => {
    const d = withSetup(defaultDesign());
    d.locks = { 'FL.part.tieRod': true, 'FL.part.uca': true };
    const b = buildProblem(d as AppState);
    expect(b.problem.variables).toEqual([]);
    expect(b.blockers.join(' ')).toMatch(/locked/);
  });

  it('saves and loads both optimizer setups and the grip model with the project (format 6)', () => {
    const d = withSetup(defaultDesign());
    d.vehicleOptimizer.ranges['FL.ucaFwd.y'] = { lo: f(250), hi: f(300) };
    d.vehicleOptimizer.goals = withGoal(d.vehicleOptimizer.goals, 'grip', { on: true });
    d.vehicleOptimizer.lateralG = f(1.2);
    d.grip.sensitivity = f(0.25);
    const file = JSON.parse(JSON.stringify(serializeProject(d, 'Opt')));
    expect(file.formatVersion).toBe(FORMAT_VERSION);
    const r = importProject(file);
    expect(r.warnings).toEqual([]);
    expect(r.design.optimizer).toEqual(d.optimizer);
    expect(r.design.vehicleOptimizer).toEqual(d.vehicleOptimizer);
    expect(r.design.grip).toEqual(d.grip);
  });

  it('opens a format-4 file with no optimizer setups (defaults)', () => {
    const file = JSON.parse(JSON.stringify(serializeProject(defaultDesign(), 'Old')));
    file.formatVersion = 4;
    delete file.optimizer;
    delete file.vehicleOptimizer;
    delete file.grip;
    const r = importProject(file);
    expect(r.warnings).toEqual(Array.from({ length: FORMAT_VERSION - 4 }, (_, i) => `Upgraded from file format ${i + 4} to ${i + 5}.`));
    expect(r.design.optimizer).toEqual({});
    // (Round 21: a new design starts with the steering goals on; an older file keeps the goals it had — none here, so every kind off.)
    // (The generic setup's: round 47, B11 gave the default car, the FSAE car, its own load cases.)
    expect(r.design.vehicleOptimizer).toEqual({ ...baseDesign().vehicleOptimizer, goals: withEveryGoal([]) });
    expect(r.design.grip).toEqual(defaultDesign().grip);
  });

  it('builds a vehicle problem: one design per root, locked coordinates skipped, cases and grip passed', () => {
    const d = defaultDesign();
    d.links = { frontPair: true, rearPair: true, rearFromFront: false }; // front and rear designs
    d.corners.RL = d.corners.FL;
    d.vehicleOptimizer.ranges['FL.ucaFwd.y'] = { lo: f(250), hi: f(300) };
    d.vehicleOptimizer.ranges['RL.ucaFwd.y'] = { lo: f(250), hi: f(300) };
    d.vehicleOptimizer.ranges['RL.trInner.y'] = { lo: f(80), hi: f(120) };
    d.vehicleOptimizer.goals = withGoal(d.vehicleOptimizer.goals, 'lltd', { on: true });
    d.locks = { 'RL.part.tieRod': true };
    const b = buildVehicleProblem(d as AppState);
    expect(Object.keys(b.problem.designs).sort()).toEqual(['FL', 'RL']);
    expect(b.problem.roots).toEqual({ FL: 'FL', FR: 'FL', RL: 'RL', RR: 'RL' });
    expect(b.problem.variables.map((v) => `${v.root}.${v.point}.${v.axis}`).sort()).toEqual(['FL.ucaFwd.1', 'RL.ucaFwd.1']);
    expect(b.skippedLocked).toEqual(['RL.trInner.y']);
    // (Round 47, B11: the FSAE car's own, 90 % of its tires' 1.5 peak.)
    expect(b.problem.cases).toEqual({ lateralG: 1.35, brakingG: 1.35, accelG: 0 });
    expect(b.problem.grip?.muRef).toBe(1);
    expect(b.blockers).toEqual([]);
  });
});
