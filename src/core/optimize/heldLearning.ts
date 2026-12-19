/**
 * Round 18, S4: a cheap, persistent learner for the driving search's characteristic-held moves — what CMA-ES learns
 * (a step size per direction, and an evolution path: the way the successes went), cut down to one number of each per
 * characteristic, so it learns from a few dozen tries rather than a thousand, and kept with the project across runs.
 *
 * Per characteristic ("FL Caster"): `step` scales its held moves (×, from 1: grown when a mirrored pair finds a better
 * side, shrunk when both sides are worse); `path` (−1…1) shifts the pair toward the side that kept helping
 * (momentum); `sxx`, `sxy` fit Δscore ≈ slope · Δcharacteristic, forgetting old batches. That slope predicts each
 * new try's score change; when the predictions keep coming out wrong (the lap no longer answers as learned: the
 * design moved past what was learned, a test changed) the learning starts anew, as it does when the tests or the
 * designs it learned on change (`context`).
 */

export interface HeldStat {
  /** × on the held move's step (0.2–5). */
  step: number;
  /** Momentum, −1…1: the side (in the characteristic's own + direction) that kept lowering the score. */
  path: number;
  /** The fit's sums, forgotten by `FORGET` a batch: Σ Δc², Σ Δc·Δscore. */
  sxx: number;
  sxy: number;
  /** Tries learned from, and how many of them lowered the score. */
  tries: number;
  wins: number;
}

export interface HeldLearning {
  /** What it learned on (the tests and designs): another starts a new learning. */
  context: string;
  stats: Record<string, HeldStat>;
  /** Batches learned from. */
  batches: number;
  /** The prediction check, forgotten by `CHECK_FORGET` a try: right predictions and predictions made. */
  agree: number;
  checked: number;
  /** New learnings started (by a reset, new tests or designs, or a misfit), and why the last one was. */
  restarts: number;
  note?: string;
}

/** One held try, as learned from: its characteristic, the normalised draw (δ in units of the base step × `step`), its actual change and the score's. */
export interface HeldTry { key: string; z: number; dc: number; dScore: number }

export const STEP_MIN = 0.2;
export const STEP_MAX = 5;
const FORGET = 0.8;
const CHECK_FORGET = 0.85;
/** A stat predicts once it has learned from this many tries. */
export const PREDICT_AFTER = 6;
/** Predictions weighed (forgotten) before the check can call a misfit, and the share right below which it does. */
export const CHECK_MIN = 5;
export const MISFIT_BELOW = 0.3;

export const newLearning = (context: string, restarts = 0, note?: string): HeldLearning =>
  ({ context, stats: {}, batches: 0, agree: 0, checked: 0, restarts, ...(note ? { note } : {}) });

export const freshStat = (): HeldStat => ({ step: 1, path: 0, sxx: 0, sxy: 0, tries: 0, wins: 0 });

/** The learned slope (Δscore per unit of the characteristic), or null before it predicts. */
export const slopeOf = (s: HeldStat | undefined): number | null => (s && s.tries >= PREDICT_AFTER && s.sxx > 1e-18 ? s.sxy / s.sxx : null);

/** How a characteristic is sampled: step ×, momentum (in steps, the pair's centre) and its share of the picks. */
export function samplingOf(s: HeldStat | undefined): { step: number; path: number; weight: number } {
  if (!s) return { step: 1, path: 0, weight: 1 };
  // (A characteristic that keeps finding a better side is picked more, one that never does less, never none.)
  return { step: s.step, path: s.path, weight: 0.4 + (s.wins + 1) / (s.tries + 2) * 1.2 };
}

/**
 * The learning in use for a context: `l` itself when it matches, else a new learning (`restarted` says why). An
 * absent learning is new without a restart.
 */
export function learningFor(l: HeldLearning | undefined, context: string): { learning: HeldLearning; restarted: string | null } {
  if (!l) return { learning: newLearning(context), restarted: null };
  if (l.context === context) return { learning: l, restarted: null };
  const note = 'other tests or designs than it learned on';
  return { learning: newLearning(context, l.restarts + 1, note), restarted: l.batches ? note : null };
}

