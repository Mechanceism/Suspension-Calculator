// Round 12, N5 (user): "The characteristics tab only shows one vehicle and the vertical line is not in the right spot
// anyway. This needs to be able to support multiple vehicles and report only on the vehicles selected. Units and a scale
// on the characteristcs are needed too."
import { beforeEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useApp, baseDesign } from '../src/app/store';
import { useSnapshots, comparedCars, compareWithProfile, setShown, CURRENT, DEFAULT_CAR_ID } from '../src/app/snapshots';
import { CAR_PROFILES } from '../src/app/carProfiles';
import { characterValues, useCharacterRefs } from '../src/app/character';
import { CharacterPanel, niceTicks, stripScale } from '../src/app/panels/CharacterPanel';
import { STYLES, type Range } from '../src/core/vehicle/character';

describe('the scale under a characteristic', () => {
  it('round ticks, 1, 2 or 5 apart', () => {
    expect(niceTicks(-5.9, 0.9).ticks).toEqual([-4, -2, 0]);
    expect(niceTicks(-0.33, 0.12)).toEqual({ ticks: [-0.3, -0.2, -0.1, 0, 0.1], digits: 1 });
    expect(niceTicks(0, 160).ticks).toEqual([0, 50, 100, 150]);
  });
  it('every range and every car in view; a value is placed by where it is between the ends', () => {
    const sc = stripScale([[-3, -1], [-1, 0.2]], [0, -1.5, null])!;
    expect(sc.lo).toBeLessThan(-3); expect(sc.hi).toBeGreaterThan(0.2);
    expect(sc.at(sc.lo)).toBe(0); expect(sc.at(sc.hi)).toBe(1);
    expect(sc.at(-1.4)).toBeCloseTo((-1.4 - sc.lo) / (sc.hi - sc.lo), 12);
    // A car outside every range widens the scale to it.
    expect(stripScale([[0, 1]], [5])!.hi).toBeGreaterThan(5);
  });
});

describe('Results → Character: every car ticked, each in its color (N5)', () => {
  beforeEach(() => {
    useApp.getState().applyDesign(baseDesign(), 'Mine', null);
    useSnapshots.setState({ list: [], shown: [], currentOn: true, currentListed: true, order: [] });
  });

  it('a mark per car ticked, in its color, where its value is on the scale; the current design not ticked: no mark of it', () => {
    const fsae = compareWithProfile(CAR_PROFILES.find((c) => c.id === 'road')!.id)!, d = compareWithProfile(DEFAULT_CAR_ID)!;
    setShown(CURRENT, false);
    const cars = comparedCars();
    expect(cars.map((c) => c.id)).toEqual([fsae.id, d.id]);
    const html = renderToStaticMarkup(createElement(CharacterPanel, { cars }));
    // Both cars' columns and summaries, nothing of the current design.
    expect(html).toContain('“Road car'); // (round 47, B10: the default car is the FSAE one, so the road car is the other)
    expect(html).not.toContain('Current design:');
    expect(html).not.toContain(`data-car="${CURRENT}"`);
    // The first strip (front static camber): each car's mark at its value, in its color.
    const strip = html.slice(html.indexOf('class="char-strip"'), html.indexOf('class="char-axis"'));
    const refs = useCharacterRefs.getState().refs;
    const ranges = STYLES.map((st) => refs[st]['front.staticCamber']).filter((r): r is Range => !!r);
    const vals = cars.map((c) => characterValues(c.snap!.design)['front.staticCamber']);
    expect(vals[0]).not.toBeCloseTo(vals[1]!, 3); // (the two differ, so the marks are apart)
    const sc = stripScale(ranges, vals)!;
    for (const [i, c] of cars.entries()) {
      const m = new RegExp(`data-car="${c.id}"[^>]*style="left:([0-9.]+)%;background:${c.color}`).exec(strip);
      expect(m, c.label).not.toBeNull();
      expect(Number(m![1]) / 100).toBeCloseTo(sc.at(vals[i]!), 6);
    }
    // The scale: its ticks, the last one with the row's unit.
    expect(html).toMatch(/class="char-axis">(<span[^>]*>[^<]*<\/span>)+/);
    expect(html.slice(html.indexOf('class="char-axis"')).split('</div>')[0]).toContain(' °');
  });

  it('nothing ticked: says so', () => {
    setShown(CURRENT, false);
    expect(renderToStaticMarkup(createElement(CharacterPanel, { cars: comparedCars() }))).toContain('Nothing ticked');
  });
});
