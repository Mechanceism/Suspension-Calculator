/**
 * Optimize from the Tests workspace, for the selected test or for every enabled test together
 * (weighted by their priorities).
 *  - Until it passes: run the tests; while a Fail remains, run the vehicle optimizer with the tests as its
 *    load cases (Test passes goal on, the user's other goals kept), try its move at the full step, ½ and ¼ on
 *    the tests as driven and keep the best (round 4, F24; one undo step per round). When two rounds improve < 1 % (or nothing moves), the free ranges are widened step by
 *    step (×2, ×3, ×4, ×5, ×10, …) up to the user's maximum widening, and it keeps going. Stops when it
 *    passes, when it's stuck at the maximum widening, or when the remaining failures can't be fixed by
 *    moving points; explains what blocks it.
 *  - Improve: the same loop with the Test grip reserve goal, until it stops improving.
 *  - Explore beyond the ranges: one optimizer run with the ranges widened to the maximum; the candidate is
 *    tested without applying it and shown for the user to accept or reject.
 */
import { create } from 'zustand';
import { goalOf, withGoal, metaOf, timeWeightOf, type ListKind } from './goalList';
import { endsOf, limitMeta, usedRows } from './limitList';
import { dropCheckText } from '../core/tests/drop';
import { planStartOf, type TestRun } from '../core/tests/run';
import type { Severity } from '../core/tests/checks';
import type { DoubleWishboneGeometry } from '../core/suspension/doubleWishbone';
import { variableValue, withVariables, type Variable } from '../core/optimize/corner';
import { HELD_KINDS, HELD_META, designJacobian, heldCandidates, designCharacteristics, type HeldKind, type DesignJacobian } from '../core/optimize/characteristicMoves';
import { learnBatch, learningFor, learningContext, samplingOf, type HeldLearning, type HeldTry } from '../core/optimize/heldLearning';
import { type VehicleProblem, type ActiveBound } from '../core/optimize/vehicle';
import { CORNER_IDS, type CornerId } from '../core/vehicle/vehicle';
import { loopInUse, DEFAULT_SEARCH_BATCH, DEFAULT_RATE_BATCH, DEFAULT_GOAL_RATE, DEFAULT_FLAT_STOP, DEFAULT_LEARN_POOL, DEFAULT_SCREEN_FULL, DEFAULT_WIDE_FULL, DEFAULT_GROW_ENDS, DEFAULT_STARTS, type LoopSettings, type RateSettings, type SearchMoves } from './store';
import { useApp, vehicleOptimizedPatch, mergedCorners, rootOf, pickDesign, CORNER_NAMES, type Field, type RateUpdate, type AppState, type DamperKey, type DesignState, isVehScalar, type VehUpdateKey } from './store';
import { useSnapshots, activeSnapshot } from './snapshots';
import { isOneAxle } from '../core/suspension/doubleWishbone';
import { buildVehicleProblem, runVehicleOptimizer, runTestJob, runRatesJob, designRoots, gripScaledState, windState, vehicleRangesFilled, vehUpdatesOf, vehRangeKeyOf, vehVarRangeKey, vehVarLabel, vehScalarKey, barLockKey } from './optimizer';
import { keyDimOf } from '../core/optimize/keyDims';
import { DIM_LABEL } from './keyDims';
import { testScore as coreTestScore, testScoreParts, isUnfixable as coreUnfixable } from '../core/tests/score';
import { bestKept as bestJudged, goalPoints, goalTradeRate, judged, keeps, missesAt, NO_POINTS, pointsNow, tradeText, type Judged, type RunParts, type StartMisses } from './goalTrade';
import type { RateVar, RateTest, RateProgress } from '../core/optimize/rates';
import { lockKeys } from './locks';
import { designRideHeight, vehicleBounds, vehicleMisses, boundsGuard } from '../core/optimize/vehicle';
import { mustGuard } from './inTheWay';
import { testsSource, planOption, rankWeight, segmentSpec, driverSpeedOf, plannedSpeeds, variedTest, roadWeather, type TestDesign } from './tests';
import { oneAtATime, coordinateEffects, mattering, mixedWide, together, modelPool, wideFeatures, freeCoords } from '../core/optimize/wideScreen';
import { fitQuadratic } from '../core/optimize/lapModel';
import { startTestRun, runTestsTogether, runDesigns, asScreen, storeRuns, useRun, resultsOf, restoreResults, setOptimizeLaneCar } from './panels/TestsPanels';
import { SEARCH_SIGMA0, SEARCH_SIGMA_MAX, SEARCH_WIDE_SIGMA, nextSigma, mixedCandidates, searchCandidates, wideCount, nextTrend, trendTries, lineVertex } from '../core/optimize/driveSearch';
import { learnReady, learnedPicks, picksMatch, type Tried } from './learnedPicks';
import { assemblyMoves, assemblyCandidates } from '../core/optimize/assemblyMoves';
import { rng } from '../core/optimize/search';
import { costText, designCost } from './goalCost';
import { durationText } from './duration';
import { isDesktop } from './desktop/desktop';
import { POOL_SIZE, runLimited } from './workerPool';
import { clearRuns, runMemoStats } from './runMemo';
import { serializeProject, importProject } from './project';
import { launchStarts, joinTrees, type StartsHandle, type StartProgress } from './severalStarts';
import { sizeBrakes, hardestUse, type BrakeSizing } from './brakeLadder';

export type Scope = 'test' | 'all' | readonly string[];

export interface Exploration {
  /** Score of the current design and of the candidate (lower is better). */
  before: number;
  after: number;
  candidate: { passed: boolean; severity: Severity };
  /** Moves, with whether they leave the user's range. */
  moves: { key: string; label: string; before: number; after: number; outside: boolean }[];
  updates: { root: CornerId; key: VehUpdateKey; axis: 0 | 1 | 2; value: number }[];
  /** Tests it was explored on. */
  testIds: string[];
}

/** Widening steps tried in turn; "no limit" keeps going to the last. */
/**
 * Round 41, T4: how long the run may still take, from its rounds so far: this round's rest; then, if it finds nothing
 * more, the run ends after it (unless a point stopped at its range end: then the ranges are widened and it goes on);
 * each round that gains adds about one more, up to the most rounds.
 */
export function estimateText(times: readonly number[], round: number, part: number): string | null {
  if (!times.length) return null;
  const avg = times.reduce((a, b) => a + b, 0) / times.length / 1000;
  const more = Math.max(0, MAX_ROUNDS - round);
  return `Rounds take about ${durationText(avg)}; this one about ${durationText(Math.max(0, 1 - part) * avg)} more. If it finds nothing more, the run ends with it (or goes on with wider ranges, when a point stopped at its range end); each round that gains adds about ${durationText(avg)}${more ? `, at most ${more} more` : ''}.`;
}
/**
 * Round 41, T3: the points step stops once three passes together take less than this share off its cost, and measures
 * its slopes in full every REUSE_SLOPES passes (updated from each step between). Measured on the default car,
 * *Autocross (complex)*: all passes 344 s; stopped when flat 80 s; stopped when flat with the slopes reused 30 s, at a
 * lower cost (docs/MATH.md).
 */
export const FLAT_STOP = 0.005;
export const REUSE_SLOPES = 3;
/** The driving search's seed (round 41: the same run, the same tries; a test may set another). */
export const searchSeed = { value: 41 };
/** Round 48, C2: this page is one of Improve's other starts (startFrame.ts): it runs no starts of its own, and drives the roads of the page that runs it. */
export const asStart: { on: boolean; roadSeed: number | null } = { on: false, roadSeed: null };
/** Round 48, C2: a start's best design, after all have ended (driven again here, on the road as designed). */
export interface OtherStart {
  index: number; seed: number; score: number; lap: number | null; fails: number; best: boolean;
  /** Its design (what Use this design puts in place) and its ranges. */
  model: Partial<DesignState>; ranges: DesignState['vehicleOptimizer']['ranges'];
  /** How far its free coordinates are from the best design's (mm): the mean, and the largest. */
  differs: { mean: number; largest: string } | null;
  /** Its own log (this page's start: none here, it is the log shown). */
  log: string[];
  error?: string;
}
/** Round 47, B4: the wide screen's designs screened at a time, its mixed moves at most, the model's pool, picks and passes. */
const WIDE_CHUNK = 48, WIDE_MIXED_MOST = 64, WIDE_POOL = 400, WIDE_PICKS = 16, WIDE_PASSES = 3;
export const WIDEN_STEPS = [1, 2, 3, 4, 5, 10, 20, 50, 100, 1000];
/** Choices for the maximum widening (0 = no limit). */
export const WIDEN_CHOICES = [1, 2, 3, 4, 5, 10, 0];
/** Round 10, L4h: the smallest step choices (the share of the round's move). */
export const MIN_STEP_CHOICES = [0.5, 0.25, 0.125, 0.0625];
/** Round 10, L4i: the driving search's tries per round (0 = off). */
export const DRIVE_TRIES_CHOICES = [0, 8, 16, 32, 64];
/** Round 19: the search plan's choices (test runs a driving search batch; rate sets the tuning suggests together). */
export const SEARCH_BATCH_CHOICES = [4, 6, 8, 12, 16, 24, 32, 48];
export const RATE_BATCH_CHOICES = [1, 2, 4, 6, 8, 12, 16, 24];

export type { RateSettings } from './store';
// Bars on by default (round 5): an axle's bar is tuned only when it has one (no bar, nothing added).
const DEFAULT_RATES: RateSettings = { springs: true, dampers: true, knees: true, bars: true, spread: 2.5, budget: 30, withLoop: true };
/** R5d: the generic knee speed a linear damper is tried two-stage from (m/s), and the knees' search limits. */
export const GENERIC_KNEE = 0.1;
const KNEE_MIN = 0.02, KNEE_MAX = 0.5;

/** How far a round of the optimize loop has got: `part` 0–1 of the whole round, `label` what it's doing now. */
export interface RoundProgress { part: number; label: string }

/**
 * A round's progress (round 10, L4b): the points' optimizer (its iterations of `maxIterations`), then the steps
 * driven one after the other (each by its streamed frames' time ÷ the test's last driven time). `optShare`: the
 * optimizer's share of the round, by the rounds before (the first round guesses).
 */
export function roundPart(optShare: number, at: { iteration: number; of: number } | { step: number; of: number; part: number }): number {
  const w = Math.min(0.95, Math.max(0.05, optShare));
  if ('iteration' in at) return w * Math.min(1, at.iteration / Math.max(at.of, 1));
  return w + (1 - w) * Math.min(1, (at.step + Math.min(1, at.part)) / Math.max(at.of, 1));
}

/** A design the optimize loop scored: when (s from the start), its score (lower is better), whether the loop kept it. */
export interface ScorePoint { t: number; score: number; kept: boolean }
/**
 * Round 48, C3: one design the run scored, in the tree of tries — tried from `parent` (the design kept when it was
 * tried; null: the start), kept or not. `start`: which start found it (0: this page's; C2).
 */
export interface TryNode {
  id: number; parent: number | null; start: number; round: number;
  kind: 'start' | 'brakes' | 'rates' | 'road' | 'step' | 'wide' | MoveRecord['kind'];
  label: string; score: number; lap: number | null; fails: number; kept: boolean; t: number;
}
/** The tree's length (the oldest tries not kept dropped past it). */
export const TREE_MAX = 6000;
/**
 * Round 18, S3: a try of the driving search — what kind of move, its change in each design's characteristics
 * (`"FL caster"` → Δ, in the kind's unit), the score's and the total time's change from the design it moved from
 * (lower = better), and whether it was kept.
 */
export interface MoveRecord {
  round: number; kind: 'near' | 'assembly' | 'held' | 'trend' | 'far'; name: string; dc: Record<string, number>; dScore: number; dTime: number; kept: boolean;
  /** Round 18, S4: a held try's characteristic ("FL Caster") and its draw (δ in learned steps). */
  aim?: { key: string; z: number };
}
/** The move log's length (the oldest dropped past it). */
export const MOVE_LOG_MAX = 3000;

interface LoopState {
  running: boolean;
  mode: 'pass' | 'improve' | 'explore' | 'rates' | null;
  rates: RateSettings;
  /** Rate tuning progress. */
  rateProgress: RateProgress | null;
  /** The scope of the run going on (or the last one). */
  scope: Scope;
  /**
   * Round 39: the tests ticked to optimize on, by id (null: none picked yet, so the enabled ones). Running tests ticks
   * those run; held until reload.
   */
  picked: readonly string[] | null;
  /** Maximum range widening (× the user's ranges; 0 = no limit). */
  maxWiden: number;
  /** Round 10, L4h: the smallest share of a round's move driven (the steps go 1, ½, ¼… down to it). */
  minStep: number;
  /** Round 10, L4i: the driving search's tries per round (designs near the kept one, driven; 0 = off). */
  driveTries: number;
  /** Round 14, P12: what the driving search moves. */
  searchMoves: SearchMoves;
  /** Round 19: the search plan (see LoopSettings): the driving search's test runs a batch, the tuning's rate sets together. */
  searchBatch: number;
  rateBatch: number;
  /** G5 (round 42): the exchange rate and the points step's stop (LoopSettings). */
  goalRate: number;
  flatStop: number;
  /** Round 45: the learned picks' pool (LoopSettings). */
  learnPool: number;
  /** Round 46: the screening drives' full drives a batch (LoopSettings). */
  screenFull: number;
  /** Round 47, B4: the wide screen's full drives a round (LoopSettings). */
  wideFull: number;
  /** Round 48: ranges that grow themselves, several starts at once (LoopSettings). */
  growEnds: number;
  starts: number;
  /** Widening in use this round. */
  widen: number;
  round: number;
  log: string[];
  outcome: 'passed' | 'improved' | 'stuck' | 'stopped' | 'error' | null;
  explanation: string[];
  exploration: Exploration | null;
  cancel: (() => void) | null;
  /** Size the brakes with the ladder inside Optimize until it passes / Improve (with the brake hydraulics on). */
  sizeBrakes: boolean;
  /** Drum axles whose drums ran out at the last sizing (the user may allow discs). */
  askDisc: ('front' | 'rear')[];
  /** Round 10, L4: each design the loop scored (s since it began, its score, kept or not) — the score-over-time graph. */
  trace: ScorePoint[];
  /** Round 18, S3: the driving search's tries this run (their change in characteristics and in score). */
  moves: MoveRecord[];
  /** Round 48, C3: every design this run scored, as a tree (C2: the other starts' too, after them). */
  tree: TryNode[];
  /** Round 48, C2: the other starts while they run, and every start's best after. */
  startsNow: StartProgress[];
  otherStarts: OtherStart[];
  /** When the loop began (performance.now()). */
  startedAt: number;
  /** Round 10, L4b: how far the round has got (0–1) and what it's doing; null between rounds. */
  roundProgress: RoundProgress | null;
  /** Round 41, T4: each round's time this run (ms), for the estimate. */
  roundTimes: number[];
  /** Round 10, L4d: the limits the loop is waiting on the user to allow or keep (one tick each); null when not asking. */
  limitAsk: LimitAsk | null;
  /** (L4 review) The user put the question aside to look at the design first: the dialog is closed, the panel's box stays. */
  limitAskLater: boolean;
  /**
   * After a run (round 4, F23): separating the front and rear designs was tried and helped — the design it
   * found (applied only if the user accepts), where the rear started from, and the times.
   */
  splitOffer?: { state: DesignState; from: 'current' | 'snapshot'; before: number; after: number; snapshotName?: string } | null;
}

const loadWiden = (): number => {
  try { const v = Number(localStorage.getItem('susp.maxWiden')); return WIDEN_CHOICES.includes(v) && localStorage.getItem('susp.maxWiden') !== null ? v : 5; } catch { return 5; }
};
const loadRates = (): RateSettings => {
  try { return { ...DEFAULT_RATES, ...(JSON.parse(localStorage.getItem('susp.rates') ?? '{}') as Partial<RateSettings>) }; } catch { return { ...DEFAULT_RATES }; }
};
const loadMinStep = (): number => {
  try { const v = Number(localStorage.getItem('susp.minStep')); return MIN_STEP_CHOICES.includes(v) ? v : 0.25; } catch { return 0.25; }
};
const loadDriveTries = (): number => {
  try { const t = localStorage.getItem('susp.driveTries'); const v = Number(t); return t !== null && DRIVE_TRIES_CHOICES.includes(v) ? v : 16; } catch { return 16; }
};
export const SEARCH_MOVES_CHOICES: SearchMoves[] = ['both', 'points', 'assemblies', 'characteristics'];
const loadSearchMoves = (): SearchMoves => {
  try { const t = localStorage.getItem('susp.searchMoves') as SearchMoves | null; return t && SEARCH_MOVES_CHOICES.includes(t) ? t : 'both'; } catch { return 'both'; }
};
const loadChoice = (key: string, choices: number[], fallback: number): number => {
  try { const t = localStorage.getItem(key); const v = Number(t); return t !== null && choices.includes(v) ? v : fallback; } catch { return fallback; }
};
/** A number this browser keeps (a new page starts with it), when it reads as one of 0 or more. */
const loadNumber = (key: string, fallback: number): number => {
  try { const t = localStorage.getItem(key); const v = Number(t); return t !== null && t !== '' && Number.isFinite(v) && v >= 0 ? v : fallback; } catch { return fallback; }
};
export const useLoop = create<LoopState>(() => ({
  running: false, mode: null, scope: 'test', picked: null, maxWiden: loadWiden(), minStep: loadMinStep(), driveTries: loadDriveTries(), searchMoves: loadSearchMoves(),
  searchBatch: loadChoice('susp.searchBatch', SEARCH_BATCH_CHOICES, DEFAULT_SEARCH_BATCH), rateBatch: loadChoice('susp.rateBatch', RATE_BATCH_CHOICES, DEFAULT_RATE_BATCH), widen: 1, round: 0, log: [], outcome: null, explanation: [], exploration: null, cancel: null,
  rates: loadRates(), rateProgress: null, trace: [], moves: [], tree: [], startsNow: [], otherStarts: [], startedAt: 0, roundProgress: null, roundTimes: [], limitAsk: null, limitAskLater: false,
  sizeBrakes: (() => { try { return localStorage.getItem('susp.sizeBrakes') === '1'; } catch { return false; } })(), askDisc: [],
  goalRate: loadNumber('susp.goalRate', DEFAULT_GOAL_RATE), flatStop: loadNumber('susp.flatStop', DEFAULT_FLAT_STOP),
  learnPool: loadNumber('susp.learnPool', DEFAULT_LEARN_POOL), screenFull: loadNumber('susp.screenFull', DEFAULT_SCREEN_FULL),
  wideFull: loadNumber('susp.wideFull', DEFAULT_WIDE_FULL),
  growEnds: loadNumber('susp.growEnds', DEFAULT_GROW_ENDS), starts: Math.max(1, Math.round(loadNumber('susp.starts', DEFAULT_STARTS))),
}));

