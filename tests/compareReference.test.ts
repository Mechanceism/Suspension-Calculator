// Round 12, N4 (user): "For vehicle results, it looks like the order of the vehicles selected determine the sign of the
// difference. Perhaps have the vehicle order adjustable by the user. It needs to be more obvious which vehicle is being
// compared to which."
import { beforeEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useApp, defaultDesign } from '../src/app/store';
import { useSnapshots, comparedCars, listedCars, compareWithProfile, compareWithBase, setShown, moveCar, moveCarTo, makeReference, setVisible, refOf, refFirst, CURRENT, DEFAULT_CAR_ID } from '../src/app/snapshots';
import { MultiTable, multiRows } from '../src/app/panels/ComparePanels';
import type { ResultRow } from '../src/app/resultRows';

const ids = () => comparedCars().map((c) => c.id);
const row = (value: number): ResultRow[] => [{ group: 'G', label: 'Roll', unit: 'deg', digits: 2, value }] as ResultRow[];
const cells = (html: string) => [...html.matchAll(/<td class="num( delta)?">(.*?)<\/td>/g)].map((m) => m[2]!.replace(/<[^>]+>/g, ' ').trim());

describe('Results: a reference car, the order adjustable (N4)', () => {
  beforeEach(() => {
    useApp.getState().applyDesign(defaultDesign(), 'Mine', null);
    useSnapshots.setState({ list: [], shown: [], currentOn: true, currentListed: true, order: [], ref: null, hidden: [] });
  });

  // Round 15 (user): "I don't like that changing the reference changes the order. I still like the reference button";
  // "choose the order by clicking and dragging or arrowing one up and down the list. Its order on the list determines
  // the number"; "a visibility check on each vehicle".
  it('the list sets the order and the numbers; the reference keeps its place', () => {
    const d = compareWithProfile(DEFAULT_CAR_ID)!, b = compareWithBase()!;
    const nums = () => comparedCars().map((c) => c.num);
    expect(ids()).toEqual([CURRENT, d.id, b.id]);
    expect(refOf(comparedCars())!.id).toBe(CURRENT);
    moveCar(b.id, -1);
    expect(ids()).toEqual([CURRENT, b.id, d.id]);
    makeReference(d.id);
    expect(ids()).toEqual([CURRENT, b.id, d.id]);
    expect(refOf(comparedCars())!.id).toBe(d.id);
    expect(comparedCars().map((c) => c.ref)).toEqual([false, false, true]);
    // The reference first only where it is driven (the 3D views).
    expect(refFirst(comparedCars()).map((c) => c.id)).toEqual([d.id, CURRENT, b.id]);
    // Past the ends: nothing.
    moveCar(CURRENT, -1); moveCar(d.id, 1);
    expect(ids()).toEqual([CURRENT, b.id, d.id]);
    // A car's number is its place in the list, ticked or not: unticking another doesn't renumber it.
    setShown(CURRENT, false);
    expect(ids()).toEqual([b.id, d.id]);
    expect(nums()).toEqual([2, 3]);
    setShown(CURRENT, true);
    // The reference unticked: the first ticked is.
    setShown(d.id, false);
    expect(refOf(comparedCars())!.id).toBe(CURRENT);
    setShown(d.id, true);
    // Dragged to the top.
    moveCarTo(d.id, 0);
    expect(ids()).toEqual([d.id, CURRENT, b.id]);
    expect(comparedCars().map((c) => c.badge)).toEqual(['①', '②', '③']);
    expect(listedCars().map((c) => c.id)).toEqual([d.id, CURRENT, b.id]);
  });

  it('a car hidden in the 3D views stays compared', () => {
    const d = compareWithProfile(DEFAULT_CAR_ID)!;
    setVisible(d.id, false);
    expect(comparedCars().map((c) => [c.id, c.hidden])).toEqual([[CURRENT, false], [d.id, true]]);
    setVisible(d.id, true);
    expect(comparedCars()[1]!.hidden).toBe(false);
  });

  it('every difference is car − reference, whichever car is the reference', () => {
    const d = compareWithProfile(DEFAULT_CAR_ID)!;
    const render = () => {
      const cars = comparedCars();
      const vals = cars.map((c) => (c.id === CURRENT ? 1.5 : 1.0));
      return renderToStaticMarkup(createElement(MultiTable, { title: 'T', rows: multiRows('x', vals.map(row)), cars }));
    };
    // Current (1.5) the reference, the default car (1.0) compared: Δ = 1.0 − 1.5.
    let html = render();
    expect(html).toContain('ref</span>');
    expect(html).toContain('Δ ② Default car vs ① Current');
    expect(cells(html)[2]).toMatch(/^-0\.50/);
    // The default car the reference (it keeps its column): Δ = 1.5 − 1.0.
    makeReference(d.id);
    html = render();
    expect(html).toContain('Δ ① Current vs ② Default car');
    expect(cells(html)[2]).toMatch(/^\+0\.50/);
  });
});
