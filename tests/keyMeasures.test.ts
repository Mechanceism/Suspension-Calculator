import { describe, expect, it, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { defaultDesign, useApp, type AppState, type HeldDimension } from '../src/app/store';
import { initHeldDimensions, dimensionNow, dimensionLabel, outsideRange } from '../src/app/heldDimensions';
import { buildProblem, buildVehicleProblem, holdsFor, rangesFor } from '../src/app/optimizer';
import { vehicleObjective } from '../src/core/optimize/vehicle';
import { dimCounts } from '../src/app/keyDims';
import { addMeasured, keyMeasures, measuredNow, removeMeasured, setMeasuredBound, setMeasuredChoice, setMeasuredValue } from '../src/app/keyMeasureActions';
import { KeyDimensionsPage } from '../src/app/panels/KeyDimensionsPage';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';

const reset = () => useApp.setState({ ...defaultDesign(), keyDimShown: null, dimViolations: [], measure: [] } as Partial<AppState>);
const st = () => useApp.getState();
const pos = (k: 'ucaFwd' | 'ucaAft') => st().geom.points[k].map((f) => f.value);
const spacing = () => { const a = pos('ucaFwd'), b = pos('ucaAft'); return Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!); };
const dim = (over: Partial<HeldDimension> = {}): HeldDimension => ({ id: 'k', root: 'FL', a: 'ucaFwd', b: 'ucaAft', measure: 'distance', value: 0, travel: 0, ...over });
const ss = (r: number[]) => r.reduce((a, b) => a + b * b, 0);

