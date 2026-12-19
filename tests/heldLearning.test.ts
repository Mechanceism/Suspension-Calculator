// Round 18, S4 (user): "a cheaper version of CMA-ES that persists through all the iterations tried would be a low cost
// help"; "Save it and have the reset button. There also needs someway to tell that the data doesn't fit the learned
// state and to start a new learning."
import { beforeEach, describe, expect, it } from 'vitest';
import {
  learnBatch, learningFor, learningContext, newLearning, readLearning, samplingOf, slopeOf, STEP_MAX, type HeldLearning, type HeldTry,
} from '../src/core/optimize/heldLearning';
import { heldCandidates, designJacobian, HELD_KINDS } from '../src/core/optimize/characteristicMoves';
import { defaultDesign, toGeometry, activePointKeys, layoutOf, useApp, pickDesign } from '../src/app/store';
import { STATE_KEY } from '../src/app/anchors';
import type { Variable } from '../src/core/optimize/corner';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';
import { initHistory, resetHistory, undo, useHistory } from '../src/app/history';
import { resetHeldLearning } from '../src/app/testOptimize';

let seed = 11;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const normal = () => Math.sqrt(-2 * Math.log(Math.max(1e-12, rand()))) * Math.cos(2 * Math.PI * rand());

/** A batch of mirrored held tries of one characteristic on a lap answering Δscore = f(Δc). */
function batch(key: string, f: (dc: number) => number, n = 8, center = 0): HeldTry[] {
  const out: HeldTry[] = [];
  for (let i = 0; i < n / 2; i++) {
    const z = normal();
    for (const zz of [center + z, center - z]) out.push({ key, z: zz, dc: zz * 0.1, dScore: f(zz * 0.1) });
  }
  return out;
}

