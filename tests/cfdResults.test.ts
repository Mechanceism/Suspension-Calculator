import { describe, it, expect } from 'vitest';
import { genericBody } from '../src/core/cfd/genericBody';
import { openfoamCase, type CaseInfo } from '../src/core/cfd/openfoamCase';
import { tunnelFrame } from '../src/core/cfd/tunnel';
import { caseResult, aeroFileFromResults, parseVectorDat, parseForcesDat, joinSeries, solverProgress, type ForcesFiles } from '../src/core/cfd/results';
import { readAero6, lookupSix } from '../src/core/vehicle/aeroTable';
import type { P3 } from '../src/core/cfd/mesh';

// Round 32, C4: OpenFOAM's force output read back as the six coefficient areas, and a sweep as an aero v2 file.
const shape = genericBody({
  wheelbase: 2600, groundY: -300, floor: { front: 140, rear: 150 },
  wheels: (['FL', 'FR', 'RL', 'RR'] as const).map((id) => ({ id, center: [id.endsWith('L') ? 760 : -760, -10, id.startsWith('F') ? 0 : -2600] as P3, radius: 315, width: 205 })),
});
// A wing as one of the car's own parts (a box above the tail).
const box = (lo: P3, hi: P3) => {
  const c = (i: number): P3 => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]];
  const q = (a: number, b: number, d: number, e: number) => [[c(a), c(b), c(d)], [c(a), c(d), c(e)]] as [P3, P3, P3][];
  return [...q(0, 2, 3, 1), ...q(4, 5, 7, 6), ...q(0, 1, 5, 4), ...q(2, 6, 7, 3), ...q(0, 4, 6, 2), ...q(1, 3, 7, 5)];
};
const withWing = { ...shape, parts: [...shape.parts, { name: 'rear wing', tris: box([-600, 900, -3400], [600, 950, -3100]) }] };
const design = { wheelbase: 2600, rhF: 300, rhR: 300, groundY: -300, floorF: 140 };
const ref: P3 = [0, 0, -1300];
const caseAt = (yaw: number) => openfoamCase({ name: `yaw${yaw}`, shape: withWing, design, condition: { rhF: 300, rhR: 300, yaw, roll: 0, speed: 30 }, ref, mesh: 'coarse' }).info;

/** ESI's force.dat / moment.dat for a constant vector with a little noise, n iterations. */
const dat = (kind: 'Force' | 'Moment', v: P3, n: number, wobble = 0.002) => [
  `# ${kind}`, '# CofR                : (1.3 0 0)', '#',
  '# Time          total_x         total_y         total_z         pressure_x      pressure_y      pressure_z      viscous_x       viscous_y       viscous_z',
  ...Array.from({ length: n }, (_, k) => {
    const w = 1 + wobble * Math.sin(k * 1.7);
    const t = v.map((x) => x * w);
    return [k + 1, ...t, ...t.map((x) => x * 0.9), ...t.map((x) => x * 0.1)].map((x) => (typeof x === 'number' ? x.toExponential(6) : x)).join('\t');
  }),
].join('\n');

/** Forces whose six components are known: the car's heading axes turned into the tunnel's. */
function filesFor(info: CaseInfo, byPart: Record<string, { F: P3; M: P3 }>, n = 800): Record<string, ForcesFiles> {
  const out: Record<string, ForcesFiles> = {};
  const tot = { F: [0, 0, 0] as P3, M: [0, 0, 0] as P3 };
  for (const p of info.parts) {
    const v = byPart[p.role === 'wheel' ? 'wheel' : p.role === 'part' ? 'wing' : 'body']!;
    out[p.forces] = { force: [dat('Force', v.F, n)], moment: [dat('Moment', v.M, n)] };
    for (let k = 0; k < 3; k++) { tot.F[k] += v.F[k]!; tot.M[k] += v.M[k]!; }
  }
  out[info.total] = { force: [dat('Force', tot.F, n)], moment: [dat('Moment', tot.M, n)] };
  return out;
}

