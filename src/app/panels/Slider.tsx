/**
 * The app's slider (2026-12-30; the user: "Some of the sliders are missing tick marks. Some of the sliders aren't
 * centered"; then "Why do the tick spacings change so much slider to slider? … some dont have enough ticks … some values
 * at least on the end ticks would be nice to tell scale"). Its scale is like a ruler's: a tick every 10 to 25 px, however
 * wide it is drawn, always at round values of what it shows; taller ones at the main values, with their numbers where
 * there is room, and always at both ends. A slider that goes both ways has its 0 in the middle, whatever its limits: what
 * is past a limit is drawn dim and can't be picked.
 */
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

const CLEAN = (v: number) => Number(v.toPrecision(12));
/** The least room between two ticks, px. */
const GAP = 10;
/** The knob's width, px: its middle runs from half of it in to half of it short of the end. */
const KNOB = 11;

/** The steps between ticks and between the taller ones. `angle`: a wheel's, in parts of a turn. */
export function scaleSteps(span: number, px: number, angle = false): [minor: number, major: number] {
  if (!(span > 0)) return [1, 5];
  const least = (span * GAP) / Math.max(40, px);
  if (angle) {
    const f = ([[5, 45], [10, 90], [15, 90], [30, 90], [45, 180], [90, 360], [180, 720]] as [number, number][]).find(([m]) => m >= least - 1e-9);
    if (f) return f;
  }
  const e = 10 ** Math.floor(Math.log10(least) + 1e-9);
  const [k, main] = ([[1, 5], [2, 10], [5, 10], [10, 50]] as const).find(([m]) => m * e >= least * (1 - 1e-9))!;
  return [CLEAN(k * e), CLEAN(main * e)];
}

export interface Tick { at: number; main: boolean }
/** The ticks, lo to hi: round values, and both ends (a round one nearly on an end gives way to it). */
export function ticksOf(lo: number, hi: number, px: number, angle = false): Tick[] {
  const span = hi - lo;
  if (!(span > 0)) return [{ at: lo, main: true }];
  const [s, main] = scaleSteps(span, px, angle);
  const near = Math.min(0.45 * s, (5 * span) / Math.max(40, px));
  const mid: Tick[] = [];
  for (let k = Math.ceil(lo / s - 1e-9); k * s <= hi + 1e-9; k++) {
    const v = CLEAN(k * s);
    if (v - lo > near && hi - v > near) mid.push({ at: v === 0 ? 0 : v, main: Math.abs(v / main - Math.round(v / main)) < 1e-6 });
  }
  return [{ at: lo, main: true }, ...mid, { at: hi, main: true }];
}

/** A number on the scale: as many places as the main values need, the ends to three figures. */
export const scaleText = (v: number): string => {
  const a = Math.abs(v), t = a >= 100 ? a.toFixed(0) : String(Number(a.toPrecision(a < 1 ? 2 : 3)));
  return `${v < 0 && t !== '0' ? '−' : ''}${t}`;
};
/**
 * Which ticks have their number: both ends, 0, and every main value — or every second, fourth… of them, as there is room —
 * the same both ways. `x`: where a value is, px.
 */
export function numbersOf(ticks: Tick[], x: (v: number) => number, unit = ''): { at: number; text: string }[] {
  const lo = ticks[0]!, hi = ticks.at(-1)!;
  const said = (t: Tick) => ({ at: t.at, text: `${scaleText(t.at)}${t === lo || t === hi ? unit : ''}` });
  type Said = ReturnType<typeof said>;
  const half = (n: Said) => 3.1 * n.text.length + 4;
  const clear = (a: Said, b: Said) => Math.abs(x(a.at) - x(b.at)) > half(a) + half(b);
  if (lo === hi) return [said(lo)];
  const ends = [said(lo), said(hi)];
  const main = ticks.filter((t) => (t.main || t.at === 0) && t !== lo && t !== hi).map(said);
  const step = Math.min(...main.slice(1).map((t, i) => t.at - main[i]!.at));
  for (const every of [1, 2, 4, 5, 10]) {
    const some = main.filter((t) => t.at === 0 || Math.abs(t.at / (step * every) - Math.round(t.at / (step * every))) < 1e-6);
    // (One too near an end gives way to it, and so does its like on the other side.)
    const near = new Set(some.filter((t) => ends.some((e) => !clear(t, e))).map((t) => Math.abs(t.at)));
    const kept = some.filter((t) => t.at === 0 || !near.has(Math.abs(t.at)));
    if (every < 10 && kept.some((t, i) => i > 0 && !clear(t, kept[i - 1]!))) continue;
    return [ends[0]!, ...(every < 10 ? kept : kept.filter((t) => t.at === 0)), ends[1]!];
  }
  return ends;
}