// Round 9, K4: measured key dimensions (Measure tool / held dimensions → Add as key dimension).
describe('measured key dimensions', () => {
  beforeEach(reset);

  it('Find = kept within its range by the whole-car optimizer, not held', () => {
    const d = defaultDesign();
    const now = dimensionNow(d.geom, dim())!;
    expect(now).toBeGreaterThan(0);
    const withRange = (lo: number, hi: number) => buildVehicleProblem({ ...d, dimensions: [dim({ role: 'find', key: true, lo, hi })] } as unknown as AppState).problem;
    const none = buildVehicleProblem({ ...d, dimensions: [] } as unknown as AppState).problem;
    const inside = withRange(now - 10, now + 10);
    expect(inside.ranges).toEqual([{ root: 'FL', hold: { dimension: expect.objectContaining({ measure: 'distance' }) }, lo: now - 10, hi: now + 10 }]);
    expect(inside.holds).toEqual(none.holds); // (not held)
    const r0 = vehicleObjective(none), rIn = vehicleObjective(inside);
    const x0 = r0.x0;
    const a = r0.residuals(x0)!, b = rIn.residuals(x0)!;
    expect(b.length).toBe(a.length + 1);
    expect(ss(b)).toBeCloseTo(ss(a), 9); // inside: costs nothing
    // Outside (the design 20 mm short of the range): a wall, 1 per 0.01 mm.
    const out = vehicleObjective(withRange(now + 20, now + 30)).residuals(x0)!;
    expect(ss(out) - ss(a)).toBeCloseTo((20 / 1e-2) ** 2, -2);
    // Bounds given the wrong way round still work.
    expect(ss(vehicleObjective(withRange(now + 10, now - 10)).residuals(x0)!)).toBeCloseTo(ss(a), 9);
  });

  it('the corner optimizer gets it as a range; Not sure is neither held nor kept', () => {
    const d = defaultDesign();
    const s = { ...d, optimizer: {}, dimensions: [dim({ id: 'f', role: 'find', lo: 100, hi: 200 }), dim({ id: 'w', a: 'lcaFwd', b: 'lcaAft', role: 'watch' }), dim({ id: 'h', a: 'trInner', b: 'trOuter', value: 340, travel: null })] } as unknown as AppState;
    expect(holdsFor(s, 'FL').filter((h) => 'dimension' in h).map((h) => ('dimension' in h ? h.dimension.a : ''))).toEqual(['trInner']);
    expect(rangesFor(s, 'FL')).toEqual([{ hold: { dimension: expect.objectContaining({ a: 'ucaFwd' }) }, lo: 100, hi: 200 }]);
    expect(buildProblem(s).problem.ranges).toContainEqual({ hold: { dimension: expect.objectContaining({ a: 'ucaFwd' }) }, lo: 100, hi: 200 });
    // A Find one with no range is skipped.
    expect(rangesFor({ ...s, dimensions: [dim({ role: 'find' })] } as AppState, 'FL')).toEqual([]);
  });

  it("the held-dimension enforcer leaves Find / Not sure ones alone", () => {
    initHeldDimensions();
    const d0 = spacing();
    st().holdDimension({ root: 'FL', a: 'ucaFwd', b: 'ucaAft', measure: 'distance', value: d0, travel: 0, role: 'find', key: true, lo: d0 - 5, hi: d0 + 5 });
    const z = pos('ucaFwd')[2]!;
    st().setPoint('ucaFwd', 2, String(z + 20));
    expect(spacing()).not.toBeCloseTo(d0, 1); // nothing pulled the other pivot along
    expect(st().dimViolations).toEqual([]);
    // Outside its range now: shown, not enforced.
    const f = st().dimensions[0]!;
    expect(outsideRange(f, measuredNow(st(), f))).toBe(true);
  });

  it('add, choose Known / Find / Not sure, type a value, remove', () => {
    initHeldDimensions();
    const d0 = spacing();
    const id = addMeasured('FL', 'ucaFwd', 'ucaAft', 'distance')!;
    let d = st().dimensions.find((x) => x.id === id)!;
    expect(d).toMatchObject({ role: 'find', key: true, travel: 0 });
    expect(d.lo).toBeCloseTo(d0 - 10, 1);
    expect(d.hi).toBeCloseTo(d0 + 10, 1);
    expect(keyMeasures(st()).length).toBe(1);
    expect(dimCounts(st())).toMatchObject({ find: 1, known: 0, estimated: 0 });
    // Adding it again (from the Measure tool or Locks) keeps the one entry.
    expect(addMeasured('FL', 'ucaAft', 'ucaFwd', 'distance')).toBe(id);
    setMeasuredBound(id, 'hi', d0 + 30);
    expect(st().dimensions[0]!.hi).toBe(d0 + 30);
    // Type a value: the points move (the second point), the range stays.
    expect(setMeasuredValue(id, d0 + 15)).toBe(true);
    expect(spacing()).toBeCloseTo(d0 + 15, 1);
    // Known: held at its value now; the enforcer keeps it.
    setMeasuredChoice(id, 'known');
    d = st().dimensions[0]!;
    expect(d.role).toBeUndefined();
    expect(d.value).toBeCloseTo(d0 + 15, 2);
    expect(dimCounts(st())).toMatchObject({ known: 1, find: 0 });
    expect(holdsFor(st(), 'FL').some((h) => 'dimension' in h)).toBe(true);
    const z = pos('ucaFwd')[2]!;
    st().setPoint('ucaFwd', 2, String(z + 10));
    expect(spacing()).toBeCloseTo(d0 + 15, 2);
    // Typing a Known one's value holds the new one.
    setMeasuredValue(id, d0 + 5);
    expect(st().dimensions[0]!.value).toBe(d0 + 5);
    expect(spacing()).toBeCloseTo(d0 + 5, 1);
    // Find again keeps its range.
    setMeasuredChoice(id, 'find');
    expect(st().dimensions[0]).toMatchObject({ role: 'find', hi: d0 + 30 });
    // Not sure: shown only.
    setMeasuredChoice(id, 'unsure');
    expect(st().dimensions[0]!.role).toBe('watch');
    expect(dimCounts(st())).toMatchObject({ estimated: 1 });
    expect(holdsFor(st(), 'FL').some((h) => 'dimension' in h)).toBe(false);
    // Removing a Not sure one drops it; a Known one stays held (Locks), off the page.
    removeMeasured(id);
    expect(st().dimensions).toEqual([]);
    const id2 = addMeasured('FL', 'ucaFwd', 'ucaAft', 'distance')!;
    setMeasuredChoice(id2, 'known');
    removeMeasured(id2);
    expect(st().dimensions.length).toBe(1);
    expect(st().dimensions[0]!.key).toBeUndefined();
    expect(keyMeasures(st())).toEqual([]);
  });

  it('a held dimension added as a key one stays on the page when held again', () => {
    st().holdDimension({ root: 'FL', a: 'trInner', b: 'trOuter', measure: 'distance', value: 340, travel: null });
    const id = st().dimensions[0]!.id;
    st().updateDimension(id, { key: true });
    expect(dimCounts(st())).toMatchObject({ known: 1 });
    // (The Measure tool's 🔓 replaces the entry: still a key dimension.)
    st().holdDimension({ root: 'FL', a: 'trOuter', b: 'trInner', measure: 'distance', value: 341, travel: null });
    expect(st().dimensions).toEqual([expect.objectContaining({ value: 341, key: true })]);
    expect(st().dimensions[0]!.role).toBeUndefined();
  });

  it('is saved with the project (format 58+); older files read every one as held', () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(58);
    const d = defaultDesign();
    d.dimensions = [dim({ id: 'a', role: 'find', key: true, lo: 100, hi: 120 }), dim({ id: 'b', a: 'lcaFwd', b: 'lcaAft', role: 'watch', key: true }), dim({ id: 'c', a: 'trInner', b: 'trOuter', value: 340, travel: null })];
    const f = JSON.parse(JSON.stringify(serializeProject(d, 'K4')));
    const r = importProject(f);
    expect(r.warnings).toEqual([]);
    expect(r.design.dimensions.map(({ id: _id, ...rest }) => rest)).toEqual(d.dimensions.map(({ id: _id, ...rest }) => rest));
    // Format 57: no roles — all held, none on the page.
    const old = { ...f, formatVersion: 57, dimensions: f.dimensions.map(({ role: _r, key: _k, lo: _l, hi: _h, ...x }: Record<string, unknown>) => x) };
    const r2 = importProject(old);
    expect(r2.design.dimensions.every((x) => !x.role && !x.key)).toBe(true);
    // A Find one without a range reads as Not sure (nothing to keep it within; not held either).
    const broken = { ...f, dimensions: [{ ...f.dimensions[0], lo: undefined, hi: undefined }] };
    expect(importProject(JSON.parse(JSON.stringify(broken))).design.dimensions[0]!.role).toBe('watch');
  });

  it('the Key dimensions page lists them under Measured', () => {
    const empty = renderToStaticMarkup(createElement(KeyDimensionsPage, { model: null }));
    expect(empty).toContain('Measured (0)');
    const id = addMeasured('FL', 'ucaFwd', 'ucaAft', 'distance')!;
    const d = st().dimensions.find((x) => x.id === id)!;
    const html = renderToStaticMarkup(createElement(KeyDimensionsPage, { model: null }));
    expect(html).toContain('Measured (1)');
    expect(html).toContain(`data-kd-measured="${id}"`);
    expect(html).toContain(dimensionLabel(d));
    expect(html).toContain('range');
    expect(html).toMatch(/1<\/b> to find/);
  });
});
