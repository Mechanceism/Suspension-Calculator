import { answerAsk, useAsk } from '../src/app/ask';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { defaultDesign, useApp, pickDesign, type AppState } from '../src/app/store';
import { modelSnapshot } from '../src/app/project';
import { CAR_PROFILES, carProfileDesign } from '../src/app/carProfiles';
import { useWizard } from '../src/app/panels/SetupWizard';
import { useStartChoice, openStartChoice, startWith, startsWithChoice, exploreDesign } from '../src/app/startChoice';
import { StartChoice, StartChoiceWindow } from '../src/app/panels/StartChoice';

const reset = () => {
  useApp.setState({ ...defaultDesign(), workspace: 'corner', vehicleTab: 'vehicle', fileName: null, notice: null } as Partial<AppState>);
  useWizard.setState({ open: false, step: 0 });
  useStartChoice.setState({ open: false, startup: false });
};
const st = () => useApp.getState();
const g = globalThis as { window?: unknown };

// Round 9, K5: the starting choice (File → New… and an untitled app start).
describe('starting choice', () => {
  beforeEach(reset);
  afterEach(() => { delete g.window; });

  it('opens at start only untitled, with no address options and the preference on', () => {
    expect(startsWithChoice('', null, true)).toBe(true);
    expect(startsWithChoice('?', null, true)).toBe(true);
    expect(startsWithChoice('?preset=A', null, true)).toBe(false);
    expect(startsWithChoice('', 'My car', true)).toBe(false);
    expect(startsWithChoice('', null, false)).toBe(false);
  });

  it('Design a car: a fresh default layout on the Key dimensions page', async () => {
    useApp.setState({ fileName: 'Old', tests: [{ id: 't' } as never] });
    openStartChoice();
    expect(await startWith('design', false)).toBe(true);
    expect(st().workspace).toBe('vehicle');
    expect(st().vehicleTab).toBe('keydims');
    expect(st().fileName).toBeNull();
    expect(st().tests).toEqual([]);
    expect(modelSnapshot(pickDesign(st()))).toBe(modelSnapshot(defaultDesign()));
    expect(st().savedSnapshot).toBe(modelSnapshot(defaultDesign())); // nothing to lose yet
    expect(useStartChoice.getState().open).toBe(false);
    expect(useWizard.getState().open).toBe(false);
  });

  it('Model my car: a fresh default layout and the setup wizard at its first step', async () => {
    useApp.setState({ workspace: 'tests' });
    openStartChoice(true);
    expect(await startWith('model', false)).toBe(true);
    expect(useWizard.getState()).toEqual({ open: true, step: 0 });
    expect(st().workspace).toBe('corner');
    expect(useStartChoice.getState().open).toBe(false);
  });

  it('Just explore: the chosen car profile with nothing locked', async () => {
    const id = CAR_PROFILES.find((c) => c.id === 'fsae')!.id;
    // (a profile on its own locks what it set)
    expect(Object.keys(carProfileDesign(id).locks).length).toBeGreaterThan(0);
    expect(exploreDesign(id).locks).toEqual({});
    expect(exploreDesign(id).wizardLocks).toEqual({});
    expect(await startWith('explore', false, id)).toBe(true);
    expect(st().locks).toEqual({});
    expect(st().wizardLocks).toEqual({});
    expect(modelSnapshot(pickDesign(st()))).toBe(modelSnapshot(exploreDesign(id)));
    expect(st().notice?.text).toContain(CAR_PROFILES.find((c) => c.id === id)!.label);
    expect(await startWith('explore', false, 'no such car')).toBe(false);
  });

  it('asks before discarding unsaved changes; No keeps the project and the window', async () => {
    useApp.setState({ fileName: 'Mine', workspace: 'tests' });
    openStartChoice();
    const no = startWith('design', { model: true, tests: false });
    expect(useAsk.getState().list[0]).toMatchObject({ danger: true });
    expect(useAsk.getState().list[0]!.title).toContain('the model');
    answerAsk(null);
    expect(await no).toBe(false);
    expect(st().fileName).toBe('Mine');
    expect(st().workspace).toBe('tests');
    expect(useStartChoice.getState().open).toBe(true);
    const yes = startWith('design', { model: true, tests: false });
    answerAsk('');
    expect(await yes).toBe(true);
    expect(useAsk.getState().list).toEqual([]);
    expect(st().fileName).toBeNull();
  });

  it('renders the three paths, the car list and the start-up preference', () => {
    expect(renderToStaticMarkup(createElement(StartChoice))).toBe(''); // (closed)
    const html = renderToStaticMarkup(createElement(StartChoiceWindow, { startup: true }));
    for (const t of ['Design a car', 'Model my car', 'Just explore', 'Show this when the app opens', 'Keep the sample layout']) expect(html).toContain(t);
    for (const c of CAR_PROFILES) expect(html).toContain(`>${c.label}</option>`);
    expect(renderToStaticMarkup(createElement(StartChoiceWindow, { startup: false }))).toContain('>Cancel<');
  });
});
