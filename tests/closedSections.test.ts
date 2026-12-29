import { describe, expect, it } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useApp } from '../src/app/store';
import { buildVehicleProblem, currentCar } from '../src/app/optimizer';
import { assembleVehicle } from '../src/core/optimize/vehicle';
import { Fold, More, Section } from '../src/app/panels/FieldRows';
import { useShownMemo } from '../src/app/panels/shown';
import { CfdStep } from '../src/app/panels/CfdPanel';
import { VehicleInputs } from '../src/app/panels/VehiclePanels';

// Round 34, L4: a closed section calculates nothing from the car.
describe('closed sections', () => {
  let runs = 0;
  const Costly = () => createElement('p', null, useShownMemo(() => { runs++; return 'worked out'; }, []) ?? 'waiting');
  const counted = (el: ReactElement) => { runs = 0; const html = renderToStaticMarkup(el); return { runs, html }; };
  const costly = createElement(Costly);

  it('calculate only when they and every section around them are open', () => {
    expect(counted(costly).runs).toBe(1);
    expect(counted(createElement(Section, { title: 'a', open: true, children: costly })).runs).toBe(1);
    const closed = counted(createElement(Section, { title: 'a', open: false, children: costly }));
    expect(closed.runs).toBe(0);
    expect(closed.html).toContain('waiting'); // still in the page
    expect(counted(createElement(Fold, { title: 'a', children: costly })).runs).toBe(0);
    expect(counted(createElement(More, { children: costly })).runs).toBe(0);
    expect(counted(createElement(Section, { title: 'a', open: false, children: createElement(Section, { title: 'b', open: true, children: costly }) })).runs).toBe(0);
  });

  it('keep their fields in the page for the settings search', () => {
    const html = renderToStaticMarkup(createElement(VehicleInputs, { model: null }));
    for (const t of ['Steering-wheel inertia', 'Aerodynamics']) expect(html).toContain(t);
    // (Round 38: the wind tunnel's steps are the Aero tab's; a step in a closed section builds nothing.)
    expect(html).toContain('Open in the Aero tab');
    const run = createElement(CfdStep, { step: 'run' });
    expect(renderToStaticMarkup(run)).toContain('Export the cases');
    expect(renderToStaticMarkup(createElement(Section, { title: 'a', open: false, children: run }))).not.toContain('Export the cases');
  });
});

describe('the car the panels share', () => {
  it('is built once for a state, again after a change, and is the car built by itself', () => {
    const a = currentCar(useApp.getState());
    expect(currentCar(useApp.getState())).toBe(a);
    const { problem } = buildVehicleProblem(useApp.getState());
    const alone = assembleVehicle(problem, Object.fromEntries(Object.entries(problem.designs).map(([r, d]) => [r, d!.geometry])))!;
    expect(a.asm!.groundY).toBe(alone.groundY);
    const v = useApp.getState().vehicle;
    useApp.setState({ vehicle: { ...v, wheelbase: { text: '2000', value: 2000 } } });
    const b = currentCar(useApp.getState());
    expect(b).not.toBe(a);
    expect(b.problem.wheelbase).toBe(2000);
    useApp.setState({ vehicle: v });
  });
});
