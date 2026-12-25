/**
 * Round 30, A1: aero version 2 — six components at a reference point, sampled over the conditions a CFD sweep (or a
 * wind tunnel) ran: front and rear ride height, yaw, roll and speed (docs/MATH.md § Aerodynamics, version 2).
 *
 * The car's frame (as the app's body): x to the car's LEFT, y UP, z FORWARD; mm. A reference point is given with
 * y above the ground at the design ride height and z forward of the front axle (the rear axle at −wheelbase).
 * Components (coefficient areas: force = q·area, moment = q·area·length; q = ½ρV²), in the car's axes:
 *   CdA       drag, m²            + = rearward (along −z)
 *   CsA       side force, m²      + = toward the car's left (+x)
 *   ClA       lift, m²            + = up (− = downforce)
 *   CmRollA   roll moment, m³     about the forward axis: + lifts the left side
 *   CmPitchA  pitch moment, m³    about the leftward axis: + = nose down
 *   CmYawA    yaw moment, m³      about the up axis: + turns the nose left
 * Conditions: rhF, rhR (mm, absolute above the ground at the axle, or the change from the design ride height as the
 * file says), yaw (°, the car's motion turned to its left of its heading: the air meets it from the left front; = the
 * sideslip), roll (°, + = the left side up), speed (m/s). A condition a sample leaves out is the design's (0 change,
 * level, straight); one the whole file leaves out doesn't vary.
 */

export const AERO_COMPONENTS = ['CdA', 'CsA', 'ClA', 'CmRollA', 'CmPitchA', 'CmYawA'] as const;
export type AeroComponent = (typeof AERO_COMPONENTS)[number];
export type AeroSix = Record<AeroComponent, number>;
export const AERO_CONDITIONS = ['rhF', 'rhR', 'yaw', 'roll', 'speed'] as const;
export type AeroConditionKey = (typeof AERO_CONDITIONS)[number];
export type AeroCondition = Record<AeroConditionKey, number>;
/** How each condition reads in a sentence. */
export const AERO_CONDITION_NAMES: Record<string, string> = { rhF: 'front ride height', rhR: 'rear ride height', yaw: 'yaw', roll: 'roll', speed: 'speed' };

export interface AeroSample extends AeroSix { at: Partial<AeroCondition> }

/** A body's (or a part's) samples about its reference point. */
export interface AeroTable {
  /** mm: x left, y above the ground at the design ride height, z forward of the front axle. */
  ref: { x: number; y: number; z: number };
  samples: AeroSample[];
}

export interface AeroPart6 { name: string; table: AeroTable }

/** Version 2: the car (the body less its parts) and its parts, each its own six components. */
export interface Aero6 {
  body: AeroTable | null;
  parts: AeroPart6[];
  /** A sweep run on one side only (yaw, roll ≥ 0) mirrored to the other (side force, roll and yaw moments change sign). */
  symmetric: boolean;
}

export const ZERO_SIX: AeroSix = { CdA: 0, CsA: 0, ClA: 0, CmRollA: 0, CmPitchA: 0, CmYawA: 0 };
/** The design's condition for a condition a sample leaves out (ride heights: no change; speed: none given). */
const DEFAULT_AT: AeroCondition = { rhF: 0, rhR: 0, yaw: 0, roll: 0, speed: 0 };
/** The components a mirror image changes the sign of. */
const LATERAL: AeroComponent[] = ['CsA', 'CmRollA', 'CmYawA'];

export interface AeroLookup { six: AeroSix; outside: AeroConditionKey[]; mirrored: boolean }

/** What a table's samples vary over, and each such condition's range. */
export function tableAxes(t: AeroTable, rideDefault: { rhF: number; rhR: number } = { rhF: 0, rhR: 0 }): { key: AeroConditionKey; lo: number; hi: number; values: number[] }[] {
  const out: { key: AeroConditionKey; lo: number; hi: number; values: number[] }[] = [];
  for (const key of AERO_CONDITIONS) {
    const vals = [...new Set(t.samples.map((s) => valueAt(s, key, rideDefault)))].sort((a, b) => a - b);
    if (vals.length > 1) out.push({ key, lo: vals[0]!, hi: vals.at(-1)!, values: vals });
  }
  return out;
}

const valueAt = (s: AeroSample, key: AeroConditionKey, rideDefault: { rhF: number; rhR: number }) =>
  s.at[key] ?? (key === 'rhF' ? rideDefault.rhF : key === 'rhR' ? rideDefault.rhR : DEFAULT_AT[key]);

/**
 * The six components at a condition: between samples on a full grid of what they vary, multilinear (exact at the
 * samples); between scattered samples, a local linear fit to the nearest (each condition scaled by the samples' own
 * range). Beyond the samples held at their edge (`outside` says which conditions). A one-sided sweep (`symmetric`)
 * answers the other side as its mirror.
 */
