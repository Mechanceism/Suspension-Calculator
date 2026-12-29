// Round 23, step 2 (the user: a list of every part "grouped by their connections with their strength, lengths,
// material, and etc that can be edited", picked both ways with the 3D view; strength links apart from the dimension
// links): the Strength window's groups and rows, the edits, and where each part is in the view.
import { describe, expect, it } from 'vitest';
import { defaultDesign } from '../src/app/store';
import { strengthGroups, partPlace, rowPicked, strengthGroupRoots, STRENGTH_LIMIT } from '../src/app/strengthTable';
import { withPartSpec, withStrengthLink, tubeAxialStrength, assemblyOf, DEFAULT_STRENGTH } from '../src/core/suspension/strength';

describe('the Strength window’s groups', () => {
  it('a new design: front and rear, each axle’s sides linked; every part with its estimate', () => {
    const d = defaultDesign();
    expect(strengthGroupRoots(d.strength.links)).toEqual(['FL', 'RL']);
    const g = strengthGroups(d);
    expect(g.map((x) => [x.root, x.corners])).toEqual([['FL', ['FL', 'FR']], ['RL', ['RL', 'RR']]]);
    const front = g[0]!.rows!;
    const names = front.map((r) => r.part);
    for (const p of ['upper arm, front leg', 'lower ball joint', 'tie rod', 'tie rod, inner end', 'coilover and its mounts']) expect(names).toContain(p);
    // Grouped by connections: each assembly's rows together.
    const order = front.map((r) => r.assembly).filter((a, i, all) => all.indexOf(a) === i);
    for (const a of order) {
      const at = front.map((r, i) => (r.assembly === a ? i : -1)).filter((i) => i >= 0);
      expect(at[at.length - 1]! - at[0]!).toBe(at.length - 1);
    }
    expect(order).toEqual(expect.arrayContaining(['Upper arm', 'Lower arm', 'Tie rod', 'Spring and damper']));
    // The estimate: the rating per newton × limit ÷ 3 × the static load, as a link's pulled and pushed alike.
    const bj = front.find((r) => r.part === 'lower ball joint')!;
    expect(bj.kind).toBe('joint');
    expect(bj.estimate! > 0).toBe(true);
    expect(bj.holds).toEqual({ radial: bj.estimate, axial: bj.estimate });
    expect(bj.factor).toBe(1.5);
    const leg = front.find((r) => r.part === 'upper arm, front leg')!;
    expect(leg.length! > 100).toBe(true);
    expect(STRENGTH_LIMIT).toBe(4.5);
    expect(g[0]!.staticLoad > 0).toBe(true);
  });

  it('a tube on the tie rod: pulled at yield, pushed by buckling over its own length; its own factor', () => {
    const d = defaultDesign();
    const tube = { source: 'tube' as const, material: '4130', od: 15.88, wall: 1.65, factor: 2 };
    const st = withPartSpec(d.strength, 'FL', 'tie rod', tube);
    const r = strengthGroups({ ...d, strength: st })[0]!.rows!.find((x) => x.part === 'tie rod')!;
    const want = tubeAxialStrength({ od: 15.88, wall: 1.65, yieldMPa: 460, modulusGPa: 205 }, r.length!)!;
    expect(r.holds).toEqual({ tension: want.tension, compression: want.compression });
    expect(r.mode).toBe(want.mode);
    expect([r.factor, r.ownFactor]).toEqual([2, true]);
    // The rear is untouched; cleared, the part is back on the estimate (nothing kept).
    expect(st.parts.RL).toBeUndefined();
    expect(withPartSpec(st, 'FL', 'tie rod', undefined).parts).toEqual({});
    expect(withPartSpec(st, 'FL', 'tie rod', { source: 'estimate' }).parts).toEqual({});
    expect(withPartSpec(st, 'FL', 'tie rod', { source: 'estimate', factor: 3 }).parts.FL).toEqual({ 'tie rod': { source: 'estimate', factor: 3 } });
  });

  it('the strength links: unlinking gives the right a copy of the left’s; linking keeps the left’s', () => {
    const d = defaultDesign();
    const one = withPartSpec(DEFAULT_STRENGTH, 'FL', 'tie rod', { source: 'entered', tension: 20000 });
    const apart = withStrengthLink(one, 'front', false);
    expect(apart.links).toEqual({ front: false, rear: true });
    expect(apart.parts.FR).toEqual(apart.parts.FL);
    expect(apart.parts.FR).not.toBe(apart.parts.FL);
    expect(strengthGroups({ ...d, strength: apart }).map((x) => x.root)).toEqual(['FL', 'FR', 'RL']);
    // Each side its own from here (the dimension links are untouched: FR still shares FL's geometry).
    const changed = withPartSpec(apart, 'FR', 'tie rod', { source: 'entered', tension: 30000 });
    expect(changed.parts.FL!['tie rod']!.tension).toBe(20000);
    expect(d.links).toEqual(defaultDesign().links);
    const again = withStrengthLink(changed, 'front', true);
    expect(again.parts.FR).toBeUndefined();
    expect(again.parts.FL!['tie rod']!.tension).toBe(20000);
  });

  it('a solid axle: no parts listed, said why', () => {
    const d = defaultDesign();
    const rl = d.corners.RL;
    // (The rear has its own design: a new car's rear uses the front's.)
    const beam = { ...d, links: { ...d.links, rearFromFront: false }, corners: { ...d.corners, RL: { ...rl, geom: { ...rl.geom, kind: 'beam4' as const } } } };
    const g = strengthGroups(beam as never).find((x) => x.root === 'RL')!;
    expect(g.rows).toBeNull();
    expect(g.note).toMatch(/One axle/);
  });
});

describe('picking both ways', () => {
  it('each part’s place in the 3D view: its part, and its joint when it is one', () => {
    expect(partPlace('upper arm, front leg')).toEqual({ component: 'uca', point: null });
    expect(partPlace('lower ball joint')).toEqual({ component: 'lca', point: 'lcaOut' });
    expect(partPlace('tie rod, outer end')).toEqual({ component: 'tieRod', point: 'trOuter' });
    expect(partPlace('upper rear link, upright end')).toEqual({ component: 'uca', point: 'ucaOut2' });
    expect(partPlace('lower front link')).toEqual({ component: 'lca', point: null });
    expect(partPlace('coilover and its mounts').component).toBe('spring');
  });
  it('a selection marks its rows: a part all of its rows, a joint its own', () => {
    const leg = { component: 'uca' as const, point: null }, bj = { component: 'uca' as const, point: 'ucaOut' as const };
    expect(rowPicked(leg, { kind: 'component', id: 'uca' })).toBe(true);
    expect(rowPicked(bj, { kind: 'component', id: 'uca' })).toBe(true);
    expect(rowPicked(leg, { kind: 'point', id: 'ucaOut' })).toBe(false);
    expect(rowPicked(bj, { kind: 'points', ids: ['lcaOut', 'ucaOut'] })).toBe(true);
    expect(rowPicked(bj, null)).toBe(false);
  });
  it('assemblies', () => {
    expect(assemblyOf('upper ball joint')).toBe('Upper arm');
    expect(assemblyOf('lower front link, chassis end')).toBe('Lower front link');
    expect(assemblyOf('rocker pivot')).toBe('Pushrod and rocker');
    expect(assemblyOf('strut (side load)')).toBe('Strut');
  });
});
