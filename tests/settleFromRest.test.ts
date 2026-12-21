/**
 * Round 10, L4a: "The car can't settle in this state". Improve on Autocross (complex) with the default car kept,
 * in round 6, a design where 42 of 57 steady states didn't settle: from the design pose the solver's steps ran
 * away (the body jacked up 150–250 mm on its inside wheels' droop), and "can't settle" cost nothing in the score.
 * The solve now tries again from where the car sits at rest, and "can't settle" is a fixable Fail.
 */
import { describe, it, expect } from 'vitest';
import { useApp, pickDesign } from '../src/app/store';
import { serializeProject, importProject } from '../src/app/project';
import { buildVehicleProblem } from '../src/app/optimizer';
import { TEST_PRESETS, segmentSpec, planOption, driverSpeedOf, type TestDesign } from '../src/app/tests';
import { runTest } from '../src/core/tests/run';
import { assembleVehicle, vehicleInputOf } from '../src/core/optimize/vehicle';
import { solveVehicle, liftedUnexpectedly } from '../src/core/vehicle/vehicle';
import { isUnfixable, testScore } from '../src/core/tests/score';
import { slow } from './slow';

// The design the loop kept in round 6 (front-left points, mirrored; camber, toe, tire pressure, ride height).
const POINTS: Record<string, [number, number, number]> = {
  FL_UCA_Fwd: [271.38, 264.38, 174.92], FL_UCA_Aft: [273.67, 267.88, -158.6], FL_UCA_Out: [508.15, 330.2, -24.51],
  FL_LCA_Fwd: [175.02, 68.61, 171.63], FL_LCA_Aft: [191.01, 56.19, -126.95], FL_LCA_Out: [542.63, 31.46, 24.92],
  FL_TR_In: [224.99, 91.49, -110.08], FL_TR_Out: [515.51, 108.89, -131.26], FL_Hub_Ctr: [625, 153.2, 0.98],
  FL_Dmp_Chs: [317.13, 386.43, 37.14], FL_Dmp_Arm: [505.16, 56.76, 44.15],
};
const num = (value: number) => ({ text: String(value), value });

function roundSixDesign() {
  const j = JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'round 6')));
  for (const [name, [x, y, z]] of Object.entries(POINTS)) j.corners.FL.points[name] = { x: num(x), y: num(y), z: num(z) };
  j.corners.FL.scalars.FL_Whl_Camber = num(0.395);
  j.corners.FL.scalars.FL_Whl_Toe = num(0.15);
  j.corners.FL.tire.fields.pressure = num(47.84);
  j.rideHeight = { on: true, front: num(125.2), rear: num(131), offset: num(0) };
  return importProject(j).design;
}

describe('round 10 L4a: the car settles from where it sits at rest', () => {
  const initial = useApp.getState();
  it("the round-6 design settles in every steady state of Autocross (complex)", () => {
    useApp.setState({ ...roundSixDesign(), tests: [{ id: 't', ...TEST_PRESETS[1]!.make() } as TestDesign] });
    const s = useApp.getState();
    const t = s.tests[0]!;
    const { problem } = buildVehicleProblem(s);
    const geoms = Object.fromEntries(Object.entries(problem.designs).map(([r, d]) => [r, d!.geometry]));
    const run = runTest(problem, geoms, t.segments.map((sg) => segmentSpec(sg, t)), { onFail: t.onFail, speedLimits: true, ride: false, handling: false, driverSpeed: driverSpeedOf(t), ...planOption(t) });
    expect(run.states.length).toBeGreaterThan(50);
    expect(run.states.filter((r) => !r.converged)).toEqual([]);
    expect(run.segments.flatMap((sg) => sg.findings).filter((f) => f.check === 'noSolution')).toEqual([]);

    // A 1 g turn from the design pose: all four wheels on the ground, the body near where it sits at rest.
    const asm = assembleVehicle(problem, geoms)!;
    const rest = solveVehicle(vehicleInputOf(problem, asm, { lateralG: 0, brakingG: 0, accelG: 0 }));
    const input = vehicleInputOf(problem, asm, { lateralG: 1, brakingG: 0, accelG: 0 });
    const turn = solveVehicle(input);
    expect(rest.converged && turn.converged).toBe(true);
    expect(liftedUnexpectedly(input, turn)).toBe(false);
    expect(Math.abs(turn.pose.heave - rest.pose.heave)).toBeLessThan(25);
    for (const id of ['FL', 'FR', 'RL', 'RR'] as const) expect(turn.corners[id].tireLoad).toBeGreaterThan(0);
    useApp.setState(initial, true);
  }, slow(120000));

  it("\"can't settle\" is a Fail the optimizer can fix, and costs a Fail in the score", () => {
    const f = { check: 'noSolution' as const, severity: 'fail' as const, text: "The car can't settle in this state" };
    expect(isUnfixable(f)).toBe(false);
    expect(isUnfixable({ check: 'beyondGrip', text: '' })).toBe(true);
    const seg = (findings: typeof f[]) => ({ index: 0, severity: findings.length ? 'fail' : 'pass', passed: !findings.length, maxUtilization: 0.5, findings, impossible: false });
    const run = (findings: typeof f[]) => ({ segments: [seg(findings)], states: [], passed: !findings.length, severity: 'pass' }) as never;
    expect(testScore(run([f]), 'improve') - testScore(run([]), 'improve')).toBeCloseTo(100, 6);
  });
});
