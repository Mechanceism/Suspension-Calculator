/**
 * Round 45 (the user: "Use the database or all the attempts as training data for a machine learning model to speed up
 * the compute of optimizing"): a learned model of a design's score (or lap) over its free coordinates, from the drives
 * made so far. It only picks which tries are driven: every try it picks is still driven for real before it is kept.
 *
 * The coordinates are measured from the design the search is at, in shares of each one's range (z = (x − x₀) / range).
 * Two kinds are fitted, each by ridge regression with its penalty picked by leave-one-out (worked out in closed form):
 *   - `quadratic`: y ≈ c_g + Σ aᵢ zᵢ + Σ bᵢ zᵢ² (a local bowl: what a local search walks on);
 *   - `kernel`:    y ≈ c_g + Σ αⱼ exp(−|z − zⱼ|² / 2ℓ²) (anything smooth; ℓ picked with the penalty).
 * c_g is one offset per group (the driving search's rounds each drive on their own road and weather: the level moves,
 * the shape doesn't), left out of the penalty. Everything is worked out the same way every time: the same drives give
 * the same model and the same picks.
 */

export type LapModelKind = 'quadratic' | 'kernel';
export interface LapModel {
  kind: LapModelKind;
  /** The penalty picked, and for `kernel` the length scale (in shares of the ranges). */
  lambda: number; length?: number;
  /** The leave-one-out error (root mean square, in y's units) at the penalty picked. */
  looRmse: number;
  /** The prediction at z, in group `g`'s level (a group it hasn't seen: the mean level). */
  predict: (z: number[], g?: number) => number;
}

const LAMBDAS = [1e-4, 1e-3, 1e-2, 0.03, 0.1, 0.3, 1, 3, 10, 30, 100, 300];
/**
 * How much more the squares are held back than the straight terms (picked with the penalty): with few drives a bowl's
 * curvature is the least sure part (round 45's measurement: with the squares as free as the rest, 48 drives over 80
 * inputs fitted the noise).
 */
const SQUARE_PEN = [1, 10, 100, 1000];
const LENGTHS = [0.02, 0.05, 0.1, 0.2, 0.4];

/** Solve A x = b (A symmetric positive definite, by Cholesky); null if it isn't. */
function cholSolve(A: number[][], bs: number[][]): number[][] | null {
  const n = A.length, L = A.map(() => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i]![j]!;
      for (let k = 0; k < j; k++) s -= L[i]![k]! * L[j]![k]!;
      if (i === j) { if (!(s > 1e-300)) return null; L[i]![i] = Math.sqrt(s); } else L[i]![j] = s / L[j]![j]!;
    }
  }
  return bs.map((b) => {
    const y = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) { let s = b[i]!; for (let k = 0; k < i; k++) s -= L[i]![k]! * y[k]!; y[i] = s / L[i]![i]!; }
    const x = new Array<number>(n).fill(0);
    for (let i = n - 1; i >= 0; i--) { let s = y[i]!; for (let k = i + 1; k < n; k++) s -= L[k]![i]! * x[k]!; x[i] = s / L[i]![i]!; }
    return x;
  });
}

/** The groups as 0…G−1 (their first appearance), and how many. */
function groupIndex(groups: readonly number[] | undefined, n: number): { gi: number[]; G: number; of: Map<number, number> } {
  const of = new Map<number, number>();
  const gi = Array.from({ length: n }, (_, i) => { const g = groups?.[i] ?? 0; if (!of.has(g)) of.set(g, of.size); return of.get(g)!; });
  return { gi, G: Math.max(1, of.size), of };
}

/**
 * A symmetric matrix's eigenvalues and eigenvectors (columns of V): Householder to tridiagonal, then the implicit QL
 * method (the EISPACK tred2 / tql2 pair, as JAMA has them): O(m³), a few times m³.
 */
