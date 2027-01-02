// Round 45: the learned lap model, measured against real drives before the driving search uses it.
//
//   npx tsx scripts/lapModel.ts make drives.jsonl --car supercar --test "Autocross (simple)" [--n 480] [--sigmas 0.02,0.05,0.1] [--seed 1]
//   cargo run --release --manifest-path sim/Cargo.toml --example sweep -- drives.jsonl 12 > results.jsonl
//   npx tsx scripts/lapModel.ts look results.jsonl drives.z.json [--pool 36] [--pick 12]
//
// `make` makes designs around a car as the driving search makes its near tries (`searchCandidates`: a few of the free
// coordinates moved at once, mirrored pairs) at a few step sizes, and builds each drive as the app does (the design set
// through `vehicleOptimizedPatch`, then `buildVehicleProblem`). It writes the drives and, beside them, each design's
// coordinates as the model sees them (z: from the car's own, in shares of the ranges).
//
// `look` fits the models on some drives and predicts the rest: the rank correlation and the error, for a few numbers of
// drives to learn from; then the question the search asks: from a pool of tries (--pool), drive only the --pick the model
// thinks quickest; is the quickest of those quicker than the quickest of --pick picked at random, and how often is the
// pool's quickest among them?
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const opt = (name: string, d: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1]! : d; };

async function make(out: string) {
  const { useEngine } = await import('../src/sim/engine');
  useEngine(new WebAssembly.Module(readFileSync(new URL('../src/sim/sim.wasm', import.meta.url))));
  const { defaultDesign, useApp, vehicleOptimizedPatch } = await import('../src/app/store');
  const { buildVehicleProblem, vehUpdatesOf } = await import('../src/app/optimizer');
  const { vehicleBounds } = await import('../src/core/optimize/vehicle');
  const { searchCandidates } = await import('../src/core/optimize/driveSearch');
  const { rng } = await import('../src/core/optimize/search');
  const { designCharacteristics, HELD_KINDS } = await import('../src/core/optimize/characteristicMoves');
  const { TEST_PRESETS, segmentSpec, planOption, driverSpeedOf } = await import('../src/app/tests');
  const { carProfileDesign } = await import('../src/app/carProfiles');
  const { importProject } = await import('../src/app/project');
  const car = opt('car', 'default'), n = Number(opt('n', '480')), sigmas = opt('sigmas', '0.02,0.05,0.1').split(',').map(Number);
  const s = {
    ...useApp.getState(), ...defaultDesign(),
    ...(car === 'default' ? {} : car.endsWith('.json') ? importProject(JSON.parse(readFileSync(car, 'utf8'))).design : carProfileDesign(car)),
  } as never;
  const t = TEST_PRESETS.map((p, i) => ({ ...p.make(), id: `q${i}` })).find((x) => x.name === opt('test', 'Autocross (simple)'));
  if (!t) throw new Error('No such test');
  const segments = t.segments.map((sg) => segmentSpec(sg, t));
  const opts = { onFail: t.onFail, speedLimits: true, ride: t.ride !== false, handling: t.ride !== false && t.handling !== false, driverSpeed: driverSpeedOf(t), ...planOption(t) };
  const p = buildVehicleProblem(s).problem;
  const { x0, lo, hi } = vehicleBounds(p);
  const scale = p.variables.map((v) => Math.abs(v.hi - v.lo));
  const rand = rng(Number(opt('seed', '1')));
  const lines: string[] = [], zs: Record<string, number[]> = {}, chars: Record<string, number[]> = {};
  const travel = { droop: p.droop, bump: p.bump };
  const push = (id: string, c: number[]) => {
    const st = { ...(s as object), ...vehicleOptimizedPatch(s, vehUpdatesOf(p, p.variables, c)) } as never;
    const built = buildVehicleProblem(st).problem;
    lines.push(JSON.stringify({ id, name: 'test', args: JSON.stringify({ problem: built, segments, opts }) }));
    // (Each design's characteristics, every kind, the roots in order: the model's other inputs.)
    chars[id] = Object.keys(built.designs).sort().flatMap((root) => {
      const c = designCharacteristics((built.designs as Record<string, { geometry: never }>)[root]!.geometry, travel, HELD_KINDS);
      return HELD_KINDS.map((k) => c?.[k] ?? NaN);
    });
    zs[id] = c.map((v, i) => (scale[i]! > 0 ? (v - x0[i]!) / scale[i]! : 0));
  };
  push('c|0', x0);
  sigmas.forEach((sg, k) => searchCandidates(x0, lo, hi, scale, sg, Math.round(n / sigmas.length), { rand }).forEach((c, j) => push(`s${sg}|${k}.${j}`, c)));
  writeFileSync(out, lines.join('\n') + '\n');
  writeFileSync(out.replace(/\.jsonl$/, '') + '.z.json', JSON.stringify({ free: scale.filter((v, i) => v > 0 && hi[i]! > lo[i]!).length, names: p.variables.map((v) => `${v.root ?? ''}.${v.point}.${v.axis}`), zs, chars }));
  console.log(`${lines.length} drives in ${out}; ${p.variables.length} coordinates`);
}

