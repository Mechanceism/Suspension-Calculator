// Round 16, R2 (the user: Results had Vehicles, Tests and Character but no Corners, nor the Corner page's travel / load
// sliders): Results → Corners — every car's corner worked out at one corner (or each of the four), its table rows a
// column per car, and the corner picker.
import { describe, expect, it } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useApp, pickDesign, mergedCorners, rootOf, toGeometry } from '../src/app/store';
import { EachCar, CornerPickerView, cornerRowsOf, type CarModels } from '../src/app/panels/ComparePanels';
import { useCompareView } from '../src/app/compareView';
import { CURRENT, CURRENT_COLOR, type ComparedCar, type Snapshot } from '../src/app/snapshots';
import { CORNER_IDS, type CornerId } from '../src/core/vehicle/vehicle';
import { useModel, type Model } from '../src/app/useModel';

const current: ComparedCar = { id: CURRENT, label: 'Current', color: CURRENT_COLOR, snap: null, num: 1, badge: '①', tag: '① Current', ref: true, hidden: false };
const snapOf = (design: Snapshot['design']): ComparedCar => ({
  id: 'snap-1', label: 'Same', color: '#c792ea', num: 2, badge: '②', tag: '② Same', ref: false, hidden: false,
  snap: { id: 'snap-1', name: 'Same', fileName: '', takenAt: '', design, results: {}, source: 'taken' },
});
/** The current design's corner model at the app's active corner (the App works it out and hands it in). */
function currentModel(): Model {
  let m: Model | null = null;
  function Grab() { m = useModel(); return null; }
  renderToStaticMarkup(h(Grab));
  return m!;
}
/** Every car's models at `corner` (the corner only), as Results → Corners works them out. */
function modelsAt(cars: ComparedCar[], corner: CornerId): CarModels[] {
  let got: CarModels[] = [];
  const current = { corner: currentModel(), vehicle: null };
  renderToStaticMarkup(h(EachCar, { cars, on: true, withCorner: 'only', corner, current, children: (ms: CarModels[]) => { got = ms; return null; } }));
  return got;
}
const value = (m: CarModels, corner: CornerId, label: string) => cornerRowsOf(m, corner).find((r) => r.label === label)?.value;

describe('Results → Corners (R2)', () => {
  it('a mode of its own, before Vehicles; one corner by default', () => {
    expect(useCompareView.getState().allCorners).toBe(false);
    useCompareView.setState({ mode: 'corners' });
    expect(useCompareView.getState().mode).toBe('corners');
    useCompareView.setState({ mode: 'vehicles' });
  });

  it('every car worked out at the corner asked, the current design too (not only the active corner)', () => {
    const design = pickDesign(useApp.getState());
    const cars = [current, snapOf(design)];
    for (const corner of CORNER_IDS) {
      const ms = modelsAt(cars, corner);
      expect(ms.map((m) => m.car.id)).toEqual([CURRENT, 'snap-1']);
      expect(ms.every((m) => m.corner?.current && m.vehicle === null)).toBe(true);
      // The same design gives the same numbers, at every corner.
      for (const label of ['Camber gain', 'Bump steer', 'Roll center height']) {
        expect(value(ms[1]!, corner, label)).toBeCloseTo(value(ms[0]!, corner, label) ?? NaN, 9);
      }
    }
  });

  it('a corner other than the active one is worked out from its own design', () => {
    const fl = modelsAt([current], 'FL')[0]!, rl = modelsAt([current], 'RL')[0]!;
    expect(useApp.getState().activeCorner).toBe('FL');
    expect(cornerRowsOf(fl, 'FL').length).toBeGreaterThan(10);
    expect(cornerRowsOf(rl, 'RL').length).toBeGreaterThan(10);
    const st = useApp.getState(), all = mergedCorners(st);
    expect(fl.corner!.corner!.geometry).toEqual(toGeometry(all[rootOf('FL', st.links)].geom));
    expect(rl.corner!.corner!.geometry).toEqual(toGeometry(all[rootOf('RL', st.links)].geom));
    // A snapshot whose rear is its own design (a bigger tire): the rear shows it, the front doesn't.
    const d = pickDesign(st), mine = mergedCorners(d);
    const rear = { ...mine.FL, geom: { ...mine.FL.geom, scalars: { ...mine.FL.geom.scalars, tireDiameter: { ...mine.FL.geom.scalars.tireDiameter, value: mine.FL.geom.scalars.tireDiameter.value + 50 } } } };
    const snap = snapOf({ ...d, links: { ...d.links, rearFromFront: false, rearPair: true }, corners: { ...mine, RL: rear, RR: rear } });
    const r = (m: CarModels) => m.corner!.corner!.geometry.wheel.radius;
    const atFront = modelsAt([current, snap], 'FL'), atRear = modelsAt([current, snap], 'RL');
    expect(r(atFront[1]!)).toBeCloseTo(r(atFront[0]!), 6);
    expect(r(atRear[1]!) - r(atRear[0]!)).toBeCloseTo(25, 6);
  });

  it('the picker: the four corners, the active one on, and All (round 22, W3: the Corner tab\'s buttons)', () => {
    const html = renderToStaticMarkup(h(CornerPickerView, { active: 'RL', all: false }));
    for (const id of CORNER_IDS) expect(html).toContain(`>${id}<span class="corner-flags">`);
    expect(html).toContain('aria-pressed="true" class="on" title="The RL corner');
    expect(html).toContain('class="all-btn"');
    expect(html).toContain('>All<');
    expect(renderToStaticMarkup(h(CornerPickerView, { active: 'FL', all: true }))).toContain('class="all-btn on"');
  });
});
