/**
 * Round 18, S3 (the user: "characteristics held: this is great … record the direction they moved and perhaps plot it
 * to see if there is a correlation"): moves of the driving search that change one characteristic of a design —
 * caster, roll center, camber gain… — and hold the others, from how each characteristic answers each coordinate (a
 * finite-difference Jacobian of one travel sweep per coordinate). Among the point moves that change only the chosen
 * one, the smallest (scaled by the coordinates' ranges): u = Jsᵀ (Js Jsᵀ + μ I)⁻¹ δ eᵢ. Held to first order: a move is
 * dropped when the linear model says it can't be (the chosen one reached less than half, or another moved by more
 * than a third of it).
 */
import { sampleCorner, withVariables, travelSamples, type Variable } from './corner';
import type { DoubleWishboneGeometry } from '../suspension/doubleWishbone';

/** The characteristics held (toe gain: the fitted toe slope, signed, where the bump-steer goal reports its worst deviation). */
export const HELD_KINDS = ['camberGain', 'toeGain', 'rollCenter', 'rcMigration', 'kpi', 'caster', 'scrubRadius', 'trail', 'antiAngle', 'trackChange'] as const;
export type HeldKind = (typeof HELD_KINDS)[number];
export const HELD_META: Record<HeldKind, { label: string; unit: string; steered?: true }> = {
  camberGain: { label: 'Camber gain', unit: '°/100 mm' },
  toeGain: { label: 'Toe gain (bump steer)', unit: '°/100 mm' },
  rollCenter: { label: 'Roll center height', unit: 'mm' },
  rcMigration: { label: 'Roll center migration', unit: 'mm/100 mm' },
  kpi: { label: 'KPI', unit: '°', steered: true },
  caster: { label: 'Caster', unit: '°', steered: true },
  scrubRadius: { label: 'Scrub radius', unit: 'mm', steered: true },
  trail: { label: 'Mechanical trail', unit: 'mm', steered: true },
  antiAngle: { label: 'Anti angle', unit: '°' },
  trackChange: { label: 'Track change', unit: 'mm/100 mm' },
};

const deg = (r: number) => (r * 180) / Math.PI;
const slope = (xs: number[], ys: number[], i0: number) => {
  let sxy = 0, sxx = 0;
  xs.forEach((x, i) => { sxy += x * (ys[i]! - ys[i0]!); sxx += x * x; });
  return sxx > 0 ? sxy / sxx : 0;
};

