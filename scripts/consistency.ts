// Round 43: how consistent the tests are, before the map (round 44). A car's suspension point is moved in fine steps and
// every test driven at each step; each lap-time curve is then split into its smooth trend and what is left.
//
//   npx tsx scripts/consistency.ts make drives.jsonl --cars default,supercar --tests "Autocross (simple),Hills" [--step 0.5] [--span 10] [--moves frontLcaHeight,...]
//   cargo run --release --manifest-path sim/Cargo.toml --example sweep -- drives.jsonl 12 > results.jsonl
//   npx tsx scripts/consistency.ts look results.jsonl [--half 2.5]
//
// `make` builds each drive as a test run in the app builds it (buildVehicleProblem, segmentSpec, the run's options); a
// car is `default`, a car profile's id, or a project file (.json). `look`: the trend at each point is a quadratic fitted
// to its neighbours within ±half mm (the point itself left out); the noise floor is the median absolute residual × 1.4826;
// a jump is a residual past 4 floors and past 2 ms, and for the biggest the segment whose time changed most and the plan
// choices that changed there are said.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const opt = (name: string, d: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1]! : d; };

type P = { x: number; y: number; z: number };
/** What is moved (mm): a point's coordinate on one corner design (FL for the front, RL for the rear; the other side with it). */
export const MOVES: Record<string, { root: string; pts: string[]; axis: 'x' | 'y' | 'z'; what: string }> = {
  frontLcaHeight: { root: 'FL', pts: ['lca.fwd', 'lca.aft'], axis: 'y', what: 'the front lower arm\'s inner pivots up (the roll centre)' },
  frontTieRodHeight: { root: 'FL', pts: ['tieRod.inner'], axis: 'y', what: 'the front tie rod\'s inner end up (bump steer)' },
  rearUcaFwdHeight: { root: 'RL', pts: ['uca.fwd'], axis: 'y', what: 'the rear upper arm\'s front pivot up (anti-squat)' },
  frontUcaOutZ: { root: 'FL', pts: ['uca.out'], axis: 'z', what: 'the front upper ball joint forward or back (caster)' },
};

async function make(out: string) {
  const { readFileSync: read } = await import('node:fs');
  const { useEngine } = await import('../src/sim/engine');
  useEngine(new WebAssembly.Module(read(new URL('../src/sim/sim.wasm', import.meta.url))));
  const { defaultDesign, useApp } = await import('../src/app/store');
  const { buildVehicleProblem } = await import('../src/app/optimizer');
  const { TEST_PRESETS, segmentSpec, planOption, driverSpeedOf } = await import('../src/app/tests');
  const { carProfileDesign } = await import('../src/app/carProfiles');
  const { importProject } = await import('../src/app/project');
  const step = Number(opt('step', '0.5')), span = Number(opt('span', '10'));
  const stateOf = (car: string) => ({
    ...useApp.getState(), ...defaultDesign(),
    ...(car === 'default' ? {} : car.endsWith('.json') ? importProject(JSON.parse(read(car, 'utf8'))).design : carProfileDesign(car)),
  });
  const tests = TEST_PRESETS.map((p, i) => ({ ...p.make(), id: `q${i}` }));
  const lines: string[] = [];
  for (const car of opt('cars', 'default').split(',')) {
    const { problem } = buildVehicleProblem(stateOf(car) as never);
    const roots = (problem as unknown as { roots: Record<string, string> }).roots;
    for (const name of opt('tests', 'Autocross (simple)').split(',')) {
      const t = tests.find((x) => x.name === name);
      if (!t) throw new Error(`No test "${name}" (${tests.map((x) => x.name).join(', ')})`);
      const segments = t.segments.map((sg) => segmentSpec(sg, t));
      const opts = { onFail: t.onFail, speedLimits: true, ride: t.ride !== false, handling: t.ride !== false && t.handling !== false, driverSpeed: driverSpeedOf(t), ...planOption(t) };
      for (const v of opt('moves', Object.keys(MOVES).join(',')).split(',')) {
        const m = MOVES[v]!;
        if (roots[m.root] !== m.root) continue; // (its corners share another's design: not its own to move)
        for (let k = -span; k <= span + 1e-9; k += step) {
          const d = Math.round(k * 1000) / 1000;
          const p = structuredClone(problem) as unknown as { designs: Record<string, { geometry: Record<string, Record<string, P>> } | undefined> };
          const g = p.designs[m.root]!.geometry;
          for (const path of m.pts) { const [a, b] = path.split('.') as [string, string]; g[a]![b] = { ...g[a]![b]!, [m.axis]: g[a]![b]![m.axis] + d }; }
          lines.push(JSON.stringify({ id: `${car.split(/[\\/]/).pop()}|${name}|${v}|${d}`, name: 'test', args: JSON.stringify({ problem: p, segments, opts }) }));
        }
      }
    }
  }
  writeFileSync(out, lines.join('\n') + '\n');
  console.log(`${lines.length} drives in ${out}`);
}

