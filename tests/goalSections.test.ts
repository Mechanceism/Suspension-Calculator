/**
 * Round 39, O3: the goal list holds a row for every kind (off until ticked); any row can be deleted, dragged to another
 * place or added back; grouped by type (default), by corner or in the user's own order. The order never changes a run.
 */
import { describe, it, expect } from 'vitest';
import {
  LIST_KINDS, KINDS_BY_TYPE, newRow, rowSections, duplicateRow, moveRow, missingKinds, withEveryGoal, starterGoals, carGoalsOf, cornerGoalsOf,
  cornerSetName, familyOf, STARTER_GOALS, TEST_KINDS, type GoalRow,
} from '../src/app/goalList';
import { defaultDesign } from '../src/app/store';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';

const titles = (s: { title: string }[]) => s.map((x) => x.title);
const ids = (rows: GoalRow[]) => rows.map((r) => r.id);
const own = (r: { corners?: unknown }) => r;

describe('the goal list', () => {
  it('a new project lists every kind once, type by type, only the starting ones and the tests\' own on', () => {
    const rows = starterGoals();
    expect(rows.map((r) => r.kind)).toEqual(KINDS_BY_TYPE);
    expect([...KINDS_BY_TYPE].sort()).toEqual([...LIST_KINDS].sort());
    expect(rows.filter((r) => r.on).map((r) => r.kind).sort()).toEqual([...STARTER_GOALS, ...TEST_KINDS].sort());
    expect(titles(rowSections(rows, 'type'))).toEqual(['Tires and grip', 'Geometry and steering', 'Body', 'Part strength', 'Tests']);
    expect(titles(rowSections(rows, 'own'))).toEqual(['']);
    expect([familyOf('bumpSteer'), familyOf('testTime')]).toEqual(['geometry', 'tests']);
  });

  it('by corner: a section per set of corners used, the car\'s own under Whole car', () => {
    const rows: GoalRow[] = [newRow('grip', ['FL']), newRow('grip', ['FL', 'FR']), newRow('camberGain', ['RL', 'RR']), newRow('grip'), newRow('roll'), newRow('bumpSteer', ['FL', 'RR'])];
    expect(titles(rowSections(rows, 'corner'))).toEqual(['Front left (FL)', 'Front axle (FL + FR)', 'Rear axle (RL + RR)', 'FL + RR (diagonal)', 'All four corners', 'Whole car']);
    expect(cornerSetName(['RR', 'FL', 'FR'])).toBe('FL + FR + RR');
  });

  it('a deleted row stays deleted, through a save too; what is missing can be added back', () => {
    const rows = starterGoals().filter((r) => r.kind !== 'grip' && r.kind !== 'roll');
    expect(missingKinds(rows, LIST_KINDS)).toEqual(['grip', 'roll']);
    const d = defaultDesign();
    const back = importProject(JSON.parse(JSON.stringify(serializeProject({ ...d, vehicleOptimizer: { ...d.vehicleOptimizer, goals: rows } }, 'x'))));
    expect(back.design.vehicleOptimizer.goals).toEqual(rows);
  });

  it('an older file (the missing kinds only shown) gets them as rows, its own kept', () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(95);
    const d = defaultDesign();
    const mine = [newRow('roll'), newRow('grip', ['FL', 'FR']), newRow('grip', ['RL', 'RR'])];
    const file = JSON.parse(JSON.stringify(serializeProject({ ...d, vehicleOptimizer: { ...d.vehicleOptimizer, goals: mine } }, 'x')));
    const back = importProject({ ...file, formatVersion: 94 }).design.vehicleOptimizer.goals;
    expect(back.length).toBe(LIST_KINDS.length + 1);
    expect(back.filter((r) => r.on && !TEST_KINDS.includes(r.kind))).toEqual([mine[1], mine[2], mine[0]]);
    expect(back.filter((r) => r.on && TEST_KINDS.includes(r.kind)).length).toBe(TEST_KINDS.length);
    expect(withEveryGoal(back)).toEqual(back);
  });

  it('duplicate: a copy with a new id right after it', () => {
    const a = newRow('grip', ['FL']), b = newRow('roll');
    const rows = duplicateRow([a, b], a.id);
    expect(rows.length).toBe(3);
    expect(rows[1]!.id).not.toBe(a.id);
    expect({ ...rows[1]!, id: a.id }).toEqual(a);
    expect(own(rows[1]!).corners).not.toBe(a.corners);
  });

  it('dragged before or after another; the order changes neither optimizer\'s goals', () => {
    const [a, b, c] = [newRow('caster', ['FL', 'FR']), newRow('grip'), newRow('roll')] as [GoalRow, GoalRow, GoalRow];
    expect(ids(moveRow([a, b, c], a.id, c.id, true))).toEqual([b.id, c.id, a.id]);
    expect(ids(moveRow([a, b, c], c.id, a.id, false))).toEqual([c.id, a.id, b.id]);
    expect(moveRow([a, b, c], a.id, a.id, true)).toEqual([a, b, c]);
    const two = [a, b, c, { ...a, id: 'x', target: { text: '9', value: 9 } }];
    const root = (id: string) => (id[0] === 'F' ? 'FL' : 'RL') as 'FL' | 'RL';
    expect(carGoalsOf([...two].reverse(), root)).toEqual(carGoalsOf(two, root));
    expect(cornerGoalsOf([...two].reverse(), 'FL', root)).toEqual(cornerGoalsOf(two, 'FL', root));
  });
});