/** The loop's settings in use. */
export const loopSettingsOf = (l: Pick<LoopState, 'maxWiden' | 'minStep' | 'driveTries' | 'rates' | 'sizeBrakes' | 'searchMoves' | 'searchBatch' | 'rateBatch' | 'goalRate' | 'flatStop' | 'learnPool' | 'screenFull' | 'wideFull' | 'growEnds' | 'starts'>): LoopSettings =>
  ({ maxWiden: l.maxWiden, minStep: l.minStep, driveTries: l.driveTries, rates: { ...l.rates }, sizeBrakes: l.sizeBrakes, searchMoves: l.searchMoves, searchBatch: l.searchBatch, rateBatch: l.rateBatch, goalRate: l.goalRate, flatStop: l.flatStop, learnPool: l.learnPool, screenFull: l.screenFull, wideFull: l.wideFull, growEnds: l.growEnds, starts: l.starts });
loopInUse.get = () => loopSettingsOf(useLoop.getState());
/**
 * Round 12, N6: a project's own loop settings put in use (a file opened, undo / redo); one off the menu's choices
 * keeps the one in use. The browser's (localStorage: what a new page starts with) are left as they are.
 */
export function applyLoopSettings(s: LoopSettings) {
  const l = useLoop.getState();
  const pick = (v: number, choices: number[], cur: number) => (choices.includes(v) ? v : cur);
  const next = {
    maxWiden: pick(s.maxWiden, WIDEN_CHOICES, l.maxWiden), minStep: pick(s.minStep, MIN_STEP_CHOICES, l.minStep), driveTries: pick(s.driveTries, DRIVE_TRIES_CHOICES, l.driveTries),
    rates: { ...l.rates, ...s.rates }, sizeBrakes: s.sizeBrakes,
    searchMoves: SEARCH_MOVES_CHOICES.includes(s.searchMoves) ? s.searchMoves : l.searchMoves,
    // (Round 19: any whole number the file gives — it decides the result, so it's kept even when off the menu.)
    searchBatch: Number.isInteger(s.searchBatch) && s.searchBatch >= 2 ? s.searchBatch : DEFAULT_SEARCH_BATCH,
    rateBatch: Number.isInteger(s.rateBatch) && s.rateBatch >= 1 ? s.rateBatch : DEFAULT_RATE_BATCH,
    goalRate: Number.isFinite(s.goalRate) && s.goalRate >= 0 ? s.goalRate : DEFAULT_GOAL_RATE,
    flatStop: Number.isFinite(s.flatStop) && s.flatStop >= 0 ? s.flatStop : DEFAULT_FLAT_STOP,
    learnPool: Number.isFinite(s.learnPool) && s.learnPool >= 0 ? s.learnPool : DEFAULT_LEARN_POOL,
    screenFull: Number.isFinite(s.screenFull) && s.screenFull >= 0 ? s.screenFull : DEFAULT_SCREEN_FULL,
    wideFull: Number.isFinite(s.wideFull) && s.wideFull >= 0 ? s.wideFull : DEFAULT_WIDE_FULL,
    growEnds: Number.isFinite(s.growEnds) && s.growEnds >= 0 ? s.growEnds : 0,
    starts: Number.isInteger(s.starts) && s.starts >= 1 ? s.starts : DEFAULT_STARTS,
  };
  if (JSON.stringify(loopSettingsOf(next)) !== JSON.stringify(loopSettingsOf(l))) useLoop.setState(next);
}
/**
 * A design put in place with its own settings: in use. One without (a new project, an older file): the ones in use
 * written into it — the file it saves is the same, so no unsaved change and no undo step, but undo back to it then
 * puts these back.
 */
const fillLoop = () => {
  const o = useApp.getState().vehicleOptimizer;
  if (o && !o.loop) useApp.setState({ vehicleOptimizer: { ...o, loop: loopSettingsOf(useLoop.getState()) } });
};
useApp.subscribe((s, prev) => {
  const lp = s.vehicleOptimizer?.loop;
  if (!lp) fillLoop();
  else if (lp !== prev.vehicleOptimizer?.loop) applyLoopSettings(lp);
});
fillLoop();
/** A setting changed in the menu: in use, saved with the project (so it's an unsaved change), and this browser's default. */
function changeLoop(patch: Partial<LoopSettings>, key: string, stored: string) {
  useLoop.setState(patch);
  const loop = loopSettingsOf(useLoop.getState());
  useApp.getState().updateVehicleOptimizer((o) => ({ ...o, loop }));
  try { localStorage.setItem(key, stored); } catch { /* private mode */ }
}
export function setSizeBrakes(on: boolean) { changeLoop({ sizeBrakes: on }, 'susp.sizeBrakes', on ? '1' : '0'); }

/**
 * Size the brakes (the ladder) from test runs and apply it; returns what changed (empty: nothing).
 * Without runs, from the last result of every test in the Tests panel.
 */
export function sizeBrakesFrom(runs?: TestRun[]): BrakeSizing | null {
  const all = runs ?? Object.values(useRun.getState().results).map((e) => e.result);
  const use = hardestUse(all);
  if (!use) return null;
  const z = sizeBrakes(useApp.getState(), use);
  if (!z) return null;
  useLoop.setState({ askDisc: z.askDisc });
  if (Object.keys(z.patch).length) useApp.getState().setBrakes(z.patch);
  return z;
}
/** Round 10, L4k: the rate tuning's choices (its settings are in the Optimize tab). */
export const RATE_SPREAD_CHOICES = [1.5, 2, 2.5, 4];
export const RATE_BUDGET_CHOICES = [15, 30, 60, 100];

/** What the rate tuning will do, in words (the Tests page's line under its Tune button). */
export function rateTuningSummary(r: RateSettings): string {
  const what = [r.springs && 'springs', r.dampers && (r.knees !== false ? 'dampers (with knees)' : 'dampers'), r.bars && 'anti-roll bars'].filter(Boolean).join(', ') || 'nothing (none ticked)';
  return `${what} · range ÷/× ${r.spread} · ${r.budget} tries${r.withLoop ? ' · also inside Optimize / Improve' : ''}`;
}
export function setRateSettings(patch: Partial<RateSettings>) {
  const rates = { ...useLoop.getState().rates, ...patch };
  changeLoop({ rates }, 'susp.rates', JSON.stringify(rates));
}
export function setMaxWiden(v: number) { changeLoop({ maxWiden: v }, 'susp.maxWiden', String(v)); }
/** G5 (round 42): the exchange rate (goal steps for 1 % of the tests' time) and the points step's stop (percent). */
export function setGoalRate(v: number) { changeLoop({ goalRate: v }, 'susp.goalRate', String(v)); }
export function setFlatStop(v: number) { changeLoop({ flatStop: v }, 'susp.flatStop', String(v)); }
/** Round 45: the learned picks' pool (0: off). */
export function setLearnPool(v: number) { changeLoop({ learnPool: v }, 'susp.learnPool', String(v)); }
/** Round 46: the screening drives' full drives a batch (0: off). */
export function setScreenFull(v: number) { changeLoop({ screenFull: v }, 'susp.screenFull', String(v)); }
/** Round 47, B4: the wide screen's full drives a round (0: off). */
export function setWideFull(v: number) { changeLoop({ wideFull: v }, 'susp.wideFull', String(v)); }
export function setGrowEnds(v: number) { changeLoop({ growEnds: v }, 'susp.growEnds', String(v)); }
export function setStarts(v: number) { changeLoop({ starts: v }, 'susp.starts', String(v)); }
export function setMinStep(v: number) { changeLoop({ minStep: v }, 'susp.minStep', String(v)); }
export function setDriveTries(v: number) { changeLoop({ driveTries: v }, 'susp.driveTries', String(v)); }
export function setSearchMoves(v: SearchMoves) { changeLoop({ searchMoves: v }, 'susp.searchMoves', v); }
/** Round 19: the search plan (in the Device menu; saved with the project). */
export function setSearchBatch(v: number) { changeLoop({ searchBatch: v }, 'susp.searchBatch', String(v)); }
export function setRateBatch(v: number) { changeLoop({ rateBatch: v }, 'susp.rateBatch', String(v)); }
/** Round 18, S4: the driving search's learning, saved with the project (not an undo step: see history.ts). */
function setHeldLearning(l: HeldLearning | undefined) {
  useApp.getState().updateVehicleOptimizer((o) => {
    const { heldLearning: _old, ...rest } = o;
    return l ? { ...rest, heldLearning: l } : rest;
  });
}
/** Round 18, S4: forget what the driving search learned about the characteristics (the next run starts anew). */
export function resetHeldLearning() { setHeldLearning(undefined); }
/**
 * The driving search's designs a batch: the search plan's test runs shared by the tests (at least 2: a mirrored pair).
 * Round 19: from the project's search plan, not the workers (they were: a 4-thread laptop then searched differently from a
 * 24-thread desktop — batches of 3 have no far moves and no trend tries). The workers drive a batch in as many passes as it takes.
 */
export const searchBatch = (tests: number, runs = useLoop.getState().searchBatch) => Math.max(2, Math.floor(runs / Math.max(1, tests)));
/** A step's share as written: full, ½, ¼, ⅛, 1/16. */
export const stepLabel = (f: number) => (f === 1 ? 'full' : f === 0.5 ? '½' : f === 0.25 ? '¼' : f === 0.125 ? '⅛' : `1/${Math.round(1 / f)}`);
/** The steps a round drives: the full move, then halving down to the smallest (at least the full and ½). */
export function roundSteps(minStep: number): number[] {
  const out = [1];
  while (out[out.length - 1]! / 2 >= Math.min(0.5, minStep) - 1e-9) out.push(out[out.length - 1]! / 2);
  return out;
}
export const widenLabel = (v: number) => (v === 0 ? 'No limit' : v === 1 ? 'My ranges only' : `Up to ×${v}`);

const log = (line: string) => useLoop.setState((s) => ({ log: [...s.log, line] }));
/** Round 10, L4: a design scored by the loop, for the score-over-time graph (`kept`: the loop went on with it). */
const trace = (score: number, kept: boolean) => {
  if (!Number.isFinite(score)) return;
  useLoop.setState((s) => ({ trace: [...s.trace, { t: (performance.now() - s.startedAt) / 1000, score, kept }] }));
};
/** Round 48, C3: the design kept now, in the tree (the parent of the next try). */
let treeAt: number | null = null;
const lapOf = (runs: readonly ({ run: TestRun } | TestRun | null)[]): number | null => {
  let t = 0;
  for (const r of runs) { const x = r && ('run' in r ? r.run.time : r.time); if (x === null || x === undefined) return null; t += x; }
  return runs.length ? t : null;
};
/** A design scored, into the tree; kept: it is the one the next tries start from. Its id. */
function tryNode(round: number, kind: TryNode['kind'], label: string, judged: Judged, lap: number | null, kept: boolean): number {
  const s = useLoop.getState();
  const id = s.tree.length ? s.tree[s.tree.length - 1]!.id + 1 : 0;
  const node: TryNode = { id, parent: treeAt, start: 0, round, kind, label, score: judged.score, lap, fails: judged.fails, kept, t: (performance.now() - s.startedAt) / 1000 };
  let tree = [...s.tree, node];
  if (tree.length > TREE_MAX) { const drop = tree.findIndex((n) => !n.kept); if (drop >= 0) tree = [...tree.slice(0, drop), ...tree.slice(drop + 1)]; }
  useLoop.setState({ tree });
  if (kept) treeAt = id;
  return id;
}
/** A try already in the tree turned out the one kept. */
function keepTry(id: number) {
  useLoop.setState((s) => ({ tree: s.tree.map((n) => (n.id === id ? { ...n, kept: true } : n)) }));
  treeAt = id;
}
/**
 * Round 12, N1: whether a design scoring `next` is kept over one scoring `kept` — only when better (by more than
 * float noise). Until N1 one up to 0.05 % worse was kept too: compared each time with the design before, those small
 * losses added up round after round (the user's run ended 0.05 % slower than it began).
 */
export const isBetter = (next: number, kept: number) => next < kept - Math.max(Math.abs(kept) * 1e-6, 1e-9);
const unfixable = coreUnfixable;
/** A failure the optimizer can't fix by moving suspension points or changing rates. */
export const isUnfixable = coreUnfixable;

/** A note when geometry could only gain a little (typical with the placeholder tire model). */
const smallGain = (a: number, b: number): string[] => (a > 0 && (a - b) / a < 0.02
  ? ['Only a small gain was possible. In a steady turn the grip is set mostly by the tires, the weight and the CG; geometry changes it through load transfer and the wheels\' lean (camber thrust), and matters more for travel, bump stops and wheel lift.']
  : []);

/** Lower is better: fixable Fail findings dominate, then grip use over the limit, then (improve) average grip use, plus the ride measures. */
/** The Test time goal (speeds as maximums): its weight (0 = off), and each test's time when the optimizing began. */
// Lap tests (planned speeds) are scored on their time (F9): the goal is on from the start, its weight 1.
const timeWeight = () => timeWeightOf(useApp.getState().vehicleOptimizer.goals);
const timeRefs = new Map<string, number>();
/** The time's part of a test's score: the *Test time* goal's weight, against the test's time when the optimizing began. */
const timeArg = (r: TestRun, testId?: string) => {
  const w = timeWeight();
  if (w > 0 && testId && r.time && !timeRefs.has(testId)) timeRefs.set(testId, r.time);
  return w > 0 ? { weight: w, ref: testId ? timeRefs.get(testId) : undefined } : undefined;
};
export const testScore = (r: TestRun, mode: 'pass' | 'improve' | 'explore', testId?: string): number => coreTestScore(r, mode, timeArg(r, testId)) + overTime(r.time);
/** Round 40, X11: *Test reserve*'s weight (off or deleted: the grip used on average counts nothing). */
const reserveWeight = () => { const g = goalOf(useApp.getState().vehicleOptimizer.goals, 'testReserve'); return g?.on ? Math.max(0, g.weight.value) : 0; };
/** X11: a set of runs' parts, each test priority-weighted as in its score. */
export const partsOfRuns = (tests: TestDesign[], runs: TestRun[], mode: 'pass' | 'improve' | 'explore'): RunParts => {
  const w = (t: TestDesign) => (tests.length > 1 ? rankWeight(t.rank, tests.length) : 1);
  const tw = tests.reduce((a, t) => a + w(t), 0) || 1, rw = reserveWeight();
  const out: RunParts = { fails: 0, time: 0, reserve: 0, rest: 0 };
  tests.forEach((t, i) => {
    const r = runs[i]!, q = testScoreParts(r, mode, timeArg(r, t.id)), k = w(t) / tw;
    out.fails += k * q.fails; out.time += k * q.time; out.reserve += k * rw * q.reserve; out.rest += k * (q.over + q.ride + overTime(r.time));
  });
  return out;
};
/** X11: the run's goal setting — the load cases its problems are built on, and each target-less goal's start. */
let judging: { caseSource: ReturnType<typeof sourceOf>; starts: StartMisses } | null = null;
/** X11: the problem a design's goals are judged on (the tests' own load cases, on the plans last driven). */
const judgeProblem = (s: AppState) => buildVehicleProblem(s, { caseSource: judging?.caseSource, plans: lastPlans() }).problem;
/** X8: a design driven on the tests and judged by the goal list: its judgement, the tests' time (s, summed) and whether all pass. */
export interface DrivenJudged { judged: Judged; time: number | null; passed: boolean }
/**
 * X8: designs driven on the tests of `scope` and judged by the goal list as the last run judged them (its time references);
 * `xs`: each design's place in `p` (its goals). Null: a test couldn't run.
 */
export async function driveAndJudge(states: AppState[], scope: Scope, p: VehicleProblem, xs: number[][], onProgress?: (part: number) => void): Promise<(DrivenJudged | null)[]> {
  const s = useApp.getState(), tests = testsInScope(scope, s.tests.find((t) => t.id === s.activeTestId) ?? s.tests[0] ?? null);
  const [runs, miss] = await Promise.all([runDesigns(states, tests, onProgress ? { onProgress } : {}), missesAt(p, xs).catch(() => xs.map(() => null))]);
  const starts = judging?.starts ?? new Map<string, number>();
  return runs.map((r, d) => {
    if (!r.every(Boolean)) return null;
    const rs = r as TestRun[], times = rs.map((x) => x.time).filter((t): t is number => t !== undefined);
    return { judged: judgeSet(tests, rs, 'improve', goalPoints(p, miss[d] ?? null, starts)), time: times.length ? times.reduce((a, b) => a + b, 0) : null, passed: rs.every((x) => x.passed) };
  });
}
/** X11: a set's judgement from its runs and its goals' points (null points: the car can't be solved there; counted as none). */
const judgeSet = (tests: TestDesign[], runs: TestRun[], mode: 'pass' | 'improve' | 'explore', pts: ReturnType<typeof goalPoints>): Judged =>
  judged(partsOfRuns(tests, runs, mode), pts ?? NO_POINTS, useApp.getState().vehicleOptimizer.goals);