export function lookupSix(t: AeroTable, q: AeroCondition, symmetric: boolean, rideDefault: { rhF: number; rhR: number } = { rhF: 0, rhR: 0 }): AeroLookup {
  if (!t.samples.length) return { six: { ...ZERO_SIX }, outside: [], mirrored: false };
  const axes = tableAxes(t, rideDefault);
  let c = { ...q }, mirrored = false;
  if (symmetric) {
    const yawAx = axes.find((a) => a.key === 'yaw'), rollAx = axes.find((a) => a.key === 'roll');
    const yawOneSide = !!yawAx && yawAx.lo >= 0, rollOneSide = !!rollAx && rollAx.lo >= 0;
    // The mirror image of (yaw, roll) is (−yaw, −roll): taken when it lands on the side the sweep ran.
    if ((yawOneSide && c.yaw < 0) || (!yawAx && rollOneSide && c.roll < 0) || (yawAx && !yawOneSide && rollOneSide && c.roll < 0 && Math.abs(c.yaw) < 1e-9)) {
      c = { ...c, yaw: -c.yaw, roll: -c.roll };
      mirrored = true;
    }
  }
  const outside: AeroConditionKey[] = [];
  const x = axes.map((a) => {
    const v = c[a.key];
    if (v < a.lo - 1e-9 || v > a.hi + 1e-9) outside.push(a.key);
    return Math.min(a.hi, Math.max(a.lo, v));
  });
  let six: AeroSix;
  if (!axes.length) six = { ...t.samples[0]! };
  else if (isGrid(t, axes, rideDefault)) six = multilinear(t, axes, x, rideDefault);
  else six = localLinear(t, axes, x, rideDefault);
  const out: AeroSix = { CdA: six.CdA, CsA: six.CsA, ClA: six.ClA, CmRollA: six.CmRollA, CmPitchA: six.CmPitchA, CmYawA: six.CmYawA };
  if (mirrored) for (const k of LATERAL) out[k] = -out[k];
  return { six: out, outside, mirrored };
}

function isGrid(t: AeroTable, axes: ReturnType<typeof tableAxes>, rd: { rhF: number; rhR: number }): boolean {
  const n = axes.reduce((p, a) => p * a.values.length, 1);
  if (n !== t.samples.length || n > 100000) return false;
  const seen = new Set(t.samples.map((s) => axes.map((a) => valueAt(s, a.key, rd)).join('|')));
  return seen.size === n;
}

function multilinear(t: AeroTable, axes: ReturnType<typeof tableAxes>, x: number[], rd: { rhF: number; rhR: number }): AeroSix {
  const key = (s: AeroSample) => axes.map((a) => valueAt(s, a.key, rd)).join('|');
  const byKey = new Map(t.samples.map((s) => [key(s), s] as const));
  // Each axis: the two grid values around x and the weight of the upper one.
  const brackets = axes.map((a, i) => {
    const v = a.values;
    let j = 0;
    while (j < v.length - 2 && x[i]! > v[j + 1]!) j++;
    const f = (x[i]! - v[j]!) / ((v[j + 1]! - v[j]!) || 1);
    return { lo: v[j]!, hi: v[j + 1]!, f: Math.min(1, Math.max(0, f)) };
  });
  const out: AeroSix = { ...ZERO_SIX };
  for (let m = 0; m < 1 << axes.length; m++) {
    let w = 1;
    const parts: number[] = [];
    for (let i = 0; i < axes.length; i++) {
      const up = (m >> i) & 1, b = brackets[i]!;
      w *= up ? b.f : 1 - b.f;
      parts.push(up ? b.hi : b.lo);
    }
    if (w === 0) continue;
    const s = byKey.get(parts.join('|'))!;
    for (const k of AERO_COMPONENTS) out[k] += w * s[k];
  }
  return out;
}

/** A linear fit (weighted by nearness) to the nearest samples, the condition scaled by each axis's range. */
function localLinear(t: AeroTable, axes: ReturnType<typeof tableAxes>, x: number[], rd: { rhF: number; rhR: number }): AeroSix {
  const d = axes.length;
  const scale = axes.map((a) => a.hi - a.lo || 1);
  const pts = t.samples.map((s) => ({ s, u: axes.map((a, i) => (valueAt(s, a.key, rd) - x[i]!) / scale[i]!) }));
  for (const p of pts) if (p.u.every((v) => Math.abs(v) < 1e-12)) return { ...p.s };
  pts.sort((a, b) => dist2(a.u) - dist2(b.u));
  const near = pts.slice(0, Math.min(pts.length, Math.max(2 * d + 2, d + 1)));
  // Weighted least squares for value ≈ c0 + Σ g_i u_i (u from the query): c0 is the value at the query.
  const n = d + 1;
  const A = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const B = AERO_COMPONENTS.map(() => new Array<number>(n).fill(0));
  for (const p of near) {
    const w = 1 / (dist2(p.u) + 1e-9);
    const row = [1, ...p.u];
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n; b++) A[a]![b]! += w * row[a]! * row[b]!;
      AERO_COMPONENTS.forEach((k, ci) => { B[ci]![a]! += w * row[a]! * p.s[k]; });
    }
  }
  // (A small ridge on the slopes: too few samples, or all on a line, still give the nearest's weighted mean.)
  for (let a = 1; a < n; a++) A[a]![a]! += 1e-9 * (A[0]![0]! || 1);
  const out: AeroSix = { ...ZERO_SIX };
  AERO_COMPONENTS.forEach((k, ci) => { out[k] = solve(A.map((r) => [...r]), [...B[ci]!])[0]!; });
  return out;
}