describe('the CFD results (round 32, C4)', () => {
  const q = 0.5 * 1.225 * 30 * 30;

  it('reads ESI’s force and moment files and the older forces.dat', () => {
    const s = parseVectorDat(dat('Force', [10, -2, 3], 5, 0));
    expect(s.time).toEqual([1, 2, 3, 4, 5]);
    expect(s.v[0]).toEqual([10, -2, 3]);
    const old = parseForcesDat('# Time forces(pressure viscous porous) moment(pressure viscous porous)\n7\t((1 2 3) (0.1 0.2 0.3) (0 0 0)) ((4 5 6) (0.4 0.5 0.6) (0 0 0))\n');
    expect(old.force.v[0]![0]).toBeCloseTo(1.1, 12);
    expect(old.moment.v[0]![2]).toBeCloseTo(6.6, 12);
    // A restart: a later start time's file joined on, its iterations winning.
    const j = joinSeries([parseVectorDat(dat('Force', [1, 0, 0], 4, 0)), { time: [3, 4, 5], v: [[2, 0, 0], [2, 0, 0], [2, 0, 0]] }]);
    expect(j.time).toEqual([1, 2, 3, 4, 5]);
    expect(j.v.map((v) => v[0])).toEqual([1, 1, 2, 2, 2]);
  });

  it('turns them into the six components in the car’s heading axes, per part and in total; noise averages out', () => {
    const info = caseAt(6);
    const fr = tunnelFrame(info.design, info.condition);
    // Body: 0.6 m² drag, 0.05 m² side force to the left, 0.2 m² downforce; a yaw moment. Wing: downforce. Wheels: drag.
    const inTunnel = (car: P3) => fr.dir(car).map((x) => x * q) as P3;
    const files = filesFor(info, {
      body: { F: inTunnel([0.05, 0.2 * -1, -0.6]), M: inTunnel([0.1, 0.03, 0.02]) },
      wing: { F: inTunnel([0, -0.5, -0.1]), M: inTunnel([-0.4, 0, 0]) },
      wheel: { F: inTunnel([0, 0, -0.04]), M: [0, 0, 0] },
    });
    const r = caseResult(info, files);
    const body = r.parts.find((p) => p.role === 'car')!.six;
    expect(body.CdA).toBeCloseTo(0.6, 3);
    expect(body.CsA).toBeCloseTo(0.05, 3);
    expect(body.ClA).toBeCloseTo(-0.2, 3);
    expect(body.CmPitchA).toBeCloseTo(0.1, 3);
    expect(body.CmYawA).toBeCloseTo(0.03, 3);
    expect(body.CmRollA).toBeCloseTo(0.02, 3);
    expect(r.parts.find((p) => p.name === 'rear wing')!.six.ClA).toBeCloseTo(-0.5, 3);
    expect(r.total.CdA).toBeCloseTo(0.6 + 0.1 + 4 * 0.04, 3);
    expect(r.settling.settled).toBe(true);
    expect(r.notes).toEqual([]);
    // Still moving (a drift through the averaged iterations): not settled, and said.
    const drifting = filesFor(info, { body: { F: inTunnel([0, 0, -0.6]), M: [0, 0, 0] }, wing: { F: [0, 0, 0], M: [0, 0, 0] }, wheel: { F: [0, 0, 0], M: [0, 0, 0] } });
    drifting[info.total] = { force: [dat('Force', inTunnel([0, 0, -0.6]), 600, 0) .split('\n').map((l, k) => (k < 4 ? l : l.replace(/^([^\t]+)\t([^\t]+)/, (_, t, x) => `${t}\t${(Number(x) * (1 + Number(t) / 600 * 0.2)).toExponential(6)}`))).join('\n')] };
    const d = caseResult(info, drifting);
    expect(d.settling.settled).toBe(false);
    expect(d.settling.drift).toBeGreaterThan(0.01);
    expect(d.notes.some((n) => /Stopped at iteration 600 of 800/.test(n))).toBe(true);
  });

  it('settled means the averages stay put: a swing that averages out passes, a step in the averaged iterations doesn’t', () => {
    // (Round 32 in real OpenFOAM: an unsteady wake swung the lift by 4–13 % an iteration on every Coarse case while
    // its average moved ≤ 1.8 %; the old rule (spread < 2 %) called all 17 cases unsettled.)
    const info = caseAt(0);
    const fr = tunnelFrame(info.design, info.condition);
    const inTunnel = (car: P3) => fr.dir(car).map((x) => x * q) as P3;
    const F = inTunnel([0, 0.7, -0.6]); // drag and lift
    const lines = (lift: (k: number) => number, n = 800) => dat('Force', F, n, 0).split('\n').map((l, k) => {
      if (k < 4) return l;
      const c = l.split('\t');
      c[3] = (Number(c[3]) * lift(k - 3)).toExponential(6);
      return c.join('\t');
    }).join('\n');
    const files = (lift: (k: number) => number, n?: number) => { const f = filesFor(info, { body: { F, M: [0, 0, 0] }, wing: { F: [0, 0, 0], M: [0, 0, 0] }, wheel: { F: [0, 0, 0], M: [0, 0, 0] } }, n); f[info.total] = { force: [lines(lift, n)] }; return f; };
    const swing = caseResult(info, files((k) => 1 + 0.15 * Math.sin((2 * Math.PI * k) / 37)));
    expect(swing.settling.liftSpread).toBeGreaterThan(0.05);
    expect(swing.settling.drift).toBeLessThan(0.02);
    expect(swing.settling.settled).toBe(true);
    // The lift's average still moving: 8 % more in the averaged iterations than before them.
    const step = caseResult(info, files((k) => (k > 600 ? 1.08 : 1)));
    expect(step.settling.drift).toBeGreaterThan(0.02);
    expect(step.settling.settled).toBe(false);
    // Fewer iterations than twice the averaged: the halves instead (here a step halfway through them).
    const short = caseResult(info, files((k) => (k > 250 ? 1.08 : 1), 300));
    expect(short.settling.averaged).toBe(200);
    expect(short.settling.drift).toBeGreaterThan(0.02);
    expect(short.settling.settled).toBe(false);
    expect(caseResult(info, files(() => 1, 300)).settling.settled).toBe(true);
  });

  it('a sweep becomes an aero v2 file the Aero panel reads: the car (body and wheels) and its own parts', () => {
    const results = [0, 5, 10].map((yaw) => {
      const info = caseAt(yaw);
      const fr = tunnelFrame(info.design, info.condition);
      const inTunnel = (car: P3) => fr.dir(car).map((x) => x * q) as P3;
      return caseResult(info, filesFor(info, {
        body: { F: inTunnel([0.01 * yaw, -0.2, -0.6 - 0.005 * yaw]), M: [0, 0, 0] },
        wing: { F: inTunnel([0, -0.5, -0.1]), M: [0, 0, 0] },
        wheel: { F: inTunnel([0, 0, -0.04]), M: [0, 0, 0] },
      }));
    });
    const { file, unsettled } = aeroFileFromResults(results, ref, { name: 'Test car, OpenFOAM' });
    expect(unsettled).toEqual([]);
    const errors: string[] = [], warnings: string[] = [];
    const six = readAero6(JSON.parse(JSON.stringify(file)), errors, warnings);
    expect(errors).toEqual([]);
    expect(six.symmetric).toBe(true);
    expect(six.parts.map((p) => p.name)).toEqual(['rear wing']);
    const at = lookupSix(six.body!, { rhF: 300, rhR: 300, yaw: 5, roll: 0, speed: 30 }, true, { rhF: 300, rhR: 300 });
    expect(at.six.CdA).toBeCloseTo(0.6 + 0.025 + 0.16, 3);
    expect(at.six.CsA).toBeCloseTo(0.05, 3);
    // The other side, mirrored.
    expect(lookupSix(six.body!, { rhF: 300, rhR: 300, yaw: -5, roll: 0, speed: 30 }, true, { rhF: 300, rhR: 300 }).six.CsA).toBeCloseTo(-0.05, 3);
    // Wheels as their own parts if asked.
    const own = aeroFileFromResults(results, ref, { name: 'x', wheelsAsParts: true }).file as { parts: { name: string }[] };
    expect(own.parts.map((p) => p.name)).toEqual(['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR', 'rear wing']);
  });

  it('progress from simpleFoam’s log: the iteration, the residuals, the end, an error', () => {
    const log = ['Time = 41', '', 'smoothSolver:  Solving for Ux, Initial residual = 0.00213, Final residual = 0.0001, No Iterations 2',
      'GAMG:  Solving for p, Initial residual = 0.0412, Final residual = 0.0003, No Iterations 4', 'Time = 42', 'smoothSolver:  Solving for k, Initial residual = 0.0011, Final residual = 1e-5, No Iterations 1'].join('\n');
    expect(solverProgress(log)).toMatchObject({ iteration: 42, residuals: { Ux: 0.00213, p: 0.0412, k: 0.0011 }, finished: false, converged: false });
    expect(solverProgress(log + '\n\nSIMPLE solution converged in 812 iterations\n\nEnd\n')).toMatchObject({ converged: true, finished: true });
    expect(solverProgress('--> FOAM FATAL ERROR: (openfoam-2512)\n\n    cannot find patch wheel_FL\n\n    From ...').error).toMatch(/cannot find patch wheel_FL/);
  });
});
