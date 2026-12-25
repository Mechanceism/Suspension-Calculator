// Round 30, A1: aero version 2 — six components at a reference point, sampled over ride heights, yaw, roll and speed,
// for the car and its parts; read from JSON or CSV; interpolated (a grid exactly, scattered samples by a local linear
// fit), held at the edges (said), a one-sided sweep mirrored.
import { describe, expect, it } from 'vitest';
import { parseAero } from '../src/core/vehicle/aero';
import { lookupSix, tableAxes, AERO_COMPONENTS, type AeroTable, type AeroSample, type AeroCondition, type AeroSix } from '../src/core/vehicle/aeroTable';

const at = (o: Partial<AeroCondition>): AeroCondition => ({ rhF: 0, rhR: 0, yaw: 0, roll: 0, speed: 0, ...o });
// A linear function of the conditions, for each component (so any linear interpolation must give it exactly).
const lin = (c: AeroCondition) => ({
  CdA: 0.8 + 0.002 * c.rhF - 0.001 * c.rhR + 0.01 * c.yaw + 0.001 * c.speed,
  CsA: 0.05 * c.yaw, ClA: -1.2 + 0.004 * c.rhF + 0.006 * c.rhR + 0.02 * c.roll,
  CmRollA: 0.03 * c.yaw - 0.01 * c.roll, CmPitchA: 0.1 + 0.001 * c.rhF, CmYawA: -0.02 * c.yaw,
});
const sample = (o: Partial<AeroCondition>): AeroSample => ({ ...lin(at(o)), at: o });
const close = (a: AeroSix, b: AeroSix, d = 9) => { for (const k of AERO_COMPONENTS) expect(a[k]).toBeCloseTo(b[k], d); };

describe('reading version 2', () => {
  it('JSON: the car and its parts, each its reference point and samples; what it covers said', () => {
    const r = parseAero(JSON.stringify({
      format: 'suspension-aero', version: 2, name: 'CFD sweep 3', ref: { x: 0, y: 300, z: -1300 },
      samples: [{ rhF: 40, rhR: 60, yaw: 0, CdA: 0.9, ClA: -1.1 }, { rhF: 40, rhR: 60, yaw: 5, CdA: 0.95, ClA: -1.0, CsA: 0.2, CmYawA: -0.1 }],
      parts: [{ name: 'Rear wing', ref: [0, 900, -2700], samples: [{ CdA: 0.2, ClA: -0.6 }] }],
    }));
    expect(r.errors).toEqual([]);
    const six = r.model!.six!;
    expect(six.body!.ref).toEqual({ x: 0, y: 300, z: -1300 });
    expect(six.body!.samples).toHaveLength(2);
    expect(six.parts[0]).toMatchObject({ name: 'Rear wing', table: { ref: { x: 0, y: 900, z: -2700 } } });
    expect(six.symmetric).toBe(true);
    expect(r.warnings[0]).toBe('Version 2: the car: 2 samples over yaw 0…5; Rear wing: 1 sample (constant).');
  });

  it('refused, saying why: no samples, a bad point, two parts with one name, a sample with no components, a later version', () => {
    expect(parseAero('{"version": 2}').errors).toEqual(['Version 2 needs "samples" (the car) or "parts".']);
    expect(parseAero('{"version": 2, "ref": [1, 2], "samples": [{"CdA": 1}]}').errors[0]).toMatch(/"ref" is/);
    expect(parseAero('{"version": 2, "parts": [{"name": "W", "samples": [{"CdA": 1}]}, {"name": "w", "samples": [{"CdA": 1}]}]}').errors).toEqual(['Two parts are named “w”.']);
    expect(parseAero('{"version": 2, "samples": [{"yaw": 2}]}').errors[0]).toMatch(/sample 1 has none of CdA/);
    expect(parseAero('{"version": 3}').errors[0]).toMatch(/version 3; the app reads versions 1 and 2/);
  });

  it('CSV: the components’ columns, a part column with its reference point; a repeated condition said', () => {
    const csv = ['# a comment', 'part,refX,refY,refZ,rhF,rhR,yaw,CdA,ClA,CsA', ',0,300,-1300,40,60,0,0.9,-1.1,0', ',0,300,-1300,40,60,5,0.95,-1.0,0.2',
      'Front wing,0,80,600,40,60,0,0.1,-0.4,0', ',0,300,-1300,40,60,5,0.96,-1.0,0.2'].join('\n');
    const r = parseAero(csv);
    expect(r.errors).toEqual([]);
    const six = r.model!.six!;
    expect(six.body!.samples.map((s) => s.CdA)).toEqual([0.9, 0.96]);
    expect(six.parts).toEqual([{ name: 'Front wing', table: { ref: { x: 0, y: 80, z: 600 }, samples: [expect.objectContaining({ CdA: 0.1, ClA: -0.4 })] } }]);
    expect(r.warnings.join(' ')).toMatch(/1 sample\(s\) repeat a condition/);
  });

  it('a version 1 file reads as before (no six components)', () => {
    const r = parseAero('{"format": "suspension-aero", "version": 1, "CdA": 0.9, "ClAf": -0.6, "ClAr": -0.9}');
    expect(r.model).toMatchObject({ CdA: 0.9, ClAf: -0.6, ClAr: -0.9 });
    expect(r.model!.six).toBeUndefined();
    expect(parseAero('rhF,rhR,CdA,ClAf,ClAr\n40,60,0.9,-0.5,-0.7\n40,80,0.9,-0.5,-0.8\n60,60,0.9,-0.4,-0.7\n60,80,0.9,-0.4,-0.8').model!.map).toBeDefined();
  });
});

