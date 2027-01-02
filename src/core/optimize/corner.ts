/**
 * Corner optimizer (L7, first version): move free hardpoint coordinates, each within its own range,
 * so the corner's motion meets the chosen goals. Everything not listed as a variable stays put, so
 * locked parts and values are respected simply by never making them variables. Locked derived
 * dimensions (arm length, pivot-axis angles) are held by stiff penalty terms.
 *
 * Each goal turns into residuals (miss ÷ tolerance, × √weight); the bounded least-squares solver
 * minimizes their sum of squares. A small "prefer small changes" term keeps the answer close to the
 * starting design when the goals alone don't pin it down (e.g. six free tie-rod coordinates for one
 * toe curve).
 */
import { call, engine, engineAsking, Kept, sentAs } from '../../sim/engine';
import type { Vec3 } from '../math/vec3';
import type { GripModel, PatchGrip } from '../tire/grip';
import type { TireGrip } from '../tire/magicFormula';
import type { TireForceModel } from '../tire/model';
import type { TireProfile } from '../tire/geometry';
import type { DoubleWishboneGeometry } from '../suspension/doubleWishbone';
import { deg, type Characteristics } from '../suspension/characteristics';
import { type LsqResult } from './leastSquares';
import type { DimensionSpec } from '../suspension/dimensions';
import type { EffortSpec, SteeringEffort } from '../suspension/steeringEffort';

export type HardpointId =
  | 'ucaFwd' | 'ucaAft' | 'ucaOut' | 'lcaFwd' | 'lcaAft' | 'lcaOut'
  | 'trInner' | 'trOuter' | 'wheelCenter' | 'damperChassis' | 'damperArm'
  /** Multilink: the rear links' upright ends. */
  | 'ucaOut2' | 'lcaOut2'
  /** Rocker layout: pivot axis and pushrod ends. */
  | 'secondChassis' | 'secondArm'
  | 'rockerPivot1' | 'rockerPivot2' | 'pushrodLower' | 'pushrodUpper'
  /** Steering-arm mechanism: its pivot axis. */
  | 'steerPivot1' | 'steerPivot2'
  /** Center-link steering: the pitman end, the idler pivot axis and end. */
  | 'pitmanEnd' | 'idlerPivot1' | 'idlerPivot2' | 'idlerEnd'
  /** Custom linkage: a joint's point, `custom:<joint id>:p` or `:q`. */
  | `custom:${string}`
  /** Not points (axis 0): static camber and toe (deg), the tire's set pressure (kPa); the vehicle optimizer also
   * an axle's static ride height (mm; its root 'FL' = front, 'RL' = rear — round 5); R5c: a design's spring rate
   * (N/mm) and an axle's anti-roll bar rate (root 'FL' / 'RL': N/mm at the wheel, a torsion bar N·m/°). */
  | 'staticCamber' | 'staticToe' | 'tirePressure' | 'rideHeight' | 'springRate' | 'barRate'
  /** Round 9, K2: a dimension variable (keyDims.ts): `dim:frameLower`, `dim:track`, `dim:wheelbase`… (axis 0). */
  | `dim:${string}`;

/** Variables that aren't point coordinates. */
export const SCALAR_VARIABLES = ['staticCamber', 'staticToe', 'tirePressure', 'rideHeight', 'springRate', 'barRate'] as const;
/** Static camber and toe of a geometry, deg (from its spin axis). */
export const staticCamberToe = (g: DoubleWishboneGeometry) => {
  const a = g.wheel.spinAxis;
  return { camber: deg(Math.asin(Math.max(-1, Math.min(1, -a.y)))), toe: deg(Math.atan2(a.z, a.x)) };
};

export type GoalKind =
  | 'bumpSteer' | 'camberGain' | 'rollCamber' | 'rollCenter' | 'rcMigration'
  | 'kpi' | 'caster' | 'scrubRadius' | 'trail' | 'antiAngle' | 'motionRatio'
  | 'contactArea' | 'grip' | 'casterGain' | 'trackChange' | 'ackermann'
  | 'parkingEffort' | 'steeringEffort' | 'scrubLimit' | 'recentering';

export interface GoalMeta {
  /** Short name for narrow tables. */
  short: string;
  label: string;
  /** Unit of the target and of the reported value. */
  unit: string;
  /** Default target. */
  target: number;
  /** One "unit of miss" for a residual (in the goal's unit). */
  tolerance: number;
  hint: string;
  /** Maximized (no target): the residual is start value / value, tolerance = relative change. */
  maximize?: boolean;
  /** A limit (the target is a maximum): only a value above it counts. */
  limit?: boolean;
  /** A floor (the target is a minimum): only a value below it counts. */
  atLeast?: boolean;
}

