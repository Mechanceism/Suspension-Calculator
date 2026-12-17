// Round 15, Q5 + Q6 (user: "if comparing multiple snapshots from the same project, they are likely named the same thing
// and it is hard to tell sometimes which is which except for the little color … not everyone can see color"; "an
// optional flag on the vehicle with its row number … if you hover your mouse over the vehicle it will say the name").
import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { useApp, defaultDesign } from '../src/app/store';
import { useSnapshots, comparedCars, listedCars, compareWithProfile, renameSnapshot, removeSnapshot, listCurrent, setShown, moveCar, carBadge, takenText, uniqueLabels, CURRENT, DEFAULT_CAR_ID, type Snapshot } from '../src/app/snapshots';
import { carBox, carsUnder, useCarFlags, setCarFlags } from '../src/app/viewport/CarTags';
import type { VehicleModel } from '../src/app/useVehicle';

const snap = (id: string, name: string, takenAt: string): Snapshot => ({ id, name, fileName: '', takenAt, design: defaultDesign(), results: {}, source: 'imported' });
const at = (h: number, m: number, s = 0, day = 17) => new Date(2026, 11, day, h, m, s).toISOString();

describe('round 15, Q5: the cars numbered and their names told apart', () => {
  beforeEach(() => {
    useApp.getState().applyDesign(defaultDesign(), 'Mine', null);
    useSnapshots.setState({ list: [], shown: [], currentOn: true, currentListed: true, order: [] });
  });

  it('badges: circled numbers ① to ⑳, then (21)', () => {
    expect([1, 2, 3].map(carBadge)).toEqual(['①', '②', '③']);
    expect(carBadge(20)).toBe('⑳');
    expect(carBadge(21)).toBe('(21)');
  });

  it('each car numbered by its column (the reference ①), renumbered when the order changes', () => {
    const a = snap('a', 'Visceral 2', at(19, 0)), b = snap('b', 'Other', at(20, 0));
    useSnapshots.setState({ list: [a, b], shown: ['a', 'b'] });
    expect(comparedCars().map((c) => [c.num, c.badge, c.tag])).toEqual([[1, '①', '① Current'], [2, '②', '② Visceral 2'], [3, '③', '③ Other']]);
    moveCar('b', -1);
    expect(comparedCars().map((c) => c.tag)).toEqual(['① Current', '② Other', '③ Visceral 2']);
  });

  it('same-named snapshots told apart by when each was taken, not "Visceral 2 2"', () => {
    const list = [snap('a', 'Visceral 2', at(19, 0)), snap('b', 'Visceral 2', at(20, 5)), snap('c', 'Visceral 2', at(0, 47, 0, 18))];
    useSnapshots.setState({ list, shown: list.map((x) => x.id) });
    expect(comparedCars().map((c) => c.label)).toEqual(['Current', 'Visceral 2 · 19:00', 'Visceral 2 · 20:05', 'Visceral 2 · 00:47']);
  });

  it('as finely as needed: the date where the time is the same, then the seconds; the same second: numbered', () => {
    const c = (id: string, t: string) => ({ label: 'V', snap: snap(id, 'V', t) });
    expect(uniqueLabels([c('a', at(9, 5, 0, 16)), c('b', at(9, 5, 0, 17))])).toEqual(['V · Dec 16 09:05', 'V · Dec 17 09:05']);
    expect(uniqueLabels([c('a', at(9, 5, 1)), c('b', at(9, 5, 40))])).toEqual(['V · 09:05:01', 'V · 09:05:40']);
    expect(uniqueLabels([c('a', at(9, 5, 1)), c('b', at(9, 5, 1))])).toEqual(['V', 'V (2)']);
    // A name of its own isn't changed.
    expect(uniqueLabels([{ label: 'Current', snap: null }, c('a', at(9, 5))])).toEqual(['Current', 'V']);
    expect(takenText('not a date', 0)).toBe('');
  });

  it('a snapshot renamed: its label everywhere (a profile\'s too); a blank name keeps the old one', () => {
    const p = compareWithProfile(DEFAULT_CAR_ID)!;
    renameSnapshot(p.id, '  Stock car  ');
    expect(comparedCars().map((c) => c.label)).toEqual(['Current', 'Stock car']);
    renameSnapshot(p.id, '   ');
    expect(useSnapshots.getState().list[0]!.name).toBe('Stock car');
  });
});