const dist2 = (u: number[]) => u.reduce((s, v) => s + v * v, 0);

function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[p]![c]!)) p = r;
    [A[c], A[p]] = [A[p]!, A[c]!];
    [b[c], b[p]] = [b[p]!, b[c]!];
    const piv = A[c]![c]! || 1e-30;
    for (let r = c + 1; r < n; r++) {
      const f = A[r]![c]! / piv;
      if (!f) continue;
      for (let k = c; k < n; k++) A[r]![k]! -= f * A[c]![k]!;
      b[r]! -= f * b[c]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r]!;
    for (let k = r + 1; k < n; k++) s -= A[r]![k]! * x[k]!;
    x[r] = s / (A[r]![r]! || 1e-30);
  }
  return x;
}

// ── Reading ────────────────────────────────────────────────────────────────────────────────────────────────────
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const pickKey = (o: Record<string, unknown>, k: string) => {
  for (const key of Object.keys(o)) if (key.toLowerCase() === k.toLowerCase()) return o[key];
  return undefined;
};

function readRef(v: unknown, where: string, errors: string[]): AeroTable['ref'] {
  if (v === undefined) return { x: 0, y: 0, z: 0 };
  if (Array.isArray(v) && v.length === 3 && v.every((n) => num(n) !== undefined)) return { x: v[0] as number, y: v[1] as number, z: v[2] as number };
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const x = num(pickKey(o, 'x')), y = num(pickKey(o, 'y')), z = num(pickKey(o, 'z'));
    if (x !== undefined && y !== undefined && z !== undefined) return { x, y, z };
  }
  errors.push(`${where}: "ref" is { "x", "y", "z" } in mm (or [x, y, z]).`);
  return { x: 0, y: 0, z: 0 };
}

function readSamples(v: unknown, where: string, errors: string[], warnings: string[]): AeroSample[] {
  if (!Array.isArray(v)) { errors.push(`${where}: "samples" is a list of conditions with their components.`); return []; }
  const out: AeroSample[] = [];
  v.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') { errors.push(`${where}: sample ${i + 1} isn't an object.`); return; }
    const o = raw as Record<string, unknown>;
    const at: Partial<AeroCondition> = {};
    // (The conditions beside the components, or under "at".)
    const inner = pickKey(o, 'at');
    const atObj = inner && typeof inner === 'object' && !Array.isArray(inner) ? inner as Record<string, unknown> : null;
    for (const k of AERO_CONDITIONS) { const n = num(pickKey(o, k)) ?? (atObj ? num(pickKey(atObj, k)) : undefined); if (n !== undefined) at[k] = n; }
    const six = { ...ZERO_SIX };
    let any = false;
    for (const k of AERO_COMPONENTS) { const n = num(pickKey(o, k)); if (n !== undefined) { six[k] = n; any = true; } }
    if (!any) { errors.push(`${where}: sample ${i + 1} has none of ${AERO_COMPONENTS.join(', ')}.`); return; }
    if (at.speed !== undefined && at.speed <= 0) warnings.push(`${where}: sample ${i + 1}'s speed is ${at.speed} m/s.`);
    out.push({ ...six, at });
  });
  return out;
}

/** Duplicate conditions (the same condition twice): the later one kept, said. */
function dedupe(samples: AeroSample[], where: string, warnings: string[]): AeroSample[] {
  const by = new Map<string, AeroSample>();
  for (const s of samples) by.set(AERO_CONDITIONS.map((k) => s.at[k] ?? '').join('|'), s);
  if (by.size < samples.length) warnings.push(`${where}: ${samples.length - by.size} sample(s) repeat a condition: the later kept.`);
  return [...by.values()];
}

