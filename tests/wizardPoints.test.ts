// Round 25, Z1: the setup wizard's points page (the user: "Enter hardpoints inside the setup wizard").
import { describe, it, expect, beforeEach } from 'vitest';
import { useApp, defaultDesign, activePointKeys } from '../src/app/store';
import { SUSPENSION_KINDS } from '../src/core/suspension/doubleWishbone';
import { pointGroups, pointRoots, rootTitle, measureHint, pointLockKeys } from '../src/app/panels/WizardPoints';

describe('the wizard points page', () => {
  beforeEach(() => { useApp.setState({ ...defaultDesign() }); });

  it('every point of every suspension type is on the page once, grouped by part', () => {
    for (const kind of SUSPENSION_KINDS) {
      for (const steeredAxle of [false, true]) {
        for (const steer of ['rack', 'arm', 'centerLink'] as const) {
          for (const layout of ['coilover', 'rocker'] as const) {
            const keys = activePointKeys(kind, layout, steer, steeredAxle);
            const groups = pointGroups(kind, keys, steeredAxle);
            const shown = groups.flatMap((g) => g.keys);
            expect(shown.slice().sort(), `${kind} ${steer} ${layout} ${steeredAxle}`).toEqual(keys.slice().sort());
            expect(new Set(shown).size).toBe(shown.length);
            expect(groups.every((g) => g.keys.length > 0 && g.title.length > 0)).toBe(true);
            for (const k of keys) expect(measureHint(k, kind).length).toBeGreaterThan(10);
          }
        }
      }
    }
    // A double wishbone: the arms, the steering, the spring and the wheel, in that order.
    const dw = pointGroups('doubleWishbone', activePointKeys('doubleWishbone'));
    expect(dw.map((g) => g.title)).toEqual(['Upper arm', 'Lower arm', 'Steering', 'Spring and damper', 'Wheel']);
    expect(dw[0]!.keys).toEqual(['ucaFwd', 'ucaAft', 'ucaOut']);
    // A single arm: its kingpin top with the arm; a strut called a strut.
    expect(pointGroups('singleArm', activePointKeys('singleArm')).find((g) => g.title === 'Arm')!.keys).toContain('ucaOut');
    expect(pointGroups('macpherson', activePointKeys('macpherson')).map((g) => g.title)).toContain('Strut');
  });

  it('a page per shared design, named by the corners it sets', () => {
    const linked = { frontPair: true, rearPair: true, rearFromFront: false };
    expect(pointRoots(linked)).toEqual(['FL', 'RL']);
    expect(rootTitle('FL', linked)).toBe('Front');
    expect(rootTitle('RL', linked)).toBe('Rear');
    expect(pointRoots({ ...linked, rearFromFront: true })).toEqual(['FL']);
    expect(rootTitle('FL', { ...linked, rearFromFront: true })).toBe('Front and rear');
    const own = { frontPair: false, rearPair: true, rearFromFront: false };
    expect(pointRoots(own)).toEqual(['FL', 'FR', 'RL']);
    expect([rootTitle('FL', own), rootTitle('FR', own)]).toEqual(['Front left', 'Front right']);
  });

  it('My points are entered locks every point of every design', () => {
    useApp.getState().setLink('rearFromFront', false);
    const keys = pointLockKeys();
    const roots = pointRoots(useApp.getState().links);
    expect(keys).toContain('FL.point.ucaFwd.x');
    expect(keys).toContain('FL.point.wheelCenter.z');
    if (roots.includes('RL')) expect(keys.some((k) => k.startsWith('RL.point.'))).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
    useApp.getState().lockFromWizard('points', keys);
    expect(useApp.getState().locks['FL.point.lcaOut.y']).toBe(true);
    expect(useApp.getState().wizardLocks['FL.point.lcaOut.y']).toBe('points');
  });
});