function eigSym(M: number[][]): { d: number[]; V: number[][] } {
  const n = M.length, V = M.map((r) => [...r]), d = new Array<number>(n).fill(0), e = new Array<number>(n).fill(0);
  if (!n) return { d, V };
  // tred2
  for (let j = 0; j < n; j++) d[j] = V[n - 1]![j]!;
  for (let i = n - 1; i > 0; i--) {
    let scale = 0, h = 0;
    for (let k = 0; k < i; k++) scale += Math.abs(d[k]!);
    if (scale === 0) {
      e[i] = d[i - 1]!;
      for (let j = 0; j < i; j++) { d[j] = V[i - 1]![j]!; V[i]![j] = 0; V[j]![i] = 0; }
    } else {
      for (let k = 0; k < i; k++) { d[k] = d[k]! / scale; h += d[k]! * d[k]!; }
      let f = d[i - 1]!, g = Math.sqrt(h);
      if (f > 0) g = -g;
      e[i] = scale * g; h -= f * g; d[i - 1] = f - g;
      for (let j = 0; j < i; j++) e[j] = 0;
      for (let j = 0; j < i; j++) {
        f = d[j]!; V[j]![i] = f; g = e[j]! + V[j]![j]! * f;
        for (let k = j + 1; k <= i - 1; k++) { g += V[k]![j]! * d[k]!; e[k] = e[k]! + V[k]![j]! * f; }
        e[j] = g;
      }
      f = 0;
      for (let j = 0; j < i; j++) { e[j] = e[j]! / h; f += e[j]! * d[j]!; }
      const hh = f / (h + h);
      for (let j = 0; j < i; j++) e[j] = e[j]! - hh * d[j]!;
      for (let j = 0; j < i; j++) {
        f = d[j]!; g = e[j]!;
        for (let k = j; k <= i - 1; k++) V[k]![j] = V[k]![j]! - (f * e[k]! + g * d[k]!);
        d[j] = V[i - 1]![j]!; V[i]![j] = 0;
      }
    }
    d[i] = h;
  }
  for (let i = 0; i < n - 1; i++) {
    V[n - 1]![i] = V[i]![i]!; V[i]![i] = 1;
    const h = d[i + 1]!;
    if (h !== 0) {
      for (let k = 0; k <= i; k++) d[k] = V[k]![i + 1]! / h;
      for (let j = 0; j <= i; j++) {
        let g = 0;
        for (let k = 0; k <= i; k++) g += V[k]![i + 1]! * V[k]![j]!;
        for (let k = 0; k <= i; k++) V[k]![j] = V[k]![j]! - g * d[k]!;
      }
    }
    for (let k = 0; k <= i; k++) V[k]![i + 1] = 0;
  }
  for (let j = 0; j < n; j++) { d[j] = V[n - 1]![j]!; V[n - 1]![j] = 0; }
  V[n - 1]![n - 1] = 1; e[0] = 0;
  // tql2
  for (let i = 1; i < n; i++) e[i - 1] = e[i]!;
  e[n - 1] = 0;
  let f = 0, tst1 = 0;
  const eps = 2 ** -52;
  for (let l = 0; l < n; l++) {
    tst1 = Math.max(tst1, Math.abs(d[l]!) + Math.abs(e[l]!));
    let m = l;
    while (m < n) { if (Math.abs(e[m]!) <= eps * tst1) break; m++; }
    if (m > l) {
      for (let iter = 0; iter < 60; iter++) {
        let g = d[l]!, p = (d[l + 1]! - g) / (2 * e[l]!), r = Math.hypot(p, 1);
        if (p < 0) r = -r;
        d[l] = e[l]! / (p + r); d[l + 1] = e[l]! * (p + r);
        const dl1 = d[l + 1]!;
        let h = g - d[l]!;
        for (let i = l + 2; i < n; i++) d[i] = d[i]! - h;
        f += h;
        p = d[m]!;
        let c = 1, c2 = c, c3 = c, s = 0, s2 = 0;
        const el1 = e[l + 1]!;
        for (let i = m - 1; i >= l; i--) {
          c3 = c2; c2 = c; s2 = s;
          g = c * e[i]!; h = c * p; r = Math.hypot(p, e[i]!);
          e[i + 1] = s * r; s = e[i]! / r; c = p / r;
          p = c * d[i]! - s * g; d[i + 1] = h + s * (c * g + s * d[i]!);
          for (let k = 0; k < n; k++) { h = V[k]![i + 1]!; V[k]![i + 1] = s * V[k]![i]! + c * h; V[k]![i] = c * V[k]![i]! - s * h; }
        }
        p = -s * s2 * c3 * el1 * e[l]! / dl1;
        e[l] = s * p; d[l] = c * p;
        if (Math.abs(e[l]!) <= eps * tst1) break;
      }
    }
    d[l] = d[l]! + f; e[l] = 0;
  }
  return { d: d.map((v) => Math.max(0, v)), V };
}

