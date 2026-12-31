/** Round 39, L4: the open project stays through a refresh of the page, saved or not. */
import { beforeEach, describe, expect, it } from 'vitest';
import { keepForRefresh, openAfterRefresh } from '../src/app/refreshKeep';
import { modelSnapshot, testsSnapshot } from '../src/app/project';
import { pickDesign, useApp } from '../src/app/store';
import { TEST_PRESETS } from '../src/app/tests';
import { defaultPlacement } from '../src/app/placement';

const S = () => useApp.getState();
const fresh = () => { useApp.setState(useApp.getInitialState(), true); };
const asStarted = () => { const d = pickDesign(S()); S().markSaved(null, modelSnapshot(d), testsSnapshot(d)); };
const dirty = () => ({ model: modelSnapshot(pickDesign(S())) !== S().savedSnapshot, tests: testsSnapshot(pickDesign(S())) !== S().savedTests });

describe('a refresh', () => {
  beforeEach(() => {
    const box = new Map<string, string>();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => { box.set(k, v); }, removeItem: (k: string) => { box.delete(k); } };
    fresh(); asStarted();
  });

  it('nothing changed, nothing kept: it starts as usual', () => {
    expect(keepForRefresh()).toBe(false);
    expect(openAfterRefresh()).toBe(false);
  });

  it('an unsaved project comes back, with its origin, its tests and its place, still unsaved', () => {
    S().setScalar('staticCamber', '-1.5');
    S().setPlacement('fusion', { ...defaultPlacement('fusion'), ref: { at: 'front', point: '', height: 'own', center: true } });
    S().updateTests(() => [{ ...TEST_PRESETS[0]!.make(), id: 'a' }] as never);
    S().set('workspace', 'tests'); S().set('activeTestId', 'a');
    const was = modelSnapshot(pickDesign(S())), t = testsSnapshot(pickDesign(S()));
    expect(keepForRefresh()).toBe(true);
    fresh();
    expect(openAfterRefresh()).toBe(true);
    expect(modelSnapshot(pickDesign(S()))).toBe(was);
    // (Opening a file numbers its segments again.)
    const plain = (x: string) => JSON.parse(x, (k, v) => (k === 'id' && String(v).startsWith('seg-') ? 'seg' : v));
    expect(plain(testsSnapshot(pickDesign(S())))).toEqual(plain(t));
    expect(S().placement!.fusion!.ref.at).toBe('front');
    expect([S().workspace, S().activeTestId, S().fileName]).toEqual(['tests', 'a', null]);
    expect(dirty()).toEqual({ model: true, tests: true });
    expect(S().notice!.text).toContain('still to be saved');
  });

  it('a saved one keeps its name and is still saved; put back as it started, it is let go', () => {
    S().setScalar('staticCamber', '-1.5');
    S().markSaved('My car', modelSnapshot(pickDesign(S())), testsSnapshot(pickDesign(S())));
    expect(keepForRefresh()).toBe(true);
    fresh();
    expect(openAfterRefresh()).toBe(true);
    expect(S().fileName).toBe('My car');
    expect(dirty()).toEqual({ model: false, tests: false });
    fresh(); asStarted();
    expect(keepForRefresh()).toBe(false);
    expect(openAfterRefresh()).toBe(false);
  });

  it('something unreadable there: it starts as usual', () => {
    sessionStorage.setItem('susp.refresh', '{"project":{"format":"x"}}');
    expect(openAfterRefresh()).toBe(false);
    sessionStorage.setItem('susp.refresh', 'no');
    expect(openAfterRefresh()).toBe(false);
  });
});
