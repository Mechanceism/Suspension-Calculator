/** Round 48, C1: ranges that grow themselves (src/app/testOptimize.ts growAtEnds). */
import { describe, expect, it } from 'vitest';
import { useApp, defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem, vehicleRangesFilled, vehVarRangeKey } from '../src/app/optimizer';
import { growAtEnds, rangesNow } from '../src/app/testOptimize';
import { variableValue } from '../src/core/optimize/corner';

const f = (x: number) => ({ text: String(x), value: x });

/** The default car with every free range filled, and one coordinate's range set so it sits at `at` of it (0 low, 1 high). */
function setUp(at: number | null) {
  useApp.setState(defaultDesign() as Partial<AppState>);
  const s = useApp.getState();
  const ranges = { ...vehicleRangesFilled(s), ...s.vehicleOptimizer.ranges };
  useApp.setState({ vehicleOptimizer: { ...s.vehicleOptimizer, ranges } });
  const p = buildVehicleProblem(useApp.getState()).problem;
  const v = p.variables.find((q) => q.point === 'ucaFwd' && q.axis === 0)!;
  const key = vehVarRangeKey(v);
  const now = variableValue(p.designs[v.root]!.geometry, v);
  if (at !== null) {
    ranges[key] = { lo: f(now - 50 * at), hi: f(now + 50 * (1 - at)) };
    useApp.setState({ vehicleOptimizer: { ...useApp.getState().vehicleOptimizer, ranges } });
  }
  const problem = buildVehicleProblem(useApp.getState()).problem;
  return { problem, key, now, first: rangesNow(useApp.getState().vehicleOptimizer.ranges) };
}
const rangeOf = (key: string) => rangesNow(useApp.getState().vehicleOptimizer.ranges).get(key)!;

describe('ranges that grow themselves', () => {
  it('a coordinate at the high end of its range: that end moved out by half its first span', () => {
    const { problem, key, now, first } = setUp(1);
    const grew = growAtEnds(problem, first, 50, 5);
    expect(grew.some((g) => g.includes('+25.0 mm'))).toBe(true);
    expect(rangeOf(key).hi).toBeCloseTo(now + 25, 6);
    expect(rangeOf(key).lo).toBeCloseTo(now - 50, 6);
    // (It isn't at the end any more: nothing more grows until it gets there.)
    growAtEnds(buildVehicleProblem(useApp.getState()).problem, first, 50, 5);
    expect(rangeOf(key).hi).toBeCloseTo(now + 25, 6);
  });

  it('at the low end, the low end; in the middle, nothing', () => {
    const low = setUp(0);
    growAtEnds(low.problem, low.first, 50, 5);
    expect(rangeOf(low.key).lo).toBeCloseTo(low.now - 25, 6);
    expect(rangeOf(low.key).hi).toBeCloseTo(low.now + 50, 6);
    const mid = setUp(0.5);
    growAtEnds(mid.problem, mid.first, 50, 5);
    expect(rangeOf(mid.key).lo).toBeCloseTo(mid.now - 25, 6);
    expect(rangeOf(mid.key).hi).toBeCloseTo(mid.now + 25, 6);
  });

  it('up to the Max widening about the first centre; none with My ranges only or the share 0', () => {
    const a = setUp(1);
    // ×2: the first span 50 about its centre (now − 25) reaches now + 25.
    growAtEnds(a.problem, a.first, 100, 2);
    expect(rangeOf(a.key).hi).toBeCloseTo(a.now + 25, 6);
    const b = setUp(1);
    expect(growAtEnds(b.problem, b.first, 50, 1).filter((g) => rangeOf(b.key).hi > b.now)).toEqual([]);
    expect(rangeOf(b.key).hi).toBeCloseTo(b.now, 6);
    const c = setUp(1);
    expect(growAtEnds(c.problem, c.first, 0, 5)).toEqual([]);
    // 0: no limit.
    const d = setUp(1);
    growAtEnds(d.problem, d.first, 400, 0);
    expect(rangeOf(d.key).hi).toBeCloseTo(d.now + 200, 6);
  });
});