/**
 * Ridge on the columns of F (n × p) plus a free offset per group, for each penalty of `lambdas`: the one with the least
 * leave-one-out error, its weights and offsets. `pen`: each column's share of the penalty (the squares more: see
 * fitQuadratic). The offsets are taken out by centring within each group (exact for unpenalised offsets); each column is
 * then put over its spread (so a small term isn't shrunk away for being small) and over √pen (so the penalty is the same
 * on all). One eigen-decomposition (of the smaller of FᵀF and FFᵀ) serves every penalty: the fit and the hat matrix's
 * diagonal hᵢᵢ (with the group's own 1/nᵍ) at each in O(n·p); the leave-one-out residual is eᵢ / (1 − hᵢᵢ).
 */
function ridgePath(F: number[][], y: number[], gi: number[], G: number, lambdas: readonly number[], pen?: readonly number[]): { w: number[]; c: number[]; loo: number; lambda: number } | null {
  const n = F.length, p = F[0]?.length ?? 0;
  if (!n || !p) return null;
  const cnt = new Array<number>(G).fill(0), my = new Array<number>(G).fill(0), mf = Array.from({ length: G }, () => new Array<number>(p).fill(0));
  for (let i = 0; i < n; i++) { const g = gi[i]!; cnt[g]!++; my[g]! += y[i]!; for (let j = 0; j < p; j++) mf[g]![j]! += F[i]![j]!; }
  for (let g = 0; g < G; g++) { my[g]! /= Math.max(1, cnt[g]!); for (let j = 0; j < p; j++) mf[g]![j]! /= Math.max(1, cnt[g]!); }
  const Fr = F.map((r, i) => r.map((v, j) => v - mf[gi[i]!]![j]!)), yc = y.map((v, i) => v - my[gi[i]!]!);
  const sc = Array.from({ length: p }, (_, j) => {
    const v = Math.sqrt(Fr.reduce((s, r) => s + r[j]! ** 2, 0) / n);
    return (v > 1e-15 ? v : 1) * Math.sqrt(pen?.[j] ?? 1);
  });
  const Fc = Fr.map((r) => r.map((v, j) => v / sc[j]!));
  const own = gi.map((g) => 1 / Math.max(1, cnt[g]!));
  // Q (n × m) and D: the fit at λ is Q diag(1/(D + λ)) Qᵀ y for FᵀF = V D Vᵀ, Q = F V (p ≤ n), or with FFᵀ = U S Uᵀ,
  // Q = U S^½ (n < p): the same form, m the smaller size.
  let Q: number[][], D: number[], V: number[][] | null = null;
  if (p <= n) {
    const C = Array.from({ length: p }, (_, a) => Array.from({ length: p }, (_, b) => { let s = 0; for (let i = 0; i < n; i++) s += Fc[i]![a]! * Fc[i]![b]!; return s; }));
    const e = eigSym(C);
    V = e.V; D = e.d;
    Q = Fc.map((r) => D.map((_, k) => r.reduce((s, v, j) => s + v * V![j]![k]!, 0)));
  } else {
    const K = Fc.map((a) => Fc.map((b) => a.reduce((s, v, j) => s + v * b[j]!, 0)));
    const e = eigSym(K);
    D = e.d;
    Q = e.V.map((r) => r.map((u, k) => u * Math.sqrt(D[k]!)));
  }
  const m = D.length, bq = Array.from({ length: m }, (_, k) => Q.reduce((s, r, i) => s + r[k]! * yc[i]!, 0));
  let best: { lambda: number; loo: number } | null = null;
  for (const lambda of lambdas) {
    let sse = 0;
    for (let i = 0; i < n; i++) {
      let fit = 0, h = own[i]!;
      for (let k = 0; k < m; k++) { const q = Q[i]![k]!, f = 1 / (D[k]! + lambda); fit += q * f * bq[k]!; h += q * q * f; }
      const e = yc[i]! - fit, r = h < 1 - 1e-9 ? e / (1 - h) : e * 1e6;
      sse += r * r;
    }
    const loo = Math.sqrt(sse / n);
    if (!best || loo < best.loo - 1e-12) best = { lambda, loo };
  }
  if (!best) return null;
  // The weights at the penalty picked (in the columns' own units).
  const f = D.map((d) => 1 / (d + best!.lambda));
  let ws: number[];
  if (V) ws = Array.from({ length: p }, (_, j) => D.reduce((s, _d, k) => s + V![j]![k]! * f[k]! * bq[k]!, 0));
  else { const a = Q.map((r) => r.reduce((s, q, k) => s + q * f[k]! * bq[k]! / Math.max(D[k]!, 1e-300), 0)); ws = Array.from({ length: p }, (_, j) => Fc.reduce((s, r, i) => s + r[j]! * a[i]!, 0)); }
  const w = ws.map((v, j) => v / sc[j]!);
  const c = my.map((mm, g) => mm - mf[g]!.reduce((s, v, j) => s + v * w[j]!, 0));
  return { w, c, loo: best.loo, lambda: best.lambda };
}

