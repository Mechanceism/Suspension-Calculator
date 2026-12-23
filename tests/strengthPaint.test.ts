// Round 23, step 4 (the user: "showing colors on components to show show close they are to "breaking" in the results
// tab under another view"): Results → Strength colours each drawn piece by its parts' worst use, on the grip key's scale.
import { describe, expect, it } from 'vitest';
import { pieceOf, partPaint, shareOf, PAINT_NONE } from '../src/app/strengthPaint';
import { gripColor, GRIP_OVER } from '../src/app/gripColors';
import { DoubleWishbone } from '../src/core';
import { vec3 } from '../src/core/math/vec3';
import { SAMPLE_LAYOUTS, SAMPLE_MACPHERSON, SAMPLE_MULTILINK } from '../src/examples/sampleLayouts';
import { DEFAULT_STRENGTH } from '../src/core/suspension/strength';
import { shownCars, CURRENT_ALONE } from '../src/app/snapshots';
import type { PartWorstAt } from '../src/app/panels/PartMargins';

const w = (id: 'FL' | 'FR' | 'RL' | 'RR', part: string, use: number): [string, PartWorstAt] =>
  [`${id} ${part}`, { id, part, test: 't', w: { use, t: 1, segment: 0, load: { part, kind: 'link', axial: 1, length: 1 } } }];

describe('each part on a drawn piece', () => {
  it('arm legs and pivots on their leg, joints, the tie rod and its ends, the coilover, links', () => {
    expect(pieceOf('upper arm, front leg')).toBe('uca0');
    expect(pieceOf('upper arm, rear pivot')).toBe('uca1');
    expect(pieceOf('lower arm, front pivot')).toBe('lca0');
    expect(pieceOf('lower arm, rear leg')).toBe('lca1');
    expect(pieceOf('lower ball joint')).toBe('lcaOut');
    expect(pieceOf('tie rod, outer end')).toBe('tieRod');
    expect(pieceOf('coilover and its mounts')).toBe('spring');
    expect(pieceOf('strut (side load)')).toBe('spring');
    expect(pieceOf('pushrod, upper end')).toBe('pushrod');
    expect(pieceOf('upper rear link, upright end')).toBe('uca1');
    expect(pieceOf('lower front link')).toBe('lca0');
    expect(pieceOf('kingpin')).toBe('upright');
  });

  it('every part the sample layouts have is drawn somewhere', () => {
    for (const g of [SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry, SAMPLE_MACPHERSON, SAMPLE_MULTILINK]) {
      const c = new DoubleWishbone(g);
      for (const l of c.partLoads(c.design(), [vec3(500, 1000, 3000)])![0]!) expect(pieceOf(l.part), l.part).not.toBeNull();
    }
  });
});

describe('the colours', () => {
  it('a piece takes its worst part; with the factor or against the strength alone; red at 100 %', () => {
    const worst = new Map([w('FL', 'lower arm, front leg', 0.3), w('FL', 'lower arm, front pivot', 0.5), w('FL', 'tie rod', 0.7), w('RR', 'lower ball joint', 1.2)]);
    const f = partPaint(worst, DEFAULT_STRENGTH, 'factor')!;
    expect(f.FL!.lca0).toBe(gripColor(0.5 * 1.5));
    expect(f.FL!.tieRod).toBe(GRIP_OVER);
    expect(f.RR!.lcaOut).toBe(GRIP_OVER);
    expect(f.FR).toBeUndefined();
    const s = partPaint(worst, DEFAULT_STRENGTH, 'strength')!;
    expect(s.FL!.tieRod).toBe(gripColor(0.7));
    expect(s.FL!.tieRod).not.toBe(GRIP_OVER);
    // A part's own factor counts.
    const own = { ...DEFAULT_STRENGTH, parts: { FL: { 'tie rod': { source: 'estimate' as const, factor: 1.2 } } } };
    expect(partPaint(worst, own, 'factor')!.FL!.tieRod).toBe(gripColor(0.84));
    expect(partPaint(worst, own, 'factor')!.FR).toBeUndefined();
    expect(partPaint(new Map(), DEFAULT_STRENGTH, 'factor')).toBeNull();
    expect(shareOf(0.5, 2, 'factor')).toBe(1);
    expect(PAINT_NONE).not.toBe(gripColor(0));
  });

  it('Results → Strength shows the cars ticked (snapshots keep their part loads), the current design alone with none', () => {
    const other = { ...CURRENT_ALONE, id: 'x', snap: {} as never };
    expect(shownCars([other], 'strength')).toEqual([other]);
    expect(shownCars([], 'strength')).toEqual([CURRENT_ALONE]);
    expect(shownCars([other], 'tests')).toEqual([other]);
  });
});
