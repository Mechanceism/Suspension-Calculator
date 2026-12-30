// Round 38, step 3 (the user: "finding stuff and organizing needs to be better suited for a user"): panels a topic at a
// time, instructions behind an info mark, results pinned over their topics, and one search for all of it.
import { beforeEach, describe, expect, it } from 'vitest';
import { createElement as h, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useApp, type AppState } from '../src/app/store';
import { PickedStrength } from '../src/app/panels/PickedStrength';
import { shown } from './shown';
import { useModel, type Model } from '../src/app/useModel';
import { useVehicle, type VehicleModel } from '../src/app/useVehicle';
import { cornerResultRows, vehicleResultRows, RESULT_LABELS, type ResultRow } from '../src/app/resultRows';
import type { RolloverStats } from '../src/core/vehicle/rollover';
import { FIRST_PINS, togglePin, useCompareView } from '../src/app/compareView';
import { PinnedResults, ResultTable, pinKey } from '../src/app/panels/ResultRows';
import { Readout } from '../src/app/panels/Readout';
import { useResultsTopic } from '../src/app/resultsTopic';
import { Hint } from '../src/app/panels/info';
import { cornerTopics } from '../src/app/panels/LeftSidebar';
import { vehicleTopics } from '../src/app/panels/VehiclePanels';
import { optimizeTopics } from '../src/app/panels/OptimizeMenu';
import { Topics } from '../src/app/panels/Topics';
import { CORNER_TOPIC, VEHICLE_TOPIC, topicOfLock } from '../src/app/topics';

const html = (e: ReactElement) => renderToStaticMarkup(e);
function models(): { corner: Model; vehicle: VehicleModel | null } {
  let corner: Model | null = null, vehicle: VehicleModel | null = null;
  function Grab() { corner = useModel(); vehicle = useVehicle(true); return null; }
  html(h(Grab));
  return { corner: corner!, vehicle };
}
const m = models();
const d = useApp.getState().damper;
const cornerRows = cornerResultRows(m.corner, { bump: d.bumpDamping.value, rebound: d.reboundDamping.value });

describe('the results by topic, with pins', () => {
  beforeEach(() => shown(useCompareView, { pins: [...FIRST_PINS] }));

  it('the names the search knows are the rows shown', () => {
    const has = (rows: ResultRow[], set: 'corner' | 'vehicle') => {
      const keys = new Set(rows.map((r) => `${r.group}|${r.label}`));
      return Object.entries(RESULT_LABELS[set]).flatMap(([g, ls]) => ls.map((l) => `${g}|${l}`)).filter((k) => !keys.has(k));
    };
    expect(cornerRows.length).toBeGreaterThan(30);
    expect(has(cornerRows, 'corner')).toEqual([]);
    expect(m.vehicle).not.toBeNull();
    const roll = { tippingAngle: 50, tripSpeed: 5 } as RolloverStats;
    expect(has(vehicleResultRows(m.vehicle, roll, 'pending'), 'vehicle')).toEqual([]);
  });

  it('the pins there at first are rows; a pinned row stays over the topics, whichever is shown', () => {
    const keys = new Set([...cornerRows.map((r) => pinKey('corner', r)), ...vehicleResultRows(m.vehicle, 'pending', 'pending').map((r) => pinKey('vehicle', r))]);
    expect(FIRST_PINS.filter((k) => !keys.has(k))).toEqual([]);
    const pin = (k: string) => { togglePin(k); shown(useCompareView, { pins: useCompareView.getState().pins }); };
    pin('corner|Geometry|Caster');
    shown(useResultsTopic, { corner: 'tire' });
    const r = html(h(Readout, { model: m.corner }));
    const top = r.slice(0, r.indexOf('topic-rail'));
    for (const l of ['Camber', 'Caster', 'Motion ratio']) expect(top).toContain(`<td>${l}</td>`);
    expect(r.slice(r.indexOf('topic-rail'))).toContain('Patch area');
    expect(r.slice(r.indexOf('topic-rail'))).not.toContain('Scrub radius');
    pin('corner|Geometry|Caster');
    expect(html(h(PinnedResults, { set: 'corner', rows: cornerRows }))).not.toContain('<td>Caster</td>');
    shown(useResultsTopic, { corner: 'all' });
  });

  it('every row has its pin, named', () => {
    const t = html(h(ResultTable, { set: 'corner', rows: cornerRows }));
    expect(t.match(/aria-label="(Unp|P)in /g)).toHaveLength(cornerRows.length);
    expect(t).toContain('aria-pressed="true" aria-label="Unpin Camber"');
  });
});

describe('topics', () => {
  it('each has an icon, a name and its own panel; the titles the search and the locks use lead to one', () => {
    const corner = cornerTopics(m.corner, 3), car = vehicleTopics(m.vehicle, m.corner, 0);
    for (const topics of [corner, car, ...(['corner', 'vehicle', 'tests'] as const).map((t) => optimizeTopics(t, { goals: 1, cornerGoals: 1, limits: 1, cornerLimits: 0 }))] as { id: string; short: string }[][]) {
      expect(new Set(topics.map((t) => t.id)).size).toBe(topics.length);
      expect(new Set(topics.map((t) => t.short)).size).toBe(topics.length);
    }
    const ids = (ts: { id: string }[]) => new Set<string>(ts.map((t) => t.id));
    for (const id of Object.values(CORNER_TOPIC)) expect(ids(corner).has(id!)).toBe(true);
    for (const id of Object.values(VEHICLE_TOPIC)) expect(ids(car).has(id!)).toBe(true);
    for (const t of [...corner, ...car]) expect(html(h('div', null, t.body())).length, t.id).toBeGreaterThan(20);
    expect(topicOfLock('shared.front.arbRate')).toBe('shared');
    expect(topicOfLock('vehicle.wheelbase')).toBe('vehicle');
  });

  it('are tabs for a keyboard and a screen reader; the count shows on the icon', () => {
    const r = html(h(Topics<'hardpoints'>, { topics: cornerTopics(m.corner, 3) as never, active: 'hardpoints', onPick: () => {}, label: 'Inputs' }));
    expect(r).toContain('role="tablist" aria-label="Inputs" aria-orientation="vertical"');
    expect(r.match(/role="tab"/g)!.length).toBeGreaterThan(6);
    expect(r.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(r).toContain('<span class="topic-badge">3</span>');
  });
});

describe('what is picked', () => {
  it('its strength is with its settings: a part\'s and a joint\'s, and nothing for what has none', () => {
    const at = (selection: AppState['selection']) => { shown(useApp, { selection }); return html(h(PickedStrength, { model: m.corner })); };
    const arm = at({ kind: 'component', id: 'lca' });
    expect(arm).toContain('Loads &amp; strength');
    expect(arm).toMatch(/<td>lower arm[^<]*<\/td><td[^>]*>[\d,. ]+ N<\/td>/);
    expect(at({ kind: 'point', id: 'lcaOut' })).toContain('lower ball joint');
    expect(at(null)).toBe('');
  });
});

describe('instructions', () => {
  it('a hint outside a panel that gathers them is shown in place (nothing lost)', () => {
    expect(html(h(Hint, null, 'How to use it'))).toBe('<p class="hint">How to use it</p>');
  });
});