/** What the slider runs over: as given, or as far both ways as the longer one (whole steps from 0, so it can rest at 0). */
export function sliderRange(min: number, max: number, step: number, centred: boolean): [number, number] {
  if (!centred) return [min, max];
  const m = CLEAN(Math.ceil(Math.max(Math.abs(min), Math.abs(max)) / step - 1e-9) * step);
  return [-m, m];
}

export interface Mark { at: number; label: string; title?: string; disabled?: boolean }

export function Slider({ min, max, step, value, onChange, reset, centred = min < 0 && max > 0, per = 1, angle, unit, numbers = true, marks, disabled, className }: {
  min: number; max: number; step: number; value: number;
  onChange: (v: number) => void;
  /** Double-click puts it here. */
  reset?: number;
  /** 0 in the middle (else as its limits are). */
  centred?: boolean;
  /** Shown units per unit of the value (a speed in km/h): the ticks are round in what is shown. */
  per?: number;
  /** A wheel's angle: its ticks in parts of a turn. */
  angle?: boolean;
  /** Written after the numbers at the ends (°, %, ×). */
  unit?: string;
  /** The numbers under the scale (off where what is set has no unit). */
  numbers?: boolean;
  /** Buttons under it that set a value. */
  marks?: Mark[];
  disabled?: boolean;
  className?: string;
}) {
  const [lo, hi] = sliderRange(min, max, step, centred);
  // (As wide as it is drawn: the ticks are as far apart on a long one as on a short one.)
  const box = useRef<HTMLSpanElement>(null);
  const [wide, setWide] = useState(200);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const look = () => { if (el.clientWidth) setWide(el.clientWidth); };
    look();
    const o = new ResizeObserver(look);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  const at = (v: number) => (hi > lo ? Math.min(1, Math.max(0, (v - lo) / (hi - lo))) : 0);
  const px = (v: number) => `calc(${KNOB / 2}px + (100% - ${KNOB}px) * ${at(v).toFixed(5)})`;
  const [ticks, nums] = useMemo(() => {
    const t = ticksOf(lo * per, hi * per, wide - KNOB, angle);
    return [t, numbers ? numbersOf(t, (v) => ((v / per - lo) / (hi - lo || 1)) * (wide - KNOB), unit) : []];
  }, [lo, hi, per, wide, angle, numbers, unit]);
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
      <span className="slide-box" ref={box}>
        <span className="slide-ticks" aria-hidden="true">
          {ticks.map((t) => <i key={t.at} className={t.at === 0 && lo < 0 ? 'zero' : t.main ? 'main' : undefined} style={{ left: px(t.at / per) }} />)}
        </span>
        <input type="range" min={lo} max={hi} step={step} value={value} disabled={disabled}
          onChange={(e) => put(Number(e.target.value))} onDoubleClick={reset === undefined ? undefined : () => put(reset)} />
        {out.left > 0.005 && <span className="slide-out" style={{ left: 0, width: px(min) }} />}
        {out.right > 0.005 && <span className="slide-out" style={{ right: 0, left: px(max) }} />}
      </span>
      {nums.length > 0 && (
        <span className="slide-nums" aria-hidden="true">
          {nums.map((n, i) => <span key={n.at} style={i === 0 ? { left: 0 } : i === nums.length - 1 ? { right: 0 } : { left: px(n.at / per), transform: 'translateX(-50%)' }}>{n.text}</span>)}
        </span>
      )}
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
