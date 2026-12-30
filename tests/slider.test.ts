// 2026-12-30 (the user: "Some of the sliders are missing tick marks. Some of the sliders aren't centered").
import { describe, expect, it } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Slider, sliderRange, ticksOf } from '../src/app/panels/Slider';

const draw = (p: Partial<Parameters<typeof Slider>[0]>) => renderToStaticMarkup(h(Slider, { min: -60, max: 60, step: 0.5, value: 0, onChange: () => {}, ...p }));
const lefts = (t: string) => [...t.matchAll(/<i[^>]*style="left:calc\(5\.5px \+ \(100% - 11px\) \* ([\d.]+)\)"/g)].map((m) => Number(m[1]));

describe('sliders', () => {
  it('ticks: both ends always, round values between them, none twice', () => {
    for (const [lo, hi, every] of [[-60, 60], [0, 3, 0.25], [-459, 459, 90], [-2, 2], [0, 324], [0, 13.642], [-30, 30], [0.02, 0.4], [0, 1], [-2.36, 2.36], [0, 7]] as [number, number, number?][]) {
      const t = ticksOf(lo, hi, every);
      expect(t[0]).toBe(lo);
      expect(t.at(-1)).toBe(hi);
      expect(t.length).toBeGreaterThan(5);
      expect(t.length).toBeLessThan(20);
      expect(new Set(t).size).toBe(t.length);
      expect([...t].sort((a, b) => a - b)).toEqual(t);
      if (lo < 0) expect(t).toContain(0);
      const steps = t.slice(1, -1).slice(1).map((v, i) => v - t[i + 1]!);
      for (const s of steps) expect(s).toBeCloseTo(steps[0]!, 9);
    }
    expect(ticksOf(5, 5)).toEqual([5]);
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
    // 0–90 m/s shown in km/h: a tick every 50 km/h, at 50/324 of the way.
    const t = lefts(draw({ min: 0, max: 90, per: 3.6 }));
    expect(t[1]).toBeCloseTo(50 / 324, 4);
    expect(t.at(-1)).toBe(1);
  });

  it('can’t be put past its limits, and its buttons sit where they set it', () => {
    const g = draw({ min: -2, max: 2, step: 0.01, marks: [{ at: -1, label: '−1 g' }, { at: 0, label: '0' }, { at: 1, label: '+1 g' }] });
    expect(g).toContain('0.75000) - 20px, 50% + 15px)');
    expect(g).toContain('0.50000);transform:translateX(-50%)');
    let v = NaN;
    const el = Slider({ min: -80, max: 40, step: 1, value: 0, onChange: (x) => { v = x; }, marks: [{ at: -80, label: 'Droop' }, { at: 0, label: '0' }, { at: 40, label: 'Bump' }] }) as { props: { children: [{ props: { children: unknown[] } }, unknown] } };
    const input = el.props.children[0].props.children[1] as { props: { onChange: (e: unknown) => void } };
    input.props.onChange({ target: { value: '75' } });
    expect(v).toBe(40);
    expect(draw({ min: 0, max: 3, step: 0.01, marks: [{ at: 0, label: '0×' }, { at: 1, label: '1×' }] })).toContain('* 0.33333);transform:translateX(-50%)');
  });
});
