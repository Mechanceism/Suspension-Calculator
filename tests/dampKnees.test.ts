// Round 16 R5d: damper knees (two-stage) as variables of the springs and dampers tuner, with generic values.
import { describe, it, expect, beforeEach } from 'vitest';
import { defaultDesign, useApp, mergedCorners, type AppState } from '../src/app/store';
import { rateVars, GENERIC_KNEE } from '../src/app/testOptimize';
import { buildVehicleProblem } from '../src/app/optimizer';
import { lockKeys } from '../src/app/locks';
import { withRates } from '../src/core/optimize/rates';
import { damperForce } from '../src/core/vehicle/vehicle';

const reset = () => useApp.setState({ ...defaultDesign(), vehOptUndo: null } as Partial<AppState>);
const st = () => useApp.getState();
const settings = { springs: false, dampers: true, knees: true, bars: false, spread: 2, budget: 10, withLoop: true };
const kinds = (s = settings) => rateVars(st(), s).map((v) => `${v.root}.${v.kind}`);

describe('damper knees as tuning variables', () => {
  beforeEach(reset);

  it('a linear damper is tried two-stage: a high-speed rate and a knee per direction', () => {
    expect(st().damperMode).toBe('linear');
    const fl = rateVars(st(), settings).filter((v) => v.root === 'FL');
    expect(fl.map((v) => v.kind)).toEqual(['bump', 'rebound', 'bumpHigh', 'bumpKnee', 'reboundHigh', 'reboundKnee']);
    const by = Object.fromEntries(fl.map((v) => [v.kind, v]));
    // The high-speed rate starts at the low-speed one, the knee at the generic speed, inside its limits.
    expect(by.bumpHigh!.value).toBe(by.bump!.value);
    expect(by.reboundHigh!.value).toBe(by.rebound!.value);
    expect(by.bumpKnee!.value).toBe(GENERIC_KNEE);
    expect(by.bumpKnee!.lo).toBeCloseTo(GENERIC_KNEE / 2, 9);
    expect(by.bumpKnee!.hi).toBeCloseTo(GENERIC_KNEE * 2, 9);
  });

  it('the first try is the car as it is: the same force at every shaft speed', () => {
    const vars = rateVars(st(), settings);
    const p = buildVehicleProblem(st()).problem;
    const q = withRates(p, vars, vars.map((v) => v.value));
    for (const root of Object.keys(p.designs)) {
      const before = p.designs[root as keyof typeof p.designs]!.damping!;
      const after = q.designs[root as keyof typeof q.designs]!.damping!;
      expect(after.bumpKnee).toBe(GENERIC_KNEE);
      for (const v of [-1, -0.3, -0.05, 0.02, 0.1, 0.4, 1.2]) expect(damperForce(after, v)).toBeCloseTo(damperForce(before, v), 6);
    }
    // A different knee and high-speed rate do change the force past the knee.
    const x = vars.map((v) => (v.kind === 'bumpHigh' ? v.value / 2 : v.value));
    const r = withRates(p, vars, x).designs.FL!.damping!;
    expect(damperForce(r, -0.05)).toBeCloseTo(damperForce(p.designs.FL!.damping!, -0.05), 6);
    expect(Math.abs(damperForce(r, -0.5))).toBeLessThan(Math.abs(damperForce(p.designs.FL!.damping!, -0.5)));
  });

  it('a two-stage damper tunes its own knees; none without the tick, none for a curve, none when locked', () => {
    useApp.setState({ damperMode: 'twoStage', damper: { ...st().damper, bumpKnee: { text: '0.08', value: 0.08 } } });
    const fl = rateVars(st(), settings).filter((v) => v.root === 'FL');
    expect(fl.map((v) => v.kind)).toEqual(['bump', 'rebound', 'bumpHigh', 'reboundHigh', 'bumpKnee', 'reboundKnee']);
    expect(fl.find((v) => v.kind === 'bumpKnee')!.value).toBe(0.08);

    expect(kinds({ ...settings, knees: false }).filter((k) => k.startsWith('FL'))).toEqual(['FL.bump', 'FL.rebound', 'FL.bumpHigh', 'FL.reboundHigh']);
    useApp.setState({ locks: { [lockKeys.field('FL', 'damper', 'bumpKnee')]: true } });
    expect(kinds().filter((k) => k.startsWith('FL'))).toEqual(['FL.bump', 'FL.rebound', 'FL.bumpHigh', 'FL.reboundHigh', 'FL.reboundKnee']);
    useApp.setState({ locks: {}, damperMode: 'curve' });
    expect(kinds().filter((k) => k.startsWith('FL'))).toEqual([]);
  });

  it('a linear damper with a locked low-speed rate keeps that direction linear', () => {
    useApp.setState({ locks: { [lockKeys.field('FL', 'damper', 'bumpDamping')]: true } });
    expect(kinds().filter((k) => k.startsWith('FL'))).toEqual(['FL.rebound', 'FL.reboundHigh', 'FL.reboundKnee']);
  });

  it('applying a knee: 3 decimals, and a linear damper becomes two-stage', () => {
    const other = (Object.keys(mergedCorners(st())) as (keyof ReturnType<typeof mergedCorners>)[]).find((r) => r !== 'FL' && mergedCorners(st())[r]!.damperMode === 'linear');
    st().applyRateValues([
      { root: 'FL', section: 'damper', key: 'bumpKnee', value: 0.12345 },
      { root: 'FL', section: 'damper', key: 'bumpDamping', value: 2100.04 },
      ...(other ? [{ root: other, section: 'damper' as const, key: 'reboundDampingHigh' as const, value: 1500 }] : []),
    ]);
    expect(st().damper.bumpKnee.value).toBe(0.123);
    expect(st().damper.bumpDamping.value).toBe(2100);
    expect(st().damperMode).toBe('twoStage');
    if (other) {
      const d = mergedCorners(st())[other]!;
      expect(d.damperMode).toBe('twoStage');
      expect(d.damper.reboundDampingHigh.value).toBe(1500);
    }
  });

  it('a low-speed rate alone leaves a linear damper linear', () => {
    st().applyRateValues([{ root: 'FL', section: 'damper', key: 'bumpDamping', value: 1800 }]);
    expect(st().damperMode).toBe('linear');
  });
});