/** Round 39: a limit on the test time: 3 points for every 1 % past it (a Fail costs 100), so a design within it is always the better one. */
const overTime = (time: number | undefined) => {
  const s = useApp.getState();
  if (!time) return 0;
  const most = Math.min(...usedRows(s.vehicleOptimizer.goals, s.vehicleOptimizer.limits, (id) => rootOf(id, s.links)).limits.filter((l) => l.kind === 'testTime').map((l) => endsOf(l)[1]));
  return Number.isFinite(most) && most > 0 ? 300 * Math.max(0, time / most - 1) : 0;
};
/** A set of runs' score as the optimize loop counts it: each test's score, priority-weighted when several. */
const scoreOfRuns = (tests: TestDesign[], runs: TestRun[], mode: 'pass' | 'improve' | 'explore') => {
  const w = (t: TestDesign) => (tests.length > 1 ? rankWeight(t.rank, tests.length) : 1);
  const tw = tests.reduce((a, t) => a + w(t), 0) || 1;
  return tests.reduce((a, t, i) => a + w(t) * testScore(runs[i]!, mode, t.id), 0) / tw;
};
/** The same from stored results (null when one is missing). */
const scoreOfResults = (tests: TestDesign[], results: ReturnType<typeof resultsOf>, mode: 'pass' | 'improve' | 'explore') => {
  const runs = tests.map((t) => results[t.id]?.result);
  return runs.every(Boolean) ? scoreOfRuns(tests, runs as TestRun[], mode) : null;
};
/** The last applied rates tuning: the springs, dampers and bars it replaced and the tests' results then (to put back). */
let lastRates: (Pick<AppState, 'corners' | 'spring' | 'damper' | 'damperMode' | 'shared' | 'presetId'> & { results: ReturnType<typeof resultsOf> }) | null = null;
/** Put the rates (and the results) back as they were before the last tuning. */
function revertRates() {
  if (!lastRates) return;
  const { results, ...design } = lastRates;
  useApp.setState(design);
  restoreResults(results);
  lastRates = null;
}

/** The planned speeds of the tests' last runs (speeds as maximums), for the geometry optimizer's states. */
const shownPlans = () => Object.fromEntries(Object.entries(useRun.getState().results).map(([id, e]) => [id, e.result.segments.map((s) => s.plan)]));
/** Round 48, C2: another start's: the plans of the page that runs it (it has no results of its own until it keeps a design). */
export const givenPlans: { value: ReturnType<typeof shownPlans> | null } = { value: null };
const lastPlans = () => ({ ...(givenPlans.value ?? {}), ...shownPlans() });

/** The springs, dampers and bars to tune (locked values left out), with their search ranges. */
export function rateVars(s: AppState, settings: RateSettings): RateVar[] {
  const all = mergedCorners(s);
  const out: RateVar[] = [];
  const k = Math.max(1.05, settings.spread);
  const range = (v: number) => ({ lo: Math.max(1e-3, v / k), hi: v * k });
  for (const { root, corners } of designRoots(s)) {
    const d = all[root];
    const name = corners.length > 1 ? corners.join('/') : CORNER_NAMES[root];
    const locked = (group: 'spring' | 'damper', key: string) => !!s.locks[lockKeys.field(root, group, key)];
    if (settings.springs && !locked('spring', 'springRate')) {
      const v = d.spring.springRate.value;
      if (v > 0) out.push({ kind: 'spring', root, ...range(v), value: v, label: `${name} spring rate` });
    }
    if (settings.dampers && d.damperMode !== 'curve') {
      const keys: [RateVar['kind'], DamperKey, string][] = [['bump', 'bumpDamping', 'bump'], ['rebound', 'reboundDamping', 'rebound']];
      if (d.damperMode === 'twoStage') keys.push(['bumpHigh', 'bumpDampingHigh', 'bump, high speed'], ['reboundHigh', 'reboundDampingHigh', 'rebound, high speed']);
      for (const [kind, key, label] of keys) {
        if (locked('damper', key)) continue;
        const v = Math.max(d.damper[key].value, 100);
        out.push({ kind, root, ...range(v), value: v, label: `${name} damping, ${label}` });
      }
      // R5d: the knees. A linear damper is tried two-stage from its own curve: the high-speed rates its rates (the
      // same force everywhere: the first try is the car as it is), generic knees.
      if (settings.knees !== false) {
        const knee = (v: number) => ({ lo: Math.max(KNEE_MIN, v / k), hi: Math.min(KNEE_MAX, v * k) });
        const linear = d.damperMode === 'linear';
        for (const [dir, low, high, kn] of [['bump', 'bumpDamping', 'bumpDampingHigh', 'bumpKnee'], ['rebound', 'reboundDamping', 'reboundDampingHigh', 'reboundKnee']] as const) {
          if (locked('damper', kn) || (linear && (locked('damper', high) || locked('damper', low)))) continue;
          if (linear) {
            const c = Math.max(d.damper[low].value, 100);
            out.push({ kind: `${dir}High`, root, ...range(c), value: c, label: `${name} damping, ${dir}, high speed (two-stage)` });
          }
          const v0 = linear ? GENERIC_KNEE : d.damper[kn].value > 0 ? d.damper[kn].value : GENERIC_KNEE;
          const v = Math.min(KNEE_MAX, Math.max(KNEE_MIN, v0));
          out.push({ kind: `${dir}Knee`, root, ...knee(v), value: v, label: `${name} damper ${dir} knee` });
        }
      }
    }
  }
  if (settings.bars) {
    for (const axle of ['front', 'rear'] as const) {
      const a = s.shared[axle];
      if (s.locks[`shared.${axle}.${a.antiRollBar === 'torsionBar' ? 'barRate' : 'arbRate'}`]) continue;
      if (a.antiRollBar === 'wheelRate' && a.arbRate.value > 0) out.push({ kind: 'arb', axle, ...range(a.arbRate.value), value: a.arbRate.value, label: `${axle} anti-roll bar (N/mm at the wheel)` });
      if (a.antiRollBar === 'torsionBar' && a.barRate.value > 0) {
        // N·m/deg → N·mm/rad, as the problem uses.
        const v = a.barRate.value * 1000 * (180 / Math.PI);
        out.push({ kind: 'arb', axle, ...range(v), value: v, label: `${axle} anti-roll bar` });
      }
    }
  }
  return out;
}

/** Store updates for tuned rates. */
function rateUpdates(s: AppState, vars: RateVar[], x: number[]): RateUpdate[] {
  const keyOf: Record<Exclude<RateVar['kind'], 'arb' | 'spring'>, DamperKey> = { bump: 'bumpDamping', rebound: 'reboundDamping', bumpHigh: 'bumpDampingHigh', reboundHigh: 'reboundDampingHigh', bumpKnee: 'bumpKnee', reboundKnee: 'reboundKnee' };
  return vars.map((v, i): RateUpdate => {
    const val = x[i]!;
    if (v.kind === 'arb') {
      const torsion = s.shared[v.axle!].antiRollBar === 'torsionBar';
      return { axle: v.axle, section: 'shared', key: torsion ? 'barRate' : 'arbRate', value: torsion ? val / 1000 / (180 / Math.PI) : val };
    }
    if (v.kind === 'spring') return { root: v.root, section: 'spring', key: 'springRate', value: val };
    return { root: v.root, section: 'damper', key: keyOf[v.kind], value: val };
  });
}

const fmtRate = (v: RateVar, x: number) => (v.kind === 'spring' ? `${x.toFixed(1)} N/mm` : v.kind === 'arb' ? x.toFixed(1) : v.kind === 'bumpKnee' || v.kind === 'reboundKnee' ? `${x.toFixed(3)} m/s` : `${Math.round(x)} N·s/m`);

/**
 * Tune springs / dampers / bars on the tests in scope (steady states + ride over time) by Bayesian
 * optimization in the worker; applies the best rates when they score better (one undo step).
 * Inside the optimize loop (`inLoop`), it uses the loop's running state and cancel.
 */
export async function tuneSpringsDampers(scope: Scope, active: TestDesign | null, mode: 'pass' | 'improve' = 'pass', inLoop?: { setCancel: (fn: (() => void) | null) => void }): Promise<{ improved: boolean; before: number; after: number } | null> {
  if (!inLoop && useLoop.getState().running) return null;
  lastRates = null;
  // On its own, times count against the current results (an earlier optimize run's references are stale).
  if (!inLoop) timeRefs.clear();
  // (In the loop: on the round's road, S6.)
  const tests = testsInScope(scope, active).map(roadNow);
  const s = useApp.getState();
  const settings = useLoop.getState().rates;
  const vars = rateVars(s, settings);
  if (!tests.length || !vars.length) {
    log(!tests.length ? 'Springs & dampers: no tests to tune on.' : 'Springs & dampers: nothing to tune (tick springs / dampers / bars, or unlock them).');
    return null;
  }
  const rateTests: RateTest[] = tests.map((t) => ({
    segments: t.segments.map((sg) => segmentSpec(sg, t)), weight: tests.length > 1 ? rankWeight(t.rank, tests.length) : 1, onFail: t.onFail, handling: t.handling !== false, driverSpeed: driverSpeedOf(t),
    // Planned once (no ladder: 30 tries), from where the last run's ladder left each segment, so a segment it
    // slowed isn't scored as failing at the full push (its scores then match the loop's, round 4).
    ...((): { plan?: ReturnType<typeof planOption>['plan'] } => {
      const po = planOption(t, false);
      const start = planStartOf(useRun.getState().results[t.id]?.result);
      return po.plan ? { plan: { ...po.plan, ...(start ? { start } : {}) } } : {};
    })(),
    // Lap tests: the springs and dampers are judged on the driven time too, against the last run's.
    ...((): { time?: { weight: number; ref: number } } => {
      // (Against the same time as the loop counts from — where this optimizing began — else the last run's.)
      const ref = timeRefs.get(t.id) ?? useRun.getState().results[t.id]?.result.time;
      return plannedSpeeds(t) && ref && ref > 0 && timeWeight() > 0 ? { time: { weight: timeWeight(), ref } } : {};
    })(),
  }));
  const { problem } = buildVehicleProblem(weatherNow(s));
  let last: RateProgress | null = null;
  let stopped = false;
  if (!inLoop) useLoop.setState({ running: true, mode: 'rates', scope, log: [scopeLine(tests)], outcome: null, explanation: [], exploration: null, rateProgress: null });
  log(`Springs & dampers: tuning ${vars.length} rate(s) on ${tests.length} test(s) over time, ${settings.budget} tries…`);
  const job = runRatesJob(problem, rateTests, vars, settings.budget, mode, useLoop.getState().rateBatch, (info) => { last = info; useLoop.setState({ rateProgress: info }); });
  const stop = () => { stopped = true; job.stop(); };
  if (inLoop) inLoop.setCancel(stop); else useLoop.setState({ cancel: stop });
  try {
    let x: number[], before: number, after: number;
    try {
      const r = await job.done;
      ({ x, before, after } = r);
    } catch (e) {
      if (!stopped) throw e;
      const l = last as RateProgress | null;
      if (!l) { log('Springs & dampers: stopped before the first result.'); if (!inLoop) useLoop.setState({ outcome: 'stopped' }); return null; }
      // Stopped: keep the best found so far.
      x = l.bestX; after = l.best; before = Infinity;
      log('Springs & dampers: stopped; using the best rates found so far.');
    }
    let improved = after < before * 0.999 || (before === Infinity && x.some((v, i) => Math.abs(v - vars[i]!.value) > 1e-6));
    if (improved) {
      // (What it replaces, to put back exactly if the tests as driven turn out worse.)
      const s1 = useApp.getState();
      lastRates = { corners: s1.corners, spring: s1.spring, damper: s1.damper, damperMode: s1.damperMode, shared: s1.shared, presetId: s1.presetId, results: resultsOf(tests.map((t) => t.id)) };
      useApp.getState().applyRateValues(rateUpdates(useApp.getState(), vars, x));
      const changes = vars.map((v, i) => `${v.label} ${fmtRate(v, v.value)} → ${fmtRate(v, x[i]!)}`).filter((_, i) => Math.abs(x[i]! - vars[i]!.value) / Math.max(vars[i]!.value, 1e-9) > 0.01);
      log(`Springs & dampers: score ${Number.isFinite(before) ? before.toFixed(2) : '…'} → ${after.toFixed(2)}. ${changes.join('; ')}`);
    } else {
      log(`Springs & dampers: no better rates found (score ${before.toFixed(2)}); kept yours.`);
    }
    if (!inLoop) {
      // On its own: the tests as driven (with the ladder) decide, as in the loop — worse, the rates are put back.
      const base = lastRates ? scoreOfResults(tests, lastRates.results, mode) : null;
      const runs = await runTestsTogether(tests.map((t) => useApp.getState().tests.find((q) => q.id === t.id)).filter((t): t is TestDesign => !!t), { optimizing: true });
      if (improved && base !== null && runs.every(Boolean)) {
        const now = scoreOfRuns(tests, runs as TestRun[], mode);
        if (!isBetter(now, base)) { revertRates(); improved = false; log(`Springs & dampers: no better on the tests as driven (score ${base.toFixed(2)} → ${now.toFixed(2)}): put back.`); }
      }
      useLoop.setState({ outcome: stopped ? 'stopped' : improved ? 'improved' : 'stuck', explanation: improved ? [] : ['Your current springs and dampers already scored best among the rates tried. Widen the search range or try more tests.'] });
    }
    return { improved, before, after };
  } catch (e) {
    if (!inLoop) useLoop.setState({ outcome: 'error', explanation: [e instanceof Error ? e.message : String(e)] });
    else throw e;
    return null;
  } finally {
    if (!inLoop) useLoop.setState({ running: false, cancel: null, rateProgress: null });
    else { inLoop.setCancel(null); useLoop.setState({ rateProgress: null }); }
  }
}

/**
 * Round 5: the vehicle optimizer's other variables, freed with their default ranges — each design's static camber
 * (±1.5°), toe (±0.3°) and tire set pressure (gas model, ±25 %), each axle's static ride height (±15 mm about the
 * set or design height) — leaving out locked ones. Keys → ranges.
 */
export function adjustmentRanges(s: AppState): Record<string, { lo: Field; hi: Field }> {
  const all = mergedCorners(s);
  const f = (x: number, d = 2): Field => ({ text: String(Number(x.toFixed(d))), value: x });
  const out: Record<string, { lo: Field; hi: Field }> = {};
  for (const { root } of designRoots(s)) {
    const d = all[root];
    for (const [name, span] of [['staticCamber', 1.5], ['staticToe', 0.3]] as const) {
      if (s.locks[lockKeys.field(root, 'scalar', name)]) continue;
      const v = d.geom.scalars[name].value;
      out[vehScalarKey(root, name)] = { lo: f(v - span, 3), hi: f(v + span, 3) };
    }
    if (d.tireModel === 'gas' && !s.locks[lockKeys.field(root, 'tire', 'pressure')]) {
      const v = d.tire.pressure.value;
      out[vehScalarKey(root, 'tirePressure')] = { lo: f(v * 0.75, 1), hi: f(v * 1.25, 1) };
    }
    // R5c: the spring, from half to twice its rate.
    if (d.geom.kind !== 'rigid' && d.spring.springRate.value > 0 && !s.locks[lockKeys.field(root, 'spring', 'springRate')]) {
      const v = d.spring.springRate.value;
      out[vehScalarKey(root, 'springRate')] = { lo: f(v / 2, 1), hi: f(v * 2, 1) };
    }
  }
  // R5c: each axle's anti-roll bar, from none to three times its rate (or 0–30 N/mm at the wheel when it is 0).
  for (const [root, axle] of [['FL', 'front'], ['RL', 'rear']] as const) {
    const a = s.shared[axle];
    if (a.antiRollBar === 'none' || s.locks[barLockKey(s, axle)]) continue;
    const v = a.antiRollBar === 'torsionBar' ? a.barRate.value : a.arbRate.value;
    out[vehScalarKey(root, 'barRate')] = { lo: f(0, 1), hi: f(v > 0 ? v * 3 : a.antiRollBar === 'torsionBar' ? 10 : 30, 1) };
  }
  // Ride height: about the set height, else where the car rests at its design position.
  let design = { front: NaN, rear: NaN };
  try { design = designRideHeight(buildVehicleProblem(s).problem); } catch { /* no car yet */ }
  for (const [root, axle] of [['FL', 'front'], ['RL', 'rear']] as const) {
    const v = s.rideHeight.on ? s.rideHeight[axle].value : design[axle];
    if (Number.isFinite(v)) out[vehScalarKey(root, 'rideHeight')] = { lo: f(v - 15, 1), hi: f(v + 15, 1) };
  }
  return out;
}

/**
 * Round 18, S1: every unlocked hardpoint is free; before a Tests optimize run the default ranges (±25 mm about where
 * each is now) are written into the store, so the run's rounds and widening work on fixed ranges, not ones that follow
 * the design. Nothing is asked; the adjustments (camber, toe, pressure, ride height, springs, bars) stay as the user set them.
 */
function fillFreeRanges(): void {
  const s = useApp.getState();
  const filled = vehicleRangesFilled(s);
  if (Object.keys(filled).length !== Object.keys(s.vehicleOptimizer.ranges).length) s.updateVehicleOptimizer((o) => ({ ...o, ranges: { ...filled, ...o.ranges } }));
}

/** The car the loop works with: the tests' own load cases, on the plans last driven (round 40: its goals before and after). */
export const loopProblemOf = (s: AppState, scope: Scope, tests: readonly TestDesign[]) => buildVehicleProblem(s, { caseSource: sourceOf(scope, tests), plans: lastPlans() });
/** Turn on the test goals (the user's other goals are kept). */
function setupGoals(mode: 'pass' | 'improve') {
  useApp.getState().updateVehicleOptimizer((o) => ({
    ...o,
    // (Round 16, R3: the all-corners rows of the list, added when missing.)
    // (Round 40: the reserve is on from the start; turned off or deleted, it stays out.)
    goals: withGoal(o.goals, 'testPass', { on: true }),
  }));
}

/** Round 39: the tests ticked to optimize on, of those there are (the enabled ones until any is run or ticked). */
export function pickedTests<T extends { id: string; enabled?: boolean }>(tests: readonly T[], picked: readonly string[] | null): T[] {
  const there = picked && tests.filter((t) => picked.includes(t.id));
  return there && (there.length || !picked.length) ? there : tests.filter((t) => t.enabled !== false);
}

/** Round 15, Q1: the log's first line — which tests the run scores. */
export const scopeLine = (tests: readonly { name: string }[]): string => `Scoring: ${tests.length === 1 ? tests[0]!.name : `${tests.length} tests (${tests.map((t) => t.name).join(', ')})`}`;

