import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { VehicleSidebar } from '../src/app/panels/VehiclePanels';

// Round 8: the Inputs tabs, less cluttered.
describe('Whole car → Inputs', () => {
  it('has no Corners section (J1: the Corner page has the corner box)', () => {
    const h = renderToStaticMarkup(createElement(VehicleSidebar, { model: null }));
    expect(h).toContain('<summary><span>Vehicle</span>');
    expect(h).not.toContain('<summary><span>Corners</span>');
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

describe('Inputs declutter (J3)', () => {
  it('Whole car → Inputs: the key values first, the rarely changed ones under More…, blocks closed with a summary', async () => {
    const h = renderToStaticMarkup(createElement(VehicleSidebar, { model: null }));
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
    expect(h).toContain('Set spring preload per corner for design ride height');
    // Shared components: closed, with a one-line summary.
    expect(h).toMatch(/<details class="section"><summary><span>Shared components \(per axle\)<\/span><span[^>]*>Front: [^<]*· Rear: /);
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

  it('One corner → Inputs: Hardpoints open with the known dimensions first and the X/Y/Z table under More…', async () => {
    const { Hardpoints } = await import('../src/app/panels/Hardpoints');
    const h = renderToStaticMarkup(createElement(Hardpoints));
    expect(h).toMatch(/^<details class="panel fold" open="" id="corner-hardpoints"><summary><h2>Hardpoints<\/h2><span class="fold-sum">[^<]*camber/);
    const more = h.indexOf('<details class="more" id="corner-point-table"><summary>All point coordinates (X / Y / Z)…</summary>');
    expect(more).toBeGreaterThan(-1);
    expect(h.indexOf('Upper arm length')).toBeGreaterThan(-1);
    expect(h.indexOf('Upper arm length')).toBeLessThan(more);
    expect(h.indexOf('<table class="hp-table">')).toBeGreaterThan(more);
  });

  it('One corner → Inputs: Spring & load, Steering and Tire start closed with a summary', async () => {
    const { SpringPanel } = await import('../src/app/panels/SpringPanel');
    const { SteeringPanel } = await import('../src/app/panels/SteeringPanel');
    const { TirePanel } = await import('../src/app/panels/TirePanel');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const model = { current: null, sweep: [], error: null } as any;
    const spring = renderToStaticMarkup(createElement(SpringPanel, { model }));
    expect(spring).toMatch(/^<details class="panel fold" id="corner-spring"><summary><h2>Spring &amp; load<\/h2><span class="fold-sum">[^<]*free/);
    const steer = renderToStaticMarkup(createElement(SteeringPanel, { model }));
    expect(steer).toMatch(/^<details class="panel fold" id="corner-steering"><summary><h2>Steering<\/h2><span class="fold-sum">Rack and pinion/);
    expect(steer).toContain('<details class="more"><summary>Tire forces at the patch…</summary>');
    const tire = renderToStaticMarkup(createElement(TirePanel));
    expect(tire).toMatch(/^<details class="panel fold" id="corner-tire"><summary><h2>Tire<\/h2><span class="fold-sum">[^<]+</);
  });
});