/** The offset of a group the fit hasn't seen: the offsets' mean, weighted by their drives. */
const meanOffset = (c: number[], gi: number[]) => gi.reduce((s, g) => s + c[g]!, 0) / Math.max(1, gi.length);

/** The quadratic model of y over z (see the file's note). Null: too few drives (fewer than 8) or nothing to fit. */
export function fitQuadratic(Z: readonly number[][], y: readonly number[], groups?: readonly number[]): LapModel | null {
  if (Z.length < 8 || !Z[0]?.length) return null;
  const { gi, G, of } = groupIndex(groups, Z.length);
  const feats = (z: readonly number[]) => [...z, ...z.map((v) => v * v)];
  const F = Z.map(feats);
  const d = Z[0]!.length;
  let best: NonNullable<ReturnType<typeof ridgePath>> | null = null;
  for (const k of SQUARE_PEN) {
    const r = ridgePath(F, [...y], gi, G, LAMBDAS, [...new Array<number>(d).fill(1), ...new Array<number>(d).fill(k)]);
    if (r && (!best || r.loo < best.loo - 1e-12)) best = r;
  }
  if (!best) return null;
  const { w, c, loo } = best, c0 = meanOffset(c, gi);
  return {
    kind: 'quadratic', lambda: best.lambda, looRmse: loo,
    predict: (z, g) => { const f = feats(z); const k = g === undefined ? undefined : of.get(g); return (k === undefined ? c0 : c[k]!) + f.reduce((s, v, j) => s + v * w[j]!, 0); },
  };
}

/**
 * The kernel model (kernel ridge with a squared-exponential kernel, the offsets per group free): its length scale and
 * penalty picked together by leave-one-out. Null: too few drives (fewer than 8).
 */