type Row = { id: string; time?: number; passed?: boolean; segs?: (number | null)[]; plan?: Record<string, unknown>[]; line?: unknown; ended?: unknown };
/** The quadratic through (xs, ys) by least squares, at x0 (the mean when there are too few). */
export function quadAt(xs: number[], ys: number[], x0: number): number {
  const n = xs.length;
  if (n < 4) return ys.reduce((a, b) => a + b, 0) / n;
  const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], T = [0, 0, 0];
  xs.forEach((x, i) => { const u = x - x0, v = [1, u, u * u]; for (let a = 0; a < 3; a++) { T[a]! += v[a]! * ys[i]!; for (let b = 0; b < 3; b++) S[a]![b]! += v[a]! * v[b]!; } });
  for (let i = 0; i < 3; i++) {
    let p = i; for (let k = i + 1; k < 3; k++) if (Math.abs(S[k]![i]!) > Math.abs(S[p]![i]!)) p = k;
    [S[i], S[p]] = [S[p]!, S[i]!]; [T[i], T[p]] = [T[p]!, T[i]!];
    if (Math.abs(S[i]![i]!) < 1e-12) return ys.reduce((a, b) => a + b, 0) / n;
    for (let k = i + 1; k < 3; k++) { const f = S[k]![i]! / S[i]![i]!; for (let j = i; j < 3; j++) S[k]![j]! -= f * S[i]![j]!; T[k]! -= f * T[i]!; }
  }
  const c = [0, 0, 0];
  for (let i = 2; i >= 0; i--) { let s = T[i]!; for (let j = i + 1; j < 3; j++) s -= S[i]![j]! * c[j]!; c[i] = s / S[i]![i]!; }
  return c[0]!;
}
/** A curve's residuals against its local trend, its noise floor and its jumps (ms). */
export function split(xs: number[], ms: number[], half: number): { res: number[]; floor: number; jumps: number[] } {
  const res = xs.map((x, i) => {
    const nb = xs.map((xx, j) => [xx, ms[j]!] as const).filter(([xx], j) => j !== i && Math.abs(xx - x) <= half + 1e-9);
    return ms[i]! - quadAt(nb.map((p) => p[0]), nb.map((p) => p[1]), x);
  });
  const abs = res.map(Math.abs).sort((a, b) => a - b);
  const floor = (abs[Math.floor(abs.length / 2)] ?? 0) * 1.4826;
  return { res, floor, jumps: res.map((r, i) => (Math.abs(r) > Math.max(4 * floor, 2) ? i : -1)).filter((i) => i >= 0) };
}

function look(file: string) {
  const half = Number(opt('half', '2.5'));
  const rows = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Row);
  const by = new Map<string, { d: number; r: Row }[]>();
  for (const r of rows) { const [car, test, v, d] = r.id.split('|'); const k = `${car}|${test}|${v}`; by.set(k, [...(by.get(k) ?? []), { d: Number(d), r }]); }
  console.log(['car', 'test', 'moved', 'drives', 'failed', 'span ms', 'floor ms', 'jumps', 'biggest ms', 'where'].join('\t'));
  for (const [k, pts] of [...by].sort((a, b) => a[0].localeCompare(b[0]))) {
    pts.sort((a, b) => a.d - b.d);
    const ok = pts.filter((p) => typeof p.r.time === 'number');
    const failed = pts.filter((p) => !p.r.passed).length;
    if (ok.length < 5) { console.log(`${k.replaceAll('|', '\t')}\t${pts.length}\t${failed}\ttoo few timed`); continue; }
    const xs = ok.map((p) => p.d), ms = ok.map((p) => p.r.time! * 1000);
    const { res, floor, jumps } = split(xs, ms, half);
    let where = '', big = 0;
    if (jumps.length) {
      const i = jumps.reduce((b, j) => (Math.abs(res[j]!) > Math.abs(res[b]!) ? j : b), jumps[0]!);
      big = Math.abs(res[i]!);
      const j = i > 0 ? i - 1 : i + 1, a = ok[i]!.r, b = ok[j]!.r;
      const dif = (a.segs ?? []).map((x, s) => [Math.abs((x ?? 0) - (b.segs?.[s] ?? 0)) * 1000, s] as const).sort((p, q) => q[0] - p[0])[0];
      const seg = dif?.[1];
      const changed = seg === undefined ? [] : Object.keys(a.plan?.[seg] ?? {}).filter((key) => key !== 'planned' && JSON.stringify(a.plan![seg]![key]) !== JSON.stringify(b.plan?.[seg]?.[key]));
      where = `at ${xs[i]! >= 0 ? '+' : ''}${xs[i]!.toFixed(2)} mm: segment ${seg} (${dif?.[0].toFixed(0)} ms)${changed.length ? `, its ${changed.join(', ')} changed` : ''}${JSON.stringify(a.line) !== JSON.stringify(b.line) ? ', the line check changed' : ''}`;
    }
    console.log([...k.split('|'), pts.length, failed, (Math.max(...ms) - Math.min(...ms)).toFixed(1), floor.toFixed(2), jumps.length, big.toFixed(1), where].join('\t'));
  }
}

const [cmd, file] = args;
// (Only when run as the script: the tests import its helpers.)
const asScript = !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (!asScript) { /* imported */ } else if (cmd === 'make' && file) await make(file);
else if (cmd === 'look' && file) look(file);
else if (asScript) console.log('npx tsx scripts/consistency.ts make drives.jsonl --cars … --tests … | look results.jsonl');
