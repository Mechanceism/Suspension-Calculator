/**
 * Round 16, R4c: the goal check above *Run* — what the run is free to move that no goal or bound holds, where the
 * value a run is likely to leave is a bad idea. Each note says why and offers the goal that holds it. It doesn't stop
 * a run (the user may mean it).
 *
 *  - A steered design whose caster / trail can move (its steering axis points or wheel center free fore / aft) with no
 *    Recentering, Caster or Trail goal and no Caster / Trail limit above 0: a run may leave the trail at 0 or below,
 *    and then nothing turns the wheels back at speed (the user's example: caster 0 with no recentering goal).
 *  - A steered design whose scrub radius can move (those points free side to side) with no Scrub radius or Scrub
 *    limit goal and no Scrub radius limit: large scrub kicks the steering over bumps and under braking.
 *  - The whole car, with goals after grip (total grip or area, cornering limit, the tests) and no Rollover goal: a
 *    run after grip may raise the roll centers or soften the roll until the inside wheels lift sooner.
 */
import type { CornerId } from '../core/vehicle/vehicle';
import type { Bound } from '../core/optimize/vehicle';
import { rowCovers, type GoalRow, type ListKind } from './goalList';
import { mergedCorners, canSteer, type AppState } from './store';
import { designRoots } from './optimizer';

/** A design the run may change: its corners that steer (none: not steered). */
export interface CheckDesign { root: CornerId; steered: readonly CornerId[] }
/** A value the run is free to move: a design's point and axis (0 side, 1 up, 2 fore / aft), or another value. */
export interface FreeValue { root: CornerId; point: string; axis: number }
export interface GoalNote {
  /** Stable (React key). */
  key: string;
  text: string;
  why: string;
  /** The goal that holds it: a new row of this kind about these corners (none: all four). */
  add: { kind: ListKind; label: string; corners?: CornerId[] };
}

/** The points that place the steering axis and the wheel on it (a strut's axis runs to its top mount). */
const AXIS_POINTS = ['ucaOut', 'lcaOut', 'ucaOut2', 'lcaOut2', 'wheelCenter', 'damperChassis'];
/** Goals after grip: a run for them may give up the rollover margin. */
const GRIP_GOALS: readonly ListKind[] = ['grip', 'lateralLimit', 'brakingLimit', 'contactArea', 'testReserve', 'testTime', 'testPass'];

export function goalCheck(o: {
  rows: readonly GoalRow[];
  designs: readonly CheckDesign[];
  free: readonly FreeValue[];
  /** The limits that are on. */
  bounds?: readonly Bound[];
  /** The whole car (the rollover note). */
  car: boolean;
}): GoalNote[] {
  const on = o.rows.filter((r) => r.on && r.weight.value > 0);
  const notes: GoalNote[] = [];
  for (const d of o.designs) {
    if (!d.steered.length) continue;
    // (Round 39: a limit may be about some corners only.)
    const limited = (k: Bound['kind'], ok: (b: Bound) => boolean) => !!o.bounds?.some((b) => b.kind === k && ok(b) && (!b.corners?.length || d.steered.some((c) => b.corners!.includes(c))));
    const held = (kinds: readonly ListKind[]) => on.some((r) => kinds.includes(r.kind) && d.steered.some((c) => rowCovers(r, c)));
    const moves = (axis: number) => o.free.some((v) => v.root === d.root && v.axis === axis && AXIS_POINTS.includes(v.point));
    const name = d.steered.length > 1 ? `${d.root} design (${d.steered.join(', ')})` : `${d.root} design`;
    const corners = d.steered.length < 4 ? [...d.steered] : undefined;
    const trailHeld = held(['recentering', 'caster', 'trail', 'returnTime']) || (['caster', 'trail'] as const).some((k) => limited(k, (b) => (b.min ?? -Infinity) > 0));
    if (moves(2) && !trailHeld) {
      notes.push({
        key: `recenter.${d.root}`,
        text: `${name}: caster and trail are free, and nothing holds them.`,
        why: 'A run may leave the mechanical trail at 0 or below: then nothing turns the wheels back to center at speed (the steering goes light and wanders, or pulls further into the turn). A Recentering goal keeps a return; a Caster or Trail goal, or a Caster / Trail limit above 0, holds it too.',
        add: { kind: 'recentering', label: 'Recentering', corners },
      });
    }
    if (moves(0) && !held(['scrubRadius', 'scrubLimit']) && !limited('scrubRadius', (b) => b.min !== undefined && b.max !== undefined)) {
      notes.push({
        key: `scrub.${d.root}`,
        text: `${name}: the scrub radius is free, and nothing holds it.`,
        why: 'Large scrub (either way) feeds bump and braking forces into the steering: kickback, and a pull when one side brakes harder. Usual is from 0 to a few cm. A Scrub limit goal keeps it under a size (or turn on the Scrub radius limit).',
        add: { kind: 'scrubLimit', label: 'Scrub limit', corners },
      });
    }
  }
  if (o.car && o.free.length && on.some((r) => GRIP_GOALS.includes(r.kind)) && !on.some((r) => r.kind === 'rollover')) {
    notes.push({
      key: 'rollover',
      text: 'The goals ask for grip, and nothing keeps the inside wheels down.',
      why: 'A run after grip may raise the roll centers or move the load transfer until the inside wheels lift sooner in a turn (Vehicle results → Rollover). A Rollover goal keeps the lift-off above a lateral g.',
      add: { kind: 'rollover', label: 'Rollover' },
    });
  }
  return notes;
}

/** The designs as the check sees them (`only`: that design alone, the Corner tab's). */
export function checkDesigns(s: AppState, only?: CornerId): CheckDesign[] {
  const all = mergedCorners(s);
  return designRoots(s).filter((d) => !only || d.root === only)
    .map(({ root, corners }) => ({ root, steered: canSteer(all[root].geom.kind) ? corners.filter((id) => s.settings[id].steered) : [] }));
}
