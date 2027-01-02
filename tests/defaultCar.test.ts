// Round 47, B10 (the user: "the default car is actually the FSAE without any locks or preconfigs"): the default car is the
// FSAE profile's, nothing locked; the generic design underneath still fills an older file's missing values.
import { describe, expect, it } from 'vitest';
import { useApp, baseDesign, defaultDesign } from '../src/app/store';
import { carProfileDesign, CAR_PROFILES } from '../src/app/carProfiles';
import { exploreDesign } from '../src/app/startChoice';
import { importProject, serializeProject } from '../src/app/project';

describe('the default car (B10)', () => {
  it('is the FSAE profile with nothing locked: Just explore on the FSAE car gives the same', () => {
    const d = defaultDesign(), fsae = carProfileDesign('fsae');
    expect(d.locks).toEqual({});
    expect(d.wizardLocks).toEqual({});
    expect(Object.keys(fsae.locks).length).toBeGreaterThan(0);
    const { locks: _a, wizardLocks: _b, ...rest } = fsae;
    const { locks: _c, wizardLocks: _e, ...mine } = d;
    expect(mine).toEqual(rest);
    expect({ ...exploreDesign('fsae'), tests: d.tests }).toEqual(d);
    const p = CAR_PROFILES.find((c) => c.id === 'fsae')!;
    expect(d.vehicle.mass.value).toBe(p.mass);
    expect(d.links.rearFromFront).toBe(false);
    expect(d.corners.RL.geom.scalars.staticCamber.value).toBe(p.rear.camber);
  });
  it('the app starts with it', () => {
    const s = useApp.getInitialState();
    const d = defaultDesign();
    expect(s.corners).toEqual(d.corners);
    expect(s.vehicle).toEqual(d.vehicle);
    expect(s.locks).toEqual({});
  });
  it('an older file still fills what it lacks from the generic design (so it opens as it always did)', () => {
    // (The brake bias: 60 % in the generic design, the FSAE car's 62 %.)
    expect(baseDesign().vehicle.brakeBias.value).not.toBe(defaultDesign().vehicle.brakeBias.value);
    const f = JSON.parse(JSON.stringify(serializeProject(defaultDesign(), 'old'))) as { vehicle: { fields: Record<string, unknown> } };
    delete f.vehicle.fields.brakeBias;
    const back = importProject(f).design;
    expect(back.vehicle.brakeBias.value).toBe(baseDesign().vehicle.brakeBias.value);
    expect(back.vehicle.mass.value).toBe(defaultDesign().vehicle.mass.value);
  });
});
