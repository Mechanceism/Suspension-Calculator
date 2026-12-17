/**
 * Round 10, L4i: the optimize loop's driving search. The points' optimizer works on steady states (a proxy for
 * the lap); its move often makes the lap as driven worse. Between its rounds, the loop also tries small random
 * changes around the kept design, drives them (several at once), and keeps the best when it really lowers the
 * score: a (1+λ) evolution strategy with mirrored samples and a step size that grows after a success and shrinks
 * after a miss (docs/MATH.md § Driving search).
 */

/** The step size: a share of each coordinate's range (the user's range, not the widened one). */
export const SEARCH_SIGMA0 = 0.05;
export const SEARCH_SIGMA_MIN = 0.004;
export const SEARCH_SIGMA_MAX = 0.4;

/** After a batch: larger after a success, smaller after a miss (within the limits). */
export const nextSigma = (sigma: number, improved: boolean) =>
  improved ? Math.min(SEARCH_SIGMA_MAX, sigma * 1.5) : Math.max(SEARCH_SIGMA_MIN, sigma * 0.6);

/** A standard normal draw (Box–Muller). */
export function gaussian(rand: () => number): number {
  const u = Math.max(1e-12, rand()), v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/**
 * `count` designs around x, in mirrored pairs (x + d, x − d): each coordinate (with a range: scale > 0) moved
 * by sigma × its scale × a normal draw, with probability `share` (at least one: a few coordinates at a time
 * find better more often than all at once), then clamped to [lo, hi]. Designs `ok` turns down (past a
 * characteristic limit) or that don't move are drawn again, up to `maxDraws` draws in all.
 */
export function searchCandidates(
  x: number[], lo: number[], hi: number[], scale: number[], sigma: number, count: number,
  { rand = Math.random, ok = () => true, share, maxDraws = count * 10 }: { rand?: () => number; ok?: (x: number[]) => boolean; share?: number; maxDraws?: number } = {},
): number[][] {
  const free = scale.map((s, i) => (s > 0 && hi[i]! > lo[i]! ? i : -1)).filter((i) => i >= 0);
  const out: number[][] = [];
  if (!free.length || count < 1) return out;
  const p = share ?? Math.min(1, Math.max(3 / free.length, 0.3));
  const clamp = (v: number, i: number) => Math.min(hi[i]!, Math.max(lo[i]!, v));
  const moves = (c: number[]) => c.some((v, i) => Math.abs(v - x[i]!) > 1e-9);
  let draws = 0;
  while (out.length < count && draws < maxDraws) {
    draws++;
    const d = x.map(() => 0);
    let picked = free.filter(() => rand() < p);
    if (!picked.length) picked = [free[Math.floor(rand() * free.length) % free.length]!];
    for (const i of picked) d[i] = sigma * scale[i]! * gaussian(rand);
    for (const sign of [1, -1]) {
      if (out.length >= count) break;
      const c = x.map((v, i) => clamp(v + sign * d[i]!, i));
      if (moves(c) && ok(c)) out.push(c);
    }
  }
  return out;
}

/**
 * Round 14, P7: far moves. Measured on the user's Visceral 2 (GOALS P6): the lap time is flat on one ladder rung
 * (0.36 ms/mm) with walls of 1–4 % where the driver's ladder changes rung, and a faster rung 7 mm away, behind a
 * slower one; small moves never leave the rung. So a share of each batch moves a couple of coordinates far.
 */
export const SEARCH_WIDE_SIGMA = 0.15;
/** The share of a batch moved far (whole mirrored pairs; none in a batch under 4). */
export const SEARCH_WIDE_SHARE = 0.25;
/** How many of a batch of `count` are far moves. */
export const wideCount = (count: number) => (count < 4 ? 0 : 2 * Math.max(1, Math.round((count * SEARCH_WIDE_SHARE) / 2)));

/**
 * A batch: near moves (sigma, as `searchCandidates`) and, last, far ones (`wideCount`: about two coordinates at a
 * time, SEARCH_WIDE_SIGMA or twice sigma when larger, at most SEARCH_SIGMA_MAX). `far` = how many at the end are far.
 */
export function mixedCandidates(
  x: number[], lo: number[], hi: number[], scale: number[], sigma: number, count: number,
  opts: { rand?: () => number; ok?: (x: number[]) => boolean; farCount?: number } = {},
): { cands: number[][]; far: number } {
  // (`farCount`: how many far, when the batch is shared with other tries — round 14, P12.)
  const nFar = Math.min(count, opts.farCount ?? wideCount(count));
  const near = searchCandidates(x, lo, hi, scale, sigma, count - nFar, { rand: opts.rand, ok: opts.ok });
  const free = scale.filter((s, i) => s > 0 && hi[i]! > lo[i]!).length;
  const far = nFar ? searchCandidates(x, lo, hi, scale, Math.min(SEARCH_SIGMA_MAX, Math.max(SEARCH_WIDE_SIGMA, 2 * sigma)), nFar, { rand: opts.rand, ok: opts.ok, share: Math.min(1, 2 / Math.max(free, 1)) }) : [];
  return { cands: [...near, ...far], far: far.length };
}

/**
 * Round 14, P11 (the user: "does it analyze the trend of all the accepted changes … this change progressively got better
 * in this direction … this trend reaches a peak at this location, then jump to that point"): the search keeps a trend,
 * the direction of the accepted changes, with momentum — the last change plus half the trend before it when they
 * agree (their dot product positive), else the last change alone. Its tries go one and two of it further (a pattern
 * move), and through the scores along that line a parabola's lowest point (`lineVertex`).
 */
export function nextTrend(prev: number[] | null, d: number[]): number[] {
  if (!d.some((v) => v !== 0)) return prev ?? d;
  if (!prev || prev.length !== d.length) return d.slice();
  const dot = d.reduce((a, v, i) => a + v * prev[i]!, 0);
  return dot > 0 ? d.map((v, i) => v + 0.5 * prev[i]!) : d.slice();
}

/** The designs x + t · dir for each t, clamped to [lo, hi]; ones that don't move, repeat one before or `ok` turns down left out. */
export function trendTries(x: number[], lo: number[], hi: number[], dir: number[], ts: number[], ok: (x: number[]) => boolean = () => true): { cands: number[][]; t: number[] } {
  const cands: number[][] = [], t: number[] = [];
  for (const k of ts) {
    const c = x.map((v, i) => Math.min(hi[i]!, Math.max(lo[i]!, v + k * dir[i]!)));
    if (!c.some((v, i) => Math.abs(v - x[i]!) > 1e-9)) continue;
    if (cands.some((o) => o.every((v, i) => Math.abs(v - c[i]!) < 1e-9))) continue;
    if (!ok(c)) continue;
    cands.push(c); t.push(k);
  }
  return { cands, t };
}

/**
 * The lowest point of the least-squares parabola through the scores along a line (t, score; at least three t), when
 * it curves up (a minimum) and lies ahead (0.25 < t ≤ 4) and away from the t tried (by more than 0.2); else null.
 */
export function lineVertex(pts: { t: number; score: number }[]): number | null {
  const q = pts.filter((p) => Number.isFinite(p.score));
  if (new Set(q.map((p) => p.t)).size < 3) return null;
  const S = [0, 1, 2, 3, 4].map((k) => q.reduce((a, p) => a + p.t ** k, 0));
  const T = [0, 1, 2].map((k) => q.reduce((a, p) => a + p.score * p.t ** k, 0));
  // Normal equations for score ≈ c + b t + a t², by Cramer's rule.
  const A = [[S[0]!, S[1]!, S[2]!], [S[1]!, S[2]!, S[3]!], [S[2]!, S[3]!, S[4]!]];
  const det = (m: number[][]) => m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) - m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) + m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!);
  const D = det(A);
  if (!(Math.abs(D) > 1e-12)) return null;
  const col = (j: number) => A.map((r, i) => r.map((v, k) => (k === j ? T[i]! : v)));
  const b = det(col(1)) / D, a = det(col(2)) / D;
  if (!(a > 1e-12)) return null;
  const t = -b / (2 * a);
  if (!(t > 0.25 && t <= 4) || q.some((p) => Math.abs(p.t - t) <= 0.2)) return null;
  return t;
}

/** The index of the lowest score, when lower than `than` by more than the noise allowance; else -1. */
export function bestBelow(scores: (number | null)[], than: number): number {
  let best = -1;
  scores.forEach((s, i) => { if (s !== null && Number.isFinite(s) && (best < 0 || s < scores[best]!)) best = i; });
  return best >= 0 && scores[best]! < than - Math.max(1e-6, Math.abs(than) * 1e-4) ? best : -1;
}