/** Read version 2's body and parts from a parsed JSON object. */
export function readAero6(o: Record<string, unknown>, errors: string[], warnings: string[]): Aero6 {
  const symmetric = pickKey(o, 'symmetric') !== false;
  const samplesRaw = pickKey(o, 'samples');
  const body = samplesRaw === undefined ? null : { ref: readRef(pickKey(o, 'ref'), 'The car', errors), samples: dedupe(readSamples(samplesRaw, 'The car', errors, warnings), 'The car', warnings) };
  const parts: AeroPart6[] = [];
  const partsRaw = pickKey(o, 'parts');
  if (partsRaw !== undefined) {
    if (!Array.isArray(partsRaw)) errors.push('"parts" is a list of { "name", "ref", "samples" }.');
    else partsRaw.forEach((p, i) => {
      if (!p || typeof p !== 'object') { errors.push(`Part ${i + 1} isn't an object.`); return; }
      const po = p as Record<string, unknown>;
      const name = typeof pickKey(po, 'name') === 'string' && (pickKey(po, 'name') as string).trim() ? (pickKey(po, 'name') as string).trim() : `Part ${i + 1}`;
      if (parts.some((x) => x.name.toLowerCase() === name.toLowerCase())) { errors.push(`Two parts are named “${name}”.`); return; }
      parts.push({ name, table: { ref: readRef(pickKey(po, 'ref'), name, errors), samples: dedupe(readSamples(pickKey(po, 'samples'), name, errors, warnings), name, warnings) } });
    });
  }
  if (!body && !parts.length) errors.push('Version 2 needs "samples" (the car) or "parts".');
  const tables = [...(body ? [{ name: 'The car', t: body }] : []), ...parts.map((p) => ({ name: p.name, t: p.table }))];
  for (const { name, t } of tables) if (!t.samples.length) errors.push(`${name} has no samples.`);
  return { body, parts, symmetric };
}

/**
 * CSV for version 2: a header naming the columns (the conditions rhF, rhR, yaw, roll, speed — any of them —, the
 * components, and optionally part, refX, refY, refZ), a row a sample. A row without a part is the car's.
 */
export function readAero6Csv(text: string, errors: string[], warnings: string[]): Aero6 | null {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#'));
  const cells = (l: string) => l.split(/[,;\t]/).map((c) => c.trim());
  const head = cells(lines[0] ?? '').map((h) => h.toLowerCase());
  const col = (k: string) => head.indexOf(k.toLowerCase());
  // (Version 2 by a column only it has: version 1's are rhF, rhR, CdA, ClAf, ClAr.)
  const only2 = ['csa', 'cla', 'cmrolla', 'cmpitcha', 'cmyawa', 'yaw', 'roll', 'speed', 'part'];
  if (!only2.some((k) => col(k) >= 0) || ['claf', 'clar'].some((k) => col(k) >= 0)) return null;
  const iPart = col('part'), refCols = ['refx', 'refy', 'refz'].map(col);
  const tables = new Map<string, AeroTable>();
  lines.slice(1).forEach((l, i) => {
    const c = cells(l);
    const name = iPart >= 0 && c[iPart] ? c[iPart]! : '';
    const at: Partial<AeroCondition> = {};
    for (const k of AERO_CONDITIONS) { const j = col(k); if (j >= 0 && c[j] !== '' && Number.isFinite(Number(c[j]))) at[k] = Number(c[j]); }
    const six = { ...ZERO_SIX };
    for (const k of AERO_COMPONENTS) { const j = col(k); if (j >= 0 && c[j] !== '' && Number.isFinite(Number(c[j]))) six[k] = Number(c[j]); }
    let t = tables.get(name);
    if (!t) {
      const r = refCols.map((j) => (j >= 0 ? Number(c[j]) : 0));
      if (r.some((v) => !Number.isFinite(v))) { errors.push(`Row ${i + 2}: refX, refY, refZ must be numbers (mm).`); return; }
      t = { ref: { x: r[0]!, y: r[1]!, z: r[2]! }, samples: [] };
      tables.set(name, t);
    }
    t.samples.push({ ...six, at });
  });
  const body = tables.get('') ?? null;
  const parts = [...tables.entries()].filter(([n]) => n).map(([name, table]) => ({ name, table: { ...table, samples: dedupe(table.samples, name, warnings) } }));
  if (body) body.samples = dedupe(body.samples, 'The car', warnings);
  if (!body && !parts.length) { errors.push('The CSV has no rows.'); return null; }
  return { body, parts, symmetric: true };
}

/** What a file's version 2 covers, in words (for the import note): its samples and what they vary over. */
export function describeAero6(a: Aero6): string {
  const one = (name: string, t: AeroTable) => {
    const ax = tableAxes(t).map((x) => `${x.key} ${x.lo}…${x.hi}`);
    return `${name}: ${t.samples.length} sample${t.samples.length === 1 ? '' : 's'}${ax.length ? ` over ${ax.join(', ')}` : ' (constant)'}`;
  };
  return [...(a.body ? [one('the car', a.body)] : []), ...a.parts.map((p) => one(p.name, p.table))].join('; ');
}
