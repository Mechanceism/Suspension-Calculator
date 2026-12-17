// Round 15, Q19 (user: "It would also be nice to be able to move a snapshot to the main file the program is using. Ex: If
// I like a design I'm comparing better I can just move that to the project file. The same warning prompt of save,
// cancel, etc should be prompted in that case"; the base vehicle kept).
import { beforeEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useApp, pickDesign, defaultDesign } from '../src/app/store';
import { serializeProject, importProject } from '../src/app/project';
import { carProfileDesign } from '../src/app/carProfiles';
import { TEST_PRESETS } from '../src/app/tests';
import { useSnapshots, importSnapshot, compareWithProfile, adoptSnapshot, snapshotOrigin, DEFAULT_CAR_ID, type Snapshot } from '../src/app/snapshots';
import { AdoptDialog } from '../src/app/panels/FileMenu';

const geomOf = () => JSON.stringify(useApp.getState().geom);
/** The current design as a file holds it (saved and read back, as Take snapshot keeps it). */
const asFile = () => importProject(JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'Mine', { tests: true })))).design;
/** A project file of another car (the road car's model) with one test of its own. */
const theirs = async (): Promise<Snapshot> => {
  const d = { ...carProfileDesign('road'), tests: [{ ...TEST_PRESETS[0]!.make(), id: 'theirs', name: 'Theirs' }] };
  const file = JSON.stringify(serializeProject(pickDesign({ ...useApp.getState(), ...d } as never), 'Road', { tests: true }));
  return (await importSnapshot(new File([file], 'Road.susp.json')))!;
};

describe('a snapshot made the current design (Q19)', () => {
  beforeEach(() => {
    useApp.getState().applyDesign(defaultDesign(), 'Mine', null);
    useSnapshots.setState({ list: [], shown: [], currentListed: false, order: [] });
  });

  it('model and tests: the project keeps its name and base vehicle; the design it replaced kept in the list', async () => {
    const sn = await theirs();
    const mine = asFile(), base = JSON.stringify(useApp.getState().opened!.design.geom);
    expect(JSON.stringify(sn.design.geom)).not.toBe(geomOf());
    expect(adoptSnapshot(sn.id, 'all')).toBe(true);
    const s = useApp.getState();
    expect(geomOf()).toBe(JSON.stringify(sn.design.geom));
    expect(s.tests.map((t) => t.name)).toEqual(['Theirs']);
    expect(s.fileName).toBe('Mine');
    expect(JSON.stringify(s.opened!.design.geom)).toBe(base);
    // Kept: a snapshot of its own, no file, with the design as it was.
    const kept = useSnapshots.getState().list.find((x) => x.source === 'kept')!;
    expect(kept.name).toBe('Mine');
    expect(kept.fileName).toBe('');
    expect(JSON.stringify(kept.design)).toBe(JSON.stringify(mine));
    expect(snapshotOrigin(kept)).toMatch(/^the design kept when another replaced it/);
    // The snapshot stays; editing the design doesn't change it.
    expect(useSnapshots.getState().list.some((x) => x.id === sn.id)).toBe(true);
    expect(s.geom).not.toBe(sn.design.geom);
    expect(s.notice!.text).toBe('“Road” is now the design being edited (its model and tests); the design it replaced is in the list as “Mine”. Save to keep it in “Mine”.');
  });

  it('model only: your tests kept; not kept as a snapshot when unticked', async () => {
    const sn = await theirs();
    const tests = useApp.getState().tests.map((t) => t.name);
    adoptSnapshot(sn.id, 'model', false);
    expect(geomOf()).toBe(JSON.stringify(sn.design.geom));
    expect(useApp.getState().tests.map((t) => t.name)).toEqual(tests);
    expect(useSnapshots.getState().list.map((x) => x.source)).toEqual(['imported']);
  });

  it('a car profile (no tests of its own): its model only, whatever was asked', () => {
    const sn = compareWithProfile(DEFAULT_CAR_ID)!;
    const tests = useApp.getState().tests.map((t) => t.name);
    adoptSnapshot(sn.id, 'all', false);
    expect(useApp.getState().tests.map((t) => t.name)).toEqual(tests);
  });

  it('the prompt: both choices for a snapshot, model only for a profile; save first, save as, replace, cancel', async () => {
    const html = (sn: Snapshot) => renderToStaticMarkup(createElement(AdoptDialog, { sn, parts: { model: true, tests: false } }));
    const a = html(await theirs());
    expect(a).toContain('Use “Road” as the current design');
    expect(a).toContain('The project keeps its name and its base vehicle. You have unsaved changes there.');
    expect(a).toMatch(/<input type="radio" name="adopt-part" checked=""\/> Model and tests/);
    expect(a).toMatch(/<input type="checkbox" checked=""\/> Keep the current design as a snapshot/);
    for (const b of ['Cancel', 'Save', 'Save as', 'Replace']) expect(a).toContain(`>${b}</button>`);
    const p = html(compareWithProfile(DEFAULT_CAR_ID)!);
    expect(p).toMatch(/<input type="radio" disabled="" name="adopt-part"\/> Model and tests/);
    expect(p).toMatch(/<input type="radio" name="adopt-part" checked=""\/> Model only/);
  });
});