export const GOAL_META: Record<GoalKind, GoalMeta> = {
  bumpSteer: { short: 'Bump steer', label: 'Bump steer', unit: '°/100 mm', target: 0, tolerance: 0.01, hint: 'Toe change through the travel range should follow this slope (0 = no bump steer). + = toe-in in bump. Reported: largest deviation, °.' },
  camberGain: { short: 'Camber gain', label: 'Camber gain in heave', unit: '°/100 mm', target: -1.5, tolerance: 0.02, hint: 'Camber change per 100 mm of bump (− = top in under bump). Fitted over the travel range.' },
  rollCamber: { short: 'Roll inclination', label: 'Outside wheel inclination in roll', unit: '°', target: -1, tolerance: 0.05, hint: 'Wheel inclination to the ground of the outside wheel at the roll angle below (+ = top outboard). Most tires grip best slightly negative.' },
  rollCenter: { short: 'RC height', label: 'Roll center height (static)', unit: 'mm', target: 50, tolerance: 2, hint: 'Above ground, assuming a mirrored opposite corner.' },
  rcMigration: { short: 'RC migration', label: 'Roll center migration in heave', unit: 'mm/100 mm', target: 0, tolerance: 2, hint: 'Roll-center height change per 100 mm of bump.' },
  kpi: { short: 'KPI', label: 'KPI (static)', unit: '°', target: 8, tolerance: 0.1, hint: 'Kingpin inclination.' },
  caster: { short: 'Caster', label: 'Caster (static)', unit: '°', target: 4, tolerance: 0.1, hint: '+ = top of the steering axis rearward.' },
  scrubRadius: { short: 'Scrub radius', label: 'Scrub radius (static)', unit: 'mm', target: 10, tolerance: 1, hint: '+ = axis meets the ground inboard of the contact point.' },
  trail: { short: 'Trail', label: 'Mechanical trail (static)', unit: 'mm', target: 15, tolerance: 1, hint: '+ = axis meets the ground ahead of the contact point.' },
  antiAngle: { short: 'Anti angle', label: 'Side-view anti angle (static)', unit: '°', target: 3, tolerance: 0.1, hint: 'One corner’s geometry, in degrees: how steeply the line from the tire’s contact patch to the point the wheel swings about (seen from the side) climbs. Any corner. For what it does to the car, use Anti-dive (front) or Anti-squat (rear), in %.' },
  contactArea: { short: 'Contact area', label: 'Contact area (largest)', unit: 'cm²', target: 0, tolerance: 0.01, maximize: true, hint: 'Patch area, averaged over the static case and the outside wheel in roll (at the roll angle and roll load below). Needs a tire model.' },
  grip: { short: 'Grip', label: 'Grip: peak lateral force (largest)', unit: 'N', target: 0, tolerance: 0.01, maximize: true, hint: 'Peak lateral force of the tire (Magic Formula tire grip model: load, inclination, pressure). Averaged over the static case and the outside wheel in roll, where leaning its top into the turn adds camber thrust.' },
  casterGain: { short: 'Caster gain', label: 'Caster change in heave', unit: '°/100 mm', target: 0, tolerance: 0.05, hint: 'Caster change per 100 mm of bump, fitted over the travel range (anti-dive geometry gains caster in bump).' },
  trackChange: { short: 'Track change', label: 'Track change (scrub) in heave', unit: 'mm/100 mm', target: 0, tolerance: 0.5, hint: 'Half-track change per 100 mm of bump (+ = contact moves outboard): tire scrub over bumps. Fitted over the travel range.' },
  ackermann: { short: 'Ackermann', label: 'Ackermann (at the check rack travel)', unit: '%', target: 50, tolerance: 2, hint: 'With the mirrored corner, at the rack travel set for the bump-steer check (or 20 mm), the vehicle wheelbase and the steering-axis track: 100 % = ideal Ackermann, 0 = parallel, < 0 = anti-Ackermann.' },
  parkingEffort: { short: 'Parking effort', label: 'Steering effort when parking (both front wheels)', unit: 'N·m', target: 20, tolerance: 0.5, limit: true, hint: 'Steering-wheel torque to turn both front wheels at standstill: the patch twisted about the steering axis’s ground point (tire μ for parking in the Steering panel), through the car’s own steering ratio. Grows with the scrub radius. Only above the limit counts (no power assist).' },
  steeringEffort: { short: 'Effort at speed', label: 'Steering effort at speed (both front wheels)', unit: 'N·m', target: 8, tolerance: 0.2, limit: true, hint: 'Steering-wheel torque to hold the front wheels at the lateral g set in the Steering panel (Effort check at), from the side force on the mechanical + pneumatic trail, through the steering ratio. Only above the limit counts.' },
  scrubLimit: { short: 'Scrub limit', label: 'Scrub radius limit (size either way)', unit: 'mm', target: 50, tolerance: 1, limit: true, hint: 'Keeps the scrub radius (+ or −) under this size. A large scrub radius makes braking and bump forces kick the steering and pulls the car under uneven braking. Only above the limit counts.' },
  recentering: { short: 'Recentering', label: 'Recentering at speed (at least): torque back to center', unit: 'N·m', target: 1, tolerance: 0.05, atLeast: true, hint: 'The torque at the steering wheel that turns both front wheels back to center at speed: the side force at the Effort check g (Steering panel) on the mechanical trail alone — caster makes it; the tire’s pneumatic trail adds to it. Slow, the weight lift must turn them back too (steered a quarter turn of the steering wheel, the front of the car rises — KPI, with caster and scrub — and its weight pushes the wheels back): it only has to be more than 0, being small on a light car (with the check g at 0 the target is for it). Only a value below the target counts. A caster of 0 with no trail is fine in theory but leaves the steering with no return at speed.' },
  motionRatio: { short: 'Motion ratio', label: 'Motion ratio (static)', unit: '', target: 0.7, tolerance: 0.005, hint: 'Damper travel per wheel travel at design height.' },
};
export const GOAL_KINDS = Object.keys(GOAL_META) as GoalKind[];

