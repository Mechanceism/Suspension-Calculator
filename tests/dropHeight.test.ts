import { describe, expect, it } from 'vitest';
import { dropCheck, dropHeight, dropHeightOf, type DropHeight } from '../src/core/tests/drop';
import { assembleVehicle } from '../src/core/optimize/vehicle';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { dropRows, dropFailText } from '../src/app/resultRows';

// Round 11, M4d: the drop height — the highest flat drop (level, from a standstill, onto level ground) with nothing broken
// and the driver unhurt, found by dropping the world car from heights in turn.
const carOf = (preset = 'C') => {
  const p = buildVehicleProblem(defaultDesign(preset) as unknown as AppState).problem;
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry])) as never;
  return { p, geoms, asm: assembleVehicle(p, geoms)! };
};

describe('the drop height (round 11, M4d)', () => {
  it('the default car: about 20 cm, then a front lower ball joint breaks; each drop judged as a run judges it', () => {
    const { p, geoms, asm } = carOf();
    const d = dropHeight(p, asm) as DropHeight;
    expect('why' in d).toBe(false);
    expect(d.above).toBe(false);
    expect(d.height).toBeGreaterThan(0.15);
    expect(d.height).toBeLessThan(0.25);
    // At it nothing fails; its tires reach just under the 4.5× rating, landing at about the free-fall speed (less the wheels' droop).
    expect(d.at.broke).toBeNull();
    expect(d.at.hurt).toBeNull();
    expect(d.at.peak.r).toBeLessThan(4.5);
    expect(d.at.peak.r).toBeGreaterThan(4);
    expect(d.at.landing).toBeGreaterThan(0.8 * Math.sqrt(2 * 9.81 * d.height));
    expect(d.at.landing).toBeLessThan(Math.sqrt(2 * 9.81 * d.height) + 0.01);
    // Within 1 cm above it, a part breaks: a front corner's lower ball joint, just past its own rating.
    expect(d.past!.height - d.height).toBeLessThanOrEqual(0.0101);
    expect(d.past!.broke).toMatchObject({ part: 'lower ball joint' });
    expect(['FL', 'FR']).toContain(d.past!.broke!.id);
    expect(d.past!.broke!.ratio).toBeGreaterThan(1);
    // Higher drops fail too (the search assumes it); lower ones don't.
    for (const H of [0.05, 0.1, 0.15]) expect(dropCheck(p, geoms, H).outcome!.broke).toBeNull();
    for (const H of [0.3, 0.5, 0.8]) expect(dropCheck(p, geoms, H).outcome!.broke).not.toBeNull();
  });

  it('stronger parts: the driver limits it (thrown down into the seat); weaker parts: lower', () => {
    const { p, asm } = carOf();
    // (Round 18, S7: a frame that never gives way either; at its default 6× it gives way at about 0.3 m.)
    const strong = dropHeight(p, asm, { breakAt: 1e6, giveAt: null }) as DropHeight;
    expect(strong.height).toBeGreaterThan(0.6);
    expect(strong.past!.broke).toBeNull();
    expect(strong.past!.hurt!.axis).toBe('z');
    expect(dropFailText(strong.past!)).toMatch(/^driver injury: thrown down into the seat \(the spine compressed\) \(a dynamic response of [\d.]+, past [\d.]+\)$/);
    const weak = dropHeight(p, asm, { breakAt: 3.5 }) as DropHeight;
    expect(weak.height).toBeLessThan(0.15);
    const top = dropHeight(p, asm, { breakAt: 1e6, giveAt: null, top: 0.3 }) as DropHeight;
    const bends = dropHeight(p, asm, { breakAt: 1e6 }) as DropHeight;
    expect(bends.height).toBeLessThan(strong.height);
    expect(bends.past!.bent).toBeTruthy();
    expect(dropFailText(bends.past!)).toMatch(/^(FL|FR|RL|RR) frame gives way at its bump travel stop \([\d.]+ k?J taken, bent about \d+ mm\)$/);
    expect(top.above).toBe(true);
    expect(top.height).toBeCloseTo(0.3, 9);
    expect(top.past).toBeNull();
  });

  it('a car that doesn\'t rest on all four tires has none; the rows say so, or give the height and what fails above it', () => {
    // (The 4-link example rested on its front tires only until the rest-pose fix after M4d: now it has a height.)
    const { p, geoms } = carOf('A4');
    const d = dropHeightOf(p, geoms);
    expect('why' in d!).toBe(false);
    expect((d as DropHeight).height).toBeGreaterThan(0.02);
    const why = 'RL, RR carry almost no load at rest: the car doesn\'t rest on all four tires';
    expect(dropRows('Body', { why })).toMatchObject([{ label: 'Drop height', text: `not found: ${why}` }]);
    expect(dropRows('Body', 'pending')).toMatchObject([{ label: 'Drop height', text: '…' }]);
    expect(dropRows('Body', null)).toEqual([]);
    const o = { height: 0.2, landing: 1.8, broke: null, hurt: null, peak: { r: 4.4, id: 'FL' as const }, beta: 0.3 };
    const rows = dropRows('Body', { height: 0.2, above: false, at: o, past: { ...o, height: 0.21, broke: { id: 'FL', part: 'lower ball joint', ratio: 1.004, r: 4.56, t: 0.27 } } });
    expect(rows.map((x) => [x.label, x.value === undefined ? x.text : +x.value.toFixed(3)])).toEqual([
      ['Drop height', 200], ['Drop height: lands at', 6.48], ['Drop height: what fails above it', 'FL lower ball joint breaks (1.00× its rating; 4.56× the static load at its tire)'],
    ]);
  });
});
