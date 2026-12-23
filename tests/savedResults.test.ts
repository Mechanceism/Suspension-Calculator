import { describe, expect, it } from 'vitest';
import { defaultDesign } from '../src/app/store';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';
import { saveResult, readResults } from '../src/app/savedResults';
import type { TestRun } from '../src/core/tests/run';
import { snapshotPartWorst } from '../src/app/panels/PartMargins';

// R9 snapshots: a model-and-tests file carries its tests' last results — scores only, no paths or frames.
describe('results saved with a model-and-tests file', () => {
  const run: TestRun = {
    severity: 'warn', passed: true, time: 43.6, distance: 613, states: [{ state: { name: 'x' } } as never],
    ride: { frames: [{ t: 0 } as never], metrics: {} as never },
    segments: [{
      index: 0, severity: 'warn', passed: true, maxUtilization: 0.91, impossible: false, steer: null, time: 7.4, gripTarget: 0.95, approach: 'plan',
      plan: { s: [0, 80], v: [0, 22] }, findings: [{ check: 'nearLimit', severity: 'warn', text: 'RL above 90 % grip use', corners: ['RL'] }],
    }],
  };

  it('keeps the scores and leaves out the states, frames and planned speeds', () => {
    const sv = saveResult('Balanced', run, '2026-11-24T12:00:00.000Z');
    expect(sv).toEqual({
      name: 'Balanced', severity: 'warn', passed: true, time: 43.6, distance: 613, ranAt: '2026-11-24T12:00:00.000Z',
      segments: [{ severity: 'warn', passed: true, maxUtilization: 0.91, time: 7.4, gripTarget: 0.95, approach: 'plan', findings: [{ check: 'nearLimit', severity: 'warn', text: 'RL above 90 % grip use' }] }],
    });
    expect(JSON.stringify(sv)).not.toMatch(/"frames"|"plan":|"states"|"ride"/);
  });

  it('round-trips through the project file; a model-only file and an older file have none', () => {
    const d = defaultDesign();
    const results = { t1: saveResult('Balanced', run) };
    const file = serializeProject(d, 'Car', { tests: true, results });
    expect(file.formatVersion).toBe(FORMAT_VERSION);
    expect(importProject(JSON.parse(JSON.stringify(file))).results).toEqual(results);
    expect(serializeProject(d, 'Car', { tests: false, results }).results).toBeUndefined();
    const old = { ...JSON.parse(JSON.stringify(serializeProject(d, 'Car'))), formatVersion: 42 };
    const r = importProject(old);
    expect(r.results).toEqual({});
    expect(r.warnings).toEqual(Array.from({ length: FORMAT_VERSION - 42 }, (_, i) => `Upgraded from file format ${42 + i} to ${43 + i}.`));
  });

  it('round 23: each part’s worst load saved too, rounded, through the file and back; a snapshot’s parts from it', () => {
    const partUse = {
      FL: {
        'lower arm, front leg': { use: 0.4321987, t: 1.23456, segment: 0, load: { part: 'lower arm, front leg', kind: 'leg' as const, axial: -1234.567, transverse: 88.04, length: 301.29, bending: 25432.7, torsion: 0.4, axialOut: -900.06, mount: { what: 'coilover', along: 0.80012, off: 0.04 } } },
        'tie rod': { use: 0.2, t: 2, segment: 0, load: { part: 'tie rod', kind: 'link' as const, axial: 512.04, length: 350 } },
      },
      RR: { 'lower ball joint': { use: 0.31, t: 0.5, segment: 0, load: { part: 'lower ball joint', kind: 'joint' as const, radial: 4000, axial: -120.56 } } },
    };
    const withParts: TestRun = { ...run, ride: { ...run.ride!, metrics: { partUse } as never } };
    const sv = saveResult('Balanced', withParts);
    expect(sv.partUse!.FL!['lower arm, front leg']).toEqual({
      use: 0.4322, t: 1.235, segment: 0,
      load: { part: 'lower arm, front leg', kind: 'leg', axial: -1234.6, transverse: 88, length: 301.3, bending: 25433, torsion: 0, axialOut: -900.1, mount: { what: 'coilover', along: 0.8001, off: 0 } },
    });
    const file = serializeProject(defaultDesign(), 'Car', { tests: true, results: { t1: sv } });
    const back = importProject(JSON.parse(JSON.stringify(file))).results;
    expect(back.t1!.partUse).toEqual(sv.partUse);
    // A snapshot of it: its parts' worst over its tests.
    const d = { ...defaultDesign(), tests: [{ ...defaultDesign().tests[0]!, id: 't1', name: 'Balanced' }] };
    const worst = snapshotPartWorst({ design: d, results: back } as never);
    expect(worst.get('FL lower arm, front leg')).toMatchObject({ id: 'FL', part: 'lower arm, front leg', test: 'Balanced', w: { use: 0.4322 } });
    expect(worst.get('RR lower ball joint')!.w.load).toEqual({ part: 'lower ball joint', kind: 'joint', radial: 4000, axial: -120.6 });
    // Malformed part loads are left out; a result without any has none.
    expect(readResults({ a: { segments: [], partUse: { FL: { x: { use: 'no' } }, ZZ: {} } } }).a!.partUse).toBeUndefined();
    expect(saveResult('Balanced', run).partUse).toBeUndefined();
  });

  it('reads back defensively', () => {
    expect(readResults(null)).toEqual({});
    expect(readResults({ a: { segments: 'no' } })).toEqual({});
    const r = readResults({ a: { severity: 'bogus', segments: [{ findings: [{ check: 'x' }] }] } });
    expect(r.a!.severity).toBe('pass');
    expect(r.a!.segments[0]!.findings[0]).toEqual({ check: 'x', severity: 'pass', text: '' });
  });
});
