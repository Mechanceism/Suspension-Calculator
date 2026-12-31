import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { VehicleSidebar } from '../src/app/panels/VehiclePanels';
import { LeftSidebar } from '../src/app/panels/LeftSidebar';
import { useApp } from '../src/app/store';
import { shown } from './shown';
import type { CornerTopic, VehicleTopic } from '../src/app/topics';

// Round 38, step 3: one topic at a time.
const car = (vehicleTab: VehicleTopic) => { shown(useApp, { vehicleTab }); return renderToStaticMarkup(createElement(VehicleSidebar, { model: null, corner: null })); };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const noModel = { current: null, sweep: [], error: null } as any;
const corner = (leftTab: CornerTopic) => { shown(useApp, { leftTab }); return renderToStaticMarkup(createElement(LeftSidebar, { model: noModel })); };

// Round 8: the Inputs tabs, less cluttered.
describe('Whole car → Inputs', () => {
  it('has no Corners section (J1: the Corner page has the corner box)', () => {
    const h = car('vehicle');
    expect(h).toContain('<h2>Vehicle</h2>');
    expect(h).not.toContain('title="Corners"');
    expect(h).not.toContain('Front left / right same dimensions');
  });
});

describe('the Optimize window beside the inputs (J2; round 38: a window)', () => {
  it('opens over the view, clear of the inputs however wide they are, as Strength does', async () => {
    const { boxesOf, defaultLayout, openWin, resizeSplit, stackWith } = await import('../src/app/windows/layout');
    const page = { x: 0, y: 40, w: 1920, h: 1040 };
    for (const by of [0, 120]) {
      const l0 = defaultLayout();
      const first = boxesOf(l0.tree, page).splits.find((s) => s.path.length === 0 && s.i === 0)!;
      const l = resizeSplit(l0, first.path, first.i, by, first.px);
      const rect = (id: 'inputs' | 'view' | 'results') => boxesOf(l.tree, page).tiles.find((t) => t.tabs.includes(id))!.rect;
      expect(stackWith(l.tree, 'inputs')).toBeTruthy();
      for (const id of ['optimize', 'strength'] as const) {
        const r = openWin(l, id, { w: 1920, h: 1080 }, rect('view')).floats[id]!.rect;
        expect(r.x).toBeGreaterThanOrEqual(rect('inputs').x + rect('inputs').w);
        expect(r.x + r.w).toBeLessThanOrEqual(rect('results').x);
      }
    }
  });
});

// T9 (the user: "Strengths dropdown really should be a section in the design left window").
describe('Part strengths, a topic of the Design inputs', () => {
  it('One corner: that corner’s parts alone; Whole car: every group', () => {
    const one = corner('strength'), all = car('strength'), groups = (h: string) => (h.match(/<table class="opt-table strength-table"/g) ?? []).length;
    expect(one).toContain('Part strengths'); expect(groups(one)).toBe(1); expect(one).toContain('upper ball joint');
    expect(groups(all)).toBeGreaterThan(1);
  });
  it('Edit… goes to it in Design, and opens the window elsewhere', async () => {
    const { openStrength } = await import('../src/app/openStrength');
    const { useWindows, whereIs, closeWindow } = await import('../src/app/windows/windowStore');
    useApp.setState({ workspace: 'corner', leftTab: 'spring' }); openStrength();
    expect(useApp.getState().leftTab).toBe('strength');
    useApp.setState({ workspace: 'vehicle', vehicleTab: 'aero' }); openStrength();
    expect(useApp.getState().vehicleTab).toBe('strength');
    expect(whereIs(useWindows.getState(), 'strength')).toBe('closed');
    useApp.setState({ workspace: 'tests' }); openStrength();
    expect(whereIs(useWindows.getState(), 'strength')).not.toBe('closed');
    closeWindow('strength');
  });
  it('picking a part leaves it open (its rows are marked), where other topics give way to the Inspector', () => {
    useApp.setState({ workspace: 'corner', leftTab: 'strength', selection: null });
    useApp.getState().select({ kind: 'component', id: 'uca' });
    expect(useApp.getState().leftTab).toBe('strength');
    useApp.setState({ leftTab: 'tire' });
    useApp.getState().select({ kind: 'component', id: 'lca' });
    expect(useApp.getState().leftTab).toBe('inspector');
  });
});