// Round 15, Q14 (user: "don't automatically list the current design in the results list. Add the ability to delete
// the current design from the list as well … if I want to test 3 snapshots only then the current design is currently
// mandatory to be there even if I don't want it").
describe('round 15, Q14: the current design listed only when added', () => {
  beforeEach(() => { useSnapshots.setState({ list: [], shown: [], currentOn: true, currentListed: false, order: [], ref: null, hidden: [] }); });

  it('not listed at first: three snapshots compared alone, numbered ① ② ③, the first the reference', () => {
    const list = [snap('a', 'A', at(9, 0)), snap('b', 'B', at(10, 0)), snap('c', 'C', at(11, 0))];
    useSnapshots.setState({ list, shown: ['a', 'b', 'c'] });
    expect(listedCars().map((c) => c.id)).toEqual(['a', 'b', 'c']);
    expect(comparedCars().map((c) => [c.tag, c.ref])).toEqual([['① A', true], ['② B', false], ['③ C', false]]);
  });

  it('Current design adds it ticked; ✕ takes it off (and back in, at its place in the order)', () => {
    useSnapshots.setState({ list: [snap('a', 'A', at(9, 0))], shown: ['a'] });
    listCurrent();
    expect(comparedCars().map((c) => c.tag)).toEqual(['① Current', '② A']);
    moveCar(CURRENT, 1);
    expect(comparedCars().map((c) => c.tag)).toEqual(['① A', '② Current']);
    removeSnapshot(CURRENT);
    expect(listedCars().map((c) => c.tag)).toEqual(['① A']);
    // Unticked before it was taken off: added again, it is ticked.
    setShown(CURRENT, false);
    listCurrent();
    expect(comparedCars().map((c) => c.tag)).toEqual(['① A', '② Current']);
  });
});

/** A car's model as far as its box needs: its wheels (center 300 mm up, contact on the ground), wheelbase 2000, track 1200. */
const model = (dz = 0): VehicleModel => {
  const c = (x: number, z: number) => ({ wheelCenter: { x, y: 300, z: z + dz }, contact: { x, y: 0, z: z + dz } });
  return { result: { corners: { FL: c(600, 1000), FR: c(-600, 1000), RL: c(600, -1000), RR: c(-600, -1000) } } } as unknown as VehicleModel;
};

describe('round 15, Q6: the cars tagged in the 3D views', () => {
  it("a car's box: its wheels' extent, from the ground to 1.2 radii above the wheel centers", () => {
    // (The flag over the wheels' middle, from their mean: a wheel's hop doesn't lift it.)
    expect(carBox(model())).toEqual({ min: [-720, 0, -1300], max: [720, 660, 1300], flag: [0, 740, 0] });
    expect(carBox(null)).toBeNull();
  });

  it('the hover finds the cars under the pointer, nearest first, each in its own frame (a see-through car too)', () => {
    const objs = { current: new Map<string, THREE.Object3D>() };
    const a = new THREE.Group(), b = new THREE.Group();
    b.position.set(0, 0, 5000); // b 5 m further along
    a.updateMatrixWorld(); b.updateMatrixWorld();
    objs.current.set('a', a); objs.current.set('b', b);
    const cars = [{ id: 'a', badge: '①', name: 'Current', color: '#fff', box: carBox(model()) }, { id: 'b', badge: '②', name: 'V', color: '#b48cff', box: carBox(model()) }];
    // Looking along +z from behind both: a first, then b.
    const along = new THREE.Ray(new THREE.Vector3(0, 300, -10000), new THREE.Vector3(0, 0, 1));
    expect(carsUnder(along, cars, objs).map((c) => c.id)).toEqual(['a', 'b']);
    // Straight down onto b only.
    const down = new THREE.Ray(new THREE.Vector3(0, 5000, 5000), new THREE.Vector3(0, -1, 0));
    expect(carsUnder(down, cars, objs).map((c) => c.id)).toEqual(['b']);
    // Beside them both: none.
    const beside = new THREE.Ray(new THREE.Vector3(3000, 5000, 0), new THREE.Vector3(0, -1, 0));
    expect(carsUnder(beside, cars, objs)).toEqual([]);
  });

  it('the flags: on by default, the choice remembered', () => {
    expect(useCarFlags.getState().on).toBe(true);
    setCarFlags(false);
    expect(useCarFlags.getState().on).toBe(false);
    setCarFlags(true);
  });
});
