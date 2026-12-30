/**
 * The app's slider (2026-12-30; the user: "Some of the sliders are missing tick marks. Some of the sliders aren't
 * centered"): its ticks are at round values of what it shows, both ends marked, each one drawn as its own line (a
 * repeating pattern lost those that fell between two pixels, and always the last). A slider that goes both ways has its
 * 0 in the middle and marked, whatever its limits: what is past a limit is drawn dim and can't be picked.
 */
import type { CSSProperties } from 'react';

const CLEAN = (v: number) => Number(v.toPrecision(12));

/** The step between ticks: 1, 2 or 5 × 10ⁿ, the finest with at most `most` steps over the span. */
export function tickStep(span: number, most = 16): number {
  if (!(span > 0)) return 1;
  const e = 10 ** Math.floor(Math.log10(span / most));
  return CLEAN(e * [1, 2, 5, 10].find((k) => span / (e * k) <= most + 1e-9)!);
}

/** Where the ticks are, lo to hi: round values, and both ends (a round one nearly on an end gives way to it). */
export function ticksOf(lo: number, hi: number, every?: number): number[] {
  const span = hi - lo;
  if (!(span > 0)) return [lo];
  const s = every && span / every <= 24 ? every : tickStep(span);
  const mid: number[] = [];
  for (let k = Math.ceil(lo / s - 1e-9); k * s <= hi + 1e-9; k++) {
    const v = CLEAN(k * s);
    if (v - lo > 0.02 * span && hi - v > 0.02 * span) mid.push(v === 0 ? 0 : v);
  }
  return [lo, ...mid, hi];
}

/** What the slider runs over: as given, or as far both ways as the longer one (whole steps from 0, so it can rest at 0). */
export function sliderRange(min: number, max: number, step: number, centred: boolean): [number, number] {
  if (!centred) return [min, max];
  const m = CLEAN(Math.ceil(Math.max(Math.abs(min), Math.abs(max)) / step - 1e-9) * step);
  return [-m, m];
}

export interface Mark { at: number; label: string; title?: string; disabled?: boolean }

export function Slider({ min, max, step, value, onChange, reset, centred = min < 0 && max > 0, per = 1, every, marks, disabled, className }: {
  min: number; max: number; step: number; value: number;
  onChange: (v: number) => void;
  /** Double-click puts it here. */
  reset?: number;
  /** 0 in the middle (else as its limits are). */
  centred?: boolean;
  /** Shown units per unit of the value (a speed in km/h): the ticks are round in what is shown. */
  per?: number;
  /** A tick every so many shown units (steering: a quarter turn). */
  every?: number;
  /** Buttons under it that set a value. */
  marks?: Mark[];
  disabled?: boolean;
  className?: string;
}) {
  const [lo, hi] = sliderRange(min, max, step, centred);
  const at = (v: number) => (hi > lo ? Math.min(1, Math.max(0, (v - lo) / (hi - lo))) : 0);
  // (The knob's middle runs from half its width in to half its width short of the end.)
  const px = (v: number) => `calc(5.5px + (100% - 11px) * ${at(v).toFixed(5)})`;
  const put = (v: number) => onChange(Math.min(max, Math.max(min, v)));
  const out = { left: at(min), right: 1 - at(max) };
  // A button under the value it sets: its middle there, kept inside the slider and clear of the 0 button.
  const under = ({ at: v, label }: Mark): CSSProperties => {
    const p = at(v), half = `${8 + 3 * label.length}px`;
    if (p < 0.03) return { left: 0 };
    if (p > 0.97) return { right: 0 };
    if (!centred || v === 0) return { left: px(v), transform: 'translateX(-50%)' };
    return v > 0 ? { left: `max(${px(v)} - ${half}, 50% + 15px)` } : { right: `max(100% - ${px(v)} - ${half}, 50% + 15px)` };
  };
  return (
    <span className={`slide${className ? ` ${className}` : ''}`}>
      <span className="slide-box">
        <span className="slide-ticks" aria-hidden="true">
          {ticksOf(lo * per, hi * per, every).map((t) => <i key={t} className={t === 0 && lo < 0 ? 'zero' : undefined} style={{ left: px(t / per) }} />)}
        </span>
        <input type="range" min={lo} max={hi} step={step} value={value} disabled={disabled}
          onChange={(e) => put(Number(e.target.value))} onDoubleClick={reset === undefined ? undefined : () => put(reset)} />
        {out.left > 0.005 && <span className="slide-out" style={{ left: 0, width: px(min) }} />}
        {out.right > 0.005 && <span className="slide-out" style={{ right: 0, left: px(max) }} />}
      </span>
      {marks && (
        <span className="quick placed">
          {marks.map((m) => (
            <button key={m.at} type="button" title={m.title} disabled={disabled || m.disabled} onClick={() => put(m.at)} style={under(m)}>{m.label}</button>
          ))}
        </span>
      )}
    </span>
  );
}
