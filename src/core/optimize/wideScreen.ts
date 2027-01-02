/**
 * Round 47, B4 (the user: "calculate 1 path … move every variation of every joint … all on the same path … choose which
 * are the best"): the wide screen. Each round, before its usual batches, the driving search screens many designs around
 * the kept one on the round's own plan (the driver holds the kept design's line and ways: no search of its own, round
 * 46's screen), in stages, and drives only the best few in full (only those can be kept):
 *   1. each free coordinate alone, both ways, at three sizes (`oneAtATime`);
 *   2. the coordinates that barely change the score dropped (`mattering`);
 *   3. mixed moves of those that matter, spread evenly over them (a Latin hypercube, in mirrored pairs), and the good
 *      single moves put together (`mixedWide`, `together`);
 *   4. a model learned from all of those screened (`src/core/optimize/lapModel.ts`) asked for the best of a larger
 *      spread, those screened, a few times over (`modelPool`);
 *   5. the best (fewest Fails, the Must level, the score) driven in full.
 * Everything here is drawn from the run's seeded stream and worked out in order: the same run screens the same designs.
 * (A Latin hypercube, not a Sobol sequence: it spreads as evenly over each coordinate and needs no table of direction
 * numbers for a count of coordinates that changes from car to car; MATH § *The wide screen*.)
 */
import { SEARCH_SIGMA_MAX } from './driveSearch';

/** The three sizes of the single moves, as multiples of the search's step (each at most SEARCH_SIGMA_MAX of the range). */
export const WIDE_SIZES = [0.5, 1, 2] as const;
/** Stage 2: a coordinate is kept when its largest change of the score is at least this share of the largest one's… */
export const WIDE_KEEP_SHARE = 0.05;
/** …and at most this many are kept (the mixed moves' spread thins as the coordinates grow). */
export const WIDE_KEEP_MOST = 16;

const clampTo = (lo: readonly number[], hi: readonly number[]) => (v: number, i: number) => Math.min(hi[i]!, Math.max(lo[i]!, v));
const moved = (c: readonly number[], x: readonly number[]) => c.some((v, i) => Math.abs(v - x[i]!) > 1e-9);

/** The free coordinates (a range and room in it). */
export const freeCoords = (lo: readonly number[], hi: readonly number[], scale: readonly number[]) =>
  scale.map((s, i) => (s > 0 && hi[i]! > lo[i]! ? i : -1)).filter((i) => i >= 0);

/** A single move: coordinate `i`, one way (`sign`), `size` times the step; `x` the design. */
export interface OneMove { i: number; sign: 1 | -1; size: number; x: number[] }

/** Stage 1: every free coordinate alone, both ways, at each size (clamped; ones that don't move or `ok` turns down left out). */
export function oneAtATime(
  x: readonly number[], lo: readonly number[], hi: readonly number[], scale: readonly number[], sigma: number,
  ok: (x: number[]) => boolean = () => true, sizes: readonly number[] = WIDE_SIZES,
): OneMove[] {
  const clamp = clampTo(lo, hi), out: OneMove[] = [];
  for (const i of freeCoords(lo, hi, scale)) {
    for (const size of sizes) {
      const step = Math.min(SEARCH_SIGMA_MAX, sigma * size) * scale[i]!;
      for (const sign of [1, -1] as const) {
        const c = x.slice();
        c[i] = clamp(x[i]! + sign * step, i);
        if (!moved(c, x) || out.some((o) => o.i === i && Math.abs(o.x[i]! - c[i]!) < 1e-12) || !ok(c)) continue;
        out.push({ i, sign, size, x: c });
      }
    }
  }
  return out;
}

/** A coordinate's effect from its single moves: the largest change of the score either way, and its best move. */
export interface Effect { i: number; spread: number; best: number; move: number[] | null }

/**
 * Each coordinate's effect from the screened single moves (`scores[k]` for `moves[k]`; null: it failed or wasn't
 * solved, counted as a change as large as the largest seen, so a coordinate that breaks the car is kept), from `base`.
 */
export function coordinateEffects(moves: readonly OneMove[], scores: readonly (number | null)[], base: number): Effect[] {
  const by = new Map<number, { d: (number | null)[]; ks: number[] }>();
  moves.forEach((m, k) => { const e = by.get(m.i) ?? { d: [], ks: [] }; e.d.push(scores[k] === null || scores[k] === undefined ? null : scores[k]! - base); e.ks.push(k); by.set(m.i, e); });
  const seen = Math.max(0, ...[...by.values()].flatMap((e) => e.d.filter((v): v is number => v !== null).map(Math.abs)));
  return [...by.entries()].map(([i, e]) => {
    const spread = Math.max(0, ...e.d.map((v) => (v === null ? seen : Math.abs(v))));
    let best = 0, move: number[] | null = null;
    e.d.forEach((v, j) => { if (v !== null && v < best) { best = v; move = moves[e.ks[j]!]!.x; } });
    return { i, spread, best, move };
  });
}