async function look(results: string, zfile: string) {
  const { fitQuadratic, fitKernel, rankCorrelation, rankTries } = await import('../src/core/optimize/lapModel');
  const { rng } = await import('../src/core/optimize/search');
  const file = JSON.parse(readFileSync(zfile, 'utf8')) as { zs: Record<string, number[]>; chars?: Record<string, number[]> };
  // --feat: the coordinates (z), the characteristics (each over its spread in the drives), or both.
  const feat = opt('feat', 'z');
  const ids = Object.keys(file.zs), ch = file.chars ?? {};
  const nc = ch[ids[0]!]?.length ?? 0;
  const keep = Array.from({ length: nc }, (_, k) => k).filter((k) => ids.every((id) => Number.isFinite(ch[id]![k]!)));
  const mean = keep.map((k) => ids.reduce((a, id) => a + ch[id]![k]!, 0) / ids.length);
  const sdv = keep.map((k, j) => Math.sqrt(ids.reduce((a, id) => a + (ch[id]![k]! - mean[j]!) ** 2, 0) / ids.length));
  const cz = (id: string) => keep.map((k, j) => (sdv[j]! > 1e-12 ? (ch[id]![k]! - mean[j]!) / sdv[j]! / 10 : 0));
  const zs: Record<string, number[]> = Object.fromEntries(ids.map((id) => [id, feat === 'chars' ? cz(id) : feat === 'both' ? [...file.zs[id]!, ...cz(id)] : file.zs[id]!]));
  console.log(`inputs: ${feat} (${zs[ids[0]!]!.length})`);
  const rows = readFileSync(results, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { id: string; time?: number; passed?: boolean; fails?: string[] });
  const all = rows.filter((r) => Number.isFinite(r.time) && zs[r.id]);
  const fails = new Map<string, number>();
  for (const r of all) if (!r.passed) for (const f of r.fails ?? ['?']) fails.set(f, (fails.get(f) ?? 0) + 1);
  console.log(`${rows.length} drives, ${all.length} with a time, ${all.filter((r) => r.passed).length} passed; lap ${Math.min(...all.map((r) => r.time!)).toFixed(3)}–${Math.max(...all.map((r) => r.time!)).toFixed(3)} s; failed: ${[...fails].map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`);
  const rand = rng(7), shuffle = <T,>(a: T[]) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [b[i], b[j]] = [b[j]!, b[i]!]; } return b; };
  const pool = Number(opt('pool', '36')), pick = Number(opt('pick', '12'));
  const quickest = (xs: typeof all) => Math.min(...xs.filter((x) => x.passed).map((x) => x.time!));
  for (const N of [24, 48, 96, 192].filter((k) => k + pool <= all.length)) {
    for (const [kind, fit] of [['quadratic', fitQuadratic], ['kernel', fitKernel]] as const) {
      let rc = 0, rm = 0, gain = 0, gains = 0, hit = 0, reps = 0, failsM = 0, failsR = 0, ms = 0;
      const R = 12;
      for (let r = 0; r < R; r++) {
        const sh = shuffle(all), train = sh.slice(0, N), test = sh.slice(N);
        const t0 = performance.now();
        const m = fit(train.map((x) => zs[x.id]!), train.map((x) => x.time!));
        const pm = train.some((x) => !x.passed) ? fit(train.map((x) => zs[x.id]!), train.map((x) => (x.passed ? 1 : 0))) : null;
        ms += performance.now() - t0;
        if (!m) continue;
        const pr = test.map((x) => m.predict(zs[x.id]!)), tr = test.map((x) => x.time!);
        rc += rankCorrelation(pr, tr);
        rm += Math.sqrt(pr.reduce((s, v, i) => s + (v - tr[i]!) ** 2, 0) / pr.length);
        for (let k = 0; k + pool <= test.length; k += pool) {
          const P = test.slice(k, k + pool);
          const order = rankTries(P.map((x) => zs[x.id]!), m, pm);
          const byModel = order.slice(0, pick).map((i) => P[i]!), byChance = P.slice(0, pick);
          failsM += byModel.filter((x) => !x.passed).length; failsR += byChance.filter((x) => !x.passed).length;
          const bm = quickest(byModel), br = quickest(byChance), bp = quickest(P);
          if (Number.isFinite(bm) && Number.isFinite(br)) { gain += br - bm; gains++; }
          if (Number.isFinite(bp) && bm === bp) hit++;
          reps++;
        }
      }
      console.log(`${kind.padEnd(9)} learn ${String(N).padStart(3)}: rank corr ${(rc / R).toFixed(2)}, error ${(1000 * rm / R).toFixed(1)} ms; picking ${pick} of ${pool}: quickest passing ${(1000 * gain / Math.max(1, gains)).toFixed(1)} ms quicker than random, the pool's quickest passing among them ${(100 * hit / Math.max(1, reps)).toFixed(0)} % (random ${(100 * pick / pool).toFixed(0)} %), failing ${(100 * failsM / Math.max(1, reps * pick)).toFixed(0)} % (random ${(100 * failsR / Math.max(1, reps * pick)).toFixed(0)} %) · ${(ms / R).toFixed(0)} ms to learn`);
    }
  }
  const sd = (v: number[]) => { const m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length); };
  console.log(`spread of the laps: ${(1000 * sd(all.map((r) => r.time!))).toFixed(1)} ms`);
}

