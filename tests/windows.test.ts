import { describe, expect, it } from 'vitest';
import {
  defaultWindows, docked, shownAt, placeWin, openWin, raiseWin, setRect, setDockSize, readWindows, edgeAt,
} from '../src/app/windows/windowStore';

// Round 24, windows: the side panels and the node view as windows (docked with tabs, floating, their own window, closed).
describe('window layout', () => {
  it('starts as the page always was: the inputs on the left, the results on the right, the node view closed', () => {
    const s = defaultWindows();
    expect(docked(s, 'left')).toEqual(['inputs']);
    expect(docked(s, 'right')).toEqual(['results']);
    expect(s.wins.nodes.place).toBe('closed');
    expect(shownAt(s, 'bottom')).toBeNull();
    expect(s.size).toEqual({ left: 330, right: 320, bottom: 280 });
  });

  it('the bottom dock (the user: "a bottom of the screen option"): tabs like the sides, its height kept', () => {
    let s = placeWin(defaultWindows(), 'nodes', 'bottom');
    s = placeWin(s, 'results', 'bottom');
    expect(docked(s, 'bottom')).toEqual(['results', 'nodes']);
    expect(shownAt(s, 'bottom')).toBe('results');
    expect(shownAt(s, 'right')).toBeNull();
    expect(s.wins.nodes.last).toBe('bottom');
    expect(setDockSize(s, 'bottom', 50).size.bottom).toBe(120);
    expect(setDockSize(s, 'bottom', 400).size.bottom).toBe(400);
  });

  it('dragged to a page edge, a window docks there (the left, right or bottom; not over the top bar)', () => {
    const page = { w: 1280, h: 720 };
    expect(edgeAt(10, 300, page)).toBe('left');
    expect(edgeAt(1270, 300, page)).toBe('right');
    expect(edgeAt(600, 710, page)).toBe('bottom');
    expect(edgeAt(600, 300, page)).toBeNull();
    expect(edgeAt(10, 20, page)).toBeNull();
  });

  it('two windows at one side become tabs, the one just docked shown; the empty side shows nothing', () => {
    let s = placeWin(defaultWindows(), 'inputs', 'right');
    expect(docked(s, 'right')).toEqual(['inputs', 'results']);
    expect(shownAt(s, 'right')).toBe('inputs');
    expect(shownAt(s, 'left')).toBeNull();
    // Moving the shown tab away shows the other one.
    s = placeWin(s, 'inputs', 'float');
    expect(shownAt(s, 'right')).toBe('results');
    expect(s.wins.inputs.last).toBe('right');
  });

  it('floating brings a window to the front; raising one already in front changes nothing', () => {
    let s = placeWin(defaultWindows(), 'inputs', 'float');
    s = placeWin(s, 'results', 'float');
    expect(s.wins.results.z).toBeGreaterThan(s.wins.inputs.z);
    s = raiseWin(s, 'inputs');
    expect(s.wins.inputs.z).toBeGreaterThan(s.wins.results.z);
    expect(raiseWin(s, 'inputs')).toBe(s);
  });

  it('opening: a closed side panel goes back to its side, the node view floats', () => {
    let s = placeWin(defaultWindows(), 'results', 'closed');
    expect(shownAt(s, 'right')).toBeNull();
    s = openWin(s, 'results');
    expect(s.wins.results.place).toBe('right');
    s = openWin(s, 'nodes');
    expect(s.wins.nodes.place).toBe('float');
    // Opening one docked behind another tab shows it.
    s = placeWin(s, 'nodes', 'right');
    s = placeWin(s, 'results', 'right');
    expect(shownAt(s, 'right')).toBe('results');
    expect(shownAt(openWin(s, 'nodes'), 'right')).toBe('nodes');
  });

  it('a floating window stays on the page, at least its title bar, and no smaller than 240 × 140', () => {
    const page = { w: 1280, h: 720 };
    const s = setRect(defaultWindows(), 'nodes', { x: 5000, y: -300, w: 50, h: 9000 }, page);
    expect(s.wins.nodes.rect).toEqual({ x: 1160, y: 40, w: 240, h: 680 });
    expect(setDockSize(s, 'left', 50).size.left).toBe(200);
    expect(setDockSize(s, 'right', 5000).size.right).toBe(900);
  });

  it('a saved layout is read back field by field; a popped-out window comes back docked; junk gives the default', () => {
    let s = placeWin(defaultWindows(), 'nodes', 'popout');
    s = placeWin(s, 'inputs', 'float');
    s = setDockSize(s, 'right', 410);
    const back = readWindows(JSON.parse(JSON.stringify(s)));
    // (The node view was last docked at the bottom, its default.)
    expect(back.wins.nodes.place).toBe('bottom');
    expect(back.wins.inputs.place).toBe('float');
    expect(back.size.right).toBe(410);
    expect(back.active.left).toBeNull();
    // A layout saved before the bottom dock (its sizes under `width`).
    const old = readWindows({ wins: defaultWindows().wins, active: { left: 'inputs', right: 'results' }, width: { left: 400, right: 300 } });
    expect(old.size).toEqual({ left: 400, right: 300, bottom: 280 });
    expect(readWindows('nonsense')).toEqual(defaultWindows());
    expect(readWindows({ wins: { inputs: { place: 'upside down', rect: { x: 'a' } } } }).wins.inputs.place).toBe('left');
  });
});
