/**
 * Round 47, B2: the data folder's settings file (what the window's storage keeps, written to the folder and read back
 * after a reinstall) and paths that follow a move.
 */
import { describe, expect, it } from 'vitest';
import { SEEN, applySettings, isSetting, rebasedPath, settingsOf, settingsText } from '../src/app/desktop/dataFolder';

function store(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    get length() { return m.size; },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
    all: () => Object.fromEntries(m),
  };
}

describe('the data folder (round 47, B2)', () => {
  it('keeps the app’s settings only: not the browser’s project list, the mark, or others’ keys', () => {
    expect(isSetting('susp.testView')).toBe(true);
    expect(isSetting('suspension-calculator.units')).toBe(true);
    expect(isSetting('suspension-calculator:library:v1')).toBe(false);
    expect(isSetting(SEEN)).toBe(false);
    expect(isSetting('other-app')).toBe(false);
  });
  it('writes them sorted, so the same settings give the same text', () => {
    const a = store({ 'susp.b': '2', 'susp.a': '1', [SEEN]: '1', other: 'x' });
    const b = store({ 'susp.a': '1', 'susp.b': '2' });
    expect(settingsOf(a)).toEqual({ 'susp.a': '1', 'susp.b': '2' });
    expect(Object.keys(settingsOf(a))).toEqual(['susp.a', 'susp.b']);
    expect(settingsText(a)).toBe(settingsText(b));
  });
  it('puts them back into a wiped window’s storage (only the app’s keys)', () => {
    const text = settingsText(store({ 'susp.testView': '{"x":1}', 'suspension-calculator.units': 'SI' }));
    const wiped = store();
    const bad = JSON.stringify({ settings: { 'susp.ok': 'y', evil: 'z', 'susp.num': 3 } });
    expect(applySettings(wiped, text)).toBe(2);
    expect(wiped.all()).toEqual({ 'susp.testView': '{"x":1}', 'suspension-calculator.units': 'SI' });
    expect(applySettings(wiped, bad)).toBe(1);
    expect(wiped.getItem('evil')).toBeNull();
  });
  it('a path in the folder follows it when it moves (case ignored), others stay', () => {
    const from = 'C:\\Users\\a\\Documents\\Suspension Calculator', to = 'D:\\Data\\Suspension Calculator';
    expect(rebasedPath('C:\\Users\\a\\documents\\suspension calculator\\car.susp.json', from, to)).toBe('D:\\Data\\Suspension Calculator\\car.susp.json');
    expect(rebasedPath('C:/Users/a/Documents/Suspension Calculator/Snapshots/s.susp.json', from, to)).toBe('D:\\Data\\Suspension Calculator\\Snapshots\\s.susp.json');
    expect(rebasedPath('C:\\Users\\a\\Documents\\Suspension Calculator 2\\car.susp.json', from, to)).toBeNull();
    expect(rebasedPath('C:\\Users\\a\\Desktop\\car.susp.json', from, to)).toBeNull();
  });
});
