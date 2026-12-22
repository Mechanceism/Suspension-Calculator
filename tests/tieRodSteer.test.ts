// Round 21 (V6's gap): the tie rod rated for turning the wheels at standstill, so its overloads are judged.
import { describe, expect, it } from 'vitest';
import { assembleVehicle, type VehicleProblem } from '../src/core/optimize/vehicle';
import { tieRodParkingForce, steeringEffort, PARK_RATE_MU } from '../src/core/suspension/steeringEffort';
import { steerRatingOf, worstPart } from '../src/core/tests/rideWorld';
import { inputPerRev } from '../src/core/tests/steer';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';

const geoms = (p: VehicleProblem) => Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));

describe('the tie rod steering case', () => {
  const { problem: p } = buildVehicleProblem(defaultDesign() as unknown as AppState);
  const asm = assembleVehicle(p, geoms(p) as never)!;
  const c = asm.built.get(p.roots.FL)!, st = c.design();
  const tire = asm.corners.find((x) => x.id === 'FL')!.tire;
  const load = 3000, cF = inputPerRev(0, p.steering!);

  it('is the rack force turning the wheels at standstill, along the tie rod (virtual work)', () => {
    const f = tieRodParkingForce(c, st, { cFactor: cF, load, tire: { profile: tire.profile, model: tire.model } })!;
    expect(f).toBeGreaterThan(0);
    const e = steeringEffort(c, st, { cFactor: cF, mu: PARK_RATE_MU, load, lateralG: 0, pneumaticTrail: 0, tire: { profile: tire.profile, model: tire.model } })!;
    // The rack's push for both wheels × its travel per steering-wheel turn = the steering-wheel torque × 2π.
    const pts = st.points, tr = { x: pts.trOuter.x - pts.trInner.x, y: pts.trOuter.y - pts.trInner.y, z: pts.trOuter.z - pts.trInner.z };
    const cos = Math.abs(tr.x) / Math.hypot(tr.x, tr.y, tr.z);
    expect(2 * f * Math.max(cos, 0.2) * (cF / 1000)).toBeCloseTo(e.parking * 2 * Math.PI, 6);
    // Twice the friction, twice the force.
    expect(tieRodParkingForce(c, st, { cFactor: cF, load, mu: 2, tire: { profile: tire.profile, model: tire.model } })!).toBeCloseTo(2 * f, 6);
  });

  it('rates the tie rod for the larger of it and the 1-2-3 cases, so the part check and Part strength judge it', () => {
    const base = c.partRatings()!, extra = steerRatingOf(p, asm, 'FL', load)!;
    expect(extra.get('tie rod')).toBeGreaterThan(0);
    const rated = c.partRatings(extra)!;
    expect(rated.get('tie rod')).toBeCloseTo(Math.max(base.get('tie rod') ?? 0, extra.get('tie rod')!), 9);
    // Judged: rated above the 2 % of the strongest part's rating under which a part is left out.
    const top = Math.max(...rated.values());
    expect(rated.get('tie rod')!).toBeGreaterThan(0.02 * top);
    // The other parts keep their ratings.
    for (const [k, v] of base) if (k !== 'tie rod') expect(rated.get(k)).toBe(v);
    // Part strength lists the tie rod.
    expect(c.partStrength(4.5, 2, extra)!.some((s) => s.part === 'tie rod')).toBe(true);
    // A rear corner (not steered) has none; nor a car standing on nothing.
    expect(steerRatingOf(p, asm, 'RL', load)).toBeUndefined();
    expect(steerRatingOf(p, asm, 'FL', 0)).toBeUndefined();
    // The tests' part check runs with it.
    expect(worstPart(p, asm, 'FL', { fx: 0, fy: 0, load, travel: 0, rack: 0 }, load, 4.5)).not.toBeNull();
  });

  it('the gap: with no scrub the 1-2-3 cases leave the tie rod unrated; the steering case rates it', () => {
    // The default car's ball joints 25 mm out: the steering axis through the patch (no scrub radius).
    const geo = geoms(p), g = geo[p.roots.FL]!;
    const g0 = { ...g, lca: { ...g.lca, out: { ...g.lca.out, x: g.lca.out.x + 25 } }, uca: { ...g.uca, out: { ...g.uca.out, x: g.uca.out.x + 25 } } };
    const asm0 = assembleVehicle(p, { ...geo, [p.roots.FL]: g0 } as never)!;
    const base = asm0.built.get(p.roots.FL)!.partRatings()!, top = Math.max(...base.values());
    expect(base.get('tie rod') ?? 0).toBeLessThan(0.02 * top);
    const rated = asm0.built.get(p.roots.FL)!.partRatings(steerRatingOf(p, asm0, 'FL', load))!;
    expect(rated.get('tie rod')!).toBeGreaterThan(0.05 * top);
    // On the default car (25 mm of scrub) the steering case is the larger too.
    expect(steerRatingOf(p, asm, 'FL', load)!.get('tie rod')!).toBeGreaterThan(c.partRatings()!.get('tie rod')!);
  });
});