/**
 * Learn from a batch of held tries. First the check: each try whose characteristic already predicts is a prediction
 * (the sign of slope · Δc against the sign of Δscore); when the share right falls below `MISFIT_BELOW` the learning
 * starts anew (this batch then the first it learns from). Then each characteristic tried: its fit, its step (× e^(½·(r − 0.3)),
 * r the share of its tries that lowered the score: a mirrored pair on a slope gives r ≈ ½ and grows it, both
 * sides worse shrinks it) and its path (toward the sides that won).
 */
export function learnBatch(l: HeldLearning, tries: readonly HeldTry[]): { next: HeldLearning; restarted: string | null } {
  const use = tries.filter((t) => Number.isFinite(t.dc) && Number.isFinite(t.dScore) && Number.isFinite(t.z));
  if (!use.length) return { next: l, restarted: null };
  let agree = l.agree, checked = l.checked;
  for (const t of use) {
    const b = slopeOf(l.stats[t.key]);
    if (b === null || !t.dScore || !(Math.abs(b * t.dc) > 0)) continue;
    agree = CHECK_FORGET * agree + (Math.sign(b * t.dc) === Math.sign(t.dScore) ? 1 : 0);
    checked = CHECK_FORGET * checked + 1;
  }
  let base: HeldLearning = { ...l, agree, checked };
  let restarted: string | null = null;
  if (checked >= CHECK_MIN && agree / checked < MISFIT_BELOW) {
    restarted = `the lap stopped answering as learned (${Math.round((agree / checked) * 100)} % of its recent predictions right)`;
    base = newLearning(l.context, l.restarts + 1, restarted);
  }
  const stats: Record<string, HeldStat> = {};
  for (const [k, s] of Object.entries(base.stats)) stats[k] = { ...s, sxx: s.sxx * FORGET, sxy: s.sxy * FORGET };
  const byKey = new Map<string, HeldTry[]>();
  for (const t of use) byKey.set(t.key, [...(byKey.get(t.key) ?? []), t]);
  for (const [key, ts] of byKey) {
    const s = stats[key] ?? freshStat();
    for (const t of ts) { s.sxx += t.dc * t.dc; s.sxy += t.dc * t.dScore; }
    const wins = ts.filter((t) => t.dScore < 0).length;
    s.step = Math.min(STEP_MAX, Math.max(STEP_MIN, s.step * Math.exp(0.5 * (wins / ts.length - 0.3))));
    const g = ts.reduce((a, t) => a - Math.sign(t.dScore) * Math.max(-2, Math.min(2, t.z)), 0) / ts.length;
    s.path = Math.max(-1, Math.min(1, 0.7 * s.path + 0.3 * g));
    s.tries += ts.length; s.wins += wins;
    stats[key] = s;
  }
  return { next: { ...base, stats, batches: base.batches + 1 }, restarted };
}

/** The context string: the tests (by id) and the designs (by root) learned on. */
export const learningContext = (testIds: readonly string[], roots: readonly string[]) => `${[...testIds].sort().join(',')}|${[...roots].sort().join(',')}`;

/** Read back from a file (anything off dropped: a fresh learning starts). */
export function readLearning(raw: unknown): HeldLearning | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const num = (x: unknown, fb = 0) => (typeof x === 'number' && Number.isFinite(x) ? x : fb);
  if (typeof r.context !== 'string') return undefined;
  const stats: Record<string, HeldStat> = {};
  if (r.stats && typeof r.stats === 'object') {
    for (const [k, v] of Object.entries(r.stats as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const s = v as Record<string, unknown>;
      stats[k] = {
        step: Math.min(STEP_MAX, Math.max(STEP_MIN, num(s.step, 1))), path: Math.max(-1, Math.min(1, num(s.path))),
        sxx: Math.max(0, num(s.sxx)), sxy: num(s.sxy), tries: Math.max(0, Math.round(num(s.tries))), wins: Math.max(0, Math.round(num(s.wins))),
      };
    }
  }
  return {
    context: r.context, stats, batches: Math.max(0, Math.round(num(r.batches))), agree: Math.max(0, num(r.agree)), checked: Math.max(0, num(r.checked)),
    restarts: Math.max(0, Math.round(num(r.restarts))), ...(typeof r.note === 'string' ? { note: r.note } : {}),
  };
}
