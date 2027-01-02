// Round 12, N6 (user): "I know the model and tests are saved, but are the optimize goals also saved somewhere?" — the
// goals were; the loop's own settings (Optimize tab) were kept only in the browser. Now saved with the project.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign } from '../src/app/store';
import { serializeProject, importProject, modelSnapshot, FORMAT_VERSION } from '../src/app/project';
import { initHistory, resetHistory, undo, redo } from '../src/app/history';
import { useLoop, setMaxWiden, setMinStep, setDriveTries, setRateSettings, setSizeBrakes, setSearchMoves, setSearchBatch, setRateBatch, setGoalRate, setFlatStop, setLearnPool, setScreenFull, setWideFull, setGrowEnds, setStarts, loopSettingsOf } from '../src/app/testOptimize';

const inUse = () => loopSettingsOf(useLoop.getState());

describe('the optimize loop’s settings, saved with the project (N6)', () => {
  beforeEach(() => {
    useLoop.setState({ maxWiden: 5, minStep: 0.25, driveTries: 16, sizeBrakes: false, searchMoves: 'both', searchBatch: 12, rateBatch: 12, rates: { springs: true, dampers: true, knees: true, bars: true, spread: 2.5, budget: 30, withLoop: true } });
    useApp.getState().applyDesign(defaultDesign(), 'Mine', null);
  });

  it('a setting changed is an unsaved change; saved, and put back in use when the file is opened', () => {
    const before = modelSnapshot(pickDesign(useApp.getState()));
    setMaxWiden(10); setMinStep(0.0625); setDriveTries(32); setRateSettings({ dampers: false, knees: false, budget: 60 }); setSizeBrakes(true); setSearchMoves('assemblies'); setSearchBatch(24); setRateBatch(4); setGoalRate(2); setFlatStop(0); setLearnPool(5); setScreenFull(2); setWideFull(12); setGrowEnds(70); setStarts(3);
    expect(modelSnapshot(pickDesign(useApp.getState()))).not.toBe(before);
    const saved = inUse();
    expect(saved).toEqual({ maxWiden: 10, minStep: 0.0625, driveTries: 32, sizeBrakes: true, searchMoves: 'assemblies', searchBatch: 24, rateBatch: 4, goalRate: 2, flatStop: 0, learnPool: 5, screenFull: 2, wideFull: 12, growEnds: 70, starts: 3, rates: { springs: true, dampers: false, knees: false, bars: true, spread: 2.5, budget: 60, withLoop: true } });
    const file = JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'P')));
    expect(file.formatVersion).toBe(FORMAT_VERSION);
    expect(file.vehicleOptimizer.loop).toEqual(saved);
    // Other settings in use (another project), then the file opened: its settings in use again.
    useApp.getState().applyDesign(defaultDesign(), 'Other', null);
    useLoop.setState({ maxWiden: 1, minStep: 0.5, driveTries: 0, sizeBrakes: false, searchMoves: 'points', searchBatch: 6, rateBatch: 1, goalRate: 1, flatStop: 0.5, learnPool: 3, screenFull: 0, wideFull: 0, growEnds: 0, starts: 1 });
    const r = importProject(file);
    expect(r.warnings).toEqual([]);
    useApp.getState().applyDesign(r.design, r.name, null);
    expect(inUse()).toEqual(saved);
    // …and saved again the same (no unsaved change from opening it).
    expect(modelSnapshot(pickDesign(useApp.getState()))).toBe(modelSnapshot(r.design));
  });

  it('undo / redo put a setting back and forward — from a project that had none of its own too', () => {
    initHistory();
    // A design without its own (a new project): the ones in use are written into it, with no unsaved change.
    const fresh = defaultDesign();
    expect(fresh.vehicleOptimizer.loop).toBeUndefined();
    useApp.getState().applyDesign(fresh, 'New', null);
    resetHistory(); // (as opening a project does)
    expect(useApp.getState().vehicleOptimizer.loop).toEqual(inUse());
    expect(modelSnapshot(pickDesign(useApp.getState()))).toBe(modelSnapshot(fresh));
    setDriveTries(64);
    expect(useLoop.getState().driveTries).toBe(64);
    undo();
    expect(useLoop.getState().driveTries).toBe(16);
    redo();
    expect(useLoop.getState().driveTries).toBe(64);
  });

  it('a file saved before (format 61): no loop settings — the ones in use stay, and a save writes them', () => {
    const file = JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'Old')));
    delete file.vehicleOptimizer.loop;
    file.formatVersion = 61;
    useLoop.setState({ maxWiden: 3, driveTries: 8 });
    const r = importProject(file);
    expect(r.design.vehicleOptimizer.loop).toBeUndefined();
    useApp.getState().applyDesign(r.design, r.name, null);
    expect(inUse()).toMatchObject({ maxWiden: 3, driveTries: 8 });
    expect(serializeProject(r.design, 'Old').vehicleOptimizer.loop).toMatchObject({ maxWiden: 3, driveTries: 8 });
  });

  it('round 19: the search plan decides the result — a file from before it (format 73) gets 12 and 12, not the ones in use', () => {
    const file = JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'Before')));
    delete file.vehicleOptimizer.loop.searchBatch;
    delete file.vehicleOptimizer.loop.rateBatch;
    file.formatVersion = 73;
    useLoop.setState({ searchBatch: 4, rateBatch: 2 });
    const r = importProject(file);
    expect(r.warnings).toContain('Upgraded from file format 73 to 74.');
    useApp.getState().applyDesign(r.design, r.name, null);
    expect(inUse()).toMatchObject({ searchBatch: 12, rateBatch: 12 });
    // A size off the menu (from another version's file) is kept: it decides what the optimizer tries.
    const odd = JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'Odd plan')));
    odd.vehicleOptimizer.loop.searchBatch = 10;
    useApp.getState().applyDesign(importProject(odd).design, 'Odd plan', null);
    expect(useLoop.getState().searchBatch).toBe(10);
  });

  it('a value that doesn’t read is left as in use; one off the menu’s choices too', () => {
    useLoop.setState({ maxWiden: 4, minStep: 0.125 });
    const file = JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'Odd')));
    file.vehicleOptimizer.loop = { maxWiden: 'lots', minStep: 0.3, driveTries: 8, sizeBrakes: true, searchMoves: 'sideways', rates: { springs: false } };
    const r = importProject(file);
    useApp.getState().applyDesign(r.design, r.name, null);
    expect(inUse()).toMatchObject({ maxWiden: 4, minStep: 0.125, driveTries: 8, sizeBrakes: true, searchMoves: 'both' });
    expect(inUse().rates).toMatchObject({ springs: false, dampers: true, knees: true, budget: 30 });
  });
});
