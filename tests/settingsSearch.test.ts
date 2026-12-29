import { describe, expect, it } from 'vitest';
import { createElement, Fragment, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useApp } from '../src/app/store';
import { settingsIndex, searchSettings, normalize, VEHICLE_SECTIONS, CORNER_SECTIONS } from '../src/app/settingsSearch';
import { vehicleTopics } from '../src/app/panels/VehiclePanels';
import { cornerTopics } from '../src/app/panels/LeftSidebar';
import type { Topic } from '../src/app/panels/Topics';
import { SearchBox, searchAll } from '../src/app/panels/SearchBox';
import { CORNER_TOPIC, VEHICLE_TOPIC } from '../src/app/topics';

/** The text pieces of rendered markup (between tags), normalized like the search does. */
const pieces = (el: ReactElement) => renderToStaticMarkup(el)
  .split(/<[^>]+>/)
  .map((t) => normalize(t.replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"')))
  .filter(Boolean);
const topicTexts = (topics: Topic<string>[]) => Object.fromEntries(topics.map((t) => [t.id, [normalize(t.title ?? t.short), ...pieces(createElement(Fragment, null, t.body()))]]));
const shows = (texts: string[], find: string) => texts.some((t) => t.startsWith(normalize(find)));

// Round 8, J4: settings search.
describe('settings search', () => {
  const index = settingsIndex(useApp.getState());

  it('indexes the Corner and Vehicle inputs and the Tests settings, each with where it is', () => {
    expect(index.length).toBeGreaterThan(150);
    for (const t of CORNER_SECTIONS) expect(index.some((e) => e.page === 'corner' && e.label === t)).toBe(true);
    for (const t of VEHICLE_SECTIONS) expect(index.some((e) => e.page === 'vehicle' && e.label === t)).toBe(true);
    expect(index.find((e) => e.label === 'Static camber')?.where).toBe('One corner → Hardpoints');
    expect(index.find((e) => e.label.startsWith('Rolling resistance'))?.where).toBe('Whole car → Vehicle');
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
    expect(searchSettings(index, 'shock').some((e) => e.where.endsWith('Damper & bump stop'))).toBe(true);
    expect(searchSettings(index, 'zzzz')).toEqual([]);
    expect(searchSettings(index, '   ')).toEqual([]);
    expect(searchSettings(index, 'a', 5)).toHaveLength(5);
  });

  it('every One corner entry is in its topic (its label, or its topic is there when the current choices hide it)', () => {
    const texts = topicTexts(cornerTopics({ current: null, sweep: [], error: null } as never, 0));
    const missing = index.filter((e) => e.page === 'corner' && !e.result && !texts[CORNER_TOPIC[e.section!]!]);
    expect(missing.map((e) => e.label)).toEqual([]);
    // The common ones are found themselves, not only their topic.
    const at = (section: string, f: string) => expect(shows(texts[CORNER_TOPIC[section]!]!, f), f).toBe(true);
    for (const f of ['Static camber', 'Upper arm length', 'FL_UCA_Fwd']) at('Hardpoints', f);
    at('Spring & load', 'Spring rate'); at('Tire', 'Size'); at('Steering', 'Mechanism'); at('Corner', 'Steers');
  });

  it('every Whole car entry is in its topic, likewise', () => {
    const texts = topicTexts(vehicleTopics(null, null, 0));
    const missing = index.filter((e) => e.page === 'vehicle' && !e.result && !texts[VEHICLE_TOPIC[e.section!]!]);
    expect(missing.map((e) => e.label)).toEqual([]);
    const at = (section: string, f: string) => expect(shows(texts[VEHICLE_TOPIC[section]!]!, f), f).toBe(true);
    at('Vehicle', 'Total mass'); at('Vehicle', 'Rolling resistance'); at('Shared components (per axle)', 'Anti-roll bar'); at('Static ride height', 'Set spring preload');
  });

  it('finds results, parts, joints and commands too (round 38, step 3)', () => {
    const first = (q: string) => searchAll(q)[0]!;
    expect(first('motion ratio')).toMatchObject({ kind: 'result', result: 'corner|Spring & ride|Motion ratio' });
    expect(first('camber')).toMatchObject({ label: 'Camber' });
    expect(searchAll('lower control arm').some((h) => h.kind === 'command' && h.where.startsWith('Part of'))).toBe(true);
    expect(searchAll('lower ball joint').some((h) => h.kind === 'command' && h.where.startsWith('Joint of'))).toBe(true);
    expect(searchAll('undo').some((h) => h.kind === 'command')).toBe(true);
    expect(searchAll('optimize').filter((h) => h.kind === 'command').length).toBeGreaterThan(2);
    expect(searchAll('  ')).toEqual([]);
  });

  it('the search box is a labelled search field', () => {
    const h = renderToStaticMarkup(createElement(SearchBox));
    expect(h).toContain('type="search"');
    expect(h).toContain('aria-label="Search settings, results, parts and commands"');
  });

});