describe('between the samples', () => {
  it('a full grid: exact at the samples and, for a linear function, everywhere inside', () => {
    const samples: AeroSample[] = [];
    for (const rhF of [30, 50, 70]) for (const rhR of [40, 70]) for (const yaw of [0, 4, 8]) samples.push(sample({ rhF, rhR, yaw }));
    const t: AeroTable = { ref: { x: 0, y: 0, z: 0 }, samples };
    expect(tableAxes(t).map((a) => a.key)).toEqual(['rhF', 'rhR', 'yaw']);
    close(lookupSix(t, at({ rhF: 50, rhR: 70, yaw: 4 }), false).six, lin(at({ rhF: 50, rhR: 70, yaw: 4 })));
    close(lookupSix(t, at({ rhF: 41.3, rhR: 55, yaw: 6.5 }), false).six, lin(at({ rhF: 41.3, rhR: 55, yaw: 6.5 })));
  });

  it('scattered samples over all five conditions: a linear function given exactly, the samples themselves too', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const samples = Array.from({ length: 60 }, () => sample({ rhF: 20 + 60 * rnd(), rhR: 30 + 60 * rnd(), yaw: -6 + 12 * rnd(), roll: -3 + 6 * rnd(), speed: 20 + 40 * rnd() }));
    const t: AeroTable = { ref: { x: 0, y: 0, z: 0 }, samples };
    const q = at({ rhF: 47, rhR: 61, yaw: 1.5, roll: -0.8, speed: 38 });
    close(lookupSix(t, q, false).six, lin(q), 6);
    close(lookupSix(t, at(samples[3]!.at), false).six, samples[3]!, 9);
  });

  it('past the samples: held at their edge, and said which', () => {
    const t: AeroTable = { ref: { x: 0, y: 0, z: 0 }, samples: [sample({ rhF: 30, speed: 20 }), sample({ rhF: 60, speed: 20 }), sample({ rhF: 30, speed: 50 }), sample({ rhF: 60, speed: 50 })] };
    const r = lookupSix(t, at({ rhF: 80, speed: 35 }), false);
    expect(r.outside).toEqual(['rhF']);
    close(r.six, lin(at({ rhF: 60, speed: 35 })));
    expect(lookupSix(t, at({ rhF: 45, speed: 35 }), false).outside).toEqual([]);
  });

  it('a sweep run on one side: the other side its mirror (side force, roll and yaw moments change sign), unless not symmetric', () => {
    const t: AeroTable = { ref: { x: 0, y: 0, z: 0 }, samples: [0, 3, 6, 9].flatMap((yaw) => [0, 2].map((roll) => sample({ yaw, roll }))) };
    const r = lookupSix(t, at({ yaw: -4, roll: -1 }), true);
    expect(r.mirrored).toBe(true);
    const m = lin(at({ yaw: 4, roll: 1 }));
    close(r.six, { ...m, CsA: -m.CsA, CmRollA: -m.CmRollA, CmYawA: -m.CmYawA });
    expect(r.six.CsA).toBeCloseTo(lin(at({ yaw: -4, roll: -1 })).CsA, 9);
    const held = lookupSix(t, at({ yaw: -4 }), false);
    expect(held).toMatchObject({ mirrored: false, outside: ['yaw'] });
    // Roll only, one side: mirrored too.
    const tr: AeroTable = { ref: { x: 0, y: 0, z: 0 }, samples: [0, 1, 2].map((roll) => sample({ roll })) };
    expect(lookupSix(tr, at({ roll: -1.5 }), true).six.ClA).toBeCloseTo(lin(at({ roll: 1.5 })).ClA, 9);
  });

  it('one sample: constant; a condition a sample leaves out is the design’s', () => {
    const t: AeroTable = { ref: { x: 0, y: 0, z: 0 }, samples: [{ ...lin(at({})), at: {} }] };
    close(lookupSix(t, at({ rhF: 99, yaw: 3, speed: 50 }), true).six, lin(at({})));
    const t2: AeroTable = { ref: { x: 0, y: 0, z: 0 }, samples: [sample({}), sample({ yaw: 6 })] };
    close(lookupSix(t2, at({ yaw: 3 }), false).six, lin(at({ yaw: 3 })));
  });
});
