import { describe, expect, it, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { defaultDesign, useApp, pickDesign, type AppState, type DesignState } from '../src/app/store';
import { closeWindow, useWindows, winShown } from '../src/app/windows/windowStore';
import { USE_CASE_DIMS, allDims, dimCounts, dimLockKey, dimRangeKey, dimState, framePointKeys, isAdded, DIM_MEASURE } from '../src/app/keyDims';
import { addDim, applySuggestions, chooseDim, removeDim, showDim } from '../src/app/keyDimActions';
import { KeyDimensionsPage, lookOf } from '../src/app/panels/KeyDimensionsPage';
import { useVehicleRun, requestVehicleRun } from '../src/app/panels/OptimizePanel';
import { useOptimizeMenu } from '../src/app/optimizeMenuStore';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';
import { KEY_DIMS } from '../src/core/optimize/keyDims';

const reset = () => useApp.setState({ ...defaultDesign(), keyDimShown: null, vehOptUndo: null } as Partial<AppState>);
const st = () => useApp.getState();

// Round 9, K3: the Key dimensions page.
describe('Key dimensions page', () => {
  beforeEach(reset);

  it('lists every dimension the car offers, none added at first', () => {
    // The default car: one design for all four corners — its frame widths and track, then the whole car's.
    expect(allDims(st()).map((x) => x.key)).toEqual(['FL.dim.frameLower', 'FL.dim.frameUpper', 'FL.dim.track', 'FL.dim.wheelbase', 'FL.dim.groundClearance']);
    expect(dimCounts(st())).toEqual({ known: 0, find: 0, estimated: 0, linked: 0, notAdded: 5 });
    expect(lookOf(st(), 'FL', 'track')).toBe('off');
  });

  it('adds as Not sure (estimated), and a chosen state keeps it listed', () => {
    addDim('FL', 'track');
    expect(isAdded(st(), 'FL', 'track')).toBe(true);
    expect(dimState(st(), 'FL', 'track')).toBe('unsure');
    expect(lookOf(st(), 'FL', 'track')).toBe('est');
    // Choosing Known or Find adds it too (from the Locks rows as well), and going back to Not sure keeps it.
    chooseDim('FL', 'wheelbase', 'known');
    expect(st().keyDims).toContain(dimRangeKey('FL', 'wheelbase'));
    chooseDim('FL', 'frameLower', 'find');
    expect(dimCounts(st())).toEqual({ known: 1, find: 1, estimated: 1, linked: 0, notAdded: 2 });
    chooseDim('FL', 'wheelbase', 'unsure');
    expect(lookOf(st(), 'FL', 'wheelbase')).toBe('est');
    chooseDim('FL', 'frameUpper', 'same');
    expect(dimCounts(st()).linked).toBe(1);
    // The page keeps no copy: Known is the lock, Find the range.
    chooseDim('FL', 'track', 'known');
    expect(st().locks[dimLockKey('FL', 'track')]).toBe(true);
    expect(st().vehicleOptimizer.ranges[dimRangeKey('FL', 'frameLower')]).toBeDefined();
  });

  it('removing drops it from the list, its lock, range and link', () => {
    chooseDim('FL', 'track', 'known');
    chooseDim('FL', 'frameUpper', 'offset');
    showDim(dimRangeKey('FL', 'track'));
    expect(st().keyDimShown).toBe('FL.dim.track');
    removeDim('FL', 'track');
    removeDim('FL', 'frameUpper');
    expect(st().locks[dimLockKey('FL', 'track')]).toBeUndefined();
    expect(st().frameLinks.FL).toBeUndefined();
    expect(st().keyDims).toEqual([]);
    expect(st().keyDimShown).toBeNull();
    expect(dimCounts(st()).notAdded).toBe(5);
  });

  it('shows one dimension in 3D at a time; again hides it', () => {
    showDim('FL.dim.track');
    showDim('FL.dim.wheelbase');
    expect(st().keyDimShown).toBe('FL.dim.wheelbase');
    showDim('FL.dim.wheelbase');
    expect(st().keyDimShown).toBeNull();
    expect(framePointKeys(st(), 'FL', 'frameLower')).toEqual(['lcaFwd', 'lcaAft']);
    expect(framePointKeys(st(), 'FL', 'track')).toEqual([]);
  });

  it('applies a use case’s suggestions', () => {
    const n = applySuggestions('road');
    expect(n).toBe(5);
    for (const d of ['wheelbase', 'track', 'groundClearance'] as const) expect(dimState(st(), 'FL', d)).toBe('known');
    for (const d of ['frameLower', 'frameUpper'] as const) expect(dimState(st(), 'FL', d)).toBe('find');
    expect(st().rideHeight.on).toBe(true); // ground clearance Known holds a set ride height
    expect(applySuggestions('road')).toBe(0);
    // Every use case suggests only dimensions the app has, each with a reason; every dimension says how to measure it.
    for (const list of Object.values(USE_CASE_DIMS)) for (const sg of list) { expect(KEY_DIMS).toContain(sg.d); expect(sg.why.length).toBeGreaterThan(10); }
    for (const d of KEY_DIMS) expect(DIM_MEASURE[d].length).toBeGreaterThan(20);
  });

  it('draws and lists the dimensions, with the status line and Find the best design', () => {
    chooseDim('FL', 'wheelbase', 'known');
    chooseDim('FL', 'frameLower', 'find');
    addDim('FL', 'track');
    const html = renderToStaticMarkup(createElement(KeyDimensionsPage, { model: null }));
    expect(html).toContain('<b>1</b> known');
    expect(html).toContain('to find');
    expect(html).toContain('Front view');
    expect(html).toContain('Side view');
    expect(html).toMatch(/class="kd-dim known[^"]*" data-kd="FL.dim.wheelbase"/);
    expect(html).toMatch(/class="kd-dim find[^"]*" data-kd="FL.dim.frameLower"/);
    expect(html).toMatch(/class="kd-dim est[^"]*" data-kd="FL.dim.track"/);
    expect(html).toMatch(/class="kd-dim off[^"]*" data-kd="FL.dim.frameUpper"/);
    expect(html).toContain('data-kd-item="FL.dim.track"');
    expect(html).toContain('data-kd-add="FL.dim.frameUpper"');
    expect(html).toContain('Find the best design');
    expect(html).toContain('How to measure');
    expect(html).toContain('Show in 3D');
  });

  it('Find the best design asks the Whole car optimizer to run', () => {
    useOptimizeMenu.setState({ tab: 'corner' });
    requestVehicleRun();
    expect(useVehicleRun.getState().startRequested).toBe(true);
    expect(useOptimizeMenu.getState()).toMatchObject({ tab: 'vehicle' });
    expect(winShown(useWindows.getState(), 'optimize')).toBe(true);
    useVehicleRun.setState({ startRequested: false });
    closeWindow('optimize');
  });

  it('saves and loads the added dimensions (format 57)', () => {
    addDim('FL', 'track');
    chooseDim('FL', 'wheelbase', 'known');
    const d = pickDesign(st()) as DesignState;
    const file = JSON.parse(JSON.stringify(serializeProject(d, 'K3')));
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(57);
    expect(importProject(file).design.keyDims).toEqual(['FL.dim.track', 'FL.dim.wheelbase']);
    const old = { ...file, formatVersion: 56, keyDims: undefined };
    expect(importProject(old).design.keyDims).toEqual([]);
    expect(importProject({ ...file, keyDims: ['FL.dim.track', 'XX.dim.track', 'FL.dim.nope', 3] }).design.keyDims).toEqual(['FL.dim.track']);
  });
});