/** Stage 2: the coordinates that matter, largest effect first (ties by coordinate), at most `most`. */
export function mattering(effects: readonly Effect[], share = WIDE_KEEP_SHARE, most = WIDE_KEEP_MOST): number[] {
  const top = Math.max(0, ...effects.map((e) => e.spread));
  if (!(top > 1e-12)) return [];
  return effects.filter((e) => e.spread >= share * top && e.spread > 1e-12).sort((a, b) => b.spread - a.spread || a.i - b.i).slice(0, most).map((e) => e.i);
}

/**
 * `count` points spread evenly over `dims` coordinates in (−1, 1): a Latin hypercube (each coordinate's range cut into
 * `count` equal slices, one point in each, the slices shuffled per coordinate), from `rand`.
 */
export function latinHypercube(count: number, dims: number, rand: () => number): number[][] {
  if (count < 1 || dims < 1) return [];
  const cols = Array.from({ length: dims }, () => {
    const order = Array.from({ length: count }, (_, k) => k);
    for (let k = count - 1; k > 0; k--) { const j = Math.floor(rand() * (k + 1)) % (k + 1); [order[k], order[j]] = [order[j]!, order[k]!]; }
    return order.map((s) => -1 + (2 * (s + rand())) / count);
  });
  return Array.from({ length: count }, (_, k) => cols.map((c) => c[k]!));
}

/**
 * Stage 3: mixed moves of the coordinates that matter, `count` of them in mirrored pairs (x + d, x − d), each d a Latin
 * hypercube point times `size` (a share of each range, at most SEARCH_SIGMA_MAX) — those `ok` turns down left out.
 */
export function mixedWide(
  x: readonly number[], lo: readonly number[], hi: readonly number[], scale: readonly number[], coords: readonly number[],
  size: number, count: number, rand: () => number, ok: (x: number[]) => boolean = () => true,
): number[][] {
  if (!coords.length || count < 1) return [];
  const clamp = clampTo(lo, hi), s = Math.min(SEARCH_SIGMA_MAX, size), out: number[][] = [];
  for (const u of latinHypercube(Math.ceil(count / 2), coords.length, rand)) {
    for (const sign of [1, -1]) {
      if (out.length >= count) break;
      const c = x.slice();
      coords.forEach((i, j) => { c[i] = clamp(x[i]! + sign * u[j]! * s * scale[i]!, i); });
      if (moved(c, x) && ok(c)) out.push(c);
    }
  }
  return out;
}

/**
 * Stage 3 too: the single moves that bettered the score put together (each coordinate's best), all of them and at a half
 * and a quarter of the way — the trend among them.
 */
export function together(x: readonly number[], effects: readonly Effect[], ok: (x: number[]) => boolean = () => true): number[][] {
  const good = effects.filter((e) => e.move && e.best < 0);
  if (good.length < 2) return [];
  const out: number[][] = [];
  for (const t of [1, 0.5, 0.25]) {
    const c = x.slice();
    for (const e of good) c[e.i] = x[e.i]! + t * (e.move![e.i]! - x[e.i]!);
    if (moved(c, x) && ok(c) && !out.some((o) => !moved(o, c))) out.push(c);
  }
  return out;
}

/** A model's inputs for a design: the coordinates that matter, from x, in shares of their ranges. */
export const wideFeatures = (c: readonly number[], x: readonly number[], scale: readonly number[], coords: readonly number[]) =>
  coords.map((i) => (c[i]! - x[i]!) / scale[i]!);

/**
 * Stage 4: a pool to ask the model about: `count` mixed moves (as `mixedWide`) at the largest size screened so far, and
 * half as large, for the model to choose from.
 */
export function modelPool(
  x: readonly number[], lo: readonly number[], hi: readonly number[], scale: readonly number[], coords: readonly number[],
  size: number, count: number, rand: () => number, ok: (x: number[]) => boolean = () => true,
): number[][] {
  const half = Math.floor(count / 2);
  return [...mixedWide(x, lo, hi, scale, coords, size, count - half, rand, ok), ...mixedWide(x, lo, hi, scale, coords, size / 2, half, rand, ok)];
}
