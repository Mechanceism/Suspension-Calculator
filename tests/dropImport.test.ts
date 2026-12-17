// Round 15, Q20 (user: "allow drag and dropping of the accepted files onto the screen … as if you clicked import. If there
// were multiple … it could list out the options for each file"; "If multiple project files are imported, perhaps
// prompt the user which is the main file or if all/none of the files are for snapshots"; "make the decisions be row by
// row shown next to each file vs a prompt for each").
import { beforeEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useApp, pickDesign, defaultDesign } from '../src/app/store';
import { serializeProject, serializeTests } from '../src/app/project';
import { exportSettingsFile } from '../src/app/settingsFile';
import { TEST_PRESETS } from '../src/app/tests';
import { useSnapshots } from '../src/app/snapshots';
import { dropKind, defaultRows, choose, setMain, mainOf, replacedText, needsSave, applyRows, type DropRow, type DropKind } from '../src/app/dropImport';
import { DropDialog } from '../src/app/panels/DropImport';

// The synthetic MF 6.1 tire file of tir.test.ts.
const TIR = `[MDI_HEADER]
FILE_TYPE                = 'tir'
$ a comment line
[UNITS]
LENGTH                   = 'meter'
FORCE                    = 'newton'
ANGLE                    = 'radians'
[MODEL]
FITTYP                   = 61        $ MF 6.1
[DIMENSION]
UNLOADED_RADIUS          = 0.26
[OPERATING_CONDITIONS]
NOMPRES                  = 100000
[VERTICAL]
FNOMIN                   = 1000
[LONGITUDINAL_COEFFICIENTS]
PCX1 = 1.6
PDX1 = 1.2
PDX2 = -0.1
PKX1 = 25
PEX1 = 0
[LATERAL_COEFFICIENTS]
PCY1 = 1.4
PDY1 = 1.1
PDY2 = -0.1
PDY3 = 5
PEY1 = -0.5
PKY1 = -20
PKY2 = 1.8
PKY4 = 2
PKY6 = 1.0
PVY3 = 0.0
PPY3 = -0.2
[COMBINED]
RBY1 = 10
RCY1 = 1.0
RBX1 = 12
RCX1 = 1.0
`;
const design = () => pickDesign({ ...useApp.getState(), ...defaultDesign(), tests: [{ ...TEST_PRESETS[0]!.make(), id: 't1', name: 'Theirs' }] } as never);
const project = (name: string) => new File([JSON.stringify(serializeProject(design(), name, { tests: true }))], `${name}.susp.json`);
const testsFile = () => new File([JSON.stringify(serializeTests(design(), 'T'))], 'T tests.susp-tests.json');
const settings = () => new File([JSON.stringify(exportSettingsFile())], 'Mine.susp-settings.json');
const tire = (name = 'tire.tir') => new File([TIR], name);
const aeroJson = () => new File([JSON.stringify({ format: 'suspension-aero', version: 1, name: 'cfd', CdA: 0.8, ClA: -2, balance: 0.4, dragHeight: 420 })], 'cfd.json');
const aeroCsv = () => new File(['rhF,rhR,CdA,ClAf,ClAr\n40,50,1,-2,-2\n40,70,1.2,-1.8,-2.2\n60,50,1.1,-1.6,-1.8\n60,70,1.3,-1.4,-2'], 'grid.csv');
const rows = (kinds: DropKind[], onResults = false) => defaultRows(kinds.map((kind, i) => ({ file: new File([''], `${kind}${i}`), kind })), onResults);
const choices = (rs: DropRow[]) => rs.map((r) => r.choice);

describe('dropped files: what each one is (Q20)', () => {
  it('read from what it holds, not its name', async () => {
    const kinds = await Promise.all([project('A'), testsFile(), settings(), tire(), tire('tire.txt'), aeroJson(), aeroCsv(), new File(['hello'], 'notes.txt'), new File(['{"a":1}'], 'other.json')].map(dropKind));
    expect(kinds.map((k) => k.kind)).toEqual(['project', 'tests', 'settings', 'tire', 'tire', 'aero', 'aero', 'unknown', 'unknown']);
    expect(kinds[7]!.why).toMatch(/not a project, tests, settings, tire/);
  });
});

