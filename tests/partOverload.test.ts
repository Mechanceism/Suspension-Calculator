import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { rideRun, DEFAULT_MF, PROFILES, CHECK_META, type VehicleProblem, type TireForceModel, type TestSegmentSpec, type CheckProfile, type CheckSetting, type Finding } from '../src/core';
import { partFinding, brokeFindings, type Broken } from '../src/core/tests/ride';
import { partWarnAt, DEFAULT_STRENGTH } from '../src/core/suspension/strength';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { TEST_PRESETS, type TestDesign } from '../src/app/tests';
import { useApp } from '../src/app/store';
import { serializeProject, importProject } from '../src/app/project';
import { ChecksTable } from '../src/app/panels/TestsPanels';
import { slow } from './slow';

// Round 11, M4a: each corner rated against the force at its tire (× its static load); past the limit its parts are
// checked each against its own rating (M4b). A part past its own breaks: a Fail, with when; mended, the run goes on, so
// one run finds every break (the user, 2026-12-13) — or, with *breaks* unticked, it's noted as overloaded with the rule's
// severity. Past the second threshold: a Warning.
const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const base = (): VehicleProblem => ({
  designs: { FL: { geometry: geom, profile: { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 }, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12, damping: { bump: 1500, rebound: 2500 } } },
  roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' },
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } }, rear: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
  steering: { steered: { FL: true, FR: true }, rackLimit: 30, cFactor: 75 },
  ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 },
  tireGrip: DEFAULT_MF,
});
const seg = (o: Partial<TestSegmentSpec>): TestSegmentSpec => ({ distance: 30, v0: 20, v1: 20, path: 'straight', radius: 0, grade: 0, bank: 0, ...o });
const withRule = (po: CheckProfile['partOverload']): CheckProfile => ({ ...PROFILES.default.checks, partOverload: po });
// Over a crest (+10 % to −10 %) at 72 km/h: it flies and lands nose-first, its front tires past 4.5× their static load.
const jump = (c: CheckProfile = PROFILES.default.checks) =>
  rideRun(base(), { FL: geom }, [seg({ grade: 0.1, checks: c }), seg({ distance: 40, grade: -0.1, checks: c })], { hz: 200 });
const parts = (fs: Finding[][]) => fs.flat().filter((f) => f.check === 'partOverload');