/**
 * A goal: its target and weight. Round 12, N3: a range instead — `lo` and `hi` both given: only a value outside
 * them counts (the target unused); a limit goal (a maximum) can have a lower limit `lo` too (e.g. steering effort
 * at speed: not so light that a hair steers the car).
 */
/**
 * Round 40: the order goals are met in (engine: levels.rs). *must* first, then the usual ones (absent), then *ifPossible*;
 * what an earlier level reached is held for the next. `first` is above them all: the check of what is in a goal's way.
 */
export type GoalLevel = 'first' | 'must' | 'normal' | 'ifPossible';
/**
 * G1 (round 42, the user: "a dropdown of max/min/range … and a single value for the first 2 options and 2 values for the
 * last option. Maybe an invert option too"): what a goal asks of its value — one value (*Exactly*, *Below*, *Above*), two
 * (*Between*, *Outside*: `lo`, `hi`) or none (*Lowest*, *Highest*). Absent: the kind's usual way.
 */
export type Want = 'exactly' | 'below' | 'above' | 'between' | 'outside' | 'lowest' | 'highest';
/** In the order offered: the most used first, like kinds together (the user). */
export const WANTS: readonly Want[] = ['exactly', 'below', 'above', 'between', 'outside', 'lowest', 'highest'];
export const WANT_LABEL: Record<Want, string> = { exactly: 'Exactly', below: 'Below', above: 'Above', between: 'Between', outside: 'Outside', lowest: 'Lowest', highest: 'Highest' };
/** How many values a want takes. */
export const wantValues = (w: Want): 0 | 1 | 2 => (w === 'between' || w === 'outside' ? 2 : w === 'lowest' || w === 'highest' ? 0 : 1);
/** G2: `inside` — how far inside a bound the optimizer aims (the goal's unit); *met* is still judged at the bound. */
export interface Goal { kind: GoalKind; target: number; weight: number; lo?: number; hi?: number; level?: GoalLevel; want?: Want; inside?: number }
/** How far off each goal of a weight is (tolerances) and what it costs by its weight; and what the limits and the rest cost. */
export interface GoalMisses { goals: { miss: number; cost: number }[]; rest: number }

/** N3: the goals that can be a range instead of a target (one value each, not a curve). */
export const CORNER_RANGE_GOALS: readonly GoalKind[] = ['rollCamber', 'rollCenter', 'kpi', 'caster', 'scrubRadius', 'trail', 'antiAngle', 'ackermann', 'motionRatio'];
/** N3: the limits (maximums) that can have a lower limit too. */
export const LOWER_LIMIT_GOALS: readonly string[] = ['steeringEffort', 'parkingEffort'];

