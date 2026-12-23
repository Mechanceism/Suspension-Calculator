/**
 * Round 18, S2: the goal list shows every kind (its rows, or a placeholder), ⧉ duplicates, the last row of a kind is
 * unticked not removed, grouped by type (default) or by corner.
 */
import { describe, it, expect } from 'vitest';
import {
  LIST_KINDS, newRow, goalSections, duplicateRow, removable, isPlaceholder, cornerSetName, familyOf, type GoalRow,
} from '../src/app/goalList';

const titles = (s: ReturnType<typeof goalSections>) => s.map((x) => x.title);

describe('the goal list shown', () => {
  it('by type: every kind once at least, in five families; a kind\'s rows together, a duplicate under its original', () => {
    const a = newRow('grip'), b = newRow('roll'), c = { ...newRow('grip', ['FL', 'FR']), target: { text: '2', value: 2 } };
    const rows: GoalRow[] = [a, b, c];
    const s = goalSections(rows, LIST_KINDS, 'type');
    expect(titles(s)).toEqual(['Tires and grip', 'Geometry and steering', 'Body', 'Part strength', 'Tests']);
    const all = s.flatMap((x) => x.rows);
    // Every kind shows; the ones without a row as one placeholder, off.
    for (const k of LIST_KINDS) expect(all.some((r) => r.kind === k)).toBe(true);
    expect(all.length).toBe(LIST_KINDS.length + 1);
    const ph = all.filter((r) => isPlaceholder(r.id));
    expect(ph.length).toBe(LIST_KINDS.length - 2);
    expect(ph.every((r) => !r.on)).toBe(true);
    // The two grip rows together, in their stored order, in the tires family.
    const tires = s[0]!.rows.map((r) => r.id);
    expect(tires.indexOf(c.id)).toBe(tires.indexOf(a.id) + 1);
    expect(familyOf('bumpSteer')).toBe('geometry');
    expect(familyOf('testTime')).toBe('tests');
  });

  it('by corner: a section per set of corners used (each corner, pairs, all four), the car\'s own under Whole car', () => {
    const rows: GoalRow[] = [newRow('grip', ['FL']), newRow('grip', ['FL', 'FR']), newRow('camberGain', ['RL', 'RR']), newRow('grip'), newRow('roll'), newRow('bumpSteer', ['FL', 'RR'])];
    const s = goalSections(rows, LIST_KINDS, 'corner');
    expect(titles(s)).toEqual(['Front left (FL)', 'Front axle (FL + FR)', 'Rear axle (RL + RR)', 'FL + RR (diagonal)', 'All four corners', 'Whole car']);
    // Placeholders: the scoped kinds under all four corners, the car's own under Whole car.
    const allFour = s.find((x) => x.title === 'All four corners')!.rows;
    expect(allFour.some((r) => isPlaceholder(r.id) && r.kind === 'kpi')).toBe(true);
    expect(s.at(-1)!.rows.some((r) => isPlaceholder(r.id) && r.kind === 'lltd')).toBe(true);
    // A placeholder goes where a new row would: the Corner tab's design.
    const front = goalSections([], ['kpi'], 'corner', ['FL', 'FR']);
    expect(titles(front)).toEqual(['Front axle (FL + FR)']);
    expect(cornerSetName(['RR', 'FL', 'FR'])).toBe('FL + FR + RR');
  });

  it('duplicate: a copy with a new id right after it; ✕ only while another row of the kind is shown', () => {
    const a = newRow('grip', ['FL']), b = newRow('roll');
    const rows = duplicateRow([a, b], a.id);
    expect(rows.length).toBe(3);
    expect(rows[1]!.id).not.toBe(a.id);
    expect({ ...rows[1]!, id: a.id }).toEqual(a);
    expect(rows[1]!.corners).not.toBe(a.corners);
    expect(removable(rows, rows[0]!)).toBe(true);
    expect(removable(rows, rows[2]!)).toBe(false);
    const ph = goalSections([], ['kpi'], 'type')[0]!.rows[0]!;
    expect(removable([ph], ph)).toBe(false);
  });
});
