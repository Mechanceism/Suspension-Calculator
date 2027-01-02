// Round 10, L4l: the Results tab compares with the base vehicle (the design as opened) and the car profiles too,
// not only with snapshots taken or imported.
import { describe, it, expect, beforeEach } from 'vitest';
import { useApp, pickDesign, defaultDesign, baseDesign } from '../src/app/store';
import { useSnapshots, compareWithBase, compareWithProfile, snapshotOrigin, removeSnapshot, setShown, comparedCars, DEFAULT_CAR_ID } from '../src/app/snapshots';
import { CAR_PROFILES } from '../src/app/carProfiles';
import { compareTests, testSets, designDifferences } from '../src/app/compare';
import { modelSnapshot, testsSnapshot, serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';
import { TEST_PRESETS } from '../src/app/tests';

const preset = (label: string, id: string) => ({ ...TEST_PRESETS.find((x) => x.label.startsWith(label))!.make(), id });

describe('compare with the base vehicle and car profiles (L4l)', () => {
  beforeEach(() => { useSnapshots.setState({ list: [], shown: [], currentOn: true, currentListed: true }); });
  const rowsFrom = () => compareTests(testSets(comparedCars(), useApp.getState().tests)).map((r) => r.from.length);

  it('the base vehicle is the design as opened: edits and saves since do not change it', () => {
    const d = { ...defaultDesign(), tests: [preset('Balanced', 't1')] };
    useApp.getState().applyDesign(d, 'Base car', modelSnapshot(d), testsSnapshot(d));
    const mass0 = useApp.getState().vehicle.mass.text;
    // An edit (as the optimizer would make), then a save over the file.
    useApp.setState({ vehicle: { ...useApp.getState().vehicle, mass: { text: '999', value: 999 } } });
    const now = pickDesign(useApp.getState());
    useApp.getState().markSaved('Base car', modelSnapshot(now), testsSnapshot(now));

    const sn = compareWithBase()!;
    expect(sn.source).toBe('base');
    expect(sn.name).toBe('Base vehicle (Base car)');
    expect(sn.design.vehicle.mass.text).toBe(mass0);
    expect(useSnapshots.getState().shown).toEqual([sn.id]);
    expect(designDifferences(useApp.getState(), sn.design)).toEqual([{ path: 'vehicle › mass', a: '999', b: mass0 }]);
    // Its tests then: the same track, so one row run by both.
    expect(rowsFrom()).toEqual([2]);
    expect(snapshotOrigin(sn)).toMatch(/^the car this started from/);
  });

  it('adding the base again replaces the earlier entry; opening another design makes that the base', () => {
    const d = defaultDesign();
    useApp.getState().applyDesign(d, 'One', null);
    compareWithBase(); compareWithBase();
    expect(useSnapshots.getState().list.filter((x) => x.source === 'base')).toHaveLength(1);
    useApp.getState().applyDesign({ ...d, vehicle: { ...d.vehicle, mass: { text: '123', value: 123 } } }, 'Two', null);
    const sn = compareWithBase()!;
    expect(sn.name).toBe('Base vehicle (Two)');
    expect(sn.design.vehicle.mass.text).toBe('123');
    expect(useSnapshots.getState().list).toHaveLength(1);
  });

  it('a car profile runs on the current tests only, and is listed once', () => {
    useApp.getState().applyDesign({ ...defaultDesign(), tests: [preset('Balanced', 't1')] }, null, null);
    const id = CAR_PROFILES[1]!.id;
    const sn = compareWithProfile(id)!;
    expect(sn.source).toBe('profile');
    expect(sn.name).toBe(CAR_PROFILES[1]!.label);
    expect(sn.design.tests).toEqual([]);
    // (It runs on the current tests: the same track, one row run by both.)
    expect(rowsFrom()).toEqual([2]);
    expect(snapshotOrigin(sn)).toBe('car profile');
    // Picking it again ticks it again rather than adding a copy.
    compareWithProfile(CAR_PROFILES[0]!.id);
    setShown(sn.id, false);
    expect(compareWithProfile(id)!.id).toBe(sn.id);
    expect(useSnapshots.getState().shown).toContain(sn.id);
    expect(useSnapshots.getState().list).toHaveLength(2);
    removeSnapshot(sn.id);
    expect(useSnapshots.getState().shown).not.toContain(sn.id);
    expect(compareWithProfile('no-such')).toBeNull();
  });

  // The user's case: a car optimized, saved, and the page reloaded / the file opened again. The base is saved in the
  // project file (format 59), so it survives that.
  it('the base vehicle is saved in the project file and comes back when the file is opened', () => {
    const d = { ...defaultDesign(), tests: [preset('Balanced', 't1')] };
    useApp.getState().applyDesign(d, null, modelSnapshot(d), testsSnapshot(d));
    const at = useApp.getState().opened!.at;
    useApp.setState({ vehicle: { ...useApp.getState().vehicle, mass: { text: '999', value: 999 } } });
    const file = JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'Optimized', { tests: true, base: useApp.getState().opened })));
    expect(file.formatVersion).toBe(FORMAT_VERSION);
    expect(file.base.vehicle.fields.mass.text).toBe(d.vehicle.mass.text);
    expect(file.base.savedAt).toBe(at);
    expect(file.base.tests).toBeUndefined();

    // A fresh page: something else open, then the saved file opened.
    useApp.getState().applyDesign(defaultDesign(), null, null);
    const r = importProject(file);
    expect(r.design.vehicle.mass.text).toBe('999');
    useApp.getState().applyDesign(r.design, 'Optimized', modelSnapshot(r.design), testsSnapshot(r.design), r.base);
    const sn = compareWithBase()!;
    expect(sn.design.vehicle.mass.text).toBe(d.vehicle.mass.text);
    expect(sn.takenAt).toBe(at);
    expect(sn.design.tests.map((t) => t.id)).toEqual(['t1']);
    // Saved again, the base is still the first one.
    const again = JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'Optimized', { tests: true, base: useApp.getState().opened })));
    expect(again.base.vehicle.fields.mass.text).toBe(d.vehicle.mass.text);
  });

  it('no base is written while the car is unchanged; older files have none', () => {
    const d = defaultDesign();
    const file = JSON.parse(JSON.stringify(serializeProject(d, 'x', { tests: true, base: { design: d, at: 'then' } })));
    expect(file.base).toBeUndefined();
    const old = { ...file, formatVersion: 58 };
    expect(importProject(old).base).toBeUndefined();
  });

  // The user's case (L4n): "if i load the save first and click compare from base they are the same vehicle". Their
  // optimized car was saved before files kept a base: on a fresh page, opening it keeps the page's starting car as the
  // base (as importing it for comparison shows them different), with the opened file's tests.
  it('opening a file without a saved base keeps the base the page started with (File → Import)', async () => {
    // (A format-58 file: from the generic car, as it has no driver's seat — that came in format 60.)
    const start = baseDesign();
    useApp.getState().applyDesign(start, null, modelSnapshot(start), testsSnapshot(start)); // the fresh page
    const optimized = { ...baseDesign(), vehicle: { ...start.vehicle, mass: { text: '412', value: 412 } }, tests: [preset('Balanced', 't1')] };
    const file = { ...JSON.parse(JSON.stringify(serializeProject(optimized, 'Base 10076 to 327', { tests: true }))), formatVersion: 58 };
    expect(file.base).toBeUndefined();
    const { importParts } = await import('../src/app/fileActions');
    await importParts(new File([JSON.stringify(file)], 'Base 10076 to 327.susp.json'), 'all');
    expect(useApp.getState().vehicle.mass.text).toBe('412');
    const sn = compareWithBase()!;
    expect(sn.design.vehicle.mass.text).toBe(start.vehicle.mass.text);
    expect(designDifferences(useApp.getState(), sn.design)).toEqual([{ path: 'vehicle › mass', a: '412', b: start.vehicle.mass.text }]);
    expect(sn.design.tests.map((t) => t.id)).toEqual(['t1']);
    // Saved now, the file carries that base, so it's kept from here on.
    const saved = JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'x', { tests: true, base: useApp.getState().opened })));
    expect(saved.base.vehicle.fields.mass.text).toBe(start.vehicle.mass.text);
    // A new car (File → New) is its own base.
    useApp.getState().applyDesign(optimized, null, null);
    expect(compareWithBase()!.design.vehicle.mass.text).toBe('412');
  });

  it("the default car is the app's starting car, on the current tests", () => {
    useApp.getState().applyDesign({ ...defaultDesign(), tests: [preset('Balanced', 't1')] }, null, null);
    useApp.setState({ vehicle: { ...useApp.getState().vehicle, mass: { text: '999', value: 999 } } });
    const sn = compareWithProfile(DEFAULT_CAR_ID)!;
    expect(sn.name).toBe('Default car');
    expect(sn.design.tests).toEqual([]);
    expect(designDifferences(defaultDesign(), sn.design)).toEqual([]);
    expect(designDifferences(useApp.getState(), sn.design).map((x) => x.path)).toEqual(['vehicle › mass']);
    expect(snapshotOrigin(sn)).toBe("the app's starting car");
  });
});

describe('design differences', () => {
  it('a blank value (NaN) in both designs is not a difference', () => {
    const d = defaultDesign();
    const blank = (x: typeof d) => ({ ...x, corners: Object.fromEntries(Object.entries(x.corners).map(([k, c]) => [k, { ...c, geom: { ...c.geom, scalars: { ...c.geom.scalars, rimWidth: { text: '', value: NaN } } } }])) }) as typeof d;
    expect(designDifferences(blank(d), blank(d))).toEqual([]);
  });
});
