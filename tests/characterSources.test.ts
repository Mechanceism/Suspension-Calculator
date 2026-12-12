import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_REFERENCES, REFERENCE_SOURCES, CHAR_KEYS, STYLES, STYLE_LABEL, SOURCED, isEstimate, styleMatches, type Range } from '../src/core/vehicle/character';
import { characterValues, useCharacterRefs, setReference, resetReferences, reloadReferences } from '../src/app/character';
import { defaultDesign, type DesignState } from '../src/app/store';

// Round 6 (H4, user: "are the use-case ranges reasonable or verified?"): the ranges re-based on published values where
// there are any, each characteristic saying where its ranges come from; autocross (road-based car) apart from circuit /
// formula racing.
const within = (r: Range, [lo, hi]: Range) => r[0] >= lo - 1e-9 && r[1] <= hi + 1e-9;
const overlaps = (r: Range, [lo, hi]: Range) => r[0] <= hi && r[1] >= lo;

describe('the reference ranges and their sources', () => {
  it('every characteristic says where its ranges come from', () => {
    for (const k of CHAR_KEYS) expect(REFERENCE_SOURCES[k].length, k).toBeGreaterThan(40);
    expect(REFERENCE_SOURCES.rideFrequency).toMatch(/OptimumG/);
    expect(REFERENCE_SOURCES.kpi).toMatch(/Gillespie/);
    expect(REFERENCE_SOURCES.rollCenter).toMatch(/Reimpell/);
  });
  it('ride frequency as OptimumG gives it: road 0.5–1.5 Hz, sedan race cars 1.5–2.0, formula ≥ 2 (Formula Student ≈ 2.5)', () => {
    expect(within(DEFAULT_REFERENCES.road['front.rideFrequency']!, [0.5, 1.5])).toBe(true);
    expect(overlaps(DEFAULT_REFERENCES.autocross['front.rideFrequency']!, [1.5, 2.0])).toBe(true);
    const f = DEFAULT_REFERENCES.track['front.rideFrequency']!;
    expect(f[0] <= 2.5 && f[1] >= 3).toBe(true);
    // The rear a little stiffer than the front (a flat ride) or level, never the reverse in the defaults.
    for (const st of STYLES) expect(DEFAULT_REFERENCES[st]['rear.rideFrequency']![1], st).toBeGreaterThanOrEqual(DEFAULT_REFERENCES[st]['front.rideFrequency']![1]);
  });
  it('KPI (Gillespie: passenger cars 10–15°), roll centers (Reimpell: 30–100 / 60–130 mm), Formula Student KPI 0–8°', () => {
    expect(DEFAULT_REFERENCES.road['front.kpi']).toEqual([10, 15]);
    expect(DEFAULT_REFERENCES.road['front.rollCenter']).toEqual([30, 100]);
    expect(DEFAULT_REFERENCES.road['rear.rollCenter']).toEqual([60, 130]);
    expect(within(DEFAULT_REFERENCES.track['front.kpi']!, [0, 8])).toBe(true);
  });
  it('autocross in a road-based car and circuit / formula racing are two kinds: the default (formula-style) car is the latter', () => {
    expect(STYLE_LABEL.autocross).toMatch(/Autocross/);
    expect(STYLE_LABEL.track).toMatch(/formula/);
    const m = styleMatches(characterValues(defaultDesign() as unknown as DesignState));
    const by = Object.fromEntries(m.map((x) => [x.style, x.overall!]));
    expect(by.track!).toBeGreaterThan(by.autocross!);
    expect(by.track!).toBeGreaterThan(by.road!);
  });
});

describe('edited ranges are kept, the rest follow the defaults', () => {
  const store = new Map<string, string>();
  const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  (globalThis as { localStorage?: unknown }).localStorage = ls;
  afterEach(() => { store.clear(); resetReferences(); });
  it('round 5\'s saved table (every range, one edited): the edit kept, its old defaults replaced by the new', () => {
    // Round 5 saved the whole table on one edit — its own defaults with the track caster set to 6–8.
    const r5 = { track: { 'front.caster': [6, 8], 'front.kpi': [3, 10], 'front.rideFrequency': [2, 3.5] }, road: { 'front.kpi': [8, 15] } };
    store.set('susp.characterRefs', JSON.stringify(r5));
    reloadReferences();
    const refs = useCharacterRefs.getState().refs;
    expect(refs.track['front.caster']).toEqual([6, 8]);
    expect(refs.track['front.kpi']).toEqual(DEFAULT_REFERENCES.track['front.kpi']);
    expect(refs.track['front.rideFrequency']).toEqual(DEFAULT_REFERENCES.track['front.rideFrequency']);
    expect(refs.road['front.kpi']).toEqual([10, 15]);
    // Saving keeps only the edits, under the new key.
    setReference('road', 'front.caster', [4, 6]);
    expect(JSON.parse(store.get('susp.characterRefs.v2')!)).toEqual({ track: { 'front.caster': [6, 8] }, road: { 'front.caster': [4, 6] } });
    expect(store.has('susp.characterRefs')).toBe(false);
  });
});

// Round 11 (M1, user: "a ballpark is better than absolutely no reference", with ≈ on the estimates): each kind's
// range says whether it rests on a source (docs/CHARACTER_SOURCES.md) or is an estimate.
describe('estimated ranges (≈)', () => {
  it('every sourced row has a default range', () => {
    for (const st of STYLES) for (const row of SOURCED[st]) expect(DEFAULT_REFERENCES[st][row], `${st} ${row}`).toBeDefined();
  });
  it('the published ones are not estimates: ride frequency (OptimumG), road KPI (Gillespie), road roll centers (Reimpell), Formula Student front', () => {
    for (const st of ['road', 'autocross', 'track'] as const) {
      expect(isEstimate(st, 'front.rideFrequency')).toBe(false);
      expect(isEstimate(st, 'rear.rideFrequency')).toBe(false);
    }
    expect(isEstimate('road', 'front.kpi')).toBe(false);
    expect(isEstimate('road', 'front.rollCenter')).toBe(false);
    expect(isEstimate('road', 'rear.rollCenter')).toBe(false);
    expect(isEstimate('track', 'front.kpi')).toBe(false);
    expect(isEstimate('track', 'front.rollCenter')).toBe(false);
    expect(isEstimate('drag', 'car.antiSquat')).toBe(false);
  });
  it('toe, camber gain and ride height have no published values: estimates for every kind; so are the off-road and towing columns', () => {
    for (const st of STYLES) for (const row of ['front.staticToe', 'rear.staticToe', 'front.camberGain', 'rear.camberGain', 'front.rideHeight', 'rear.rideHeight'] as const) {
      expect(isEstimate(st, row), `${st} ${row}`).toBe(true);
    }
    for (const st of ['offroad', 'towing'] as const) for (const row of Object.keys(DEFAULT_REFERENCES[st]) as (keyof typeof DEFAULT_REFERENCES.road)[]) expect(isEstimate(st, row)).toBe(true);
    expect(isEstimate('road', 'car.rollShare')).toBe(true);
    expect(isEstimate('track', 'rear.rollCenter')).toBe(true);
  });
  it('a range the user edited is theirs: no ≈; set back to the default, it is an estimate again', () => {
    expect(isEstimate('road', 'front.camberGain', [-2, -1])).toBe(false);
    expect(isEstimate('road', 'front.camberGain', DEFAULT_REFERENCES.road['front.camberGain'])).toBe(true);
    expect(isEstimate('road', 'front.camberGain', null)).toBe(true);
  });
});
