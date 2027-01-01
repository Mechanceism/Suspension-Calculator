import { describe, it, expect } from 'vitest';
import { gridOf, fillOrder, mapCells, goalCells, parseAxis, axisId, briefValue, MAP_KEYS, type MapAxis } from '../src/app/designMap';
import { MAP_POINTS, pointsOf, driveKeys, type DesignBrief } from '../src/app/designLibrary';

const X: MapAxis = { root: 'FL', key: 'lcaFwd', axis: 1 }, Y: MapAxis = { root: 'FL', key: 'trInner', axis: 1 };
/** A drive whose FL design has every point at 100 + its index, but the two axes at (x, y); `other` moves a third coordinate. */
function drive(x: number, y: number, time: number | null, passed = true, other = 0): DesignBrief {
  const p = MAP_POINTS.flatMap((_, k) => [100 + 3 * k, 101 + 3 * k, 102 + 3 * k]);
  p[MAP_KEYS.indexOf('lcaFwd') * 3 + 1] = x;
  p[MAP_KEYS.indexOf('trInner') * 3 + 1] = y;
  p[0]! += other;
  return { key: `${x}|${y}|${other}`, test: 'T', at: '2027-01-01T00:00:00Z', time, passed, engine: 'e', bytes: 1, here: true, rest: 'r', pts: { FL: p } };
}
const ref = drive(0, 0, 0).pts;

describe('round 44: the design map', () => {
  it('an axis reads back by its id; a drive\'s value on it from its points', () => {
    expect(parseAxis(axisId(X))).toEqual(X);
    expect(parseAxis('FL.wheelCenter.y')).toBeNull();
    expect(briefValue(drive(3, 4, 1), X)).toBe(3);
    expect(briefValue(drive(3, 4, 1), Y)).toBe(4);
    expect(briefValue(drive(3, 4, 1), { root: 'RL', key: 'lcaFwd', axis: 1 })).toBeNaN();
  });

  it('the points kept are the geometry\'s, in the map\'s order', () => {
    const g = { FL: { uca: { fwd: { x: 1, y: 2, z: 3 }, aft: { x: 4, y: 5, z: 6 } }, lca: {}, tieRod: { inner: { x: 7, y: 8, z: 9 } } }, RL: null };
    const p = pointsOf(g);
    expect(Object.keys(p)).toEqual(['FL']);
    expect(p.FL!.slice(0, 6)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(p.FL![MAP_KEYS.indexOf('trInner') * 3 + 1]).toBe(8);
    expect(p.FL![MAP_KEYS.indexOf('lcaOut') * 3]).toBeNaN();
  });

  it('a grid around the design, at most 41 a side; filled from the centre out', () => {
    expect(gridOf(10, 2, 1)).toEqual([8, 9, 10, 11, 12]);
    expect(gridOf(0, 100, 1)).toHaveLength(41);
    const o = fillOrder([0, 1, 2], [0, 1, 2]);
    expect(o).toHaveLength(9);
    expect(o[0]).toEqual({ x: 1, y: 1 });
    expect(new Set(o.slice(1, 5).map((p) => `${p.x},${p.y}`))).toEqual(new Set(['1,0', '0,1', '2,1', '1,2']));
  });

  it('the drives on the slice make the cells; others are dots; failed ones kept apart from the lap\'s range', () => {
    const ds = [drive(0, 0, 10), drive(1, 0, 11), drive(0, 1, 12), drive(1, 1, 20, false), drive(0.5, 0.5, 9, true, 5)];
    const m = mapCells(ds, X, Y, ref);
    expect(m.xs).toEqual([0, 1]);
    expect(m.ys).toEqual([0, 1]);
    expect(m.cell[0]![1]!.time).toBe(11);
    expect(m.cell[1]![1]!.passed).toBe(false);
    expect([m.lo, m.hi]).toEqual([10, 12]);
    expect(m.points.filter((p) => !p.slice).map((p) => p.key)).toEqual(['0.5|0.5|5']);
  });

  it('the noise: a smooth lap has next to none; a lap with noise says about how much; smoothing takes a spike out', () => {
    const xs = [0, 1, 2, 3, 4, 5, 6], lap = (x: number, y: number) => 30 + 0.01 * x + 0.02 * y;
    const smooth = xs.flatMap((x) => xs.map((y) => drive(x, y, lap(x, y))));
    expect(mapCells(smooth, X, Y, ref).noise!).toBeLessThan(0.01);
    const noise = (x: number, y: number) => ((((x * 7 + y * 13) % 11) / 10) - 0.5) * 0.02; // (±10 ms, fixed)
    const noisy = xs.flatMap((x) => xs.map((y) => drive(x, y, lap(x, y) + noise(x, y))));
    const n = mapCells(noisy, X, Y, ref).noise!;
    expect(n).toBeGreaterThan(2);
    expect(n).toBeLessThan(15);
    const spiked = xs.flatMap((x) => xs.map((y) => drive(x, y, lap(x, y) + (x === 3 && y === 3 ? 0.5 : 0))));
    expect(mapCells(spiked, X, Y, ref, true).cell[3]![3]!.time).toBeCloseTo(lap(3, 3), 1);
  });

  it('a drive\'s car leaves out the optimizer\'s bounds (they move with the design; no drive reads them): one group per car', () => {
    const car = (y: number) => ({ designs: { FL: { geometry: { y }, spring: 1 } }, mass: 300, variables: [{ lo: y - 25, hi: y + 25 }] });
    const a = driveKeys(car(58), [1], {}), b = driveKeys(car(60), [1], {});
    expect(a.rest).toBe(b.rest);
    expect(a.key).not.toBe(b.key);
    expect(driveKeys({ ...car(58), mass: 301 } as ReturnType<typeof car>, [1], {}).rest).not.toBe(a.rest);
  });

  it('a goal\'s grid as the map\'s cells: each its place, no value kept apart from the range', () => {
    const m = goalCells({ id: '', goal: 'g', xs: [1, 2], ys: [5, 6], value: [[3, null], [4, 7]], done: 4, running: false });
    expect(m.cell[1]![1]).toEqual({ time: 7, passed: true, key: '@2,6' });
    expect(m.cell[0]![1]!.passed).toBe(false);
    expect([m.lo, m.hi, m.noise]).toEqual([3, 7, null]);
    expect(m.points.map((p) => p.key)).toEqual(['@1,5', '@2,5', '@1,6', '@2,6']);
  });
});
