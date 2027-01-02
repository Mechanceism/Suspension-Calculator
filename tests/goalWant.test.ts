/**
 * Round 42, G1 (the user: "a dropdown of max/min/range and then a single value for the first 2 options and 2 values for
 * the last option. Maybe an invert option too"; "keep like kind together"), G2 (each goal's own margin inside its bound,
 * 5 % by default), G3 (What matters most in percent) and G8 (*Ask for …* offers what put first reached).
 */
import { describe, expect, it } from 'vitest';
import { WANTS, WANT_LABEL, wantValues } from '../src/core/optimize/corner';
import { goalAsk, goalConflicts, newRow, usualWant, wantOf, carGoalsOf, type GoalRow } from '../src/app/goalList';
import { aimMiss, aimOfGoal, aimOfWant, meets } from '../src/app/goalPicture';
import { lineMeta } from '../src/app/panels/GoalsChart';
import { relaxed } from '../src/app/optimizeRuns';
import { sharePct } from '../src/app/panels/SearchTools';
import { importProject, serializeProject, FORMAT_VERSION } from '../src/app/project';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { reportVehicle, vehicleBounds } from '../src/core/optimize/vehicle';

const f = (v: number) => ({ value: v, text: String(v) });
const row = (kind: string, more: Partial<GoalRow> = {}): GoalRow => ({ ...newRow(kind as never), ...more });
const rootIn = (id: string) => (id.startsWith('F') ? 'FL' : 'RL') as never;