/** The tests an optimize run covers. */
export function testsInScope(scope: Scope, active: TestDesign | null): TestDesign[] {
  const tests = useApp.getState().tests;
  if (scope === 'all') return tests.filter((t) => t.enabled !== false);
  if (scope !== 'test') return tests.filter((t) => scope.includes(t.id));
  return active ? [active] : [];
}

/** The load cases of a run's tests. */
const sourceOf = (scope: Scope, tests: readonly TestDesign[]) => (scope === 'all' ? 'all' : testsSource(tests.map((t) => t.id)));

/** The free ranges widened ×k about their centers (always containing the current value); points only — the adjustments (camber, toe, pressure, ride height) and key dimensions keep theirs. */
function widened(p: VehicleProblem, k: number): VehicleProblem['variables'] {
  if (k <= 1) return p.variables;
  return p.variables.map((v) => {
    if (isVehScalar(v.point) || keyDimOf(v.point)) return v;
    const now = variableValue(p.designs[v.root]!.geometry, v);
    const c = (v.lo + v.hi) / 2, half = (Math.abs(v.hi - v.lo) / 2) * k + 1;
    return { ...v, lo: Math.min(c - half, now), hi: Math.max(c + half, now) };
  });
}

/** Grow the stored ranges to include values the widened optimizer moved to (+5 mm). */
function growRanges(moves: { key: string; value: number }[]) {
  useApp.getState().updateVehicleOptimizer((o) => {
    const ranges = { ...o.ranges };
    let changed = false;
    for (const m of moves) {
      const r = ranges[m.key];
      if (!r || (m.value >= Math.min(r.lo.value, r.hi.value) && m.value <= Math.max(r.lo.value, r.hi.value))) continue;
      const lo = Math.min(r.lo.value, m.value - 5), hi = Math.max(r.hi.value, m.value + 5);
      ranges[m.key] = { lo: { text: String(Number(lo.toFixed(2))), value: lo }, hi: { text: String(Number(hi.toFixed(2))), value: hi } };
      changed = true;
    }
    return changed ? { ...o, ranges } : o;
  });
}

/** Round 48, C1: the stored ranges, low end first, by key. */
export function rangesNow(ranges: Record<string, { lo: Field; hi: Field }>): Map<string, { lo: number; hi: number }> {
  return new Map(Object.entries(ranges).map(([k, r]) => [k, { lo: Math.min(r.lo.value, r.hi.value), hi: Math.max(r.lo.value, r.hi.value) }]));
}

/**
 * Round 48, C1: ranges that grow themselves. Each free point coordinate the round left at an end of its range (within 1 %
 * of its first span) has that end moved out by `share` % of its first span, up to `maxWiden` × the first span about its
 * first centre (0: no limit; 1, *My ranges only*: none). The adjustments and key dimensions keep theirs. Written into the
 * stored ranges; returns what grew, in words.
 */
export function growAtEnds(p: VehicleProblem, first: Map<string, { lo: number; hi: number }>, share: number, maxWiden: number): string[] {
  if (!(share > 0)) return [];
  const stored = rangesNow(useApp.getState().vehicleOptimizer.ranges);
  const next = new Map<string, { lo: number; hi: number }>();
  const grown: string[] = [];
  for (const v of p.variables) {
    if (isVehScalar(v.point) || keyDimOf(v.point) || String(v.point).startsWith('custom:')) continue;
    const key = vehVarRangeKey(v);
    const r = next.get(key) ?? stored.get(key);
    if (!r) continue;
    const f = first.get(key) ?? r;
    const span0 = f.hi - f.lo;
    if (!(span0 > 0)) continue;
    const now = variableValue(p.designs[v.root]!.geometry, v);
    const step = (span0 * share) / 100, c0 = (f.lo + f.hi) / 2;
    const half = maxWiden > 0 ? (span0 / 2) * maxWiden : Infinity;
    const near = span0 * 0.01;
    let { lo, hi } = r;
    if (now >= hi - near) hi = Math.max(hi, Math.min(hi + step, c0 + half));
    if (now <= lo + near) lo = Math.min(lo, Math.max(lo - step, c0 - half));
    if (hi > r.hi + 1e-9 || lo < r.lo - 1e-9) {
      next.set(key, { lo, hi });
      grown.push(`${vehVarLabel(v)} ${hi > r.hi ? `+${(hi - r.hi).toFixed(1)}` : `−${(r.lo - lo).toFixed(1)}`} mm`);
    }
  }
  if (next.size) {
    useApp.getState().updateVehicleOptimizer((o) => {
      const ranges = { ...o.ranges };
      for (const [key, { lo, hi }] of next) ranges[key] = { lo: { text: String(Number(lo.toFixed(2))), value: lo }, hi: { text: String(Number(hi.toFixed(2))), value: hi } };
      return { ...o, ranges };
    });
  }
  return grown;
}

const ADJ_NAME: Record<string, [string, string]> = { staticCamber: ['Static camber', '°'], staticToe: ['Static toe', '°'], tirePressure: ['Tire pressure', 'kPa'], rideHeight: ['Ride height', 'mm'], springRate: ['Spring rate', 'N/mm'], barRate: ['Anti-roll bar', ''] };
const round2 = (x: number) => Number(x.toFixed(2));
/** The least a limit is widened by: 0.1 of its unit, less for the kinds counted in hundredths. */
const smallStep = (k: ListKind) => (metaOf(k).tolerance < 0.02 ? 0.02 : 0.1);

/** Round 10, L4d: one limit the loop offers to go past. */
export interface LimitChoice { key: string; text: string }
export interface LimitAsk { items: LimitChoice[] }
/** Picks which of the offered limits to go past (their keys); an empty set keeps them all. */
export type LimitChooser = (items: LimitChoice[]) => Promise<Set<string>>;

let limitAnswer: ((keys: Set<string>) => void) | null = null;
/** The in-panel question: shown in Optimize → Tests, answered by {@link answerLimitAsk}. */
const askInPanel: LimitChooser = (items) => new Promise((resolve) => {
  limitAnswer?.(new Set());
  limitAnswer = resolve;
  useLoop.setState({ limitAsk: { items }, limitAskLater: false });
});
/** The user's answer: the keys to go past (the rest are kept within for the rest of the run). */
export function answerLimitAsk(keys: Set<string>) {
  const r = limitAnswer;
  limitAnswer = null;
  useLoop.setState({ limitAsk: null, limitAskLater: false });
  r?.(keys);
}

/**
 * F28 (round 5): after a round, the characteristic bounds its result reached — and the adjustments (camber, toe,
 * pressure, ride height) stopped at their range ends — are offered past, each widened by a fifth of its span when
 * allowed. Round 10, L4d: one question listing them all, each allowed or kept on its own (the loop waits for the
 * answer). A kept one is remembered for the rest of the run; with "Ask before going past a limit" off nothing is
 * asked and the run stays within. Resolves to the log line (null: nothing new to ask).
 */
export async function offerLimits(
  result: { atBounds?: ActiveBound[]; variables: { root: string; point: string; axis: number; after: number; atLimit: boolean }[] },
  declined: Set<string>,
  choose: LimitChooser = askInPanel,
): Promise<string | null> {
  const o = useApp.getState().vehicleOptimizer;
  if (!o.askLimits) return null;
  type Item = { key: string; text: string; apply: (v: typeof o) => typeof o };
  const items: Item[] = [];
  const byBound = new Map<string, { a: ActiveBound; roots: string[] }>();
  for (const a of result.atBounds ?? []) {
    const k = `bound.${a.id ?? a.kind}.${a.side}`;
    const g = byBound.get(k) ?? { a, roots: [] };
    if (a.root) g.roots.push(a.root);
    // The furthest out sets the group's bound (a design held at its start value past the set one).
    if (a.side === 'max' ? a.bound > g.a.bound : a.bound < g.a.bound) g.a = a;
    byBound.set(k, g);
  }
  for (const [key, { a, roots }] of byBound) {
    const b = o.limits.find((l) => l.id === a.id);
    if (!b?.on || declined.has(key)) continue;
    const [lo, hi] = endsOf(b);
    // (One end only: a fifth of its size.)
    const step = Math.max(0.2 * (Number.isFinite(hi - lo) ? hi - lo : Math.abs(Number.isFinite(hi) ? hi : lo)), smallStep(b.kind));
    const at = a.side === 'max' ? Math.max(hi, a.bound) : Math.min(lo, a.bound);
    const next = round2(a.side === 'max' ? at + step : at - step);
    const m = limitMeta(b.kind);
    const where = `${m.short}${roots.length ? ` (${roots.join(', ')})` : ''}`;
    const what = a.held
      ? `is held at its start value ${round2(at)} ${m.unit} (past its ${round2(a.side === 'max' ? hi : lo)} ${m.unit} ${a.side === 'max' ? 'maximum' : 'minimum'}: no worse than it started)`
      : `reached its ${round2(at)} ${m.unit} ${a.side === 'max' ? 'maximum' : 'minimum'}`;
    items.push({
      key,
      text: `${where} ${what} → allow ${a.side === 'max' ? 'up to' : 'down to'} ${next} ${m.unit}`,
      apply: (v) => ({ ...v, limits: v.limits.map((l) => (l.id === b.id ? { ...l, [a.side]: { text: String(next), value: next } } : l)) }),
    });
  }
  for (const x of result.variables) {
    const dim = keyDimOf(x.point);
    if (!x.atLimit || !(isVehScalar(x.point) || dim)) continue;
    const rk = vehVarRangeKey(x as never);
    const r = o.ranges[rk];
    const key = `range.${rk}`;
    if (!r || declined.has(key) || items.some((i) => i.key === key)) continue;
    const lo = Math.min(r.lo.value, r.hi.value), hi = Math.max(r.lo.value, r.hi.value);
    const side: 'lo' | 'hi' = Math.abs(x.after - hi) <= Math.abs(x.after - lo) ? 'hi' : 'lo';
    // (R5c: a rate stays at or above 0.)
    const next = round2(side === 'hi' ? hi + 0.2 * (hi - lo) : x.point === 'springRate' || x.point === 'barRate' ? Math.max(0, lo - 0.2 * (hi - lo)) : lo - 0.2 * (hi - lo));
    // (Round 9, K2: a key dimension too.)
    const [label, unit] = dim ? [DIM_LABEL[dim], 'mm'] : ADJ_NAME[x.point]!;
    const who = dim === 'wheelbase' || dim === 'groundClearance' ? 'car' : x.point === 'rideHeight' || x.point === 'barRate' ? (x.root === 'FL' ? 'front' : 'rear') : x.root;
    items.push({
      key,
      text: `${label} (${who}) reached its range end ${round2(side === 'hi' ? hi : lo)} ${unit} → allow ${side === 'hi' ? 'up to' : 'down to'} ${next} ${unit}`,
      apply: (v) => ({ ...v, ranges: { ...v.ranges, [rk]: { ...v.ranges[rk]!, [side]: { text: String(next), value: next } } } }),
    });
  }
  if (!items.length) return null;
  const chosen = await choose(items.map(({ key, text }) => ({ key, text })));
  const go = items.filter((i) => chosen.has(i.key)), keep = items.filter((i) => !chosen.has(i.key));
  if (go.length) useApp.getState().updateVehicleOptimizer((v) => go.reduce((acc, i) => i.apply(acc), v));
  for (const i of keep) declined.add(i.key);
  const kept = keep.map((i) => i.text.split(' → ')[0]).join('; ');
  return go.length
    ? `Limits widened: ${go.map((i) => i.text).join('; ')}${keep.length ? ` · kept: ${kept}` : ''}`
    : `Limits kept: ${kept}`;
}

/** `judged` (X11): by the goal list, level by level; `score` is its score. */
interface SetRun { runs: { test: TestDesign; run: TestRun }[]; passed: boolean; score: number; judged: Judged }

/**
 * Round 18, S6: the road the optimize loop drives this round — a test as it is in the store, on the round's varied road
 * (the road as designed outside a run with *Vary the road*, and on its first round).
 */
let roadNow: (t: TestDesign) => TestDesign = (t) => t;
/** S6b/c: the car as driven this round — its tires' grip and the wind of the round's road (the state itself otherwise). */
let weatherNow: (s: AppState) => AppState = (s) => s;

/** Run the tests (several at once; the results show in the Tests panel); priority-weighted score. */
async function runSet(tests: TestDesign[], mode: 'pass' | 'improve' | 'explore', isStopped: () => boolean, state?: AppState, onProgress?: (part: number) => void): Promise<SetRun | null> {
  if (isStopped()) return null;
  const fresh = tests.map((t) => roadNow(useApp.getState().tests.find((x) => x.id === t.id) ?? t));
  const st = weatherNow(state ?? useApp.getState());
  const results = await runTestsTogether(fresh, { optimizing: true, ...(st !== useApp.getState() ? { state: st } : {}), ...(onProgress ? { onProgress } : {}) });
  if (isStopped()) return null;
  const runs: SetRun['runs'] = [];
  for (let i = 0; i < fresh.length; i++) {
    const run = results[i];
    if (!run) throw new Error(useRun.getState().error ?? `Test “${fresh[i]!.name}” could not run`);
    runs.push({ test: fresh[i]!, run });
  }
  const pts = await pointsNow(judgeProblem(state ?? useApp.getState()), judging?.starts ?? new Map()).catch(() => null);
  if (isStopped()) return null;
  const j = judgeSet(runs.map((r) => r.test), runs.map((r) => r.run), mode, pts);
  return { runs, passed: runs.every((r) => r.run.passed), score: j.score, judged: j };
}

const describe = (set: SetRun) => {
  const failing = set.runs.filter((r) => !r.run.passed).length;
  const warn = set.runs.some((r) => r.run.severity === 'warn');
  // Speeds as maximums: the time too.
  const timed = set.runs.filter((r) => r.run.time);
  const time = timed.length ? ` · time ${timed.map((r) => `${r.run.time!.toFixed(2)} s`).join(' + ')}` : '';
  if (set.runs.length === 1) return (set.passed ? (warn ? 'passes with warnings' : 'passes') : 'fails') + time;
  return (set.passed ? `all ${set.runs.length} pass${warn ? ' (some with warnings)' : ''}` : `${failing} of ${set.runs.length} fail`) + time;
};

const MAX_ROUNDS = 40;
/** The most rounds a run takes (MAX_ROUNDS; less for a measurement: round 48's trials). Other starts are given the page's. */
export const roundLimit = { rounds: MAX_ROUNDS };

/**
 * Round 4 (F24): the share of each round's move tried on the tests as driven — the round's own goal (less grip
 * use at the planned states) doesn't always point toward a faster driven lap (F12: every full move made the
 * default car's lap slower), a smaller step of it may. The best is kept (when better than not moving).
 * Last the smallest: a design ends up as it was tried last least often.
 */
export const ROUND_STEPS = [1, 0.5, 0.25];
// (Round 10, L4h: the default; the user picks the smallest — roundSteps(useLoop.minStep).)

/**
 * Optimize, then — when the rear copies the front's design — try separating them (offerSplit) and offer it if
 * it helps.
 */
export async function optimizeTests(scope: Scope, active: TestDesign | null, mode: 'pass' | 'improve'): Promise<void> {
  useLoop.setState({ splitOffer: null });
  // Round 13, O2: the Off the line lane (where no track width is set) is measured from the car as this run starts.
  setOptimizeLaneCar(buildVehicleProblem(useApp.getState()).problem);
  // Round 14, P2: every run of this optimize run remembered (a design asked again isn't driven again).
  clearRuns();
  try {
    await optimizeTestsOnly(scope, active, mode);
    const o = useLoop.getState().outcome;
    if (o === 'passed' || o === 'improved' || o === 'stuck') await offerSplit(scope, active, mode);
    const { hits } = runMemoStats();
    if (hits) log(`${hits} test run${hits === 1 ? '' : 's'} of designs driven before reused (not driven again).`);
    // A reused run keeps no playback frames: when one is the shown result, it is run once more for Play and Results.
    const lean = testsInScope(scope, active).filter((t) => { const r = useRun.getState().results[t.id]?.result.ride; return r && !r.frames.length && !r.error; });
    if (lean.length) await runTestsTogether(lean);
  } finally {
    setOptimizeLaneCar(null);
    clearRuns();
  }
}

/** Round 48, C2: Improve as one of the other starts (startFrame.ts): as optimizeTests, without the offers after. */
export async function optimizeAsStart(scope: Scope, active: TestDesign | null, mode: 'pass' | 'improve'): Promise<void> {
  useLoop.setState({ splitOffer: null });
  setOptimizeLaneCar(buildVehicleProblem(useApp.getState()).problem);
  clearRuns();
  try { await optimizeTestsOnly(scope, active, mode); } finally { setOptimizeLaneCar(null); clearRuns(); }
}

/** Round 48, C2: another start's design put in place (its ranges too), and the tests run on it. */
export async function takeStartDesign(index: number): Promise<void> {
  const o = useLoop.getState().otherStarts.find((q) => q.index === index);
  if (!o || !Object.keys(o.model).length || useLoop.getState().running) return;
  useApp.setState(o.model as Partial<AppState>);
  useApp.getState().updateVehicleOptimizer((v) => ({ ...v, ranges: { ...v.ranges, ...o.ranges } }));
  useLoop.setState((l) => ({ otherStarts: l.otherStarts.map((q) => ({ ...q, best: q.index === index })) }));
  const tests = testsInScope(useLoop.getState().scope, useApp.getState().tests.find((t) => t.id === useApp.getState().activeTestId) ?? null);
  if (tests.length) await runTestsTogether(tests);
}

/** Separate the front and rear designs (the rear's own copy, its optimizer ranges copied from the front's). */
export function separateRear(rear?: DesignState['corners'][CornerId]) {
  const s = useApp.getState();
  s.setLink('rearFromFront', false);
  const t = useApp.getState();
  if (rear) useApp.setState({ corners: { ...t.corners, RL: rear } });
  t.updateVehicleOptimizer((o) => ({
    ...o,
    ranges: { ...o.ranges, ...Object.fromEntries(Object.entries(o.ranges).filter(([k]) => k.startsWith('FL.')).map(([k, v]) => [`RL${k.slice(2)}`, v])) },
  }));
}