export function fitKernel(Z: readonly number[][], y: readonly number[], groups?: readonly number[]): LapModel | null {
  const n = Z.length;
  if (n < 8 || !Z[0]?.length) return null;
  const { gi, G, of } = groupIndex(groups, n);
  const d2 = Z.map((a) => Z.map((b) => a.reduce((s, v, j) => s + (v - b[j]!) ** 2, 0)));
  // The kernel model as ridge in its own terms: with K = U Uᵀ this is the ridge above on the columns of K (the dual form:
  // y ≈ c_g + K α, penalty λ αᵀ K α). Worked out directly: (K + λ I) α = y − c, the offsets from the centred system.
  let best: { lambda: number; length: number; alpha: number[]; c: number[]; loo: number } | null = null;
  for (const length of LENGTHS) {
    const K = d2.map((r) => r.map((v) => Math.exp(-v / (2 * length * length))));
    for (const lambda of LAMBDAS) {
      const A = K.map((r, i) => r.map((v, j) => v + (i === j ? lambda : 0)));
      // With the offsets: [A E; Eᵀ 0] [α; c] = [y; 0], E the group indicator. Solved through A⁻¹ (A is positive definite).
      const E: number[][] = Array.from({ length: G }, (_, g) => gi.map((x) => (x === g ? 1 : 0)));
      const sol = cholSolve(A, [[...y], ...E]);
      if (!sol) continue;
      const Ay = sol[0]!, AE = sol.slice(1);
      const S = Array.from({ length: G }, (_, a) => Array.from({ length: G }, (_, b) => E[a]!.reduce((s, v, i) => s + v * AE[b]![i]!, 0)));
      const t = Array.from({ length: G }, (_, a) => E[a]!.reduce((s, v, i) => s + v * Ay[i]!, 0));
      const cs = cholSolve(S, [t]);
      if (!cs) continue;
      const c = cs[0]!;
      const alpha = Ay.map((v, i) => v - c.reduce((s, cg, g) => s + cg * AE[g]![i]!, 0));
      // Leave-one-out for kernel ridge: rᵢ = αᵢ / (A⁻¹)ᵢᵢ (the offsets held: a slight underestimate, the same for every λ, ℓ).
      const Ainv = cholSolve(A, Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))));
      if (!Ainv) continue;
      let sse = 0;
      for (let i = 0; i < n; i++) { const r = alpha[i]! / Ainv[i]![i]!; sse += r * r; }
      const loo = Math.sqrt(sse / n);
      if (!best || loo < best.loo - 1e-12) best = { lambda, length, alpha, c, loo };
    }
  }
  if (!best) return null;
  const { alpha, c, length, lambda, loo } = best, c0 = meanOffset(c, gi), Zs = Z.map((z) => [...z]);
  return {
    kind: 'kernel', lambda, length, looRmse: loo,
    predict: (z, g) => {
      const k = g === undefined ? undefined : of.get(g);
      let s = k === undefined ? c0 : c[k]!;
      for (let i = 0; i < n; i++) s += alpha[i]! * Math.exp(-Zs[i]!.reduce((a, v, j) => a + (v - z[j]!) ** 2, 0) / (2 * length * length));
      return s;
    },
  };
}

/** The better of the two by leave-one-out (null: too few drives). */
export function fitLapModel(Z: readonly number[][], y: readonly number[], groups?: readonly number[], kinds: readonly LapModelKind[] = ['quadratic', 'kernel']): LapModel | null {
  const ms = kinds.map((k) => (k === 'quadratic' ? fitQuadratic(Z, y, groups) : fitKernel(Z, y, groups))).filter((m): m is LapModel => !!m);
  return ms.reduce<LapModel | null>((a, m) => (!a || m.looRmse < a.looRmse ? m : a), null);
}

/**
 * The tries in the order to drive them: those the pass model (fitted to 1 passed, 0 failed) thinks pass (≥ ½) by the
 * lap or score the model predicts, lowest first; then the others by how likely they pass. Without a pass model (nothing
 * has failed yet) by the prediction alone. Ties keep their order.
 */
export function rankTries(Z: readonly number[][], model: Pick<LapModel, 'predict'>, pass: Pick<LapModel, 'predict'> | null = null, g?: number, add?: readonly number[]): number[] {
  // (`add`: what each try adds that is known without a drive: its goals' points.)
  const e = Z.map((z, i) => ({ i, y: model.predict(z, g) + (add?.[i] ?? 0), p: pass ? pass.predict(z) : 1 }));
  return e.sort((a, b) => (a.p >= 0.5) !== (b.p >= 0.5) ? (a.p >= 0.5 ? -1 : 1) : a.p >= 0.5 ? a.y - b.y || a.i - b.i : b.p - a.p || a.i - b.i).map((x) => x.i);
}

/** Spearman's rank correlation of two lists (ties by their mean rank). */
export function rankCorrelation(a: readonly number[], b: readonly number[]): number {
  const rank = (v: readonly number[]) => {
    const o = v.map((x, i) => ({ x, i })).sort((p, q) => p.x - q.x), r = new Array<number>(v.length);
    for (let i = 0; i < o.length;) { let j = i; while (j + 1 < o.length && o[j + 1]!.x === o[i]!.x) j++; for (let k = i; k <= j; k++) r[o[k]!.i] = (i + j) / 2; i = j + 1; }
    return r;
  };
  const ra = rank(a), rb = rank(b), n = a.length, m = (n - 1) / 2;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { sab += (ra[i]! - m) * (rb[i]! - m); saa += (ra[i]! - m) ** 2; sbb += (rb[i]! - m) ** 2; }
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0;
}
