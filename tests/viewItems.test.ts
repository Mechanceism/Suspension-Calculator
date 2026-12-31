/** Round 39, V4: the View menu's one list, its pins, and the search's use of it. */
import { beforeEach, describe, expect, it } from 'vitest';
import { VIEW_GROUPS, VIEW_ITEMS, USUAL_PINS, findViewItems, itemOn, readPins, showItems, showUsual, toggleItem, togglePin, useViewPins, viewItem } from '../src/app/viewItems';
import { useCarFlags } from '../src/app/viewport/CarTags';
import { useApp } from '../src/app/store';
import { commands } from '../src/app/commands';
import { WIN_IDS } from '../src/app/windows/layout';

const S = () => useApp.getState();
beforeEach(() => { useApp.setState(useApp.getInitialState(), true); useCarFlags.setState({ on: true }); useViewPins.setState({ pins: USUAL_PINS }); });

describe('the View menu', () => {
  it('has everything that can be shown, once, in a group, with a short name and what it does', () => {
    const ids = VIEW_ITEMS.map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const k of Object.keys(S().visibility)) expect(ids).toContain(k);
    for (const k of ['trails', 'ghosts', 'followFocus', 'simpleTire', 'gripColors', 'wheelSpin', 'carFlags']) expect(ids).toContain(k);
    for (const x of VIEW_ITEMS) { expect(x.label.length, x.id).toBeLessThanOrEqual(28); expect(x.tip.length).toBeGreaterThan(5); }
    for (const g of VIEW_GROUPS) expect(VIEW_ITEMS.some((x) => x.group === g.id)).toBe(true);
  });
  it('each item turns over what it names, and only that', () => {
    const state = () => VIEW_ITEMS.map((x) => itemOn(S(), useCarFlags.getState().on, x.id));
    VIEW_ITEMS.forEach((x, i) => {
      const was = state(); toggleItem(x.id);
      expect(state()).toEqual(was.map((v, j) => (j === i ? !v : v)));
      toggleItem(x.id); expect(state()).toEqual(was);
    });
  });
  it('a group at once, and all as usual again', () => {
    const was = S().visibility;
    showItems(VIEW_ITEMS.filter((x) => x.group === 'parts').map((x) => x.id), false);
    expect(S().visibility).toMatchObject({ uca: false, wheel: false, arb: false, patch: true });
    showItems(['strength', 'followFocus'], true);
    showUsual();
    expect(S().visibility).toEqual(was); expect(S().followFocus).toBe(false);
  });
  it('found by its name, its group or another word for it', () => {
    expect(findViewItems('upright').map((x) => x.id)).toEqual(['upright']);
    expect(findViewItems('tire col').map((x) => x.id)).toContain('gripColors');
    expect(findViewItems('kingpin').map((x) => x.id)).toEqual(['steeringAxis']);
    expect(findViewItems('zzz')).toEqual([]);
  });
  it('pins are kept in the order pinned; ones it doesn’t know are left out', () => {
    togglePin('strength'); expect(useViewPins.getState().pins).toEqual([...USUAL_PINS, 'strength']);
    togglePin('labels'); expect(useViewPins.getState().pins).not.toContain('labels');
    expect(readPins('["cg","gone","cg",3]')).toEqual(['cg']);
    expect(readPins('[]')).toEqual([]); expect(readPins(null)).toEqual(USUAL_PINS); expect(readPins('{')).toEqual(USUAL_PINS);
  });
  it('the search has them all, saying show or hide; the window is one of the page’s', () => {
    const list = commands().filter((c) => c.where === 'View');
    for (const x of VIEW_ITEMS) expect(list.some((c) => c.label === `${itemOn(S(), true, x.id) ? 'Hide' : 'Show'}: ${x.label}`)).toBe(true);
    list.find((c) => c.label === 'Hide: Tire colors')!.run();
    expect(S().gripColors).toBe(false);
    expect(WIN_IDS).toContain('show'); expect(viewItem('nope')).toBeUndefined();
    expect(commands().some((c) => c.label === 'Open View options')).toBe(true);
  });
});
