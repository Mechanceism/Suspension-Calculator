// Round 12, N4 (user): "For vehicle results, it looks like the order of the vehicles selected determine the sign of the
// difference. Perhaps have the vehicle order adjustable by the user. It needs to be more obvious which vehicle is being
// compared to which."
import { beforeEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useApp, defaultDesign } from '../src/app/store';
import { useSnapshots, comparedCars, compareWithProfile, compareWithBase, setShown, moveCar, makeReference, CURRENT, DEFAULT_CAR_ID } from '../src/app/snapshots';
import { MultiTable, multiRows } from '../src/app/panels/ComparePanels';
import type { ResultRow } from '../src/app/resultRows';

const ids = () => comparedCars().map((c) => c.id);
const row = (value: number): ResultRow[] => [{ group: 'G', label: 'Roll', unit: 'deg', digits: 2, value }] as ResultRow[];
const cells = (html: string) => [...html.matchAll(/<td class="num( delta)?">(.*?)<\/td>/g)].map((m) => m[2]!.replace(/<[^>]+>/g, ' ').trim());

describe('Results: a reference car, the order adjustable (N4)', () => {
  beforeEach(() => {
    useApp.getState().applyDesign(defaultDesign(), 'Mine', null);
    useSnapshots.setState({ list: [], shown: [], currentOn: true, order: [] });
  });

  it('the order is the default one until moved; moving and making a reference reorder the cars', () => {
    const d = compareWithProfile(DEFAULT_CAR_ID)!, b = compareWithBase()!;
    expect(ids()).toEqual([CURRENT, d.id, b.id]);
    moveCar(b.id, -1);
    expect(ids()).toEqual([CURRENT, b.id, d.id]);
    makeReference(d.id);
    expect(ids()).toEqual([d.id, CURRENT, b.id]);
    // Past the ends: nothing.
    moveCar(d.id, -1); moveCar(b.id, 1);
    expect(ids()).toEqual([d.id, CURRENT, b.id]);
    // Unticked and ticked again: back in its place in the order.
    setShown(CURRENT, false);
    expect(ids()).toEqual([d.id, b.id]);
    setShown(CURRENT, true);
    expect(ids()).toEqual([d.id, CURRENT, b.id]);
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
    // The default car the reference: Δ = 1.5 − 1.0.
    makeReference(d.id);
    html = render();
    expect(html).toContain('Δ ② Current vs ① Default car');
    expect(cells(html)[2]).toMatch(/^\+0\.50/);
  });
});
