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

/** The index of the lowest score, when lower than `than` by more than the noise allowance; else -1. */
export function bestBelow(scores: (number | null)[], than: number): number {
  let best = -1;
  scores.forEach((s, i) => { if (s !== null && Number.isFinite(s) && (best < 0 || s < scores[best]!)) best = i; });
  return best >= 0 && scores[best]! < than - Math.max(1e-6, Math.abs(than) * 1e-4) ? best : -1;
}
