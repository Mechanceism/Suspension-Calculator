// 2026-12-30 (the user: "Some of the sliders are missing tick marks. Some of the sliders aren't centered"; then "Why do the
// tick spacings change so much slider to slider? … some dont have enough ticks … values at least on the end ticks").
import { describe, expect, it } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { numbersOf, scaleText, Slider, sliderRange, ticksOf } from '../src/app/panels/Slider';

const draw = (p: Partial<Parameters<typeof Slider>[0]>) => renderToStaticMarkup(h(Slider, { min: -60, max: 60, step: 0.5, value: 0, onChange: () => {}, ...p }));
const lefts = (t: string) => [...t.matchAll(/<i[^>]*style="left:calc\(5\.5px \+ \(100% - 11px\) \* ([\d.]+)\)"/g)].map((m) => Number(m[1]));

describe('sliders', () => {
  const ALL: [number, number, boolean?][] = [[-60, 60], [0, 3], [-459, 459, true], [-732, 732, true], [-2, 2], [0, 324], [0, 201.3], [0, 13.642], [-30, 30], [-20, 20], [10, 100], [-2.36, 2.36], [0, 0.4]];
  it('ticks: both ends always, round values between them, as far apart on every slider whatever its width', () => {
    for (const [lo, hi, angle] of ALL) for (const px of [140, 180, 325, 450, 900]) {
      const t = ticksOf(lo, hi, px, angle).map((x) => x.at);
      expect(t[0]).toBe(lo);
      expect(t.at(-1)).toBe(hi);
      if (lo < 0) expect(t).toContain(0);
      const steps = t.slice(1, -1).slice(1).map((v, i) => v - t[i + 1]!);
      for (const s of steps) expect(s).toBeCloseTo(steps[0]!, 9);
      const gap = (steps[0]! / (hi - lo)) * px;
      expect(gap, `${lo}…${hi} at ${px} px`).toBeGreaterThan(9.9);
      expect(gap, `${lo}…${hi} at ${px} px`).toBeLessThan(25.1);
    }
    expect(ticksOf(5, 5, 200)).toHaveLength(1);
    // A steering wheel's: in parts of a turn, the quarter turns taller.
    const w = ticksOf(-459, 459, 325, true);
    expect(w.filter((x) => x.main).map((x) => x.at)).toEqual([-459, -360, -270, -180, -90, 0, 90, 180, 270, 360, 459]);
    expect(w).toHaveLength(31); // (Those at ±450° give way to the ends.)
  });

  it('numbers: at both ends and 0, the main values where there is room, the same both ways, none on another', () => {
    for (const [lo, hi, angle] of ALL) for (const px of [140, 325, 900]) {
      const n = numbersOf(ticksOf(lo, hi, px, angle), (v) => ((v - lo) / (hi - lo)) * px, '°');
      expect(n[0]!.at).toBe(lo);
      expect(n.at(-1)!.at).toBe(hi);
      expect(n.at(-1)!.text.endsWith('°')).toBe(true);
      if (lo < 0) expect(n.map((x) => x.text)).toContain('0');
      if (lo === -hi) expect(n.map((x) => -x.at + 0).reverse()).toEqual(n.map((x) => x.at));
      for (let i = 1; i < n.length; i++) expect(((n[i]!.at - n[i - 1]!.at) / (hi - lo)) * px).toBeGreaterThan(3 * (n[i]!.text.length + n[i - 1]!.text.length));
    }
    const load = numbersOf(ticksOf(0, 3, 170), (v) => (v / 3) * 170, '×');
    expect(load.map((x) => x.text)).toEqual(['0×', '1', '2', '3×']);
    expect([-459, -2.3622, 0.25, 201.33, 0].map(scaleText)).toEqual(['−459', '−2.36', '0.25', '201', '0']);
    expect(draw({ min: -459, max: 459, angle: true, unit: '°' })).toMatch(/slide-nums.*−459°.*>0<.*459°/);
    expect(draw({ numbers: false })).not.toContain('slide-nums');
  });

  it('one that goes both ways has 0 in the middle, on a step, whatever its limits', () => {
    expect(sliderRange(-458.18, 458.18, 1, true)).toEqual([-459, 459]);
    expect(sliderRange(-68.4, 40, 0.5, true)).toEqual([-68.5, 68.5]);
    expect(sliderRange(0, 90, 0.5, false)).toEqual([0, 90]);
    const t = draw({ min: -80, max: 40 });
    expect(t).toContain('min="-80" max="80"');
    expect(t).toMatch(/<i class="zero" style="left:calc\(5\.5px \+ \(100% - 11px\) \* 0\.50000\)"/);
    // (What is past the shorter limit is drawn as out of reach.)
    expect(t.match(/slide-out/g)).toHaveLength(1);
    expect(draw({})).not.toContain('slide-out');
  });

  it('the ticks are round in the units shown', () => {
    // 0–90 m/s shown in km/h: a tick every 20 km/h, at 20/324 of the way.
    const t = lefts(draw({ min: 0, max: 90, per: 3.6 }));
    expect(t[1]).toBeCloseTo(20 / 324, 4);
    expect(t.at(-1)).toBe(1);
  });

  it('can’t be put past its limits, and its buttons sit where they set it', () => {
    const g = draw({ min: -2, max: 2, step: 0.01, marks: [{ at: -1, label: '−1 g' }, { at: 0, label: '0' }, { at: 1, label: '+1 g' }] });
    expect(g).toContain('0.75000) - 20px, 50% + 15px)');
    expect(g).toContain('0.50000);transform:translateX(-50%)');
    // (Dragged past its shorter limit: held there.)
    let v = NaN;
    function Drag() {
      const el = Slider({ min: -80, max: 40, step: 1, value: 0, onChange: (x) => { v = x; } }) as { props: { children: [{ props: { children: unknown[] } }] } };
      (el.props.children[0].props.children[1] as { props: { onChange: (e: unknown) => void } }).props.onChange({ target: { value: '75' } });
      return null;
    }
    renderToStaticMarkup(h(Drag));
    expect(v).toBe(40);
    expect(draw({ min: 0, max: 3, step: 0.01, marks: [{ at: 0, label: '0×' }, { at: 1, label: '1×' }] })).toContain('* 0.33333);transform:translateX(-50%)');
  });
});