describe('the characteristic learning (S4)', () => {
  beforeEach(() => { seed = 11; });

  it('on a slope: the step grows and the path points down the slope', () => {
    let l = newLearning('c');
    for (let b = 0; b < 6; b++) l = learnBatch(l, batch('FL Caster', (dc) => -2 * dc)).next; // more caster: better
    const s = l.stats['FL Caster']!;
    expect(s.step).toBeGreaterThan(1.3);
    expect(s.path).toBeGreaterThan(0.4);
    expect(slopeOf(s)).toBeCloseTo(-2, 5);
    expect(l.batches).toBe(6);
    // Picked more often than one never tried.
    expect(samplingOf(s).weight).toBeGreaterThan(samplingOf(undefined).weight * 0.9);
  });

  it('at a minimum (both sides worse): the step shrinks, the path stays small', () => {
    let l = newLearning('c');
    for (let b = 0; b < 6; b++) l = learnBatch(l, batch('FL Camber gain', (dc) => 5 * dc * dc + 0.001)).next;
    const s = l.stats['FL Camber gain']!;
    expect(s.step).toBeLessThan(0.6);
    expect(Math.abs(s.path)).toBeLessThan(0.2);
    expect(s.wins).toBe(0);
  });

  it('the step is held within its limits', () => {
    let l = newLearning('c');
    for (let b = 0; b < 80; b++) l = learnBatch(l, batch('FL Trail', (dc) => -dc)).next;
    expect(l.stats['FL Trail']!.step).toBe(STEP_MAX);
  });

  it('data that doesn’t fit: when the lap answers the other way, its predictions fail and it starts anew', () => {
    let l = newLearning('c');
    for (let b = 0; b < 4; b++) l = learnBatch(l, batch('FL Caster', (dc) => -2 * dc)).next;
    expect(l.restarts).toBe(0);
    let restarted: string | null = null, after = 0;
    for (let b = 0; b < 6 && !restarted; b++) { const r = learnBatch(l, batch('FL Caster', (dc) => 3 * dc)); l = r.next; restarted = r.restarted; after = b + 1; }
    expect(restarted).toMatch(/stopped answering as learned/);
    expect(after).toBeLessThanOrEqual(2);
    expect(l.restarts).toBe(1);
    expect(l.note).toBe(restarted);
    // The batch that showed it is the new learning's first: it already leans the new way.
    expect(l.batches).toBe(1);
    expect(slopeOf(l.stats['FL Caster']!)).toBeCloseTo(3, 5); // (the new answer, from that batch alone)
    expect(l.stats['FL Caster']!.path).toBeLessThan(0);
  });

  it('noise alone doesn’t start a new learning', () => {
    let l = newLearning('c'), restarts = 0;
    for (let b = 0; b < 30; b++) { const r = learnBatch(l, batch('FL Caster', (dc) => -2 * dc + 0.05 * normal())); l = r.next; if (r.restarted) restarts++; }
    expect(restarts).toBe(0);
  });

  it('other tests or designs: a new learning', () => {
    const ctx = learningContext(['t1', 't2'], ['FL', 'RL']);
    expect(learningContext(['t2', 't1'], ['RL', 'FL'])).toBe(ctx);
    let l: HeldLearning = learnBatch(newLearning(ctx), batch('FL Caster', (dc) => -dc)).next;
    expect(learningFor(l, ctx)).toEqual({ learning: l, restarted: null });
    const other = learningFor(l, learningContext(['t1'], ['FL', 'RL']));
    expect(other.restarted).toMatch(/other tests or designs/);
    expect(other.learning.stats).toEqual({});
    expect(other.learning.restarts).toBe(1);
    l = other.learning;
    expect(learningFor(undefined, ctx).restarted).toBeNull();
  });

  it('a learned step and path shape the held candidates: the pair centred on the path, its spread by the step', () => {
    const d = defaultDesign();
    const g = toGeometry(d.geom);
    const keys = activePointKeys(d.geom.kind, layoutOf(d.geom), d.geom.steerMechanism, d.geom.steeredAxle);
    const vars: Variable[] = keys.flatMap((k) => [0, 1, 2].map((a) => ({ point: STATE_KEY[k] as Variable['point'], axis: a as 0 | 1 | 2, lo: -1e4, hi: 1e4 })));
    const x0 = vars.map((v, j) => d.geom.points[keys[Math.floor(j / 3)]!][v.axis].value);
    const cols = vars.map((_, j) => j);
    const jac = designJacobian(g, vars, cols, x0, { droop: 50, bump: 50 }, HELD_KINDS.filter((k) => k === 'caster' || k === 'camberGain' || k === 'rollCenter'))!;
    const lo = x0.map((v) => v - 25), hi = x0.map((v) => v + 25), scale = x0.map(() => 50);
    seed = 5;
    const plain = heldCandidates(x0, lo, hi, scale, [{ root: 'FL', jac }], 0.03, 40, { rand });
    seed = 5;
    const learned = heldCandidates(x0, lo, hi, scale, [{ root: 'FL', jac }], 0.03, 40, {
      rand, learned: (_r, kind) => (kind === 'caster' ? { step: 2, path: 0.8, weight: 50 } : { step: 1, path: 0, weight: 1 }),
    });
    // Without learning: mirrored (z and −z).
    for (let i = 0; i + 1 < plain.aims.length; i += 2) expect(plain.aims[i]!.z).toBeCloseTo(-plain.aims[i + 1]!.z, 9);
    // With it: mostly caster, each pair's draws centred on 0.8.
    const caster = learned.aims.filter((a) => a.kind === 'caster');
    expect(caster.length).toBeGreaterThan(30);
    for (let i = 0; i + 1 < learned.aims.length; i += 2) {
      if (learned.aims[i]!.kind !== 'caster' || learned.aims[i + 1]!.kind !== 'caster') continue;
      expect((learned.aims[i]!.z + learned.aims[i + 1]!.z) / 2).toBeCloseTo(0.8, 9);
    }
  });

  it('saved with the project, read back; not an undo step, kept through undo; ↺ forgets it', () => {
    useApp.getState().applyDesign(defaultDesign(), 'Mine', null);
    initHistory(); resetHistory();
    const l = learnBatch(newLearning('t1|FL'), batch('FL Caster', (dc) => -dc)).next;
    useApp.getState().updateVehicleOptimizer((o) => ({ ...o, heldLearning: l }));
    expect(useHistory.getState().canUndo).toBe(false);
    const file = JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'P')));
    expect(file.formatVersion).toBe(FORMAT_VERSION);
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(70);
    expect(readLearning(file.vehicleOptimizer.heldLearning)).toEqual(l);
    const r = importProject(file);
    expect(r.warnings).toEqual([]);
    expect(r.design.vehicleOptimizer.heldLearning).toEqual(l);
    // An edit, then undo: the edit goes, the learning stays.
    useApp.getState().updateVehicleOptimizer((o) => ({ ...o, starts: 4 }));
    const l2 = learnBatch(l, batch('FL Caster', (dc) => -dc)).next;
    useApp.getState().updateVehicleOptimizer((o) => ({ ...o, heldLearning: l2 }));
    undo();
    expect(useApp.getState().vehicleOptimizer.starts).toBeUndefined();
    expect(useApp.getState().vehicleOptimizer.heldLearning).toEqual(l2);
    resetHeldLearning();
    expect(useApp.getState().vehicleOptimizer.heldLearning).toBeUndefined();
    // Junk in a file: dropped.
    expect(readLearning({ stats: {} })).toBeUndefined();
    expect(readLearning({ context: 'x', stats: { a: { step: 99, path: -7, tries: 3.6 } } })!.stats.a).toEqual({ step: STEP_MAX, path: -1, sxx: 0, sxy: 0, tries: 4, wins: 0 });
  });
});