describe('a part overloaded (round 11, M4a)', () => {
  it('the rule: a Warning, breaks at 4.5× the static load, warns at 3× (÷ the overall safety factor), breaking on', () => {
    const po = PROFILES.default.checks.partOverload!;
    expect(po).toEqual({ severity: 'warn', threshold: 4.5 });
    // Round 23: no warning threshold of its own — the limit ÷ the overall safety factor (1.5 to start).
    expect(CHECK_META.partOverload.threshold2).toBeUndefined();
    expect(partWarnAt(4.5, DEFAULT_STRENGTH)).toBe(3);
    expect(partWarnAt(4.5, { ...DEFAULT_STRENGTH, factor: 2 })).toBe(2.25);
    expect(partWarnAt(4.5, undefined)).toBe(3);
    expect(po.noBreak).toBeUndefined();
    expect(CHECK_META.partOverload.breaks).toBe(true);
    for (const p of Object.values(PROFILES)) expect(p.checks.partOverload).toBeDefined();
  });

  it('a hard landing breaks parts: a Fail per corner in that segment, which and when; mended, the run goes on to the end', () => {
    const r = jump();
    expect(r.ended).toBeUndefined();
    expect(parts([r.findings[0]!])).toEqual([]);
    const f = parts(r.findings);
    // Nose first the fronts, then (the run going on) the rears slam down too — once a break ended the run, they went unseen.
    expect(f.map((x) => x.corners![0]).sort()).toEqual(['FL', 'FR', 'RL', 'RR']);
    for (const x of f) {
      expect(x.severity).toBe('fail');
      expect(x.corners).toHaveLength(1);
      expect(x.text).toMatch(/^[FR][LR] broke at [\d.]+ s(, again at [\d., ]+ s)?: [a-z ,/]+ [\d.]+× its own rating( · [a-z ,/]+ [\d.]+×( \(from [\d.]+ s\))?)*; the force at its tire reached [\d.]+× its static load \(it breaks at 4\.5×\); mended( each time)?, the run went on$/);
      expect(Number(/tire reached ([\d.]+)×/.exec(x.text)![1])).toBeGreaterThan(4.5);
      expect(Number(/ ([\d.]+)× its own rating/.exec(x.text)![1])).toBeGreaterThan(1);
      expect(x.text.startsWith(`${x.corners![0]} broke at ${x.t!.toFixed(1)} s`)).toBe(true);
    }
    // In the order they broke; the run drove past the breaks to the end of the road.
    expect(f.map((x) => x.t!)).toEqual([...f.map((x) => x.t!)].sort((a, b) => a - b));
    expect(f[0]!.corners![0]![0]).toBe('F');
    expect(r.frames.at(-1)!.t).toBeGreaterThan(f.at(-1)!.t! + 0.5);
    expect(r.frames.at(-1)!.segment).toBe(1);
  }, slow(60000));

  it('parts set not to break: the run goes on, the overload noted with the rule\'s severity', () => {
    const r = jump(withRule({ severity: 'warn', threshold: 4.5, threshold2: 3, noBreak: true }));
    expect(r.ended).toBeUndefined();
    const f = parts(r.findings);
    const broke = parts(jump().findings);
    // The same parts, at the same times, noted instead of broken.
    expect(f.map((x) => [x.corners, x.t])).toEqual(broke.map((x) => [x.corners, x.t]));
    const over = f[0]!;
    expect(over.severity).toBe('warn');
    expect(over.text).toMatch(/^[FR][LR] overloaded at [\d.]+ s(, again at [\d., ]+ s)?: [a-z ,/]+ [\d.]+× its own rating.*; the force at its tire reached [\d.]+× its static load, past its rating \(4\.5×\) \(parts set not to break\)$/);
    expect(over.corners).toHaveLength(1);
    // With the rule a Fail it's a Fail; at Pass the force isn't rated at all (nothing noted, nothing broken).
    expect(parts(jump(withRule({ severity: 'fail', threshold: 4.5, threshold2: 3, noBreak: true })).findings).some((x) => x.severity === 'fail')).toBe(true);
    const off = jump(withRule({ severity: 'pass', threshold: 4.5, threshold2: 3 }));
    expect(off.ended).toBeUndefined();
    expect(parts(off.findings)).toEqual([]);
  }, slow(120000));

  it('a smooth road: nothing near the rating; past the limit ÷ the overall safety factor a Warning, not a break', () => {
    const smooth = rideRun(base(), { FL: geom }, [seg({ v0: 15, v1: 15 })], { hz: 50 });
    expect(smooth.ended).toBeUndefined();
    expect(parts(smooth.findings)).toEqual([]);
    // An overall factor of 5 warns at 0.9× (4.5 ÷ 5): the static load itself is past it. (A threshold of its own is
    // no longer read.)
    const low = rideRun({ ...base(), strength: { ...DEFAULT_STRENGTH, factor: 5 } }, { FL: geom }, [seg({ v0: 15, v1: 15, checks: withRule({ severity: 'warn', threshold: 4.5, threshold2: 3 }) })], { hz: 50 });
    expect(low.ended).toBeUndefined();
    const f = parts(low.findings);
    expect(f).toHaveLength(1);
    expect(f[0]!.severity).toBe('warn');
    expect(f[0]!.text).toMatch(/loaded hard: the force at its tire reached [\d.]+× its static load at [\d.]+ s \(warn at 0\.9×, it breaks at 4\.5×\)$/);
  }, slow(60000));

  it('the finding: the highest force, against the limit and the second threshold', () => {
    const po: CheckSetting = { severity: 'fail', threshold: 4, threshold2: 2.5 };
    const at = (r: number, s = po) => { const out: Finding[] = []; partFinding(s, { r, id: 'RL', t: 1.25 }, out); return out; };
    expect(at(2)).toEqual([]);
    expect(at(3)[0]).toMatchObject({ check: 'partOverload', severity: 'warn', corners: ['RL'], t: 1.25 });
    expect(at(3)[0]!.text).toBe('RL loaded hard: the force at its tire reached 3.0× its static load at 1.3 s (warn at 2.5×, it breaks at 4×)');
    expect(at(5)[0]).toMatchObject({ severity: 'fail', corners: ['RL'] });
    expect(at(5)[0]!.text).toBe('RL broke at 1.3 s: the force at its tire reached 5.0× its static load (it breaks at 4×); mended, the run went on');
    expect(at(5, { ...po, severity: 'warn' })[0]!.severity).toBe('fail');
    expect(at(5, { ...po, severity: 'warn', noBreak: true })[0]).toMatchObject({ severity: 'warn' });
    expect(at(5, { ...po, noBreak: true })[0]!.text).toBe('RL overloaded at 1.3 s: the force at its tire reached 5.0× its static load, past its rating (4×) (parts set not to break)');
    expect(at(5, { ...po, severity: 'pass' as never })).toEqual([]);
    expect(at(0)).toEqual([]);
    // Just past the limit it reads 4.52×, not 4.5× past 4.5×.
    expect(at(4.52, { ...po, threshold: 4.5 })[0]!.text).toMatch(/reached 4\.52× its static load \(it breaks at 4\.5×\)/);
    expect(at(4.64, { ...po, threshold: 4.5 })[0]!.text).toMatch(/reached 4\.6× its static load/);
    // M4b: past the corner's rating, part by part. A part past its own: broken, named; every part within its own: it held
    // (a Warning).
    const with_ = (r: number, ratio: number) => { const out: Finding[] = []; partFinding(po, { r, id: 'FL', t: 2 }, out, { r, id: 'FL', t: 2, ratio, worst: { part: 'lower ball joint', ratio } }); return out; };
    expect(with_(4.4, 1.08)[0]).toMatchObject({ severity: 'fail', corners: ['FL'] });
    expect(with_(4.4, 1.08)[0]!.text).toBe('FL broke at 2.0 s: lower ball joint 1.08× its own rating; the force at its tire reached 4.4× its static load (it breaks at 4×); mended, the run went on');
    expect(with_(4.4, 0.97)[0]).toMatchObject({ severity: 'warn', corners: ['FL'] });
    expect(with_(4.4, 0.97)[0]!.text).toBe('FL loaded hard: the force at its tire reached 4.4× its static load at 2.0 s, past its rating (4×), but none of its parts past their own (the most, its lower ball joint: 0.97×): it held');
  });

  it('every part that broke in a segment: one finding per corner, in the order they first broke, which parts and when', () => {
    const po = { severity: 'warn' as const, threshold: 4.5, threshold2: 3 };
    const b = (o: Partial<Broken>): Broken => ({ id: 'FL', part: 'lower ball joint', t: 1, r: 4.8, ratio: 1.1, again: [], ...o });
    const out: Finding[] = [];
    brokeFindings(po, [
      b({ id: 'RR', part: 'upper arm, front leg', t: 7.25, again: [9.04, 11.5] }), b({ t: 2.31 }),
      b({ id: 'RR', part: 'lower ball joint', t: 7.26, r: 5.2, ratio: 1.31, again: [9.03] }), b({ id: 'RR', part: 'tie rod', t: 9.04, ratio: 1.02 }),
    ], out);
    expect(out.map((f) => [f.corners, f.t, f.severity])).toEqual([[['FL'], 2.31, 'fail'], [['RR'], 7.25, 'fail']]);
    expect(out[0]!.text).toBe('FL broke at 2.3 s: lower ball joint 1.10× its own rating; the force at its tire reached 4.8× its static load (it breaks at 4.5×); mended, the run went on');
    expect(out[1]!.text).toBe('RR broke at 7.3 s, again at 9.0, 11.5 s: lower ball joint 1.31× its own rating · upper arm, front leg 1.10× · tie rod 1.02× (from 9.0 s); the force at its tire reached 5.2× its static load (it breaks at 4.5×); mended each time, the run went on');
    const many: Finding[] = [];
    brokeFindings(po, [b({ again: [2, 3, 4, 5, 6, 7, 8] })], many);
    expect(many[0]!.text).toContain('FL broke at 1.0 s, again at 2.0, 3.0, 4.0, 5.0, 6.0 s and 2 more times: ');
    expect(many[0]!.text).toMatch(/mended each time, the run went on$/);
    const kept: Finding[] = [];
    brokeFindings({ ...po, noBreak: true }, [b({})], kept);
    expect(kept[0]).toMatchObject({ severity: 'warn', corners: ['FL'], t: 1 });
    expect(kept[0]!.text).toBe('FL overloaded at 1.0 s: lower ball joint 1.10× its own rating; the force at its tire reached 4.8× its static load, past its rating (4.5×) (parts set not to break)');
    const none: Finding[] = [];
    brokeFindings({ ...po, severity: 'pass' }, [b({})], none);
    expect(none).toEqual([]);
  });

  it('"breaks" is a tick on the rule, saved with the project', () => {
    const c = withRule({ severity: 'warn', threshold: 4.5, threshold2: 3 });
    const on = renderToStaticMarkup(createElement(ChecksTable, { checks: c, onChange: () => {} }));
    expect(on).toContain('Part overloaded');
    expect(on).toMatch(/<input type="checkbox" checked=""\/> breaks/);
    const off = renderToStaticMarkup(createElement(ChecksTable, { checks: { ...c, partOverload: { ...c.partOverload!, noBreak: true } }, onChange: () => {} }));
    expect(off).toMatch(/<input type="checkbox"\/> breaks/);
    // Saved and read back; on a rule that can't break it's dropped.
    const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Pothole'))!.make(), id: 't' } as TestDesign;
    const unbroken = { ...t, checks: { ...t.checks, partOverload: { ...t.checks.partOverload!, noBreak: true }, impact: { ...t.checks.impact, noBreak: true } } };
    const back = importProject(JSON.parse(JSON.stringify(serializeProject({ ...useApp.getState(), tests: [unbroken] } as never, 'x'))));
    expect(back.warnings).toEqual([]);
    expect(back.design.tests[0]!.checks.partOverload!.noBreak).toBe(true);
    expect(back.design.tests[0]!.checks.impact.noBreak).toBeUndefined();
    const plain = importProject(JSON.parse(JSON.stringify(serializeProject({ ...useApp.getState(), tests: [t] } as never, 'x'))));
    expect(plain.design.tests[0]!.checks.partOverload!.noBreak).toBeUndefined();
  });
});

