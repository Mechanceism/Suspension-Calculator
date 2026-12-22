// Round 22, W3 (the user: Results → Corners showed one corner, with no way to pick another, and all four at once had been
// talked about): the corner picker always there (the current design shown alone when nothing is ticked), and All —
// the four corners' tables, the curves with a line a corner (dashed by car), and the 3D view in four quarters. Then (the
// user): the picker beside the Corners button, in the Corner tab's buttons, and All in the Corner tab too.
import { describe, expect, it } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useApp, pickDesign } from '../src/app/store';
import { EachCar, CornerPickerView, CornerCurvesView, type CarModels } from '../src/app/panels/ComparePanels';
import { Plots, type PlotLine } from '../src/app/panels/Plots';
import { CornerSetup } from '../src/app/panels/VehiclePanels';
import { CornerButtons, setAllCorners, cornerFlags } from '../src/app/panels/CornerButtons';
import { CORNER_COLORS, carDash, useCompareView } from '../src/app/compareView';
import { CURRENT, CURRENT_ALONE, shownCars, comparedCars, useSnapshots, type ComparedCar, type Snapshot } from '../src/app/snapshots';
import { CORNER_IDS, type CornerId } from '../src/core/vehicle/vehicle';
import { useModel, type Model } from '../src/app/useModel';
import * as THREE from 'three';
import { quarterPosition } from '../src/app/viewport/SafeHtml';

function currentModel(): Model {
  let m: Model | null = null;
  function Grab() { m = useModel(); return null; }
  renderToStaticMarkup(h(Grab));
  return m!;
}
function modelsAt(cars: ComparedCar[], corner: CornerId): CarModels[] {
  let got: CarModels[] = [];
  const current = { corner: currentModel(), vehicle: null };
  renderToStaticMarkup(h(EachCar, { cars, on: true, withCorner: 'only', corner, current, children: (ms: CarModels[]) => { got = ms; return null; } }));
  return got;
}
const snapOf = (design: Snapshot['design']): ComparedCar => ({
  id: 'snap-1', label: 'Same', color: '#c792ea', num: 2, badge: '②', tag: '② Same', ref: false, hidden: false,
  snap: { id: 'snap-1', name: 'Same', fileName: '', takenAt: '', design, results: {}, source: 'taken' },
});