/**
 * Round 4, F23: with the rear copying the front, try separating them — one round with the rear free, from the
 * current design and (with a snapshot) from the snapshot's rear — then put the design back and offer the
 * faster one if it beats the current by ≥ 0.3 %.
 */
export async function offerSplit(scope: Scope, active: TestDesign | null, mode: 'pass' | 'improve') {
  const s0 = useApp.getState();
  if (!s0.links.rearFromFront || isOneAxle(mergedCorners(s0)[rootOf('RL', s0.links)].geom.kind)) return;
  const tests = testsInScope(scope, active);
  if (!tests.length) return;
  const before = pickDesign(s0);
  const results = useRun.getState().results;
  let stopped = false;
  let currentCancel: (() => void) | null = null;
  useLoop.setState({ running: true, cancel: () => { stopped = true; currentCancel?.(); useRun.getState().cancel?.(); answerLimitAsk(new Set()); } });
  const isStopped = () => stopped;
  // (The undo step too: the tries apply moves, and Undo must still go back to before the optimize run.)
  const undo0 = s0.vehOptUndo;
  const restore = () => { useApp.setState({ ...before, vehOptUndo: undo0 }); useRun.setState({ results }); };
  try {
    log('Trying separate front and rear designs (one round with the rear free)…');
    const base = await runSet(tests, mode, isStopped);
    if (!base) return;
    const tried: { state: DesignState; from: 'current' | 'snapshot'; score: number; time: number }[] = [];
    const snaps = useSnapshots.getState().list;
    const snap = activeSnapshot() ?? snaps[snaps.length - 1];
    const starts: { from: 'current' | 'snapshot'; rear?: DesignState['corners'][CornerId] }[] = [{ from: 'current' }];
    if (snap) starts.push({ from: 'snapshot', rear: mergedCorners(snap.design)[rootOf('RL', snap.design.links)] });
    for (const st of starts) {
      if (stopped) break;
      separateRear(st.rear);
      const built = buildVehicleProblem(useApp.getState(), { caseSource: sourceOf(scope, tests), plans: lastPlans() });
      if (built.blockers.length || !built.problem.variables.length) log(`Separate front and rear: couldn't try (${built.blockers.join(' ') || 'nothing free to move'}).`);
      else {
        const h = runVehicleOptimizer({ ...built.problem, maxIterations: 25 }, () => {});
        currentCancel = h.stop;
        const { result } = await h.done;
        currentCancel = null;
        if (!stopped) {
          useApp.getState().applyVehicleOptimized(vehUpdatesOf(built.problem, result.variables, result.variables.map((v) => v.after)));
          const next = await runSet(tests, mode, isStopped);
          if (next) {
            const time = next.runs.reduce((a, r) => a + (r.run.time ?? 0), 0);
            tried.push({ state: pickDesign(useApp.getState()), from: st.from, score: next.score, time });
            log(`Separate, the rear from ${st.from === 'current' ? 'the current design' : `the snapshot “${snap!.name}”`}: score ${base.score.toFixed(2)} → ${next.score.toFixed(2)}${time ? ` · time ${time.toFixed(2)} s` : ''}`);
          }
        }
      }
      restore();
    }
    if (stopped) { log('Stopped trying separate front and rear.'); return; }
    const best = tried.sort((a, b) => a.score - b.score)[0];
    const baseTime = base.runs.reduce((a, r) => a + (r.run.time ?? 0), 0);
    if (best && best.score < base.score * (1 - 0.003)) {
      useLoop.setState({ splitOffer: { state: best.state, from: best.from, before: baseTime, after: best.time, ...(best.from === 'snapshot' ? { snapshotName: snap!.name } : {}) } });
      log('Separating the front and rear designs helps: see the offer below.');
    } else log('Separate front and rear designs didn\'t help: kept them shared.');
  } catch (e) {
    restore();
    log(`Trying separate front and rear failed: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    useLoop.setState({ running: false, cancel: null, roundProgress: null });
  }
}

/** Accept the offer: the separated design it found. */
export function acceptSplit() {
  const o = useLoop.getState().splitOffer;
  if (!o) return;
  useApp.setState(o.state);
  useLoop.setState({ splitOffer: null });
  void runTestsTogether(useApp.getState().tests.filter((t) => t.enabled !== false), { frames: true });
}

async function optimizeTestsOnly(scope: Scope, active: TestDesign | null, mode: 'pass' | 'improve'): Promise<void> {
  if (useLoop.getState().running) return;
  const tests = testsInScope(scope, active);
  if (!tests.length) { useLoop.setState({ outcome: 'error', explanation: ['No test to optimize on: tick at least one.'], log: [] }); return; }
  fillFreeRanges();
  // Round 48, C1: the ranges as the run began (what a range grows by, and up to).
  const firstRanges = rangesNow(useApp.getState().vehicleOptimizer.ranges);
  setupGoals(mode);
  // G5 (round 42): the exchange rate this run judges its moves by (the project's setting).
  goalTradeRate.points = useLoop.getState().goalRate;
  const caseSource = sourceOf(scope, tests);
  const maxWiden = useLoop.getState().maxWiden || Infinity;
  const steps = WIDEN_STEPS.filter((k) => k <= maxWiden);
  let wi = 0;
  let stopped = false;
  let currentCancel: (() => void) | null = null;
  const isStopped = () => stopped;
  useLoop.setState({ running: true, mode, scope, widen: 1, round: 0, log: [scopeLine(tests)], outcome: null, explanation: [], exploration: null, trace: [], moves: [], tree: [], startsNow: [], otherStarts: [], roundTimes: [], startedAt: performance.now(), roundProgress: null, cancel: () => { stopped = true; currentCancel?.(); useRun.getState().cancel?.(); answerLimitAsk(new Set()); } });
  treeAt = null;
  timeRefs.clear(); // times count against where this optimizing began
  judging = { caseSource, starts: new Map() };
  // Round 18, S6: varied roads between rounds (tests with *Vary the road*): road k of the seed from round k + 1 on.
  const varied = tests.filter((t) => t.vary?.on);
  const givenSeed = varied.find((t) => t.vary?.seed !== undefined)?.vary?.seed;
  const roadSeed = asStart.roadSeed ?? givenSeed ?? Math.floor(Math.random() * 1e6);
  const roadsSeen: number[] = [];
  let road = 0;
  const setRoad = (k: number) => {
    road = k;
    roadNow = k ? (t) => variedTest(t, roadSeed, k) : (t) => t;
    // S6b/c: the road's grip and wind (the wind only with aero on: aeroOf reads it only then).
    const w = roadWeather(varied, roadSeed, k);
    weatherNow = w.grip !== 1 || w.wind[0] || w.wind[1] ? (s) => windState(gripScaledState(s, w.grip), w.wind) : (s) => s;
  };
  const weatherText = (k: number) => {
    const w = roadWeather(varied, roadSeed, k), parts: string[] = [];
    const gp = Math.round((w.grip - 1) * 1000) / 10;
    if (w.grip !== 1) parts.push(`grip ${gp > 0 ? '+' : gp < 0 ? '−' : '±'}${Math.abs(gp).toFixed(1)} %`);
    if ((w.wind[0] || w.wind[1]) && useApp.getState().aero.on) parts.push(`wind ${Math.hypot(w.wind[0], w.wind[1]).toFixed(1)} m/s from ${Math.round(((Math.atan2(-w.wind[1], -w.wind[0]) * 180) / Math.PI + 360) % 360)}°`);
    return parts.length ? `, ${parts.join(', ')}` : '';
  };
  setRoad(0);
  const alsoVaried = [varied.some((t) => t.vary?.grip) ? 'the grip' : '', varied.some((t) => t.vary?.wind) ? (useApp.getState().aero.on ? 'the wind' : '') : ''].filter(Boolean);
  if (varied.some((t) => t.vary?.wind) && !useApp.getState().aero.on) log('Wind: aero is off (Aero), so no wind.');
  if (varied.length) log(`Roads vary between rounds${alsoVaried.length ? `, and ${alsoVaried.join(' and ')}` : ''} (${varied.map((t) => t.name).join(', ')}): seed ${roadSeed}${givenSeed === undefined ? ' (new each run; set it in the test to repeat these roads)' : ''}.`);
  // Round 48, C2: the other starts, each in a copy of the app of its own, from this design; the best kept at the end.
  const nStarts = mode === 'improve' && !asStart.on ? Math.max(1, Math.round(useLoop.getState().starts)) : 1;
  let others: StartsHandle | null = null;
  if (nStarts > 1) {
    const seeds = Array.from({ length: nStarts }, (_, i) => searchSeed.value + 1000 * i);
    useLoop.setState({ startsNow: seeds.slice(1).map((seed, i) => ({ index: i + 1, seed, round: 0, score: null, done: false })) });
    others = launchStarts({
      // (With the loop's settings in use, which the starts run with.)
      n: nStarts - 1, project: JSON.parse(JSON.stringify(serializeProject((() => { const d = pickDesign(useApp.getState()); return { ...d, vehicleOptimizer: { ...d.vehicleOptimizer, loop: loopSettingsOf(useLoop.getState()) } }; })(), useApp.getState().fileName ?? 'start', { tests: true }))),
      name: useApp.getState().fileName ?? 'start', scope, activeId: active?.id ?? null, picked: useLoop.getState().picked, seed0: searchSeed.value, roadSeed, rounds: roundLimit.rounds, plans: JSON.parse(JSON.stringify(lastPlans())),
      onProgress: (p) => useLoop.setState((l) => ({ startsNow: l.startsNow.map((q) => (q.index === p.index ? { ...p, round: p.done ? q.round : p.round, score: p.done ? q.score : p.score } : q)) })),
    });
    const c0 = useLoop.getState().cancel;
    useLoop.setState({ cancel: () => { others?.stop(); c0?.(); } });
    log(`Several starts: ${nStarts} at once from this design, search seeds ${seeds.join(', ')} (the others each in a copy of the app of its own); the best kept at the end.`);
  }
  // N1: at the end (stopped, done or failed), the best design found is the one left.
  let finishBest: (() => void) | null = null;
  // Round 48, C2: at the end, every start's best driven here and the best of them kept.
  let settleStarts: (() => Promise<void>) | null = null;
  try {
    const first = await runSet(tests, mode, isStopped);
    if (!first) { useLoop.setState({ outcome: 'stopped' }); return; }
    let set: SetRun = first;
    trace(set.score, true);
    tryNode(0, 'start', 'The design at the start', set.judged, lapOf(set.runs), true);
    const startScore = set.score;
    // N1: the best design so far, with its results. A design is only kept when better (isBetter), so it is the
    // current one — except after the brakes are sized, which every design from then on has (the best starts over).
    const ids0 = tests.map((t) => t.id);
    const bestNow = () => ({ score: set.score, judged: set.judged, design: pickDesign(useApp.getState()), results: resultsOf(ids0) });
    let bestKept = bestNow();
    const noteBest = () => { if (keeps(set.judged, bestKept.judged)) bestKept = bestNow(); };
    finishBest = () => {
      noteBest();
      if (!keeps(bestKept.judged, set.judged)) return;
      const { tests: _t, vehicleOptimizer: _o, activeCorner: _a, ...model } = bestKept.design;
      useApp.setState(model);
      restoreResults(bestKept.results);
      log(`Put back the best design found: score ${set.score.toFixed(2)} → ${bestKept.score.toFixed(2)}.`);
    };
    settleStarts = async () => {
      if (!others) return;
      useLoop.setState({ roundProgress: { part: 0, label: `Waiting for the other ${nStarts - 1} start${nStarts > 2 ? 's' : ''}…` } });
      const outs = await others.done;
      if (stopped) return;
      useLoop.setState({ roundProgress: { part: 0.5, label: 'Every start’s best driven here…' } });
      // Each start's best driven here, on the road as designed (this page's too): the same car judged the same way.
      setRoad(0);
      const s0 = useApp.getState();
      const mine = await runSet(tests, mode, isStopped);
      if (!mine) return;
      const { tests: _t0, vehicleOptimizer: _o0, activeCorner: _a0, ...mineModel } = pickDesign(s0);
      const all: { index: number; seed: number; model: Partial<DesignState>; ranges: DesignState['vehicleOptimizer']['ranges']; run: SetRun | null; log: string[]; error?: string }[] = [
        { index: 0, seed: searchSeed.value, model: mineModel, ranges: s0.vehicleOptimizer.ranges, run: mine, log: [] },
      ];
      for (const o of outs) {
        if (!o.project) { all.push({ index: o.index, seed: o.seed, model: {}, ranges: {}, run: null, log: o.log, error: o.error ?? 'no design' }); continue; }
        try {
          const d = importProject(o.project).design;
          const { tests: _t, vehicleOptimizer: vo, activeCorner: _a, ...model } = d;
          const run = await runSet(tests, mode, isStopped, { ...useApp.getState(), ...model } as AppState);
          if (!run) return;
          all.push({ index: o.index, seed: o.seed, model, ranges: vo.ranges, run, log: o.log });
        } catch (e) { all.push({ index: o.index, seed: o.seed, model: {}, ranges: {}, run: null, log: o.log, error: e instanceof Error ? e.message : String(e) }); }
      }
      let win = 0;
      all.forEach((a, i) => { if (a.run && keeps(a.run.judged, all[win]!.run!.judged)) win = i; });
      const w = all[win]!;
      // How far each start's design is from the best one: its free point coordinates, in mm.
      const coordsOf = (model: Partial<DesignState>) => {
        const b = buildVehicleProblem({ ...useApp.getState(), ...model } as AppState, { caseSource, plans: lastPlans() });
        if (b.blockers.length) return null;
        return new Map(b.problem.variables.filter((v) => !isVehScalar(v.point) && !keyDimOf(v.point)).map((v) => [`${v.root}|${v.point}|${v.axis ?? ''}`, { v, x: variableValue(b.problem.designs[v.root]!.geometry, v) }]));
      };
      const wc = coordsOf(w.model);
      const differs = (model: Partial<DesignState>) => {
        const c = coordsOf(model);
        if (!c || !wc) return null;
        let sum = 0, n = 0, big = 0, at = '';
        for (const [k, q] of c) { const r = wc.get(k); if (!r) continue; const d = Math.abs(q.x - r.x); sum += d; n++; if (d > big) { big = d; at = vehVarLabel(q.v); } }
        return n ? { mean: sum / n, largest: big > 0.05 ? `${at} ${big.toFixed(1)} mm` : '' } : null;
      };
      const joined = joinTrees(useLoop.getState().tree, outs.map((o) => ({ index: o.index, tree: o.tree })));
      useLoop.setState({
        tree: joined,
        otherStarts: all.map((a, i) => ({
          index: a.index, seed: a.seed, score: a.run?.score ?? NaN, lap: a.run ? lapOf(a.run.runs) : null, fails: a.run?.judged.fails ?? 0, best: i === win,
          model: a.model, ranges: a.ranges, differs: i === win || !a.run ? null : differs(a.model), log: a.log, ...(a.error ? { error: a.error } : {}),
        })),
      });
      const line = all.map((a) => `${a.index + 1}: ${a.run ? a.run.score.toFixed(2) : `— (${a.error})`}`).join(', ');
      if (win === 0) {
        log(`Several starts: this start's design is the best (scores ${line}).`);
        return;
      }
      // Another start's is better: it is the design now (its ranges too), its results the ones shown.
      useApp.setState(w.model as Partial<AppState>);
      useApp.getState().updateVehicleOptimizer((o) => ({ ...o, ranges: { ...o.ranges, ...w.ranges } }));
      const again = await runSet(tests, mode, isStopped);
      if (again) { trace(again.score, true); set = again; }
      log(`Several starts: start ${w.index + 1} (seed ${w.seed}) found the best design, score ${mine.score.toFixed(2)} → ${w.run!.score.toFixed(2)}; it is the design now (scores ${line}).`);
    };
    // (X11: the goals' share of the score, when any count.)
    const gp = set.judged.goals.reduce((a, g) => a + (g.level === 'normal' ? g.points : 0), 0);
    log(`Start: ${describe(set)} (score ${set.score.toFixed(2)}${set.judged.goals.length ? `, of it ${gp.toFixed(2)} from ${set.judged.goals.length} goal${set.judged.goals.length > 1 ? 's' : ''}` : ''})`);
    // Round 41, T5: what judging a design costs, and each goal's share of it (once, before round 1: the workers idle).
    {
      const b = buildVehicleProblem(useApp.getState(), { caseSource, plans: lastPlans() });
      if (!b.blockers.length) {
        useLoop.setState({ roundProgress: { part: 0, label: 'Measuring what judging a design costs…' } });
        const c = await designCost(b.problem);
        if (stopped) { useLoop.setState({ outcome: 'stopped' }); return; }
        // (The points step runs on the workers in the desktop app, on one in the browser.)
        if (c) log(costText(c, b.problem.variables.length, isDesktop() ? POOL_SIZE : 1));
      }
    }
    let slow = 0;
    // L4b: the points' optimizer's share of a round (a first guess; then the mean of the rounds measured — one
    // round's optimizer can take 10 s and the next 95 s).
    let optShare = 0.75;
    const shares: number[] = [];
    let lastAtLimit: string[] = [];
    // Round 41, T2: the last points step was undone and the driving search moved on from it: from about the same design
    // the points step would give about the same move, so the next round is the driving search only.
    let skipPoints = false;
    const declinedLimits = new Set<string>();
    let ratesTried = false;
    const rates = useLoop.getState().rates;
    // The brake ladder: after a test run, size the brakes to the hardest stop and run again if they changed.
    let brakeSizings = 0;
    const sizeAndRerun = async (): Promise<boolean> => {
      if (!useLoop.getState().sizeBrakes || !useApp.getState().brakes.on || brakeSizings >= 6) return false;
      const z = sizeBrakesFrom(set.runs.map((r) => r.run));
      if (!z) return false;
      for (const b of z.blocked) log(`Brakes: ${b}`);
      if (!z.changes.length) return false;
      brakeSizings++;
      log(`Brakes sized: ${z.changes.join('; ')}`);
      const next = await runSet(tests, mode, isStopped);
      if (!next) return false;
      set = next;
      bestKept = bestNow();
      trace(set.score, true);
      tryNode(useLoop.getState().round, 'brakes', `Brakes sized: ${z.changes.join('; ')}`, set.judged, lapOf(set.runs), true);
      return true;
    };
    await sizeAndRerun();
    // Springs / dampers on the ride, when geometry alone stops helping (once per stall).
    const tryRates = async (): Promise<boolean> => {
      if (!rates.withLoop || ratesTried || !rateVars(useApp.getState(), rates).length) return false;
      ratesTried = true;
      const r = await tuneSpringsDampers(scope, active, mode, { setCancel: (fn) => { currentCancel = fn; } });
      if (stopped || !r?.improved) return false;
      const next = await runSet(tests, mode, isStopped);
      if (!next) return false;
      // The tests as driven decide, as for a geometry round: worse, the rates are put back (round 4: kept before).
      trace(next.score, keeps(next.judged, set.judged));
      tryNode(useLoop.getState().round, 'rates', 'Springs and dampers tuned', next.judged, lapOf(next.runs), keeps(next.judged, set.judged));
      if (!keeps(next.judged, set.judged)) {
        revertRates();
        log(`After springs & dampers: ${describe(next)} · score ${set.score.toFixed(2)} → ${next.score.toFixed(2)}: no better, put back`);
        return false;
      }
      log(`After springs & dampers: ${describe(next)} · score ${set.score.toFixed(2)} → ${next.score.toFixed(2)}`);
      set = next;
      return true;
    };
    // L4i: the driving search, after each round's steps: designs near the kept one (random small moves, in
    // mirrored pairs, within the characteristic limits), several driven at once; the best kept when it really
    // lowers the score. Its step size carries from round to round (larger after a success, smaller after a miss).
    let sigma = SEARCH_SIGMA0;
    // Round 14, P11: the trend of the accepted changes (by variable, so it carries over rounds), the design the search
    // ended on (what changed since, the round's step, adds to the trend) and the point the last line's parabola gave.
    const varKey = (v: { root: string; point: string; axis?: number }) => `${v.root}|${v.point}|${v.axis ?? ''}`;
    const toMap = (vs: { root: string; point: string; axis?: number }[], x: number[]) => new Map(vs.map((v, i) => [varKey(v), x[i]!]));
    const fromMap = (vs: { root: string; point: string; axis?: number }[], m: Map<string, number>, or: (i: number) => number) => vs.map((v, i) => m.get(varKey(v)) ?? or(i));
    let trendDir: Map<string, number> | null = null, vertexX: Map<string, number> | null = null;
    let lastX: Map<string, number> | null = (() => {
      const b0 = buildVehicleProblem(useApp.getState(), { caseSource, plans: lastPlans() });
      return b0.blockers.length ? null : toMap(b0.problem.variables, vehicleBounds(b0.problem).x0);
    })();
    // Round 41: the driving search's tries drawn from one seeded stream a run (Math.random before), so the same run from the
    // same design tries the same designs and ends the same.
    const rand = rng(searchSeed.value);
    // Round 45: every try the search drives this run, for the learned picks.
    const tried: Tried[] = [];
    const driveSearch = async (round: number, k: number, progress: (batch: number, part: number, label: string) => void): Promise<boolean | null> => {
      const tries = useLoop.getState().driveTries;
      if (!tries) return false;
      const built = buildVehicleProblem(useApp.getState(), { caseSource, plans: lastPlans() });
      if (built.blockers.length) return false;
      const vars = widened(built.problem, k);
      const p = { ...built.problem, variables: vars };
      const { x0, lo, hi } = vehicleBounds(p);
      // Steps as a share of the user's ranges (not the widened ones).
      const scale = built.problem.variables.map((v) => Math.abs(v.hi - v.lo));
      const batch = searchBatch(tests.length);
      // Round 14, P4: whole batches (the tries rounded up to fill the workers: the extra tries cost little time).
      const total = Math.ceil(tries / batch) * batch;
      // (Round 40: nor past a goal that must be met.)
      const inBounds = boundsGuard(p, x0), keepsMust = mustGuard(p, x0, vehicleMisses);
      const ok = (v: number[]) => inBounds(v) && keepsMust(v);
      const before = set.score, beforeJ = set.judged;
      const vs = p.variables;
      // P11: what changed since the last search (the round's step) adds to the trend.
      let dir: number[] | null = trendDir ? fromMap(vs, trendDir, () => 0) : null;
      if (lastX) dir = nextTrend(dir, vs.map((v, i) => x0[i]! - (lastX!.get(varKey(v)) ?? x0[i]!)));
      if (dir && !dir.some((v) => v !== 0)) dir = null;
      // Round 14, P12: the assembly moves the free coordinates allow (none: points only).
      const wanted = useLoop.getState().searchMoves;
      const moves = wanted === 'both' || wanted === 'assemblies' ? assemblyMoves(vs, (i) => scale[i]! > 0 && hi[i]! > lo[i]!) : [];
      // Round 18, S3: each design's characteristics and how they answer its free points (one sweep per coordinate),
      // for the held moves and for the move log (every try's change in characteristics).
      const travel = { droop: p.droop, bump: p.bump };
      const isPt = (pt: string) => !isVehScalar(pt) && !keyDimOf(pt) && !pt.startsWith('custom:');
      const jacs: { root: string; jac: DesignJacobian; sub: Variable[]; cols: number[] }[] = [];
      for (const root of Object.keys(p.designs) as CornerId[]) {
        const cols = vs.map((v, j) => (v.root === root && isPt(v.point) && scale[j]! > 0 ? j : -1)).filter((j) => j >= 0);
        if (!cols.length) continue;
        const steered = CORNER_IDS.some((id) => p.roots[id] === root && !!p.steering?.steered[id]);
        const kinds = HELD_KINDS.filter((k) => !HELD_META[k].steered || steered);
        const jac = designJacobian(p.designs[root]!.geometry, vs as unknown as Variable[], cols, x0, travel, kinds);
        if (jac) jacs.push({ root, jac, sub: cols.map((j) => vs[j] as unknown as Variable), cols });
      }
      const charsAt = (xx: number[]) => {
        const out: Record<string, number> = {};
        for (const { root, jac, sub, cols } of jacs) {
          const c = designCharacteristics(withVariables(p.designs[root as CornerId]!.geometry, sub, cols.map((j) => xx[j]!)), travel, jac.kinds);
          if (c) for (const k of jac.kinds) if (c[k] !== undefined) out[`${root} ${HELD_META[k].label}`] = c[k]!;
        }
        return out;
      };
      const heldOk = wanted === 'both' || wanted === 'characteristics' ? jacs.length > 0 : false;
      // Round 18, S4: the learning kept with the project (a new one for other tests or designs).
      let learning: HeldLearning | null = null;
      if (heldOk) {
        const lf = learningFor(useApp.getState().vehicleOptimizer.heldLearning, learningContext(tests.map((t) => t.id), Object.keys(p.designs)));
        learning = lf.learning;
        if (lf.restarted) log(`Characteristic learning: started anew (${lf.restarted}).`);
        if (lf.learning !== useApp.getState().vehicleOptimizer.heldLearning) setHeldLearning(lf.learning);
      }
      const learned = (root: string, kind: HeldKind) => samplingOf(learning?.stats[`${root} ${HELD_META[kind].label}`]);
      const sm = wanted === 'characteristics' ? (heldOk ? 'characteristics' : 'points') : wanted !== 'points' && !moves.length ? 'points' : wanted;
      const timeOf = (rs: readonly ({ run: TestRun } | TestRun)[]) => rs.reduce((a: number, r) => a + (('run' in r ? r.run.time : r.time) ?? 0), 0);
      let x = x0, used = 0, b = 0, kept = 0, keptFar = 0, keptTrend = 0, bestTried = Infinity;
      // Round 45: the learned picks this round (how many driven of how many drawn; from how many drives, its error; how
      // well its order matched the drives').
      const learnOn = useLoop.getState().learnPool > 1;
      let learnedN = 0, learnedPool = 0, learnedFrom = 0, learnedErr = 0, matchSum = 0, matchN = 0;
      // Round 46: the screening drives this round (tries screened, driven in full, of those the same lap both ways).
      let screened = 0, screenedFull = 0, screenedSame = 0;
      const keptAsm: string[] = [], keptHeld: string[] = [];
      // Round 47, B4: the wide screen, before the batches (src/core/optimize/wideScreen.ts): many designs around the kept
      // one screened with this round's plan, in stages; the best few driven in full, only those can be kept.
      const wideK = useLoop.getState().wideFull;
      if (wideK > 0) {
        const s0 = useApp.getState();
        const fresh = tests.map((t) => roadNow(s0.tests.find((y) => y.id === t.id) ?? t));
        const screenT = fresh.map((t, j) => asScreen(t, planStartOf(set.runs[j]?.run)));
        const statesOf = (cs: number[][]) => cs.map((c) => weatherNow({ ...s0, ...vehicleOptimizedPatch(s0, vehUpdatesOf(p, vars, c)) }));
        const judgeOf = (r: (TestRun | null)[], m: Parameters<typeof goalPoints>[1] | undefined) => (r.every(Boolean) ? judgeSet(fresh, r as TestRun[], mode, goalPoints(p, m ?? null, judging!.starts)) : null);
        const rankOf = (a: Judged, b2: Judged) => a.fails - b2.fails || a.must - b2.must || a.score - b2.score;
        const screenedX: number[][] = [], screenedJ: (Judged | null)[] = [];
        const tw = { drive: 0, goals: 0, full: 0, fit: 0, t0: performance.now() };
        let modelNote = '';
        const screenAll = async (cs: number[][], stage: string): Promise<(Judged | null)[] | null> => {
          const out: (Judged | null)[] = [];
          for (let a = 0; a < cs.length; a += WIDE_CHUNK) {
            const part = cs.slice(a, a + WIDE_CHUNK);
            progress(b, a / cs.length, `Wide screen: ${stage} · ${a + 1}–${a + part.length} of ${cs.length}…`);
            const ta = performance.now();
            const [rs, ms] = await Promise.all([
              runDesigns(statesOf(part), screenT, { setCancel: (fn) => { currentCancel = fn; } }).then((v) => { tw.drive += performance.now() - ta; return v; }),
              missesAt(p, part).catch(() => part.map(() => null)).then((v) => { tw.goals += performance.now() - ta; return v; }),
            ]);
            if (stopped) return null;
            rs.forEach((r, j) => out.push(judgeOf(r, ms[j])));
          }
          screenedX.push(...cs); screenedJ.push(...out);
          return out;
        };
        // (A design that fails more than the kept one does on the screen counts as breaking the car: its coordinate is kept,
        // but its score, a Fail's 100 points, doesn't set the size the others are measured against.)
        let baseFails = 0;
        const scoreOf = (j: Judged | null) => (j && j.fails <= baseFails ? j.score : null);
        // 1. The kept design itself on the screen (the level the single moves are measured from), and each coordinate alone.
        const singles = oneAtATime(x, lo, hi, scale, sigma, ok);
        const j1 = await screenAll([x, ...singles.map((m) => m.x)], 'each coordinate alone');
        if (!j1) return null;
        baseFails = j1[0]?.fails ?? 0;
        const base = j1[0]?.score ?? set.score;
        const effects = coordinateEffects(singles, j1.slice(1).map(scoreOf), base);
        // 2. Those that barely change the score dropped.
        const coords = mattering(effects);
        // 3. Mixed moves of those that matter, spread evenly (mirrored pairs), and the good single moves together.
        const mixN = Math.min(WIDE_MIXED_MOST, Math.max(8, 4 * coords.length));
        const mixed = [...together(x, effects, ok), ...mixedWide(x, lo, hi, scale, coords, 2 * sigma, mixN, rand, ok)];
        if (mixed.length && !(await screenAll(mixed, `mixed moves of ${coords.length} coordinates`))) return null;
        // 4. A model of the screened scores over those coordinates picks more, a few times over.
        let picks = 0;
        const fitIdx = () => screenedX.map((c, k) => k).filter((k) => screenedJ[k] && screenedJ[k]!.fails <= baseFails && screenedX[k]!.every((v, i) => coords.includes(i) || Math.abs(v - x[i]!) < 1e-12));
        for (let pass = 0; pass < WIDE_PASSES && coords.length; pass++) {
          const ks = fitIdx();
          const tf = performance.now();
          const model = fitQuadratic(ks.map((k) => wideFeatures(screenedX[k]!, x, scale, coords)), ks.map((k) => screenedJ[k]!.score));
          tw.fit += performance.now() - tf;
          if (!model) { modelNote = ` (no model from ${ks.length} designs)`; break; }
          const pool = modelPool(x, lo, hi, scale, coords, 2 * sigma, WIDE_POOL, rand, ok);
          const fresh2 = pool.filter((c) => !screenedX.some((o) => o.every((v, i) => Math.abs(v - c[i]!) < 1e-12)));
          const order = fresh2.map((c, k) => ({ k, y: model.predict(wideFeatures(c, x, scale, coords)) })).sort((a, b2) => a.y - b2.y || a.k - b2.k);
          const pick = order.slice(0, WIDE_PICKS).map((o) => fresh2[o.k]!);
          if (!pick.length) { modelNote = ` (the pool of ${pool.length}: none new)`; break; }
          if (!(await screenAll(pick, `a model's picks, pass ${pass + 1} of ${WIDE_PASSES}`))) return null;
          picks += pick.length;
        }
        // 5. The best screened driven in full: only those can be kept.
        const top = screenedJ.map((j, k) => ({ j, k })).filter((e) => e.k > 0 && e.j).sort((a, b2) => rankOf(a.j!, b2.j!) || a.k - b2.k).slice(0, wideK).map((e) => screenedX[e.k]!);
        progress(b, 1, `Wide screen: the best ${top.length} driven in full…`);
        const updates = top.map((c) => vehUpdatesOf(p, vars, c));
        const tfu = performance.now();
        const [fr, fm] = top.length ? await Promise.all([
          runDesigns(top.map((c, j) => weatherNow({ ...s0, ...vehicleOptimizedPatch(s0, updates[j]!) })), fresh, { setCancel: (fn) => { currentCancel = fn; } }),
          missesAt(p, top).catch(() => top.map(() => null)),
        ]) : [[], []];
        if (stopped) return null;
        tw.full = performance.now() - tfu;
        const js = fr.map((r, j) => judgeOf(r, fm[j]));
        for (const jj of js) if (jj) { trace(jj.score, false); bestTried = Math.min(bestTried, jj.score); }
        const wideIds = js.map((jj, j) => (jj ? tryNode(round, 'wide', `Wide screen: the ${j + 1}${j === 0 ? 'st' : j === 1 ? 'nd' : j === 2 ? 'rd' : 'th'} best screened, driven in full`, jj, lapOf(fr[j]!), false) : -1));
        if (learnOn) top.forEach((c, j) => { const jj = js[j]; if (jj) tried.push({ x: toMap(vs, c), chars: charsAt(c), score: jj.score - (goalPoints(p, fm[j] ?? null, new Map(judging!.starts))?.normal ?? 0), pass: jj.fails === 0, round }); });
        const wi = bestJudged(js, set.judged, 2e-4);
        const was = set.score;
        if (wi >= 0) {
          dir = nextTrend(dir, top[wi]!.map((v, j) => v - x[j]!));
          useApp.getState().applyVehicleOptimized(updates[wi]!);
          storeRuns(fresh, fr[wi] as TestRun[]);
          trace(js[wi]!.score, true);
          if (wideIds[wi]! >= 0) keepTry(wideIds[wi]!);
          if (k > 1) growRanges(updates[wi]!.map((u) => ({ key: vehRangeKeyOf(u), value: u.value })));
          const rr = fr[wi] as TestRun[];
          set = { runs: fresh.map((test, j) => ({ test, run: rr[j]! })), passed: rr.every((q) => q.passed), score: js[wi]!.score, judged: js[wi]! };
          x = top[wi]!;
          kept++;
        }
        log(`Round ${round}: wide screen: ${screenedX.length} designs driven with this round's plan (${singles.length} single moves over ${freeCoords(lo, hi, scale).length} coordinates, ${coords.length} of them changing the score; ${mixed.length} mixed; ${picks} a model's picks${modelNote}), the best ${top.length} then in full${baseFails ? ` (the kept design fails ${baseFails} on the screen)` : ''}: ${wi >= 0 ? `one kept, score ${was.toFixed(2)} → ${set.score.toFixed(2)}` : `none better (best ${js.some(Boolean) ? Math.min(...js.filter(Boolean).map((q) => q!.score)).toFixed(2) : '—'} vs ${was.toFixed(2)})`}; ${((performance.now() - tw.t0) / 1000).toFixed(0)} s (screen drives ${(tw.drive / 1000).toFixed(0)} s, their goals ${(tw.goals / 1000).toFixed(0)} s, full drives ${(tw.full / 1000).toFixed(0)} s).`);
      }
      while (used < total) {
        if (stopped) return null;
        const n = Math.min(batch, total - used);
        // P11: along the trend (one and two of it further) and the last line's parabola minimum, in a batch of 4 or more.
        let along: number[][] = [], alongT: number[] = [];
        if (n >= 4) {
          const room = Math.max(0, n - wideCount(n) - 1);
          if (dir) { const tt = trendTries(x, lo, hi, dir, [1, 2], ok); along = tt.cands; alongT = tt.t; }
          if (vertexX) {
            const v = fromMap(vs, vertexX, (i) => x[i]!).map((c, i) => Math.min(hi[i]!, Math.max(lo[i]!, c)));
            if (v.some((c, i) => Math.abs(c - x[i]!) > 1e-9) && !along.some((o) => o.every((c, i) => Math.abs(c - v[i]!) < 1e-9)) && ok(v)) { along.push(v); alongT.push(NaN); }
            vertexX = null;
          }
          along = along.slice(0, room); alongT = alongT.slice(0, room);
        }
        // Round 14, P7: near moves and, last in the batch, a few far ones (to another ladder rung). P12: with *both*, about
        // half the rest along assembly moves; with *assemblies*, all of them (the far ones too).
        const rest = n - along.length;
        let pts: number[][] = [], asm: number[][] = [], asmNames: string[][] = [], farC: number[][] = [], farNames: string[][] = [];
        let held: number[][] = [], heldNames: string[] = [], heldAims: { root: string; kind: HeldKind; z: number }[] = [];
        let picked: number[] = [];
        if (sm === 'characteristics') {
          // S3: every try a held move (the far ones larger).
          const nf = wideCount(rest);
          const a = heldCandidates(x, lo, hi, scale, jacs, sigma, rest - nf, { ok, learned, rand });
          const f = heldCandidates(x, lo, hi, scale, jacs, Math.min(SEARCH_SIGMA_MAX, Math.max(SEARCH_WIDE_SIGMA, 2 * sigma)), nf, { ok, rand });
          held = a.cands; heldNames = a.names; heldAims = a.aims; farC = f.cands; farNames = f.names.map((nm) => [nm]);
        } else if (sm === 'assemblies') {
          const nf = wideCount(rest);
          const a = assemblyCandidates(x, lo, hi, scale, moves, sigma, rest - nf, { ok, rand });
          const f = assemblyCandidates(x, lo, hi, scale, moves, Math.min(SEARCH_SIGMA_MAX, Math.max(SEARCH_WIDE_SIGMA, 2 * sigma)), nf, { ok, rand });
          asm = a.cands; asmNames = a.names; farC = f.cands; farNames = f.names;
        } else {
          // (The far ones as many as without assemblies: with *both*, a third of the near ones are assembly moves and,
          // round 18, S3, a third held moves.)
          const nf = wideCount(rest);
          const third = sm === 'both' && rest >= 6 ? 2 * Math.round((rest - nf) / 6) : 0;
          const na = sm === 'both' && moves.length ? (heldOk ? third : rest >= 4 ? 2 * Math.round((rest - nf) / 4) : 0) : 0;
          const nh = sm === 'both' && heldOk ? (moves.length ? third : rest >= 4 ? 2 * Math.round((rest - nf) / 4) : 0) : 0;
          if (nh) { const h = heldCandidates(x, lo, hi, scale, jacs, sigma, nh, { ok, learned, rand }); held = h.cands; heldNames = h.names; heldAims = h.aims; }
          const m = mixedCandidates(x, lo, hi, scale, sigma, rest - na - held.length, { ok, farCount: nf, rand });
          pts = m.cands.slice(0, m.cands.length - m.far); farC = m.cands.slice(m.cands.length - m.far); farNames = farC.map(() => []);
          // Round 45: with enough drives learned from, more near tries drawn and those the model thinks best driven.
          if (learnOn && pts.length && learnReady(tried)) {
            const extra = searchCandidates(x, lo, hi, scale, sigma, Math.round(pts.length * (useLoop.getState().learnPool - 1)), { ok, rand });
            const pool = [...pts, ...extra];
            // (The goals' points of each, worked out exactly over the workers: the model learns only the drives' part.)
            const pm = await missesAt(p, pool).catch(() => pool.map(() => null));
            if (stopped) return null;
            const goalsOf = pm.map((m) => goalPoints(p, m ?? null, new Map(judging!.starts))?.normal ?? 0);
            const pk = learnedPicks(tried, (t) => fromMap(vs, t.x, (i) => x[i]!), x, scale, pool, pool.map(charsAt), round, goalsOf);
            if (pk) {
              const keep = pk.order.slice(0, pts.length);
              pts = keep.map((i) => pool[i]!); picked = keep.map((i) => pk.predicted[i]!);
              learnedN += pts.length; learnedPool += pool.length; learnedFrom = pk.drives; learnedErr = pk.error;
            }
          }
          if (na) { const a = assemblyCandidates(x, lo, hi, scale, moves, sigma, na, { ok, rand }); asm = a.cands; asmNames = a.names; }
        }
        const nearN = pts.length, asmN = asm.length, heldN = held.length, nTrend = along.length, far = farC.length;
        const cands = [...pts, ...asm, ...held, ...along, ...farC];
        const kindOf = (j: number): MoveRecord['kind'] => (j < nearN ? 'near' : j < nearN + asmN ? 'assembly' : j < nearN + asmN + heldN ? 'held' : j < nearN + asmN + heldN + nTrend ? 'trend' : 'far');
        const namesOf = (j: number) => (kindOf(j) === 'assembly' ? asmNames[j - nearN]! : kindOf(j) === 'held' ? [heldNames[j - nearN - asmN]!] : kindOf(j) === 'far' ? farNames[j - nearN - asmN - heldN - nTrend] ?? [] : []);
        if (!cands.length) break;
        const label = `Driving search: tries ${used + 1}–${used + cands.length} of ${total} (moves ±${(sigma * 100).toFixed(1)} % of the ranges${asmN ? `, ${asmN} assembly` : ''}${heldN ? `, ${heldN} one characteristic` : ''}${far ? `, ${far} far` : ''}${nTrend ? `, ${nTrend} along the trend` : ''})`;
        used += cands.length;
        progress(b, 0, `${label}…`);
        const s0 = useApp.getState();
        const fresh = tests.map((t) => roadNow(s0.tests.find((x) => x.id === t.id) ?? t));
        const updates = cands.map((c) => vehUpdatesOf(p, vars, c));
        const states = updates.map((u) => weatherNow({ ...s0, ...vehicleOptimizedPatch(s0, u) }));
        // Round 46: screening — the tries driven with the kept design's plan (this round's) and no driver's search first.
        const screenK = useLoop.getState().screenFull, screening = screenK > 0 && cands.length > screenK;
        const driveTests = screening ? fresh.map((t, j) => asScreen(t, planStartOf(set.runs[j]?.run))) : fresh;
        // (X11: the tries' goals judged over the workers while they drive.)
        let [runs, miss] = await Promise.all([runDesigns(states, driveTests, {
          onProgress: (part) => progress(b, part, `${label}${screening ? ' (screening)' : ''} · ${Math.round(part * 100)} %`),
          setCancel: (fn) => { currentCancel = fn; },
        }), missesAt(p, cands).catch(() => cands.map(() => null))]);
        if (stopped) return null;
        const judgeAll = (rs: typeof runs) => rs.map((r, j) => (r.every(Boolean) ? judgeSet(fresh, r as TestRun[], mode, goalPoints(p, miss[j] ?? null, judging!.starts)) : null));
        let js = judgeAll(runs);
        // …then the best few driven in full (the fewest Fails, then the Must level, then the score): only they can be kept.
        let full: Set<number> | null = null;
        if (screening) {
          const top = js.map((j, k) => ({ j, k })).filter((e) => e.j).sort((a, b) => a.j!.fails - b.j!.fails || a.j!.must - b.j!.must || a.j!.score - b.j!.score || a.k - b.k).slice(0, screenK).map((e) => e.k);
          progress(b, 1, `${label} · the best ${top.length} driven in full…`);
          const fr = top.length ? await runDesigns(top.map((k) => states[k]!), fresh, { setCancel: (fn) => { currentCancel = fn; } }) : [];
          if (stopped) return null;
          const lap = (r: (TestRun | null)[]) => (r.every(Boolean) ? timeOf(r as TestRun[]) : NaN);
          screenedSame += top.filter((k) => Math.abs(lap(fr[top.indexOf(k)]!) - lap(runs[k]!)) < 1e-9).length;
          runs = runs.map((r, k) => (top.includes(k) ? fr[top.indexOf(k)]! : r));
          js = judgeAll(runs);
          full = new Set(top);
          screened += cands.length; screenedFull += top.length;
        }
        const scores = js.map((j) => j?.score ?? null);
        for (const sc of scores) if (sc !== null) { trace(sc, false); bestTried = Math.min(bestTried, sc); }
        const KIND_NAME: Record<MoveRecord['kind'], string> = { near: 'A near try', assembly: 'An assembly move', held: 'One characteristic', trend: 'Along the trend', far: 'A far move' };
        const tryIds = js.map((jj, j) => (jj ? tryNode(round, kindOf(j), `${KIND_NAME[kindOf(j)]}${namesOf(j).length ? `: ${namesOf(j).join(' + ')}` : ''}${full && !full.has(j) ? ' (screened only)' : ''}`, jj, lapOf(runs[j]!), false) : -1));
        // (Screening: only a try driven in full can be kept.)
        const i = bestJudged(full ? js.map((j, k) => (full!.has(k) ? j : null)) : js, set.judged, 2e-4);
        // Round 45: how the picks' predicted order held up, and every try kept to learn from.
        if (picked.length) {
          const pr: number[] = [], dr: number[] = [];
          picked.forEach((v, j) => { const jj = js[j]; if (jj && jj.fails === 0) { pr.push(v); dr.push(jj.score); } });
          const m = picksMatch(pr, dr);
          if (Number.isFinite(m)) { matchSum += m; matchN++; }
        }
        if (learnOn) cands.forEach((c, j) => {
          const jj = js[j];
          if (jj) tried.push({ x: toMap(vs, c), chars: charsAt(c), score: jj.score - (goalPoints(p, miss[j] ?? null, new Map(judging!.starts))?.normal ?? 0), pass: jj.fails === 0, round });
        });
        // S3: the move log — each try's change in characteristics and in score / time from the design it moved from.
        if (jacs.length) {
          const base = charsAt(x), t0 = timeOf(set.runs);
          const recs: MoveRecord[] = [];
          cands.forEach((c, j) => {
            if (scores[j] === null) return;
            const cc = charsAt(c);
            const dc: Record<string, number> = {};
            for (const key of Object.keys(base)) if (cc[key] !== undefined) dc[key] = cc[key]! - base[key]!;
            const aim = kindOf(j) === 'held' ? heldAims[j - nearN - asmN] : undefined;
            recs.push({
              round, kind: kindOf(j), name: namesOf(j).join(' + '), dc, dScore: scores[j]! - set.score, dTime: timeOf(runs[j] as TestRun[]) - t0, kept: j === i,
              ...(aim ? { aim: { key: `${aim.root} ${HELD_META[aim.kind].label}`, z: aim.z } } : {}),
            });
          });
          useLoop.setState((l) => ({ moves: [...l.moves, ...recs].slice(-MOVE_LOG_MAX) }));
          // S4: learn from the batch's held tries (their step, momentum and fit; a misfit starts a new learning).
          if (learning) {
            const ht: HeldTry[] = recs.filter((r) => r.aim && r.dc[r.aim.key] !== undefined).map((r) => ({ key: r.aim!.key, z: r.aim!.z, dc: r.dc[r.aim!.key]!, dScore: r.dScore }));
            if (ht.length) {
              const lb = learnBatch(learning, ht);
              learning = lb.next;
              setHeldLearning(learning);
              if (lb.restarted) log(`Characteristic learning: started anew (${lb.restarted}).`);
            }
          }
        }
        // P11: the scores along the trend's line (from here, t = 0): its parabola's lowest point is tried next.
        if (dir) {
          const line = [{ t: 0, score: set.score }, ...alongT.map((t, j) => ({ t, score: scores[nearN + asmN + j] ?? NaN })).filter((q) => Number.isFinite(q.t))];
          const tv = lineVertex(line);
          if (tv !== null) vertexX = toMap(vs, x.map((v, j) => v + tv * dir![j]!));
        }
        if (i >= 0) {
          dir = nextTrend(dir, cands[i]!.map((v, j) => v - x[j]!));
          useApp.getState().applyVehicleOptimized(updates[i]!);
          storeRuns(fresh, runs[i] as TestRun[]);
          trace(scores[i]!, true);
          if (tryIds[i]! >= 0) keepTry(tryIds[i]!);
          if (k > 1) growRanges(updates[i]!.map((u) => ({ key: vehRangeKeyOf(u), value: u.value })));
          const r = runs[i] as TestRun[];
          set = { runs: fresh.map((test, j) => ({ test, run: r[j]! })), passed: r.every((x) => x.passed), score: scores[i]!, judged: js[i]! };
          x = cands[i]!;
          kept++;
          if (kindOf(i) === 'far') keptFar++;
          if (kindOf(i) === 'trend') keptTrend++;
          if (kindOf(i) === 'held' || (sm === 'characteristics' && kindOf(i) === 'far')) keptHeld.push(namesOf(i).join(''));
          else if (namesOf(i).length) keptAsm.push(namesOf(i).join(' + '));
        }
        // (A far move or one along the trend kept says nothing about the near moves' size, which stays.)
        if (!(i >= 0 && (kindOf(i) === 'far' || kindOf(i) === 'trend'))) sigma = nextSigma(sigma, i >= 0);
        b++;
        if (mode === 'pass' && set.passed) break;
      }
      lastX = toMap(vs, x);
      trendDir = dir ? toMap(vs, dir) : null;
      if (!used) { log(`Round ${round}: driving search: no design near this one keeps within the limits.`); return false; }
      const traded = kept ? tradeText(beforeJ, set.judged) : '';
      log(kept
        ? `Round ${round}: driving search kept ${kept} of ${used} tries${keptFar || keptTrend || keptAsm.length || keptHeld.length ? ` (${[keptFar ? `${keptFar} a far move` : '', keptTrend ? `${keptTrend} along the trend` : '', keptAsm.length ? `assembly: ${keptAsm.join('; ')}` : '', keptHeld.length ? `one characteristic: ${keptHeld.join('; ')}` : ''].filter(Boolean).join(', ')})` : ''}: ${describe(set)} · score ${before.toFixed(2)} → ${set.score.toFixed(2)} (${(((before - set.score) / Math.max(before, 1e-9)) * 100).toFixed(1)}% better)${traded ? ` · goals: ${traded}` : ''}`
        : `Round ${round}: driving search: none of ${used} tries better (best ${Number.isFinite(bestTried) ? bestTried.toFixed(2) : '—'} vs ${before.toFixed(2)}); next moves smaller`);
      if (screened) log(`Round ${round}: screening: ${screened} tries driven with this round's plan first, the best ${screenedFull} then in full (${screenedSame} of them the same lap both ways).`);
      if (learnedN) log(`Round ${round}: learned picks: drove ${learnedN} of ${learnedPool} near tries, those a model learned from ${learnedFrom} drives thought best (its error ±${learnedErr.toPrecision(2)} points${matchN ? `; its order and the drives' agreed at r = ${(matchSum / matchN).toFixed(2)}` : ''}).`);
      if (kept) await sizeAndRerun();
      return kept > 0;
    };
    for (let round = 1; round <= roundLimit.rounds; round++) {
      noteBest();
      if (stopped) { useLoop.setState({ outcome: 'stopped' }); return; }
      // S6: a new road from the second round on; the design kept driven on it first (a round compares on its own road).
      if (varied.length && round > 1) {
        setRoad(round - 1);
        const again = await runSet(tests, mode, isStopped);
        if (!again) { useLoop.setState({ outcome: 'stopped' }); return; }
        log(`Round ${round}: road ${road} (varied${weatherText(road)}) — the design kept scores ${set.score.toFixed(2)} → ${again.score.toFixed(2)} on it.`);
        set = again;
        bestKept = bestNow();
        trace(set.score, true);
        tryNode(round, 'road', `Road ${road}: the kept design on it`, set.judged, lapOf(set.runs), true);
        roadsSeen.push(road);
      }
      if (mode === 'pass' && set.passed) { useLoop.setState({ outcome: 'passed' }); log(set.runs.length > 1 ? 'Every test passes.' : 'The test passes.'); return; }
      if (mode === 'pass' && set.runs.every(({ run }) => run.segments.every((s) => s.passed || s.impossible || s.findings.filter((f) => f.severity === 'fail').every(unfixable)))) {
        useLoop.setState({ outcome: 'stuck', explanation: ['The remaining failures can\'t be fixed by moving suspension points (no powered / braked wheels, more than the tires can give, too tight for the steering, or rollover). Change the corner or steering settings, the test, or the tires.'] });
        return;
      }
      // Failing only over time (bumps at speed, transients): springs and dampers first.
      if (mode === 'pass' && !ratesTried && set.runs.every(({ run }) => run.segments.every((sg) => sg.passed || sg.rideFail || sg.findings.filter((f) => f.severity === 'fail').every(unfixable)))) {
        if (await tryRates()) { ratesTried = false; continue; }
        if (stopped) { useLoop.setState({ outcome: 'stopped' }); return; }
      }
      const k = steps[wi]!;
      useLoop.setState({ round, widen: k });
      const built = buildVehicleProblem(useApp.getState(), { caseSource, plans: lastPlans() });
      if (built.blockers.length) throw new Error(built.blockers.join(' '));
      const vars = widened(built.problem, k);
      const skipped: boolean = skipPoints;
      skipPoints = false;
      log(skipped
        ? `Round ${round}: the points step left out (the last one was undone, and from about the same design it would give about the same move): the driving search only.`
        : `Round ${round}: optimizing ${vars.length} coordinates over ${built.problem.states?.length ?? 0} states${k > 1 ? ` (ranges ×${k})` : ''}…`);
      // L4b: the round's progress bar.
      const ITER = 25;
      const roundStart = performance.now();
      const show = (part: number, label: string) => useLoop.setState({ roundProgress: { part, label } });
      let result: Awaited<ReturnType<typeof runVehicleOptimizer>['done']>['result'] | null = null;
      if (!skipped) {
        show(0, 'Optimizing the points…');
        const h = runVehicleOptimizer({ ...built.problem, variables: vars, maxIterations: ITER, flatStop: useLoop.getState().flatStop / 100, broyden: REUSE_SLOPES }, (p) => show(roundPart(optShare, { iteration: p.iteration, of: ITER }), `Optimizing the points · iteration ${p.iteration} of ${ITER}`));
        currentCancel = h.stop;
        result = (await h.done).result;
        currentCancel = null;
      }
      const optTime = performance.now() - roundStart;
      // R4: the Survives-a-drop goal's real drop of the points' move, once a round.
      if (result?.dropCheck) log(`Round ${round}: real drop from ${result.dropCheck.height.toFixed(2)} m (the points' move): ${dropCheckText(result.dropCheck)}${result.dropRecheck ? ` — the energy goal was raised ${result.dropRecheck}× after a failed one` : ''}.`);
      if (stopped) { useLoop.setState({ outcome: 'stopped' }); return; }
      if (result) lastAtLimit = result.variables.filter((v) => v.atLimit).map((v) => vehVarLabel(v));
      const moved = result ? Math.max(0, ...result.variables.map((v) => Math.abs(v.after - v.before))) : 0;
      let gain = 0;
      let undone = false;
      const roundScore = set.score;
      const STEPS = roundSteps(useLoop.getState().minStep);
      const tries = useLoop.getState().driveTries;
      const searchBatches = tries ? Math.ceil(tries / searchBatch(tests.length)) : 0;
      // The bar's parts after the optimizer: the steps (when it moved), then the search's batches.
      const parts = (moved >= 0.05 ? STEPS.length : 0) + searchBatches;
      if (result && moved >= 0.05) {
        // F24: the move at the full step, ½ and ¼, each driven; the best kept (if better than not moving).
        // Round 10, L4: each step is driven on a copy of the design (not applied), so the view keeps showing the
        // best design so far; the step kept is applied after.
        const at = (f: number) => vehUpdatesOf(built.problem, result.variables, result.variables.map((v) => v.before + f * (v.after - v.before)));
        // Round 14, P4: every step × test driven at once over the workers (one step after another before: with one
        // test, one worker busy and the rest idle). Nothing is stored until the best step is applied.
        const s0 = useApp.getState();
        const fresh = tests.map((t) => roadNow(s0.tests.find((x) => x.id === t.id) ?? t));
        const label = `Driving the ${STEPS.map(stepLabel).join(', ')} steps together`;
        const at_ = (part: number) => { const sp = part * STEPS.length, i = Math.min(STEPS.length - 1, Math.floor(sp)); return roundPart(optShare, { step: i, of: parts, part: sp - i }); };
        show(at_(0), `${label}…`);
        // (X11: each step's goals judged over the workers while they drive.)
        const pr = { ...built.problem, variables: vars };
        const stepXs = STEPS.map((f) => result.variables.map((v) => v.before + f * (v.after - v.before)));
        const [stepRuns, stepMiss] = await Promise.all([runDesigns(STEPS.map((f) => weatherNow({ ...s0, ...vehicleOptimizedPatch(s0, at(f)) })), fresh, {
          onProgress: (part) => show(at_(part), `${label} · ${Math.round(part * 100)} %`),
          setCancel: (fn) => { currentCancel = fn; },
        }), missesAt(pr, stepXs).catch(() => stepXs.map(() => null))]);
        if (stopped) { useLoop.setState({ outcome: 'stopped' }); return; }
        let best: { f: number; set: SetRun } | null = null;
        const tried: string[] = [];
        const stepIds = new Map<number, number>();
        for (const [i, f] of STEPS.entries()) {
          const r = stepRuns[i]!;
          const failed = r.findIndex((x) => !x);
          if (failed >= 0) throw new Error(`Test “${fresh[failed]!.name}” could not run`);
          const runs = fresh.map((test, j) => ({ test, run: r[j]! }));
          const j = judgeSet(fresh, r as TestRun[], mode, goalPoints(pr, stepMiss[i] ?? null, judging!.starts));
          const next: SetRun = { runs, passed: runs.every((x) => x.run.passed), score: j.score, judged: j };
          trace(next.score, false);
          stepIds.set(f, tryNode(round, 'step', `${f === 1 ? 'The full' : stepLabel(f)} step of the points' move`, next.judged, lapOf(next.runs), false));
          tried.push(`${stepLabel(f)} ${next.score.toFixed(2)}${next.runs.some((r) => r.run.time) ? ` (${next.runs.filter((r) => r.run.time).map((r) => `${r.run.time!.toFixed(2)} s`).join(' + ')})` : ''}`);
          if (!best || keeps(next.judged, best.set.judged, 0)) best = { f, set: next };
        }
        const steps = `steps tried: ${tried.join(', ')}`;
        if (!best || !keeps(best.set.judged, set.judged)) {
          // Worse at every step (the round's steady states improved, the runs didn't): nothing applied, the
          // results shown back to the kept design's, and go on as if nothing moved (wider ranges next).
          log(`Round ${round}: no step better · score ${set.score.toFixed(2)} → best ${best ? best.set.score.toFixed(2) : '—'}: undone (${steps})`);
          gain = 0;
          undone = true;
        } else {
          // (Its undo: the design from before the round.)
          useApp.getState().applyVehicleOptimized(at(best.f));
          storeRuns(fresh, best.set.runs.map((r) => r.run));
          trace(best.set.score, true);
          if (stepIds.has(best.f)) keepTry(stepIds.get(best.f)!);
          if (k > 1) growRanges(at(best.f).map((u) => ({ key: vehRangeKeyOf(u), value: u.value })));
          gain = set.score > 0 ? (set.score - best.set.score) / set.score : 0;
          const step = best.f === 1 ? 'the full step' : best.f === 0.5 ? 'half the step' : best.f === 0.25 ? 'a quarter of the step' : best.f === 0.125 ? 'an eighth of the step' : `${stepLabel(best.f)} of the step`;
          const traded = tradeText(set.judged, best.set.judged);
          log(`Round ${round}: ${describe(best.set)} · score ${set.score.toFixed(2)} → ${best.set.score.toFixed(2)} (${(gain * 100).toFixed(1)}% better) with ${step} · largest move ${(moved * best.f).toFixed(1)} mm${traded ? ` · goals: ${traded}` : ''} (${steps})`);
          set = best.set;
          await sizeAndRerun();
        }
      } else if (!skipped) {
        log(`Round ${round}: nothing moved${k > 1 ? ` at ×${k}` : ' within your ranges'}.`);
      }
      const pointsUndone = undone;
      // L4i: the driving search (its batches after the steps on the bar).
      const first = moved >= 0.05 ? STEPS.length : 0;
      const searched = await driveSearch(round, k, (b, part, label) => show(roundPart(optShare, { step: first + b, of: parts, part }), label));
      if (searched === null) { useLoop.setState({ outcome: 'stopped' }); return; }
      if (searched) {
        undone = false;
        gain = roundScore > 0 ? (roundScore - set.score) / roundScore : 0;
      }
      // (The next round's bar: the optimizer's share as measured.)
      const total = performance.now() - roundStart;
      if (!skipped && total > 0 && parts > 0) { shares.push(optTime / total); optShare = shares.reduce((a, b) => a + b, 0) / shares.length; }
      show(1, 'Round done');
      // T4: the round's time (the points step and the drives), kept for the estimate.
      useLoop.setState((l) => ({ roundTimes: [...l.roundTimes, total] }));
      log(`Round ${round} took ${durationText(total / 1000)}${skipped ? '' : ` (the points step ${durationText(optTime / 1000)}, the drives ${durationText((total - optTime) / 1000)})`}.`);
      // Nothing moved, or undone (the same design again would repeat the same round exactly): wider ranges next.
      // (A round of the search only that found nothing: the points step again next round, at the same ranges; the design
      // has changed since the one undone.)
      slow = skipped ? (searched ? (gain < 0.01 ? slow + 1 : 0) : slow) : (moved < 0.05 || undone) && !searched ? 2 : gain < 0.01 ? slow + 1 : 0;
      skipPoints = !skipped && pointsUndone && !!searched;
      // Round 48, C1: the coordinates the round left at a range end get room the next round.
      const growShare = useLoop.getState().growEnds;
      if (growShare > 0) {
        const b = buildVehicleProblem(useApp.getState(), { caseSource, plans: lastPlans() });
        const grew = b.blockers.length ? [] : growAtEnds(b.problem, firstRanges, growShare, useLoop.getState().maxWiden);
        if (grew.length) log(`Round ${round}: ${grew.length} coordinate${grew.length > 1 ? 's' : ''} left at a range end, ${grew.length > 1 ? 'those ranges' : 'its range'} grown: ${grew.slice(0, 6).join(', ')}${grew.length > 6 ? ` and ${grew.length - 6} more` : ''}.`);
      }
      // F28: at a characteristic limit (or an adjustment's range end): ask whether to go past it.
      useLoop.setState({ roundProgress: null });
      const asked = performance.now();
      const offered = result ? await offerLimits(result, declinedLimits) : null;
      // The time spent answering isn't the loop's: the score graph's clock skips it.
      useLoop.setState((s) => ({ startedAt: s.startedAt + (performance.now() - asked) }));
      if (stopped) { useLoop.setState({ outcome: 'stopped' }); return; }
      if (offered) {
        log(offered);
        if (offered.startsWith('Limits widened')) slow = 0;
      }
      if (mode === 'pass' && set.passed) continue; // reported at the top of the next round
      if (slow >= 2) {
        // Round 14, P3: nothing kept and no coordinate stopped at its range end: wider ranges would start the next round
        // from the same design with the same move (the user's Visceral 2 rounds 4–9 repeated). Don't widen then.
        const repeats = !skipped && (moved < 0.05 || undone) && !searched && !lastAtLimit.length;
        if (repeats && wi + 1 < steps.length) log('No more progress, and no coordinate stopped at its range end: wider ranges would repeat this round (not widened).');
        if (wi + 1 < steps.length && !repeats) {
          wi++;
          slow = 0;
          log(`No more progress: widening the ranges to ×${steps[wi]}.`);
          continue;
        }
        if (await tryRates()) { slow = 0; continue; }
        if (stopped) { useLoop.setState({ outcome: 'stopped' }); return; }
        if (mode === 'improve') { log('Stopped improving.'); break; }
        break;
      }
    }
    if (mode === 'pass' && set.passed) { useLoop.setState({ outcome: 'passed' }); log(set.runs.length > 1 ? 'Every test passes.' : 'The test passes.'); return; }
    if (mode === 'improve') { useLoop.setState({ outcome: 'improved', explanation: smallGain(startScore, set.score) }); return; }
    // Explain what blocks it.
    const why: string[] = [];
    const fails = [...new Set(set.runs.flatMap(({ test, run }) => run.segments.flatMap((s) => s.findings).filter((f) => f.severity === 'fail').map((f) => (set.runs.length > 1 ? `${test.name}: ${f.text}` : f.text))))];
    if (fails.length) why.push(`Still failing: ${fails.slice(0, 4).join('; ')}${fails.length > 4 ? '…' : ''}`);
    const widest = steps[wi]!;
    if (lastAtLimit.length) {
      why.push(`${lastAtLimit.length} coordinate(s) stopped at their range limits${widest > 1 ? ` (ranges ×${widest})` : ''}: ${lastAtLimit.slice(0, 4).join(', ')}${lastAtLimit.length > 4 ? '…' : ''}.`
        + (useLoop.getState().maxWiden !== 0 ? ' Allow more widening (Max widening) to go further.' : ''));
    } else if (widest > 1) {
      why.push(`Tried ranges up to ×${widest} without further progress: moving these points alone doesn't fix it.`);
    }
    const locks = Object.keys(useApp.getState().locks).length + useApp.getState().dimensions.filter((d) => !d.role).length;
    if (locks) why.push(`${locks} locked value(s) / held dimension(s) limit what can move.`);
    why.push('Other options: lower the speed in the failing segments (Apply speed limit), change the pass rules, or the setup (springs, anti-roll bars, tire pressure).');
    useLoop.setState({ outcome: 'stuck', explanation: why });
  } catch (e) {
    useLoop.setState({ outcome: 'error', explanation: [e instanceof Error ? e.message : String(e)] });
  } finally {
    finishBest?.();
    // Round 48, C2: the other starts: waited for (stopped: stopped), every start's best driven here, the best kept.
    if (others) {
      if (stopped) others.stop();
      try { if (!stopped) await settleStarts?.(); } catch (e) { log(`Several starts: couldn't compare the starts (${e instanceof Error ? e.message : String(e)}).`); }
    }
    // S6: the result on the road as designed (the results shown) and on the last roads seen.
    if (varied.length && roadsSeen.length) {
      try {
        if (stopped) log(`Stopped: the results shown are on varied road ${road}; run the tests to see the road as designed.`);
        else await reportRoads();
      } catch (e) {
        log(`Varied roads: couldn't drive the result again (${e instanceof Error ? e.message : String(e)}).`);
      }
    }
    setRoad(0);
    useLoop.setState({ running: false, cancel: null, roundProgress: null, limitAsk: null });
  }

  /** S6: the result driven on the last roads seen (up to 4) and, last (its results the ones shown), on the road as designed. */
  async function reportRoads() {
    const seen = [...new Set(roadsSeen)].slice(-4);
    const scores: number[] = [];
    for (const k of seen) {
      setRoad(k);
      const r = await runSet(tests, mode, isStopped);
      if (!r) return;
      scores.push(r.score);
    }
    setRoad(0);
    const r0 = await runSet(tests, mode, isStopped);
    if (!r0) return;
    const mean = scores.reduce((a, b) => a + b, 0) / Math.max(1, scores.length);
    log(`Varied roads: the result scores ${r0.score.toFixed(2)} on the road as designed (${describe(r0)}); ${scores.length === 1 ? `${scores[0]!.toFixed(2)} on the last road seen` : `mean ${mean.toFixed(2)} over the last ${scores.length} roads seen (${Math.min(...scores).toFixed(2)}–${Math.max(...scores).toFixed(2)})`}.`);
    if (mode === 'pass' && useLoop.getState().outcome === 'passed' && !r0.passed) {
      useLoop.setState({ outcome: 'stuck', explanation: ['It passed on a varied road but not on the road as designed: run Optimize again (another round on more roads), or turn Vary the road off.'] });
    }
  }
}

