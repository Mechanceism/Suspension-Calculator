// 2026-12-30 (the user: "go through all of the sub menus and check if everything for that menu is included"): every
// setting the search lists for a menu is in that menu, with whatever has to be on for it to show.
import { describe, expect, it } from 'vitest';
import { createElement as h, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useApp } from '../src/app/store';
import { shown } from './shown';
import { useModel, type Model } from '../src/app/useModel';
import { useVehicle, type VehicleModel } from '../src/app/useVehicle';
import { cornerTopics } from '../src/app/panels/LeftSidebar';
import { vehicleTopics } from '../src/app/panels/VehiclePanels';
import { CORNER_TOPIC, VEHICLE_TOPIC } from '../src/app/topics';
import { settingsIndex } from '../src/app/settingsSearch';

const html = (e: ReactElement) => renderToStaticMarkup(e);
const text = (t: string) => t.replace(/<[^>]+>/g, '\n').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/[ \u00a0]+/g, ' ').replace(/\n /g, '\n');
function models(): { corner: Model; vehicle: VehicleModel | null } {
  let corner: Model | null = null, vehicle: VehicleModel | null = null;
  function Grab() { corner = useModel(); vehicle = useVehicle(true); return null; }
  html(h(Grab));
  return { corner: corner!, vehicle };
}
const s0 = useApp.getState();
/** The choices that show other fields. */
const STATES: (() => Partial<typeof s0>)[] = [
  () => ({}),
  () => ({ damperMode: 'twoStage', bumpStop: true, bumpStopKind: 'hydraulic', tireModel: 'stiffness', cornerLoadMode: 'manual' }),
  () => ({ tireModel: 'gas' }),
  () => ({ powertrain: { ...s0.powertrain, kind: 'gas' }, tow: { ...s0.tow, on: true }, brakes: { ...s0.brakes, on: true, dualMc: true, detail: true, fade: true, drumF: false, drumR: true } as never }),
  () => ({ brakes: { ...s0.brakes, on: true, dualMc: true, detail: true, drumF: true, drumR: false } as never, settings: Object.fromEntries(Object.entries(s0.settings).map(([k, v]) => [k, { ...v, powered: true, drive: 'chassis', steered: true }])) as typeof s0.settings }),
  () => ({ shared: { front: { ...s0.shared.front, antiRollBar: 'torsionBar', heaveSpring: 'monoshock' }, rear: { ...s0.shared.rear, antiRollBar: 'wheelRate', heaveSpring: 'wheelRate' } } }),
];

describe('the menus hold what they are about', () => {
  it('every setting the search names is in the menu it names', () => {
    const seen = new Map<string, string>();
    for (const st of STATES) {
      shown(useApp, { ...s0, ...st() });
      const m = models();
      for (const t of cornerTopics(m.corner, 0)) seen.set(`corner|${t.id}`, `${seen.get(`corner|${t.id}`) ?? ''}\n${text(html(h('div', null, t.body())))}`);
      for (const t of vehicleTopics(m.vehicle, m.corner, 0)) seen.set(`vehicle|${t.id}`, `${seen.get(`vehicle|${t.id}`) ?? ''}\n${text(html(h('div', null, t.body())))}`);
    }
    shown(useApp, s0);
    const missing = settingsIndex(s0).filter((e) => (e.page === 'corner' || e.page === 'vehicle') && !e.result && e.find !== e.section).filter((e) => {
      const id = e.page === 'corner' ? CORNER_TOPIC[e.section!] : VEHICLE_TOPIC[e.section!];
      return !(seen.get(`${e.page}|${id}`) ?? '').includes(`\n${e.find}`);
    }).map((e) => `${e.where}: ${e.find}`);
    expect(missing).toEqual([]);
  });
});
