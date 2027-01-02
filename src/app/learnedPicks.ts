/**
 * Round 45: the driving search's learned picks. Every try the search drives is kept here with its score; once enough
 * have passed, the search draws more near tries than it drives and drives those a model learned from these thinks best
 * (`src/core/optimize/lapModel.ts`). The model only picks: each pick is still driven, and kept only if its drive is better.
 *
 * Its inputs (measured in round 45 on three cars: MATH § *The learned picks*): each free coordinate from the design the
 * search is at, in shares of its range, and the designs' characteristics (camber gain, roll centre, caster, trail …) over
 * their spread. What it learns: the drives' part of the score of the tries that passed (the goals' points are worked out
 * exactly for every try without a drive, and added: the model isn't asked what is known), one level per round (each round
 * drives on its own road and weather); and apart from it whether a try passes.
 */
import { fitQuadratic, rankTries, rankCorrelation, type LapModel } from '../core/optimize/lapModel';

/** A try driven: its place (by variable), its characteristics, its drives' part of the score and whether it passed, the round. */
export interface Tried { x: Map<string, number>; chars: Record<string, number>; score: number; pass: boolean; round: number }
/** The drives that passed before the model is used (fewer: the tries are drawn as before). */
export const LEARN_MIN = 24;
/** The most recent drives it learns from (the search moves on: the ones far behind say little about here). */
export const LEARN_RECENT = 240;

export const learnReady = (tried: readonly Tried[]) => tried.slice(-LEARN_RECENT).filter((t) => t.pass).length >= LEARN_MIN;

export interface Picks {
  /** The pool's tries in the order to drive them. */
  order: number[];
  /** Each pool try's predicted score (its round's level). */
  predicted: number[];
  /** The drives it learned from, and its leave-one-out error (in the score's units). */
  drives: number; error: number;
  model: LapModel;
}

/**
 * The pool's tries ordered by the model learned from `tried` (null: not enough passed yet). `vec(t)` gives a tried
 * design's coordinates in the pool's order; `x` is where the search is, `scale` each coordinate's range (0: not free).
 */
export function learnedPicks(
  tried: readonly Tried[], vec: (t: Tried) => number[], x: readonly number[], scale: readonly number[],
  pool: readonly number[][], poolChars: readonly Record<string, number>[], round: number, poolGoals: readonly number[] = [],
): Picks | null {
  const recent = tried.slice(-LEARN_RECENT);
  if (recent.filter((t) => t.pass).length < LEARN_MIN) return null;
  // The characteristics every try has, each over its spread (÷ 10: about the coordinates' size in a search step).
  const keys = Object.keys(poolChars[0] ?? {}).filter((k) => [...recent.map((t) => t.chars), ...poolChars].every((c) => Number.isFinite(c[k])));
  const all = [...recent.map((t) => t.chars), ...poolChars];
  const mean = keys.map((k) => all.reduce((a, c) => a + c[k]!, 0) / all.length);
  const sd = keys.map((k, j) => Math.sqrt(all.reduce((a, c) => a + (c[k]! - mean[j]!) ** 2, 0) / all.length));
  const free = scale.map((s, i) => (s > 0 ? i : -1)).filter((i) => i >= 0);
  const feats = (v: readonly number[], c: Record<string, number>) => [
    ...free.map((i) => (v[i]! - x[i]!) / scale[i]!),
    ...keys.map((k, j) => (sd[j]! > 1e-12 ? (c[k]! - mean[j]!) / sd[j]! / 10 : 0)),
  ];
  const passed = recent.filter((t) => t.pass);
  const model = fitQuadratic(passed.map((t) => feats(vec(t), t.chars)), passed.map((t) => t.score), passed.map((t) => t.round));
  if (!model) return null;
  const mixed = recent.some((t) => !t.pass);
  const pass = mixed ? fitQuadratic(recent.map((t) => feats(vec(t), t.chars)), recent.map((t) => (t.pass ? 1 : 0))) : null;
  const Z = pool.map((v, i) => feats(v, poolChars[i]!));
  return { order: rankTries(Z, model, pass, round, poolGoals), predicted: Z.map((z, i) => model.predict(z, round) + (poolGoals[i] ?? 0)), drives: passed.length, error: model.looRmse, model };
}

/** How well a round's picks were ordered: the rank correlation of what the model said and what the drives gave. */
export const picksMatch = (predicted: readonly number[], driven: readonly number[]) => (predicted.length >= 3 ? rankCorrelation(predicted, driven) : NaN);