/** A design's characteristics (one sweep over the travel, 5 samples); null when its linkage can't be assembled. */
export function designCharacteristics(g: DoubleWishboneGeometry, travel: { droop: number; bump: number }, kinds: readonly HeldKind[] = HELD_KINDS): Partial<Record<HeldKind, number>> | null {
  const s = sampleCorner(g, { droop: -Math.abs(travel.droop), bump: Math.abs(travel.bump), samples: 5, goals: [] });
  if (!s) return null;
  const c0 = s.chars[s.i0]!;
  const out: Partial<Record<HeldKind, number>> = {};
  for (const k of kinds) {
    let v: number | null = null;
    switch (k) {
      case 'camberGain': v = 100 * deg(slope(s.travels, s.chars.map((c) => c.camber), s.i0)); break;
      case 'toeGain': v = 100 * deg(slope(s.travels, s.chars.map((c) => c.toe), s.i0)); break;
      case 'rollCenter': v = c0.rollCenterHeight; break;
      case 'rcMigration': { const rc = s.chars.map((c) => c.rollCenterHeight); v = rc.every((x) => x !== null) ? 100 * slope(s.travels, rc as number[], s.i0) : null; break; }
      case 'kpi': v = deg(c0.kpi); break;
      case 'caster': v = deg(c0.caster); break;
      case 'scrubRadius': v = c0.scrubRadius; break;
      case 'trail': v = c0.mechanicalTrail; break;
      case 'antiAngle': v = deg(c0.antiAngleContact); break;
      case 'trackChange': v = 100 * slope(s.travels, s.chars.map((c) => c.halfTrack), s.i0); break;
    }
    if (v !== null && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

/** How a design's characteristics answer its point coordinates: J[i][j] = ∂ kind i / ∂ x j (per mm). */
export interface DesignJacobian {
  kinds: HeldKind[];
  /** Indices (into the search's variables) of this design's point coordinates. */
  cols: number[];
  J: number[][];
  c0: Partial<Record<HeldKind, number>>;
}

/**
 * The Jacobian of a design about x (forward differences, `h` mm): `vars` the search's variables, `cols` those that are
 * this design's points (their `point` a hardpoint, not a setup value or a key dimension).
 */
export function designJacobian(g0: DoubleWishboneGeometry, vars: readonly Variable[], cols: number[], x: readonly number[], travel: { droop: number; bump: number }, kinds: readonly HeldKind[], h = 0.5): DesignJacobian | null {
  const sub = cols.map((j) => vars[j]!);
  const xs = cols.map((j) => x[j]!);
  const at = (xx: number[]) => designCharacteristics(withVariables(g0, sub, xx), travel, kinds);
  const c0 = at(xs);
  if (!c0) return null;
  const use = kinds.filter((k) => c0[k] !== undefined);
  const J = use.map(() => cols.map(() => 0));
  for (let j = 0; j < cols.length; j++) {
    const xp = xs.slice(); xp[j] = xp[j]! + h;
    const cp = at(xp);
    if (!cp) continue;
    use.forEach((k, i) => { const v = cp[k]; if (v !== undefined) J[i]![j] = (v - c0[k]!) / h; });
  }
  return { kinds: use, cols, J, c0 };
}

/** Solve A y = b (small, dense; Gaussian elimination with partial pivoting). null when singular. */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[p]![c]!)) p = r;
    if (Math.abs(M[p]![c]!) < 1e-14) return null;
    [M[c], M[p]] = [M[p]!, M[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / M[c]![c]!;
      if (f) for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((r, i) => r[n]! / r[i]!);
}

/**
 * The held move for characteristic `which` of a design: the scaled least-norm u with Js u = δ e (δ in the kind's
 * unit), back to mm (d = scale ⊙ u on the design's columns). null when the linear model can't hold the others
 * (the chosen one reached < ½ δ, or another moved by more than ⅓ |δ| in its own scale).
 */
export function heldMove(jac: DesignJacobian, which: HeldKind, delta: number, scale: readonly number[], n: number): number[] | null {
  const i = jac.kinds.indexOf(which);
  if (i < 0 || !delta) return null;
  const s = jac.cols.map((j) => Math.max(scale[j]!, 1e-9));
  const Js = jac.J.map((row) => row.map((v, c) => v * s[c]!));
  // Rows scaled so each characteristic's row has unit norm (a degree and a millimetre weigh alike).
  const norms = Js.map((row) => Math.hypot(...row));
  if (!(norms[i]! > 0)) return null;
  const rows = Js.map((row, r) => (norms[r]! > 0 ? row.map((v) => v / norms[r]!) : row.map(() => 0)));
  const m = rows.length;
  const A = rows.map((ra) => rows.map((rb) => ra.reduce((acc, v, c) => acc + v * rb[c]!, 0)));
  const mu = 1e-6;
  for (let r = 0; r < m; r++) A[r]![r]! += mu;
  const b = rows.map((_, r) => (r === i ? delta / norms[i]! : 0));
  const y = solve(A, b);
  if (!y) return null;
  const u = jac.cols.map((_, c) => rows.reduce((acc, row, r) => acc + row[c]! * y[r]!, 0));
  // Check the linear model: the chosen one reaches δ, the others stay.
  const got = Js.map((row) => row.reduce((acc, v, c) => acc + v * u[c]!, 0));
  if (Math.abs(got[i]! - delta) > 0.5 * Math.abs(delta)) return null;
  for (let r = 0; r < m; r++) if (r !== i && Math.abs(got[r]! / norms[r]! - 0) > Math.abs(delta / norms[i]!) / 3) return null;
  const d = new Array<number>(n).fill(0);
  jac.cols.forEach((j, c) => { d[j] = u[c]! * s[c]!; });
  return d;
}

/**
 * Tries along held moves around x, in mirrored pairs: each a design and a characteristic picked at random (each
 * design's kinds in turn), δ = sigma × |∂ kind / ∂ (scaled coordinates)| × a normal draw (the change a move of
 * sigma's size along that kind's own direction would make); clamped to [lo, hi], drawn again when `ok` turns one
 * down. `names`: "FL caster +" and the like.
 * Round 18, S4: `learned` (per design and characteristic) scales its step, shifts the pair's centre by its path
 * (m ± z, in steps: momentum) and weighs how often it's picked. `aims[i].z`: the try's draw, m ± z.
 */
export function heldCandidates(
  x: number[], lo: number[], hi: number[], scale: number[], jacs: { root: string; jac: DesignJacobian }[], sigma: number, count: number,
  { rand = Math.random, ok = () => true, maxDraws = count * 6, learned }: {
    rand?: () => number; ok?: (x: number[]) => boolean; maxDraws?: number;
    learned?: (root: string, kind: HeldKind) => { step: number; path: number; weight: number };
  } = {},
): { cands: number[][]; names: string[]; aims: { root: string; kind: HeldKind; z: number }[] } {
  const out: number[][] = [], names: string[] = [], aims: { root: string; kind: HeldKind; z: number }[] = [];
  const pool = jacs.flatMap(({ root, jac }) => jac.kinds.map((kind) => ({ root, jac, kind, ...(learned?.(root, kind) ?? { step: 1, path: 0, weight: 1 }) })));
  if (!pool.length || count < 1) return { cands: out, names, aims };
  const totalW = pool.reduce((a, q) => a + Math.max(0, q.weight), 0);
  const pickOne = () => {
    if (!(totalW > 0)) return pool[Math.floor(rand() * pool.length) % pool.length]!;
    let r = rand() * totalW;
    for (const q of pool) { r -= Math.max(0, q.weight); if (r < 0) return q; }
    return pool[pool.length - 1]!;
  };
  const clamp = (v: number, i: number) => Math.min(hi[i]!, Math.max(lo[i]!, v));
  let draws = 0;
  while (out.length < count && draws < maxDraws) {
    draws++;
    const pick = pickOne();
    const i = pick.jac.kinds.indexOf(pick.kind);
    const rowScaled = Math.hypot(...pick.jac.cols.map((j, c) => pick.jac.J[i]![c]! * scale[j]!));
    const u1 = Math.max(1e-12, rand()), u2 = rand();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    // (The move is linear in δ: one solve for the unit step, the pair at m + z and m − z of it.)
    const d1 = heldMove(pick.jac, pick.kind, sigma * rowScaled * pick.step, scale, x.length);
    if (!d1) continue;
    for (const zz of [pick.path + z, pick.path - z]) {
      if (out.length >= count) break;
      const c = x.map((v, k) => clamp(v + zz * d1[k]!, k));
      if (!c.some((v, k) => Math.abs(v - x[k]!) > 1e-9) || !ok(c)) continue;
      out.push(c);
      names.push(`${pick.root} ${HELD_META[pick.kind].label.toLowerCase()} ${zz > 0 ? '+' : '−'}`);
      aims.push({ root: pick.root, kind: pick.kind, z: zz });
    }
  }
  return { cands: out, names, aims };
}

/** Travel samples used (exported for tests). */
export const heldTravels = (droop: number, bump: number) => travelSamples(-Math.abs(droop), Math.abs(bump), 5);

/** One characteristic's fitted response: Δy ≈ slope · Δc (through the origin), Pearson r, the tries it rests on. */
export interface ResponseSlope { key: string; slope: number; r: number; n: number }

/**
 * Round 18, S3: how the score (or lap time) answered each characteristic over the move log — a line through the
 * origin (no change, no answer) and the correlation r. Keys with fewer than `minN` tries that changed them, or none
 * that changed them at all, are left out; sorted by |r|, strongest first. Moves that change several
 * characteristics at once blur each one's line: the held moves (one changed, the rest held) keep them apart.
 */
export function responseSlopes(recs: readonly { dc: Record<string, number>; dy: number }[], minN = 5): ResponseSlope[] {
  const keys = new Set<string>();
  for (const r of recs) for (const k of Object.keys(r.dc)) keys.add(k);
  const out: ResponseSlope[] = [];
  for (const key of keys) {
    const xs: number[] = [], ys: number[] = [];
    for (const r of recs) {
      const x = r.dc[key];
      if (x === undefined || !Number.isFinite(x) || !Number.isFinite(r.dy)) continue;
      xs.push(x); ys.push(r.dy);
    }
    const n = xs.length;
    if (n < minN) continue;
    let sxx = 0, sxy = 0;
    xs.forEach((x, i) => { sxx += x * x; sxy += x * ys[i]!; });
    if (!(sxx > 1e-18)) continue;
    const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
    let cxx = 0, cyy = 0, cxy = 0;
    xs.forEach((x, i) => { cxx += (x - mx) ** 2; cyy += (ys[i]! - my) ** 2; cxy += (x - mx) * (ys[i]! - my); });
    const r = cxx > 0 && cyy > 0 ? cxy / Math.sqrt(cxx * cyy) : 0;
    out.push({ key, slope: sxy / sxx, r, n });
  }
  return out.sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
}