describe('a held block eases on over the tire\'s patch (round 11, M4a)', () => {
  it('onto a 25 mm block the ground under the tire rises over its patch length, not in one step', () => {
    const c = withRule({ severity: 'pass', threshold: 4.5, threshold2: 3 });
    const r = rideRun(base(), { FL: geom }, [seg({ distance: 10, v0: 10, v1: 10, checks: c }), seg({ distance: 10, v0: 10, v1: 10, bumps: { FL: 25 }, checks: c })], { hz: 1000 });
    expect(r.error).toBeUndefined();
    const on = r.frames.filter((f) => f.segment === 1);
    const off = (f: (typeof on)[number]) => f.groundOffset?.FL ?? 0;
    // Part way on over its patch (≈ 0.06 m on this light car) and the reach at which the tread meets a 25 mm edge
    // (√(2 · 0.26 · 0.025) ≈ 0.11 m): ≈ 17 ms at 10 m/s, then all of it.
    const part = on.filter((f) => off(f) > 1 && off(f) < 24);
    expect(part.length).toBeGreaterThan(5);
    expect(part.every((f) => f.s < 0.2)).toBe(true);
    expect(part.some((f) => f.s > 0.14)).toBe(true);
    expect(off(on.at(-1)!)).toBeCloseTo(25, 0);
    expect(on.at(-1)!.groundOffset?.FR ?? 0).toBeCloseTo(0, 6);
  }, slow(60000));
});