/**
 * N3: how far a value misses its goal — outside a range (lo and hi both given: 0 inside it), or from the target.
 */
export const goalMiss: (v: number, target: number, lo?: number, hi?: number) => number = engine('goalMiss');
/** N3: a limit's excess: above it, or below its lower limit when it has one. */
export const limitMiss = (v: number, max: number, lo?: number) => Math.max(0, v - max, lo !== undefined ? lo - v : 0);
export interface Variable {
  point: HardpointId; axis: 0 | 1 | 2; lo: number; hi: number;
  /** Dimension variables (K2): frame width / track as the whole left-to-right distance (the design is mirrored). */
  mirror?: boolean;
  /** `dim:frameLower`: the upper frame width is linked to it, upper = lower + this offset (0 = the same). */
  link?: number;
  /** `dim:groundClearance`: the axles' ride heights it starts from (mm); the rake between them is kept. */
  ref?: { front: number; rear: number };
}
/** Something the optimizer must keep: a locked arm dimension, or a held dimension between two points. */
export type Hold =
  | { arm: 'uca' | 'lca'; which: 'length' | 'inclination' | 'planAngle' | 'frontViewAngle' }
  | { dimension: DimensionSpec };

/** Round 39: a limit on one of the design's numbers (`Bound`, vehicle.ts). */
export interface CornerBound { id?: string; kind: GoalKind; min?: number; max?: number }

export interface CornerProblem {
  geometry: DoubleWishboneGeometry;
  /** Travel range (wheel center, mm): droop (negative) to bump. */
  droop: number;
  bump: number;
  /** Travel samples across the range (odd, includes 0). */
  samples?: number;
  /** Also check bump steer at these rack positions (mm), besides 0. */
  rackPositions?: number[];
  /** Body roll angle for the roll-camber goal (deg). */
  rollAngle?: number;
  goals: Goal[];
  variables: Variable[];
  holds?: Hold[];
  /** Dimensions the optimizer must keep within a range (e.g. an arm's length between two values): mm / deg. */
  ranges?: { hold: Hold; lo: number; hi: number }[];
  /** Limits on the design's own numbers (absent: none). */
  bounds?: CornerBound[];
  /** Weight of the "prefer small changes" term (per 10 mm moved). */
  keepClose?: number;
  /** Wheelbase, mm (Ackermann goal; default 1550). */
  wheelbase?: number;
  /** Steering: ratio, parking μ, pneumatic trail, lateral g and load, for the steering-effort goals (steered corners only). */
  steering?: EffortSpec;
  /** Tire, static corner load and grip model, for the contact-area and grip goals. */
  tire?: { profile: TireProfile; model: TireForceModel; staticLoad: number; rollLoadFactor: number; grip?: GripModel; tireGrip?: TireGrip; pressure?: number };
  maxIterations?: number;
  /** Gradient runs: 1 = from the current design only; more = also from the best DOE samples (wider search). */
  starts?: number;
  /** Round 40: where the search starts, when not at the design (its variables' values). */
  from?: number[];
}

export function getPoint(g: DoubleWishboneGeometry, id: HardpointId): Vec3 | undefined {
  switch (id) {
    case 'ucaFwd': return g.uca.fwd; case 'ucaAft': return g.uca.aft; case 'ucaOut': return g.uca.out;
    case 'lcaFwd': return g.lca.fwd; case 'lcaAft': return g.lca.aft; case 'lcaOut': return g.lca.out;
    case 'trInner': return g.tieRod.inner; case 'trOuter': return g.tieRod.outer;
    case 'wheelCenter': return g.wheel.center;
    case 'damperChassis': return g.damper?.chassis; case 'damperArm': return g.damper?.armPoint;
    case 'ucaOut2': return g.uca.out2; case 'lcaOut2': return g.lca.out2;
    case 'secondChassis': return g.second?.chassis; case 'secondArm': return g.second?.armPoint;
    case 'rockerPivot1': return g.rocker?.pivot1; case 'rockerPivot2': return g.rocker?.pivot2;
    case 'pushrodLower': return g.rocker?.pushrodLower; case 'pushrodUpper': return g.rocker?.pushrodUpper;
    case 'steerPivot1': return g.steering?.kind === 'arm' || g.steering?.kind === 'centerLink' ? g.steering.pivot1 : undefined;
    case 'steerPivot2': return g.steering?.kind === 'arm' || g.steering?.kind === 'centerLink' ? g.steering.pivot2 : undefined;
    case 'pitmanEnd': return g.steering?.kind === 'centerLink' ? g.steering.pitmanEnd : undefined;
    case 'idlerPivot1': return g.steering?.kind === 'centerLink' ? g.steering.idlerPivot1 : undefined;
    case 'idlerPivot2': return g.steering?.kind === 'centerLink' ? g.steering.idlerPivot2 : undefined;
    case 'idlerEnd': return g.steering?.kind === 'centerLink' ? g.steering.idlerEnd : undefined;
  }
  if (id.startsWith('custom:')) {
    const [, jid, which] = id.split(':');
    const j = g.custom?.joints.find((x) => x.id === jid);
    return j ? (which === 'q' ? j.q : j.p) : undefined;
  }
  return undefined;
}