describe('G1: what a goal wants', () => {
  it('offers them most used first, like kinds together, with the words asked for', () => {
    expect(WANTS.map((w) => WANT_LABEL[w])).toEqual(['Exactly', 'Below', 'Above', 'Between', 'Outside', 'Lowest', 'Highest']);
    expect(WANTS.map(wantValues)).toEqual([1, 1, 1, 2, 2, 0, 0]);
  });
  it('an older row keeps its kind’s usual way (its range or lower limit)', () => {
    expect(usualWant('kpi', {})).toBe('exactly');
    expect(usualWant('kpi', { range: true, lo: f(7), hi: f(9) })).toBe('between');
    expect(usualWant('scrubLimit', {})).toBe('below');
    expect(usualWant('steeringEffort', { lo: f(2) })).toBe('between');
    expect(usualWant('rollover', {})).toBe('above');
    expect(usualWant('grip', {})).toBe('highest');
    expect(usualWant('testTime', {})).toBe('lowest');
    // The kinds with one meaning keep it, whatever the row says.
    expect(wantOf('bumpSteer', { want: 'outside' })).toBe('exactly');
    expect(wantOf('kpi', { want: 'outside' })).toBe('outside');
  });
  it('sends the optimizer its want, value(s) and margin', () => {
    expect(goalAsk('returnTime', row('returnTime', { target: f(1.5) }))).toMatchObject({ target: 1.5, want: 'below' });
    expect(goalAsk('returnTime', row('returnTime', { target: f(1.5) })).inside).toBeCloseTo(0.075, 12);
    expect(goalAsk('antiDive', row('antiDive', { want: 'between', lo: f(25), hi: f(15) }))).toEqual({ target: 25, lo: 15, hi: 25, want: 'between', inside: 0.5 });
    // A bound at 0: one tolerance; 0 %: none; Exactly: its tolerance, no margin.
    expect(goalAsk('kpi', row('kpi', { want: 'below', target: f(0) })).inside).toBe(0.1);
    expect(goalAsk('kpi', row('kpi', { want: 'below', target: f(8), inside: f(0) })).inside).toBe(0);
    expect(goalAsk('kpi', row('kpi', { target: f(8) }))).toEqual({ target: 8, want: 'exactly' });
    expect(goalAsk('lateralLimit', row('lateralLimit'))).toEqual({ target: 0, want: 'highest' });
    expect(carGoalsOf([row('kpi', { want: 'outside', lo: f(5), hi: f(7) })], rootIn).designGoals[0]!.goal).toMatchObject({ want: 'outside', lo: 5, hi: 7, inside: 0.1 });
  });
  it('what meets each, at the bound (the margin is only where the optimizer aims)', () => {
    const out = aimOfWant('kpi', 'outside', 0, 8, 12);
    expect([meets(out, 7), meets(out, 10), meets(out, 12)]).toEqual([true, false, true]);
    expect(aimMiss(out, 10)).toBe(2);
    expect(meets(aimOfGoal(row('returnTime', { target: f(1.5) })), 1.5)).toBe(true);
    expect(meets(aimOfGoal(row('kpi', { want: 'above', target: f(8) })), 7.5)).toBe(false);
    // A report's line says what it asked.
    expect(lineMeta({ kind: 'kpi', target: 8, before: null, after: 9, want: 'below' }, true).aim).toMatchObject({ lo: -Infinity, hi: 8 });
    expect(lineMeta({ kind: 'steeringEffort', target: 8, lo: 2, before: null, after: 9 }, false).aim).toMatchObject({ lo: 2, hi: 8 });
  });
  it('two rows of a kind only clash when both can’t be met', () => {
    const at = (more: Partial<GoalRow>) => row('kpi', more);
    const pair = (a: GoalRow, b: GoalRow) => goalConflicts([a, b], rootIn).length;
    expect(pair(at({ want: 'below', target: f(10) }), at({ want: 'above', target: f(6) }))).toBe(0);
    expect(pair(at({ want: 'below', target: f(6) }), at({ want: 'above', target: f(10) }))).toBe(1);
    expect(pair(at({ target: f(8) }), at({ target: f(9) }))).toBe(1);
    expect(pair(at({ want: 'between', lo: f(7), hi: f(9) }), at({ want: 'outside', lo: f(7.5), hi: f(8.5) }))).toBe(0);
    expect(pair(at({ target: f(8) }), at({ want: 'outside', lo: f(7), hi: f(9) }))).toBe(1);
  });
  it('is saved with the project; an older file reads as before', () => {
    const d = defaultDesign();
    const goals = [row('kpi', { want: 'outside', lo: f(5), hi: f(7), inside: f(10) }), row('scrubLimit')];
    const file = JSON.parse(JSON.stringify(serializeProject({ ...d, vehicleOptimizer: { ...d.vehicleOptimizer, goals } } as never, 'P')));
    expect(file.formatVersion).toBe(FORMAT_VERSION);
    const back = importProject(file).design.vehicleOptimizer.goals;
    expect(back[0]).toMatchObject({ want: 'outside', inside: { value: 10 } });
    expect(wantOf('scrubLimit', back[1]!)).toBe('below');
  });
  it('the engine judges by it and says it back', () => {
    const d = defaultDesign() as unknown as AppState;
    const s = { ...d, vehicleOptimizer: { ...d.vehicleOptimizer, goals: [row('kpi', { want: 'below', target: f(1) })], limits: [] } } as AppState;
    const p = buildVehicleProblem(s).problem;
    const r = reportVehicle(p, vehicleBounds(p).x0);
    expect(r.designGoals!.length).toBeGreaterThan(0);
    expect(r.designGoals!.every((g) => g.want === 'below')).toBe(true);
    expect(r.designGoals![0]!.inside).toBeCloseTo(0.05, 9);
  });
});

describe('G8, G3', () => {
  it('asks for what can be reached, by what it wants, to a tenth of its tolerance', () => {
    // (The user's: Effort at speed above 1.48 lbf·ft, reached 0.39 N·m put first: asked for 0.38 N·m, not 0.2.)
    expect(relaxed(row('steeringEffort', { want: 'above', target: f(2) }), 0.39).target!.value).toBeCloseTo(0.38, 9);
    expect(relaxed(row('scrubLimit', { target: f(50) }), 61.23).target!.value).toBeCloseTo(61.3, 9);
    expect(relaxed(row('kpi', { want: 'outside', lo: f(7), hi: f(9) }), 7.44)).toEqual({ lo: f(7.44) });
    expect(relaxed(row('kpi', { want: 'outside', lo: f(7), hi: f(9) }), 6)).toEqual({});
  });
  it('What matters most in percent of the whole', () => {
    expect([sharePct(34, 100), sharePct(0.5, 100), sharePct(7.25, 100)]).toEqual(['34 %', '<1 %', '7.3 %']);
  });
});