describe('Inputs declutter (J3)', () => {
  it('Whole car → Inputs: the key values first, the rarely changed ones under More…, each topic with a summary', async () => {
    const h = car('vehicle');
    const more = /<details class="more"><summary>More…[^<]*<\/summary>([\s\S]*?)<\/details>/.exec(h);
    expect(more).not.toBeNull();
    for (const label of ['Body roll inertia', 'Tire damping', 'Rolling resistance']) {
      expect(more![1]).toContain(label);
    }
    // Mass and the CG stay in view, before More….
    expect(h.indexOf('Total mass')).toBeGreaterThan(-1);
    expect(h.indexOf('Total mass')).toBeLessThan(more!.index);
    // Static corner weights are a result now; the preload setting stays (with the ride height).
    expect(h).not.toContain('Static corner weights');
    expect(h).not.toContain('Set spring preload');
    expect(car('ride')).toContain('Set spring preload per corner for design ride height');
    // Shared components: what is set, beside the title.
    expect(car('shared')).toMatch(/<h2>Shared components \(per axle\)<\/h2>[\s\S]*?<span class="topic-note">[\s\S]*?Front: [^<]*· Rear: /);
  });

  it('the static corner weights are in the Vehicle results', async () => {
    const { StaticWeights } = await import('../src/app/panels/VehiclePanels');
    const h = renderToStaticMarkup(createElement(StaticWeights, { loads: { FL: 3000, FR: 3000, RL: 2000, RR: 2000 } }));
    expect(h).toContain('Static corner weights (from CG)');
    expect(h).toContain('Front 60.0%');
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('src/app/panels/VehiclePanels.tsx', 'utf8');
    const results = src.slice(src.indexOf('export function VehicleResults'));
    expect(results.slice(0, results.indexOf('\n}\n'))).toContain('<StaticWeights loads={model.staticLoads} />');
  });

  it('One corner → Hardpoints: the known dimensions first and the X/Y/Z table under More…', () => {
    const h = corner('hardpoints');
    expect(h).toMatch(/<h2>Hardpoints<\/h2>[\s\S]*?<span class="topic-note">[^<]*camber/);
    const more = h.search(/<details class="more" id="corner-point-table"><summary>(<[^>]+>)*All point coordinates \(X \/ Y \/ Z\)…/);
    expect(more).toBeGreaterThan(-1);
    expect(h.indexOf('Upper arm length')).toBeGreaterThan(-1);
    expect(h.indexOf('Upper arm length')).toBeLessThan(more);
    expect(h.indexOf('<table class="hp-table">')).toBeGreaterThan(more);
  });

  it('One corner: a topic each, what is set beside its title, the others not in the page', () => {
    const spring = corner('spring');
    expect(spring).toMatch(/<h2>Spring &amp; load<\/h2>[\s\S]*?<span class="topic-note">[^<]*free/);
    expect(spring).not.toContain('<h2>Tire</h2>');
    const steer = corner('steering');
    expect(steer).toMatch(/<h2>Steering<\/h2>[\s\S]*?<span class="topic-note">Rack and pinion/);
    expect(steer).toContain('Tire forces at the patch…');
    expect(corner('tire')).toMatch(/<h2>Tire<\/h2>[\s\S]*?<span class="topic-note">[^<]+</);
    // The corner is picked at the top, whatever the topic.
    for (const t of ['spring', 'locks', 'inspector'] as const) expect(corner(t).indexOf('corner-pick')).toBeLessThan(corner(t).indexOf('topic-rail'));
  });

  it('picking a part or a joint shows it: in the page being used', () => {
    useApp.setState({ workspace: 'corner', leftTab: 'spring', vehicleTab: 'aero', selection: null });
    useApp.getState().select({ kind: 'component', id: 'lca' });
    expect(useApp.getState()).toMatchObject({ leftTab: 'inspector', vehicleTab: 'aero' });
    shown(useApp, { selection: { kind: 'component', id: 'lca' } });
    const h = corner('inspector');
    expect(h).toContain('Lower control arm');
    useApp.setState({ workspace: 'vehicle', leftTab: 'spring' });
    useApp.getState().select({ kind: 'point', id: 'lcaOut' });
    expect(useApp.getState()).toMatchObject({ leftTab: 'spring', vehicleTab: 'inspector' });
    shown(useApp, { workspace: 'corner', selection: null });
  });
});
