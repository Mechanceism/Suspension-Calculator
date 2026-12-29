/** Round 38, step 4: the app's own frame: its questions, the status bar's hints, the page's keys kept out. */
import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { answerAsk, ask, askText, useAsk } from '../src/app/ask';
import { hintsFor } from '../src/app/panels/StatusBar';
import { isPageKey } from '../src/app/desktop/asAnApp';

beforeEach(() => useAsk.setState({ list: [] }));

describe('questions', () => {
  it('one at a time, in the order asked', async () => {
    const a = ask('First?'), b = ask('Second?', { yes: 'Go' });
    expect(useAsk.getState().list.map((q) => [q.title, q.yes, q.no])).toEqual([['First?', 'OK', 'Cancel'], ['Second?', 'Go', 'Cancel']]);
    answerAsk('');
    expect(await a).toBe(true);
    answerAsk(null);
    expect(await b).toBe(false);
    answerAsk(''); // (nothing asked: nothing happens)
  });
  it('a text: trimmed; empty or cancelled is none', async () => {
    const say = async (answer: string | null) => { const p = askText('Name', 'My settings'); answerAsk(answer); return p; };
    expect(await say('  Road  ')).toBe('Road');
    expect(await say('  ')).toBeNull();
    expect(await say(null)).toBeNull();
  });
  it("nothing asks with the browser's own boxes", () => {
    const files = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : []; });
    const bad = files('src/app').filter((f) => /(^|[^.\w])(window\.)?(confirm|prompt|alert)\(/m.test(readFileSync(f, 'utf8').replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '')));
    expect(bad).toEqual([]);
  });
});

describe('status bar', () => {
  const off = { nodes: false, inCorner: false, measuring: false, editable: true, playable: false };
  const keys = (...a: Parameters<typeof hintsFor>) => hintsFor(...a).map(([k]) => k);
  it('says what the mouse does in what is shown', () => {
    expect(keys('corner', off)).toContain('Shift+click');
    expect(keys('vehicle', off)).toContain('Double-click a corner');
    expect(keys('testsStatic', { ...off, editable: false })).toEqual(['M', 'Drag', 'Right-drag', 'Scroll']);
    expect(hintsFor('testsDynamic', { ...off, playable: true })[0]).toEqual(['Space', 'play / pause']);
    expect(keys('corner', { ...off, measuring: true })).toEqual(['Click two points', 'Esc', 'Drag']);
    expect(keys('vehicle', { ...off, nodes: true })).toContain('Drag a socket');
    expect(keys('vehicle', { ...off, nodes: true, inCorner: true })).toContain('Tab');
  });
});

describe('desktop', () => {
  const key = (k: string, mod: Partial<{ ctrlKey: boolean; altKey: boolean }> = {}) => isPageKey({ key: k, ctrlKey: false, altKey: false, ...mod });
  it("the page's keys are kept out, the app's own and typing are not", () => {
    for (const k of ['r', 'R', 'p', 'u', '+', '0']) expect(key(k, { ctrlKey: true }), k).toBe(true);
    expect(key('F5')).toBe(true);
    expect(key('ArrowLeft', { altKey: true })).toBe(true);
    for (const k of ['z', 'y', 's', 'o', 'k', 'c', 'v', 'a']) expect(key(k, { ctrlKey: true }), k).toBe(false);
    for (const k of ['r', 'p', '0', 'F2', 'ArrowLeft', 'Escape']) expect(key(k), k).toBe(false);
  });
});