/**
 * Round 46: the screening drives. Each drive of `file` driven instead with one plan and no driver's search (`ladder: false`),
 * the plan the centre design's full drive ended with (from `centre`, the runner's output for it): its line, its grip
 * targets, as the search's round would hold them for small moves.
 */
async function screen(file: string, centre: string, out: string) {
  const { CREST_KEEPS } = await import('../src/core/tests/run');
  const c = readFileSync(centre, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { id: string; plan?: Record<string, unknown>[] }).find((r) => r.id === 'c|0');
  if (!c?.plan) throw new Error('No centre drive (c|0) in ' + centre);
  const start = c.plan.map((s) => (s.grip === null || s.grip === undefined ? null : {
    shape: s.approach ?? 'plan', target: s.grip, ...(s.capped ? { capped: true } : {}), ...(s.pushFrom ? { from: s.pushFrom } : {}),
    ...(s.level ? { lineLevel: s.level } : {}), ...(s.variant !== null && s.variant !== undefined ? { lineVariant: s.variant } : {}),
    ...(s.wider ? { wider: true } : {}), ...(typeof s.corner === 'number' && s.corner < 1 ? { corner: s.corner } : {}),
    ...(s.crest ? { crest: (CREST_KEEPS as readonly unknown[]).indexOf(s.crest) + 1 } : {}),
  }));
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => {
    const d = JSON.parse(l) as { id: string; name: string; args: string };
    const a = JSON.parse(d.args) as { opts: { plan?: Record<string, unknown> } };
    if (a.opts.plan) a.opts.plan = { ...a.opts.plan, ladder: false, start };
    return JSON.stringify({ ...d, args: JSON.stringify(a) });
  });
  writeFileSync(out, lines.join('\n') + '\n');
  console.log(`${lines.length} screening drives in ${out}; the plan: ${JSON.stringify(start)}`);
}

/** Round 46: the screening drives against the full ones: the same designs ranked alike, how much quicker, and the search's question. */
async function compare(full: string, quick: string) {
  const { rankCorrelation } = await import('../src/core/optimize/lapModel');
  type R = { id: string; time?: number; passed?: boolean; ms: number };
  const read = (f: string) => new Map(readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as R).map((r) => [r.id, r]));
  const F = read(full), Q = read(quick);
  const both = [...F.keys()].filter((id) => Number.isFinite(F.get(id)!.time) && Number.isFinite(Q.get(id)?.time));
  const ft = both.map((id) => F.get(id)!.time!), qt = both.map((id) => Q.get(id)!.time!);
  const fms = both.reduce((a, id) => a + F.get(id)!.ms, 0), qms = both.reduce((a, id) => a + Q.get(id)!.ms, 0);
  const agree = both.filter((id) => F.get(id)!.passed === Q.get(id)!.passed).length;
  console.log(`${both.length} designs: rank correlation ${rankCorrelation(ft, qt).toFixed(2)}; the screen ${(fms / qms).toFixed(1)}× quicker (${(fms / both.length).toFixed(0)} → ${(qms / both.length).toFixed(0)} ms a drive); pass / fail alike ${(100 * agree / both.length).toFixed(0)} %`);
  const pool = Number(opt('pool', '36')), pick = Number(opt('pick', '12'));
  let hit = 0, reps = 0, gain = 0;
  for (let k = 0; k + pool <= both.length; k += pool) {
    const P = both.slice(k, k + pool), quickest = (xs: string[]) => Math.min(...xs.filter((id) => F.get(id)!.passed).map((id) => F.get(id)!.time!));
    const byScreen = [...P].sort((a, b) => Number(!Q.get(a)!.passed) - Number(!Q.get(b)!.passed) || Q.get(a)!.time! - Q.get(b)!.time!).slice(0, pick);
    if (quickest(byScreen) === quickest(P)) hit++;
    if (Number.isFinite(quickest(byScreen)) && Number.isFinite(quickest(P.slice(0, pick)))) gain += quickest(P.slice(0, pick)) - quickest(byScreen);
    reps++;
  }
  console.log(`picking ${pick} of ${pool} by the screen: the pool's quickest (full drive, passed) among them ${(100 * hit / Math.max(1, reps)).toFixed(0)} % (random ${(100 * pick / pool).toFixed(0)} %), quickest ${(1000 * gain / Math.max(1, reps)).toFixed(1)} ms quicker than random`);
}

const [cmd, file, second] = args;
const asScript = !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (!asScript) { /* imported */ } else if (cmd === 'make' && file) await make(file);
else if (cmd === 'look' && file && second) await look(file, second);
else if (cmd === 'screen' && file && second && args[3]) await screen(file, second, args[3]);
else if (cmd === 'compare' && file && second) await compare(file, second);
else console.log('npx tsx scripts/lapModel.ts make drives.jsonl --car … --test … | look results.jsonl drives.z.json');