describe('dropped files: each row’s choice (Q20)', () => {
  it('defaults: one project opens; several, or on Results, come in as snapshots; the rest applied', () => {
    expect(choices(rows(['project']))).toEqual(['open']);
    expect(choices(rows(['project'], true))).toEqual(['snapshot']);
    expect(choices(rows(['project', 'project', 'project']))).toEqual(['snapshot', 'snapshot', 'snapshot']);
    expect(choices(rows(['tests', 'settings', 'tire', 'aero', 'unknown']))).toEqual(['tests-add', 'apply', 'both', 'apply', 'skip']);
    // A second file replacing the same thing falls back (the first one dropped wins).
    expect(choices(rows(['tire', 'tire', 'settings', 'settings']))).toEqual(['both', 'skip', 'apply', 'skip']);
  });

  it('two rows never replace the same thing: the other one falls back (a project to a snapshot)', () => {
    let r = rows(['project', 'project', 'tests']);
    r = choose(r, 0, 'open');
    expect(choices(r)).toEqual(['open', 'snapshot', 'tests-add']);
    r = choose(r, 1, 'model');
    expect(choices(r)).toEqual(['snapshot', 'model', 'tests-add']);
    // The model from one file, the tests from another: allowed.
    r = choose(r, 2, 'tests-replace');
    expect(choices(r)).toEqual(['snapshot', 'model', 'tests-replace']);
    // Opening one replaces both: the others fall back.
    r = choose(r, 0, 'open');
    expect(choices(r)).toEqual(['open', 'snapshot', 'tests-add']);
    // Tires: all four vs the front.
    expect(choices(choose(rows(['tire', 'tire']), 1, 'front'))).toEqual(['skip', 'front']);
    expect(choices(choose(choose(rows(['tire', 'tire']), 0, 'rear'), 1, 'front'))).toEqual(['rear', 'front']);
  });

  it('the main file: one opened, the other project files snapshots; none: all of them snapshots', () => {
    let r = rows(['project', 'settings', 'project']);
    expect(mainOf(r)).toBeNull();
    r = setMain(r, 2);
    expect(choices(r)).toEqual(['snapshot', 'apply', 'open']);
    expect(mainOf(r)).toBe(2);
    r = setMain(r, 0);
    expect(choices(r)).toEqual(['open', 'apply', 'snapshot']);
    expect(mainOf(choose(r, 0, 'model'))).toBe(0);
    expect(choices(setMain(r, null))).toEqual(['snapshot', 'apply', 'snapshot']);
  });

  it('what is replaced, in words; Save / Save as only when something unsaved would be', () => {
    expect(replacedText(rows(['project']))).toBe('your model and your tests');
    expect(replacedText(rows(['project'], true))).toBe('');
    expect(replacedText(rows(['tire', 'settings']))).toBe('the tire model of all four tires and your settings');
    expect(replacedText(choose(rows(['project', 'tire']), 1, 'rear'))).toBe('your model, your tests and the rear tire model');
    expect(needsSave(rows(['project']), { model: true, tests: false })).toBe(true);
    expect(needsSave(rows(['project'], true), { model: true, tests: true })).toBe(false);
    expect(needsSave(rows(['tests']), { model: false, tests: true })).toBe(false);
    expect(needsSave(choose(rows(['tests']), 0, 'tests-replace'), { model: false, tests: true })).toBe(true);
    expect(needsSave(rows(['tire']), { model: true, tests: false })).toBe(true);
    expect(needsSave(rows(['settings']), { model: true, tests: true })).toBe(false);
  });
});

describe('dropped files: imported, and the dialog (Q20)', () => {
  beforeEach(() => {
    useApp.getState().applyDesign(defaultDesign(), 'Mine', null);
    useSnapshots.setState({ list: [], shown: [], currentListed: false, order: [] });
  });

  it('the main file opened, the others snapshots, tests added, the unreadable skipped; one notice', async () => {
    const found = await Promise.all([project('Main'), project('Other'), testsFile(), new File(['hello'], 'notes.txt')].map(async (file) => ({ file, ...(await dropKind(file)) })));
    const r = setMain(defaultRows(found, false), 0);
    expect(choices(r)).toEqual(['open', 'snapshot', 'tests-add', 'skip']);
    await applyRows(r);
    const s = useApp.getState();
    expect(s.fileName).toBe('Main');
    expect(s.tests.map((t) => t.name)).toEqual(['Theirs', 'Theirs (2)']);
    expect(useSnapshots.getState().list.map((x) => x.name)).toEqual(['Other']);
    const lines = s.notice!.text.split('\n');
    expect(lines[0]).toMatch(/^Imported “Main” \(model and tests\)/);
    expect(lines[1]).toMatch(/^Imported 1 test\(s\), added after the current tests/);
    expect(lines[2]).toBe('Imported “Other” as a snapshot. Compare it in the Results tab.');
    expect(lines[3]).toBe('Skipped: notes.txt.');
  });

  it('the dialog: a row and a choice per file, the main-file picker with two project files, Save only when needed', () => {
    const html = (r: DropRow[], dirty: boolean) => renderToStaticMarkup(createElement(DropDialog, { rows: r, parts: { model: dirty, tests: dirty }, setRows: () => {} }));
    const two = rows(['project', 'project', 'unknown']);
    const a = html(two, true);
    expect(a).toContain('<h3>Import 3 files</h3>');
    expect(a).toContain('Main file:');
    expect(a).toContain('<option value="" selected="">None — all of them snapshots</option>');
    expect(a.match(/<select value|<select aria-label/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(a).toContain('Skipped');
    expect(a).toContain('Nothing of yours is replaced.');
    expect(a).not.toContain('>Save</button>');
    const opened = html(setMain(two, 1), true);
    expect(opened).toContain('This will replace your model and your tests. You have unsaved changes there.');
    for (const b of ['Cancel', 'Save', 'Save as', 'Import']) expect(opened).toContain(`>${b}</button>`);
    // One project file: no picker.
    expect(html(rows(['project']), false)).not.toContain('Main file:');
  });
});