/** A copy of the geometry with the variables set to x. */
export const withVariables: (g: DoubleWishboneGeometry, vars: Variable[], x: number[]) => DoubleWishboneGeometry = engine('withVariables');

export const variableValue: (g: DoubleWishboneGeometry, v: Variable) => number = engine('variableValue');

/** Solved samples of one geometry, the raw material for every goal. */
export interface CornerSamples {
  travels: number[];
  chars: Characteristics[];
  /** Index of travel 0. */
  i0: number;
  /** Toe through travel at each extra rack position. */
  rackToe: { rack: number; toe: number[] }[];
  /** Ackermann % with the mirrored corner (null when not asked or not solvable). */
  ackermann?: number | null;
  /** Outside-wheel travel and characteristics at the roll angle. */
  roll: { travel: number; chars: Characteristics; angle: number } | null;
  /** Motion ratio at design height (null without a damper). */
  motionRatio: number | null;
  /**
   * Patch (contact area) and peak lateral force (Magic Formula, N): static (travel 0, static load) and the
   * outside wheel in roll (roll load, pushing inboard: leaning its top inboard gains camber thrust).
   */
  grip: { static: PatchGrip; roll: PatchGrip | null; staticPeak: number; rollPeak: number | null } | null;
  /** Steering effort at ride height (null when not asked, not steered or not solvable). */
  effort?: SteeringEffort | null;
}

export const travelSamples: (droop: number, bump: number, n?: number) => number[] = engine('travelSamples');

/** Sweep the geometry and gather what the goals need. null = the linkage can't be assembled. */
export function sampleCorner(geometry: DoubleWishboneGeometry, p: Omit<CornerProblem, 'geometry' | 'goals' | 'variables'> & { goals?: Goal[] }): CornerSamples | null {
  const { goals, ...at } = p;
  const make = () => call<{ data: CornerSamples; id: number } | null>('sampleCorner', [geometry, at, goals?.map((g) => g.kind)]);
  const m = make();
  return m && sentAs(m.data, new Kept(m.id, () => make()!.id));
}

/**
 * The value reported for a goal (in its unit). For bump steer this is the largest deviation of the toe
 * curve from the target slope (°), so "0" means none at all.
 */
export const goalValue = (kind: GoalKind, s: CornerSamples, target = GOAL_META[kind].target): number | null => call('goalValue', [kind, s, target]);

/** Residuals of one goal (already divided by its tolerance, before the weight). */
export const cornerGoalResiduals: (goal: Goal, s: CornerSamples, ref?: number | null) => number[] = engine('cornerGoalResiduals');

export interface GoalReport { kind: GoalKind; target: number; before: number | null; after: number | null; lo?: number; hi?: number; want?: Want; inside?: number }

export interface CornerReport {
  geometry: DoubleWishboneGeometry;
  /** Variable values before / after, and whether each ended on its range limit. */
  variables: (Variable & { before: number; after: number; atLimit: boolean })[];
  goals: GoalReport[];
  /** The limits the result is at or past (absent: none). */
  atBounds?: import('./vehicle').ActiveBound[];
}

export interface CornerOptimizeResult extends CornerReport { lsq: LsqResult }

export type ProgressInfo = { iteration: number; cost: number; cost0: number; evaluations: number; x: number[] };

/** Before / after report for variable values x (also used for a stopped run's best point so far). */
export const reportCorner: (p: CornerProblem, x: number[]) => CornerReport = engine('reportCorner');

/** Round 40: how far off the goals are at `x`, in the problem's order. */
export const cornerMisses: (p: CornerProblem, x: number[]) => GoalMisses | null = engine('cornerMisses');
export const optimizeCorner: (p: CornerProblem, onIteration?: (info: ProgressInfo) => boolean | void) => CornerOptimizeResult = engineAsking('optimizeCorner');
