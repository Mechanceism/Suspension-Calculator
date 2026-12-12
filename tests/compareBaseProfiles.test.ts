// Round 10, L4l: the Results tab compares with the base vehicle (the design as opened) and the car profiles too,
// not only with snapshots taken or imported.
import { describe, it, expect, beforeEach } from 'vitest';
import { useApp, pickDesign, defaultDesign } from '../src/app/store';
import { useSnapshots, compareWithBase, compareWithProfile, snapshotOrigin, removeSnapshot } from '../src/app/snapshots';
import { CAR_PROFILES } from '../src/app/carProfiles';
import { compareTests, designDifferences } from '../src/app/compare';
import { modelSnapshot, testsSnapshot } from '../src/app/project';
import { TEST_PRESETS } from '../src/app/tests';

const preset = (label: string, id: string) => ({ ...TEST_PRESETS.find((x) => x.label.startsWith(label))!.make(), id });

describe('compare with the base vehicle and car profiles (L4l)', () => {
  beforeEach(() => { useSnapshots.setState({ list: [], activeId: null }); });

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
    expect(useSnapshots.getState().activeId).toBe(sn.id);
    expect(designDifferences(useApp.getState(), sn.design)).toEqual([{ path: 'vehicle › mass', a: '999', b: mass0 }]);
    // Its tests then: the same track, so one row run by both.
    expect(compareTests(useApp.getState().tests, sn.design.tests).map((r) => r.from)).toEqual(['both']);
    expect(snapshotOrigin(sn)).toMatch(/^as opened/);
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
    expect(compareTests(useApp.getState().tests, sn.design.tests).map((r) => r.from)).toEqual(['A']);
    expect(snapshotOrigin(sn)).toBe('car profile');
    // Picking it again makes it the compared one rather than adding a copy.
    compareWithProfile(CAR_PROFILES[0]!.id);
    expect(compareWithProfile(id)!.id).toBe(sn.id);
    expect(useSnapshots.getState().activeId).toBe(sn.id);
    expect(useSnapshots.getState().list).toHaveLength(2);
    removeSnapshot(sn.id);
    expect(compareWithProfile('no-such')).toBeNull();
  });
});
