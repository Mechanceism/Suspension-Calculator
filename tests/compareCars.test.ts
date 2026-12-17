// Round 10, L5e (user): "make it a checkbox instead so the user can compare more than 2 vehicles, just look at one, or
// compare some that are not the main tested vehicle".
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign } from '../src/app/store';
import {
  useSnapshots, comparedCars, compareWithProfile, compareWithBase, removeSnapshot, setShown, activeSnapshot, carsKey, CURRENT, CAR_COLORS, DEFAULT_CAR_ID,
} from '../src/app/snapshots';
import { CAR_PROFILES } from '../src/app/carProfiles';
import { designDiffRows, multiRows, differs } from '../src/app/panels/ComparePanels';

describe('the cars compared (ticked)', () => {
  beforeEach(() => {
    useApp.getState().applyDesign(defaultDesign(), 'Mine', null);
    useSnapshots.setState({ list: [], shown: [], currentOn: true, currentListed: true });
  });

  it('the current design first, then the list’s ticked ones in its order; each added is ticked', () => {
    expect(comparedCars().map((c) => c.id)).toEqual([CURRENT]);
    const p = compareWithProfile(CAR_PROFILES[0]!.id)!, d = compareWithProfile(DEFAULT_CAR_ID)!, b = compareWithBase()!;
    expect(comparedCars().map((c) => c.label)).toEqual(['Current', CAR_PROFILES[0]!.label.split(' (')[0], 'Default car', 'Base']);
    // Ticked in another order: still listed in the list's order.
    setShown(p.id, false); setShown(p.id, true);
    expect(carsKey(comparedCars())).toBe([CURRENT, p.id, d.id, b.id].join('|'));
    // Only others: the first of them is the main one (the optimizer's split takes it too).
    setShown(CURRENT, false); setShown(p.id, false);
    expect(comparedCars().map((c) => c.id)).toEqual([d.id, b.id]);
    expect(activeSnapshot()?.id).toBe(d.id);
    // Just one, or none.
    setShown(b.id, false);
    expect(comparedCars().map((c) => c.id)).toEqual([d.id]);
    setShown(d.id, false);
    expect(comparedCars()).toEqual([]);
    expect(activeSnapshot()).toBeNull();
  });

  it('each car keeps its color: removing one doesn’t repaint the others, and a new one takes a free color', () => {
    const p0 = compareWithProfile(CAR_PROFILES[0]!.id)!, p1 = compareWithProfile(CAR_PROFILES[1]!.id)!, p2 = compareWithProfile(DEFAULT_CAR_ID)!;
    expect([p0.color, p1.color, p2.color]).toEqual(CAR_COLORS.slice(0, 3));
    removeSnapshot(p0.id);
    expect(comparedCars().map((c) => c.color)).toEqual(['#e6edf3', CAR_COLORS[1], CAR_COLORS[2]]);
    expect(compareWithBase()!.color).toBe(CAR_COLORS[0]);
    // The base added again replaces the entry, ticked.
    const b = compareWithBase()!;
    expect(useSnapshots.getState().list.filter((x) => x.source === 'base')).toHaveLength(1);
    expect(useSnapshots.getState().shown).toContain(b.id);
  });

  it('two cars with the same name are told apart', () => {
    useSnapshots.setState({ list: [], shown: [], currentOn: true, currentListed: true });
    compareWithProfile(DEFAULT_CAR_ID);
    const dup = { ...useSnapshots.getState().list[0]!, id: 'other', profileId: 'x' };
    useSnapshots.setState((st) => ({ list: [...st.list, dup], shown: [...st.shown, dup.id] }));
    // (Taken the same moment: their times can't tell them apart, so numbered.)
    expect(comparedCars().map((c) => c.label)).toEqual(['Current', 'Default car', 'Default car (2)']);
  });

  it('the design values that differ from the first car, a value per car (the first’s where the same)', () => {
    useApp.setState({ vehicle: { ...useApp.getState().vehicle, mass: { text: '999', value: 999 } } });
    compareWithProfile(DEFAULT_CAR_ID);
    const d = defaultDesign();
    const heavier = { ...useSnapshots.getState().list[0]!, id: 'h', profileId: 'h', design: { ...d, vehicle: { ...d.vehicle, wheelbase: { text: '2000', value: 2000 } } } };
    useSnapshots.setState((st) => ({ list: [...st.list, heavier], shown: [...st.shown, 'h'] }));
    const rows = designDiffRows(comparedCars());
    const mass = rows.find((r) => r.path === 'vehicle › mass')!, wb = rows.find((r) => r.path === 'vehicle › wheelbase')!;
    expect(mass.vals).toEqual(['999', d.vehicle.mass.text, d.vehicle.mass.text]);
    expect(wb.vals).toEqual([d.vehicle.wheelbase.text, d.vehicle.wheelbase.text, '2000']);
    expect(designDiffRows(comparedCars().slice(0, 1))).toEqual([]);
  });

  it('result rows of every car: one row per result, a value each; differs when any car’s does', () => {
    const r = (label: string, value: number) => ({ group: 'g', label, unit: 'mm', digits: 1, value });
    const rows = multiRows('x', [[r('a', 1), r('b', 2)], [r('a', 1)], [r('a', 1), r('b', 2.04)]]);
    expect(rows.map((p) => [p.label, p.vals.map((v) => v?.value)])).toEqual([['a', [1, 1, 1]], ['b', [2, undefined, 2.04]]]);
    expect(rows.map(differs)).toEqual([false, true]);
    expect(differs(multiRows('x', [[r('a', 1)], [r('a', 1)], [r('a', 1.2)]])[0]!)).toBe(true);
  });
});