/** One optimizer run with the free ranges widened to the maximum; the candidate is tested but not applied. */
export async function exploreRanges(scope: Scope, active: TestDesign | null): Promise<void> {
  if (useLoop.getState().running) return;
  // Round 13, O2: the lane measured from the car as this run starts (as optimizeTests).
  setOptimizeLaneCar(buildVehicleProblem(useApp.getState()).problem);
  try { await exploreRangesOnly(scope, active); } finally { setOptimizeLaneCar(null); }
}
async function exploreRangesOnly(scope: Scope, active: TestDesign | null): Promise<void> {
  const tests = testsInScope(scope, active);
  if (!tests.length) return;
  fillFreeRanges();
  setupGoals('pass');
  const max = useLoop.getState().maxWiden;
  const k = max === 0 ? 1000 : Math.max(2, max);
  let stopped = false;
  let currentCancel: (() => void) | null = null;
  useLoop.setState({ running: true, mode: 'explore', scope, widen: k, round: 1, log: [scopeLine(tests)], outcome: null, explanation: [], exploration: null, cancel: () => { stopped = true; currentCancel?.(); } });
  try {
    const s = useApp.getState();
    const built = buildVehicleProblem(s, { caseSource: sourceOf(scope, tests), plans: lastPlans() });
    if (built.blockers.length) throw new Error(built.blockers.join(' '));
    const p = built.problem;
    const wide = widened(p, k);
    log(`Optimizing ${wide.length} coordinates with the ranges widened ×${k}…`);
    const h = runVehicleOptimizer({ ...p, variables: wide, maxIterations: 30 }, () => {});
    currentCancel = h.stop;
    const { result } = await h.done;
    if (stopped) { useLoop.setState({ outcome: 'stopped' }); return; }
    // Test the candidate without applying it.
    const before = await runSet(tests, 'pass', () => stopped);
    if (!before) { useLoop.setState({ outcome: 'stopped' }); return; }
    const candidate = { ...p, designs: Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, { ...d!, geometry: (result.geometries as Partial<Record<CornerId, DoubleWishboneGeometry>>)[r as CornerId] ?? d!.geometry }])) };
    // The candidate on every test, several at once.
    const jobs = new Set<() => void>();
    currentCancel = () => { for (const c of jobs) c(); };
    const after = await runLimited(tests, POOL_SIZE, async (t) => {
      const job = runTestJob(candidate, t.segments.map((sg) => segmentSpec(sg, t)), { onFail: t.onFail, speedLimits: false, ...planOption(t, false) });
      let stop = () => {};
      const cancelled = new Promise<null>((res) => { stop = () => { job.cancel(); res(null); }; });
      jobs.add(stop);
      try { return await Promise.race([job.done, cancelled]); } finally { jobs.delete(stop); }
    }, () => stopped);
    if (stopped || after.some((r) => !r)) { useLoop.setState({ outcome: 'stopped' }); return; }
    const runsAfter = after as TestRun[];
    const w = (t: TestDesign) => (tests.length > 1 ? rankWeight(t.rank, tests.length) : 1);
    const tw = tests.reduce((a, t) => a + w(t), 0) || 1;
    const afterScore = tests.reduce((a, t, i) => a + w(t) * testScore(runsAfter[i]!, 'pass', t.id), 0) / tw;
    const moves = result.variables.map((v, i) => {
      const orig = p.variables[i]!;
      return {
        key: vehVarRangeKey(v), label: vehVarLabel(v),
        before: v.before, after: v.after, outside: v.after < Math.min(orig.lo, orig.hi) - 1e-6 || v.after > Math.max(orig.lo, orig.hi) + 1e-6,
      };
    }).filter((m) => Math.abs(m.after - m.before) > 0.05);
    const passed = runsAfter.every((r) => r.passed);
    const exploration: Exploration = {
      before: before.score, after: afterScore, moves, testIds: tests.map((t) => t.id),
      candidate: { passed, severity: runsAfter.some((r) => r.severity === 'fail') ? 'fail' : runsAfter.some((r) => r.severity === 'warn') ? 'warn' : 'pass' },
      updates: vehUpdatesOf(p, result.variables, result.variables.map((v) => v.after)),
    };
    useLoop.setState({ exploration, outcome: null });
    log(`Candidate: ${passed ? 'passes' : 'still fails'} · score ${exploration.before.toFixed(2)} → ${exploration.after.toFixed(2)} · ${moves.filter((m) => m.outside).length} move(s) outside your ranges.`);
  } catch (e) {
    useLoop.setState({ outcome: 'error', explanation: [e instanceof Error ? e.message : String(e)] });
  } finally {
    useLoop.setState({ running: false, cancel: null, roundProgress: null, limitAsk: null });
  }
}

/** Use the explored candidate: apply it and widen the ranges that it left. */
export async function acceptExploration() {
  const ex = useLoop.getState().exploration;
  if (!ex) return;
  const s = useApp.getState();
  s.applyVehicleOptimized(ex.updates);
  growRanges(ex.moves.filter((m) => m.outside).map((m) => ({ key: m.key, value: m.after })));
  useLoop.setState({ exploration: null, log: [...useLoop.getState().log, 'Applied the candidate and widened those ranges.'] });
  for (const id of ex.testIds) {
    const t = useApp.getState().tests.find((x) => x.id === id);
    if (t) await startTestRun(t, { frames: true });
  }
}
