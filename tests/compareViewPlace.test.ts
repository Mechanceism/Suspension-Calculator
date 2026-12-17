import { describe, expect, it } from 'vitest';
import { createElement as h, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { create } from 'zustand';
import { EachCarTo, CarsFrom, carModelsStore, type CarModels } from '../src/app/panels/ComparePanels';
import { CURRENT, CURRENT_COLOR, type ComparedCar } from '../src/app/snapshots';

// Round 11 (M2, user: switching from Results to another tab flashed before the fade). Under EachCar's nesting the 3D
// view sat one level deeper per car compared, so going to or from Results moved it in the tree and React built it
// again (a new 3D context, blank until ready). Now the cars' models are worked out beside the view (EachCarTo) and
// handed over through a store (CarsFrom): the view's place doesn't depend on the cars.
const current: ComparedCar = { id: CURRENT, label: 'Current', color: CURRENT_COLOR, snap: null, num: 1, badge: '①', tag: '① Current', ref: true, hidden: false };
const none = { corner: null, vehicle: null };
const slot = (cars: ComparedCar[], store = carModelsStore()) => renderToStaticMarkup(h(Fragment, null,
  h(EachCarTo, { store, cars, on: cars.length > 0, current: none }),
  h(CarsFrom, { store, children: (ms: CarModels[]) => h('i', { id: 'view', 'data-cars': ms.map((m) => m.car.id).join(',') }) }),
));

describe('a 3D view keeps its place whatever the cars compared', () => {
  it('the cars\' models are worked out beside the view: no markup of their own, the view the same with none or one', () => {
    expect(slot([])).toBe('<i id="view" data-cars=""></i>');
    expect(slot([current])).toBe('<i id="view" data-cars=""></i>');
  });
  it('the view gets the models handed over through the store', () => {
    // (A static render sees a zustand store's first state only: the models go in at its creation.)
    const models: CarModels[] = [{ car: current, ...none }, { car: { ...current, id: 'snap-1', label: 'Base' }, ...none }];
    const store = create<{ models: CarModels[] }>(() => ({ models }));
    expect(slot([current], store)).toBe('<i id="view" data-cars="current,snap-1"></i>');
  });
});