describe('Results → Corners: the picker and All four (W3)', () => {
  it('nothing ticked: Corners and Vehicles show the current design alone; Tests and Character stay empty', () => {
    useSnapshots.setState({ list: [], shown: [], currentListed: false });
    expect(comparedCars()).toEqual([]);
    expect(shownCars(comparedCars(), 'corners')).toEqual([CURRENT_ALONE]);
    expect(shownCars(comparedCars(), 'vehicles')).toEqual([CURRENT_ALONE]);
    expect(shownCars(comparedCars(), 'tests')).toEqual([]);
    expect(shownCars(comparedCars(), 'character')).toEqual([]);
    // The same object each time (what compares the cars by identity sees no change).
    expect(shownCars([], 'corners')[0]).toBe(shownCars([], 'corners')[0]);
    expect(CURRENT_ALONE).toMatchObject({ id: CURRENT, snap: null, ref: true, hidden: false });
  });

  it('a car ticked: shown as it is, not with the current design added', () => {
    const car = snapOf(pickDesign(useApp.getState()));
    expect(shownCars([car], 'corners')).toEqual([car]);
  });

  it('the picker: the Corner tab\'s buttons — the four corners, then All, in both tabs', () => {
    const results = renderToStaticMarkup(h(CornerPickerView, { active: 'RL', all: true }));
    expect(results).toContain('class="corner-picker with-all"');
    expect(results).toMatch(/class="on"[^>]*>RL</);
    expect(results).toContain('class="all-btn on"');
    // The Corner tab: the same buttons, with each corner's flags (steers, powered, brakes).
    const tab = renderToStaticMarkup(h(CornerSetup));
    expect(tab).toContain('class="corner-picker with-all"');
    for (const id of CORNER_IDS) expect(tab).toContain(`>${id}<span class="corner-flags">`);
    expect(tab).toContain('>All<');
  });

  it('Results\' buttons show the corners\' flags too (S steers, P powered), as the Corner tab\'s do', () => {
    const settings = useApp.getState().settings;
    const results = renderToStaticMarkup(h(CornerPickerView, { active: 'FL', all: false, settings }));
    const tab = renderToStaticMarkup(h(CornerSetup));
    for (const id of CORNER_IDS) {
      const flags = cornerFlags(settings[id]);
      expect(results).toContain(`>${id}<span class="corner-flags">${flags}</span>`);
      expect(tab).toContain(`>${id}<span class="corner-flags">${flags}</span>`);
    }
    expect(cornerFlags(settings.FL)).toContain('S');
    expect(cornerFlags({ ...settings.RL, steered: false, powered: true, brake: 'inboard' })).toBe('Pi');
  });

  it('All: one choice for both tabs (one store); the button turns it on and off', () => {
    useCompareView.setState({ allCorners: false });
    setAllCorners(true);
    expect(useCompareView.getState().allCorners).toBe(true);
    setAllCorners(false);
    expect(useCompareView.getState().allCorners).toBe(false);
    const on = renderToStaticMarkup(h(CornerButtons, { active: 'FL', all: true, label: 'Corner', titleOf: (id: CornerId) => id }));
    expect(on).toContain('class="all-btn on"');
    expect(on).toContain('aria-pressed="true" class="all-btn on" title="Back to one corner');
  });

  it('the Corner tab\'s curves: one corner as before, or with All a line for each corner', () => {
    const m = currentModel();
    expect(renderToStaticMarkup(h(CornerCurvesView, { model: m, all: false, active: 'FL' }))).not.toContain('corner-line');
    const camber = renderToStaticMarkup(h(CornerCurvesView, { model: m, all: true, active: 'FL' })).split('<figure')[1]!;
    expect(camber.match(/class="series corner-line"/g)).toHaveLength(4);
    for (const id of CORNER_IDS) expect(camber).toContain(`stroke:${CORNER_COLORS[id]}`);
    expect(camber).not.toContain('stroke-dasharray'); // one car: no dashes
  });

  it('the curves: a line for each corner of each car, in the corner colors, the second car dashed, a dot each', () => {
    const car = snapOf(pickDesign(useApp.getState()));
    const lines: PlotLine[] = CORNER_IDS.flatMap((id) => modelsAt([CURRENT_ALONE, car], id).map((m, k) => ({ model: m.corner!, color: CORNER_COLORS[id], ...(carDash(k) ? { dash: carDash(k) } : {}) })));
    expect(lines).toHaveLength(8);
    const html = renderToStaticMarkup(h(Plots, { model: lines[0]!.model, lines }));
    // The camber chart (the first): 8 lines and 8 dots.
    const camber = html.split('<figure')[1]!;
    expect(camber).toContain('Camber');
    expect(camber.match(/class="series corner-line"/g)).toHaveLength(8);
    expect(camber.match(/class="dot corner-dot"/g)).toHaveLength(8);
    for (const id of CORNER_IDS) expect(camber).toContain(`stroke:${CORNER_COLORS[id]}`);
    expect(camber.match(/stroke-dasharray:6 4/g)).toHaveLength(4);
    // No single value in the caption (four corners, four values: the tables have them).
    expect(camber).not.toContain('chart-value');
  });

  it('one car at one corner: the curves as before (no corner lines)', () => {
    const m = currentModel();
    const html = renderToStaticMarkup(h(Plots, { model: m }));
    expect(html).not.toContain('corner-line');
    expect(html).toContain('chart-value');
  });

  it('the grid: a point drawn in a quarter is placed in that quarter (labels, by its own camera)', () => {
    const cam = new THREE.OrthographicCamera(-100, 100, 100, -100, 1, 1000);
    cam.position.set(0, 0, 500); cam.lookAt(0, 0, 0); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    const size = { width: 800, height: 600 };
    const centre = new THREE.Vector3(0, 0, 0), right = new THREE.Vector3(50, 0, 0);
    // The middle of the view: the middle of each quarter.
    expect(quarterPosition({ index: 0, camera: () => cam }, centre, size)).toEqual([200, 150]);
    expect(quarterPosition({ index: 1, camera: () => cam }, centre, size)).toEqual([600, 150]);
    expect(quarterPosition({ index: 2, camera: () => cam }, centre, size)).toEqual([200, 450]);
    expect(quarterPosition({ index: 3, camera: () => cam }, centre, size)).toEqual([600, 450]);
    // A quarter of the view's width to the right: an eighth of the canvas (the quarter is half as wide).
    expect(quarterPosition({ index: 3, camera: () => cam }, right, size)[0]).toBeCloseTo(700, 6);
  });

  it('the four corner colors are distinct', () => {
    expect(new Set(Object.values(CORNER_COLORS)).size).toBe(4);
  });
});
