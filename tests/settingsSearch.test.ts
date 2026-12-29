import { describe, expect, it } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useApp } from '../src/app/store';
import { settingsIndex, searchSettings, normalize, VEHICLE_SECTIONS, CORNER_SECTIONS } from '../src/app/settingsSearch';
import { VehicleSidebar } from '../src/app/panels/VehiclePanels';
import { Hardpoints } from '../src/app/panels/Hardpoints';
import { SpringPanel } from '../src/app/panels/SpringPanel';
import { SteeringPanel } from '../src/app/panels/SteeringPanel';
import { TirePanel } from '../src/app/panels/TirePanel';
import { SettingsSearch } from '../src/app/panels/SettingsSearch';

/** The text pieces of rendered markup (between tags), normalized like the search does. */
const pieces = (el: ReactElement) => renderToStaticMarkup(el)
  .split(/<[^>]+>/)
  .map((t) => normalize(t.replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"')))
  .filter(Boolean);
const shows = (texts: string[], find: string) => texts.some((t) => t.startsWith(normalize(find)));

// Round 8, J4: settings search.
describe('settings search', () => {
  const index = settingsIndex(useApp.getState());

  it('indexes the Corner and Vehicle inputs and the Tests settings, each with where it is', () => {
    expect(index.length).toBeGreaterThan(150);
    for (const t of CORNER_SECTIONS) expect(index.some((e) => e.page === 'corner' && e.label === t)).toBe(true);
    for (const t of VEHICLE_SECTIONS) expect(index.some((e) => e.page === 'vehicle' && e.label === t)).toBe(true);
    expect(index.find((e) => e.label === 'Static camber')?.where).toBe('One corner → Inputs → Hardpoints');
    expect(index.find((e) => e.label.startsWith('Rolling resistance'))?.where).toBe('Whole car → Inputs → Vehicle');
    expect(index.find((e) => e.label === 'Pass rules')?.page).toBe('tests');
    // The points, by their names for the active corner.
    expect(index.some((e) => e.find === 'FL_UCA_Fwd')).toBe(true);
  });

  it('finds by the words on screen, best match first, and by common other words', () => {
    expect(searchSettings(index, 'wheelbase')[0].label).toBe('Wheelbase');
    expect(searchSettings(index, 'static cam')[0].label).toBe('Static camber');
    expect(searchSettings(index, 'ride height')[0].label).toBe('Static ride height');
    expect(searchSettings(index, 'sway bar').map((e) => e.label)).toContain('Anti-roll bar');
    expect(searchSettings(index, 'weight').map((e) => e.label)).toContain('Total mass (incl. unsprung)');
    expect(searchSettings(index, 'shock').some((e) => e.where.endsWith('Spring & load'))).toBe(true);
    expect(searchSettings(index, 'zzzz')).toEqual([]);
    expect(searchSettings(index, '   ')).toEqual([]);
    expect(searchSettings(index, 'a', 5)).toHaveLength(5);
  });

  it('every Corner entry is on One corner → Inputs (its label, or its block\'s title)', () => {
    const model = { current: null, sweep: [], error: null } as never;
    const texts = [
      ...pieces(createElement(Hardpoints)), ...pieces(createElement(SpringPanel, { model })),
      ...pieces(createElement(SteeringPanel, { model })), ...pieces(createElement(TirePanel)),
    ];
    const missing = index.filter((e) => e.page === 'corner' && !shows(texts, e.find) && !(e.section && shows(texts, e.section)));
    expect(missing.map((e) => e.label)).toEqual([]);
    // The common ones are found themselves, not only their block.
    for (const f of ['Static camber', 'Upper arm length', 'Spring rate', 'FL_UCA_Fwd', 'Size', 'Mechanism']) expect(shows(texts, f)).toBe(true);
  });

  it('every Vehicle entry is on Whole car → Inputs (its label, or its section\'s title when the current choices hide it)', () => {
    const texts = pieces(createElement(VehicleSidebar, { model: null }));
    const missing = index.filter((e) => e.page === 'vehicle' && !shows(texts, e.find) && !(e.section && shows(texts, e.section)));
    expect(missing.map((e) => e.label)).toEqual([]);
    for (const f of ['Total mass', 'Rolling resistance', 'Anti-roll bar', 'Set spring preload']) expect(shows(texts, f)).toBe(true);
  });

  it('the search box is a labelled search field', () => {
    const h = renderToStaticMarkup(createElement(SettingsSearch));
    expect(h).toContain('type="search"');
    expect(h).toContain('aria-label="Search settings"');
  });

  it('is at the top of the inputs window on the Corner, Vehicle and Tests pages', async () => {
    const { readFileSync } = await import('node:fs');
    const app = readFileSync('src/app/App.tsx', 'utf8');
    expect(app).toContain("body: <><SettingsSearch /><LeftSidebar");
    expect(app).toContain("body: <><SettingsSearch /><div className=\"tab-body\"><TestsSidebar /></div></>");
    expect(app).toContain("body: <><SettingsSearch /><VehicleSidebar");
    // It looks in the inputs window, then the results one, wherever they are (docked, floating, their own window).
    expect(readFileSync('src/app/panels/SettingsSearch.tsx', 'utf8')).toContain("['.win-inputs', '.win-results']");
  });
});
