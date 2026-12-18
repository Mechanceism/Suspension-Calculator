/**
 * Round 13, O3: the planned line — where across the track the car's center goes, as an offset n (m, + = left) from
 * the road's center every ≈ 1 m over the whole test.
 *
 * The line is the one with the least curvature (outside – apex – outside, not the shortest), plus a term on how fast
 * its curvature changes (the car can't yaw at once: gate reversals are smoothed), within the track less the car's
 * width and a small margin for the driver's error:
 *
 *   minimise  ∫ κ² ds  +  L_r² ∫ (dκ/ds)² ds  +  w_d · (the line's length)  +  ε ∫ n² ds
 *   over n(s), −h ≤ n ≤ h,  h = room − max(margin, 0.35 room),  room = (track − car width) / 2,  n(0) = 0 (the car
 *   starts on the center; O8b: at least 0.45 m or 35 % of the room off the track's edges, LINE_MARGIN / LINE_MARGIN_SHARE),
 *
 * on points ds apart, the line's curvature at each the exact one through it and its two neighbours (Menger: 2 sin of
 * the turn ÷ the chord), and its length ≈ ∫ (1 − κ₀ n + ½ n′²) ds. Gauss–Newton: each curvature linearised in its three
 * offsets at the line so far makes a quadratic problem with box bounds, its matrix banded (3 either side: the change of
 * κ spans four points); solved, then again from the new line until it moves less than 2 mm (a few times). (Tried first:
 * second differences of the points, which also count the points bunching up on the inside of a turn; then the
 * curvature linearised once at the road's center, κ ≈ κ₀ + n″ + κ₀² n, which leaves out n′² — 15–40 % too much
 * curvature where the line crosses the track at a slope of 0.3–0.5. Both kept the line off the apex.) Each is solved by ADMM (one banded factorisation of H + ρI,
 * then cheap steps), finished by an active set from its answer: the free offsets by a banded Cholesky solve with the
 * others at their bounds, ones past a bound clamped, ones whose gradient points into the box released.
 */
import { surfaceMap, centerAt, type SurfaceSegment } from './surface';
import { laneShare, trackOf, type CheckProfile } from './checks';

export type LineSegment = SurfaceSegment & { trackWidth?: number; checks?: CheckProfile };

export interface LineOptions {
  /** The car's width over its tires (track + widest tire), m. */
  carWidth: number;
  /** In an optimize run, the car's width as the run started (the lane where no track width is set), m. */
  laneCar?: number;
  /** Kept inside the track's edges for the driver's error, m (default LINE_MARGIN)… */
  margin?: number;
  /** … and at least this share of the room either side (default LINE_MARGIN_SHARE; 0: the margin only). */
  marginShare?: number;
  /** O5: the share per segment, where given (the ladder's gentler line in a segment the car can't hold it in). */
  shares?: (number | undefined)[];
  /**
   * O5: where the apex goes — the curvature weighed 1 + apex·u along each turn (u from −1 at its entry to +1 at its exit):
   * > 0 straightens the exit (a later apex, earlier on the throttle), < 0 the entry (an earlier apex). Default 0.
   */
  apex?: number;
  /** The length over which a change of curvature is weighed like curvature, m (default LINE_RATE_LENGTH). */
  rateLength?: number;
  /** Weight on the line's length (0 = least curvature only; O5's variants). */
  distWeight?: number;
  /** Spacing of the points along the road, m (default 1; longer courses use more, at most 2000 points). */
  step?: number;
}

export interface PlannedLine {
  /** Distance along the road from the start, m, of each point. */
  total: Float64Array;
  /** The segment and the distance along it of each point. */
  segment: Int32Array;
  s: Float64Array;
  /** The offset from the road's center (m, + = left), and the most it may be either way (m). */
  n: Float64Array;
  half: Float64Array;
  /** The line's points (top view, m), heading (rad) and curvature (1/m, + = left). */
  x: Float64Array;
  y: Float64Array;
  heading: Float64Array;
  k: Float64Array;
  /** The road center's curvature at each point (1/m). */
  k0: Float64Array;
  /** The line's length per metre of road from each point to the next (the last: the one before), for the planner (O4). */
  stretch: Float64Array;
  /** How many active-set rounds the solve took (a check). */
  rounds: number;
}

/**
 * Kept inside the track's edges for the driver's error, m. Round 13, O8b (the user: a driver goes by how close the car's
 * edge is to the track's edge): a distance, not only a share of the room — a share kept the car nearly 2 m off the edges
 * of the wide SCCA course and less than the driver's error off a lane twice the car's width (0.2 m from O3 to O8).
 */
export const LINE_MARGIN = 0.45;
/**
 * O4: the margin is at least this share of the room either side (the track less the car, halved): the line uses the
 * middle 35 % of it. Measured on the 23 benchmark runs (three cars): a share of 0, 0.35, 0.5 and 0.65 gave 575, 570, 565
 * and 562 s in all (585.6 s on the road's center), the last with the fewest runs slower (+0.22 s at worst); the
 * driver at the limit strays more than 0.2 m off the line, and a line at the track's edge leaves it no room (O5 tries
 * bolder lines where the car holds them). O8b, with the driver judging by the track's edges (O8): the margin the larger of
 * 0.45 m and 35 % of the room — the benchmark 548.4 → 541.6 s (the shares alone: 0.5 554.3 s, 0.35 554.1 s, 0 565.5 s: quicker
 * on the wide course, much slower on the narrow lanes; 0.6 m and 35 % 550.8 s, 0.45 m and 25 % 542.7 s).
 */
export const LINE_MARGIN_SHARE = 0.35;
export const LINE_RATE_LENGTH = 4;
/** Prefers the center a very little where nothing else decides (a long straight): keeps the problem well posed. */
const CENTER_WEIGHT = 1e-6;
const BAND = 3;

/** The planned line for a test's segments and a car. */
export function plannedLine(segs: LineSegment[], o: LineOptions): PlannedLine {
  // O5: the same course, car and options solved before (the ladder and the optimizers ask again and again).
  const key = JSON.stringify([segs.map((sg) => [sg.distance, sg.path, sg.radius, sg.grade, sg.gradeEnd ?? null, sg.gradeIn ?? null, sg.gradeOut ?? null, sg.trackWidth ?? null, sg.checks?.pathError?.threshold ?? null]),
    o.carWidth, o.laneCar ?? null, o.margin ?? null, o.marginShare ?? null, o.shares ?? null, o.apex ?? 0, o.rateLength ?? null, o.distWeight ?? 0, o.step ?? null]);
  const hit = lineCache.get(key);
  if (hit) { lineCache.delete(key); lineCache.set(key, hit); return hit; }
  const out = solveLine(segs, o);
  lineCache.set(key, out);
  if (lineCache.size > 64) lineCache.delete(lineCache.keys().next().value!);
  return out;
}
const lineCache = new Map<string, PlannedLine>();

function solveLine(segs: LineSegment[], o: LineOptions): PlannedLine {
  const map = surfaceMap(segs);
  const L = map.length;
  const ds = Math.max(o.step ?? 1, L / 1999, 0.05);
  const N = Math.max(2, Math.round(L / ds) + 1);
  const h = L / (N - 1);
  const total = new Float64Array(N), segment = new Int32Array(N), s = new Float64Array(N);
  const cx = new Float64Array(N), cy = new Float64Array(N), nx = new Float64Array(N), ny = new Float64Array(N);
  const half = new Float64Array(N), k0 = new Float64Array(N), wK = new Float64Array(N);
  const margin = o.margin ?? LINE_MARGIN, share = o.marginShare ?? LINE_MARGIN_SHARE;
  for (let i = 0; i < N; i++) {
    const t = Math.min(L, i * h);
    const c = centerAt(map, t);
    total[i] = t; segment[i] = c.segment; s[i] = c.s;
    cx[i] = c.x; cy[i] = c.y; nx[i] = -Math.sin(c.heading); ny[i] = Math.cos(c.heading);
    const sg = segs[c.segment]!;
    const lane = laneShare(sg.checks?.pathError?.threshold);
    const track = trackOf(sg.trackWidth, lane, o.carWidth, o.laneCar);
    const room = (track - o.carWidth) / 2;
    const sh = o.shares?.[c.segment] ?? share;
    half[i] = Math.max(0, room - Math.max(margin, sh * room));
    // O5: the weight on the curvature along a turn (where its apex goes).
    wK[i] = sg.path !== 'straight' && o.apex ? Math.max(0.2, 1 + o.apex * (2 * Math.min(1, c.s / Math.max(sg.distance, 1e-6)) - 1)) : 1;
    k0[i] = sg.path === 'straight' ? 0 : (sg.path === 'left' ? 1 : -1) / Math.max(sg.radius, 0.1);
  }
  // A point where two segments meet takes the narrower of the two.
  for (let i = 1; i < N; i++) if (segment[i] !== segment[i - 1]) { const m = Math.min(half[i]!, half[i - 1]!); half[i] = m; half[i - 1] = m; }

  const lo = Float64Array.from(half, (v) => -v), hi = Float64Array.from(half);
  lo[0] = 0; hi[0] = 0; // the car starts on the road's center
  // The curvature through the line's points i − 1, i, i + 1 (Menger: 2 sin(turn) / chord), with their offsets a, b, c,
  // and the length of line it stands for.
  const menger = (i: number, a: number, b: number, c: number) => {
    const x0 = cx[i - 1]! + a * nx[i - 1]!, y0 = cy[i - 1]! + a * ny[i - 1]!;
    const x1 = cx[i]! + b * nx[i]!, y1 = cy[i]! + b * ny[i]!;
    const x2 = cx[i + 1]! + c * nx[i + 1]!, y2 = cy[i + 1]! + c * ny[i + 1]!;
    const ux = x1 - x0, uy = y1 - y0, vx = x2 - x1, vy = y2 - y1;
    const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy), lw = Math.hypot(x2 - x0, y2 - y0);
    return { k: lu > 0 && lv > 0 && lw > 0 ? (2 * (ux * vy - uy * vx)) / (lu * lv * lw) : 0, len: (lu + lv) / 2 };
  };
  const Lr = o.rateLength ?? LINE_RATE_LENGTH;
  const wd = o.distWeight ?? 0;
  let n: Float64Array = new Float64Array(N);
  let rounds = 0;
  // The objective at a line (the exact curvatures): what each step must lower.
  const cost = (v: Float64Array) => {
    const kk = new Float64Array(N);
    let J = 0;
    for (let i = 1; i + 1 < N; i++) { const m = menger(i, v[i - 1]!, v[i]!, v[i + 1]!); kk[i] = m.k; J += m.len * wK[i]! * m.k * m.k; }
    if (Lr > 0) for (let i = 1; i + 2 < N; i++) J += Lr * Lr * h * ((kk[i + 1]! - kk[i]!) / h) ** 2;
    if (wd > 0) for (let i = 0; i < N; i++) J += wd * (-k0[i]! * v[i]! * h + (i + 1 < N ? 0.5 * ((v[i + 1]! - v[i]!) ** 2) / h : 0));
    for (let i = 0; i < N; i++) J += CENTER_WEIGHT * h * v[i]! ** 2;
    return J;
  };
  let J = cost(n);
  // Gauss–Newton: the exact curvature linearised at the line so far, the banded box problem solved, until it settles.
  for (let iter = 0; iter < 10; iter++) {
    // ½ nᵀ H n + gᵀ n, H banded: Hb[i][d] = H(i, i + d), d = 0..BAND. A term w (Σ a_k n_{i0+k} + b)²: H += 2w a aᵀ, g += 2w b a.
    const Hb = Array.from({ length: N }, () => new Float64Array(BAND + 1));
    const g = new Float64Array(N);
    const addSq = (i0: number, a: number[], b: number, w: number) => {
      for (let q = 0; q < a.length; q++) {
        const iq = i0 + q;
        g[iq] = g[iq]! + 2 * w * b * a[q]!;
        for (let r = q; r < a.length; r++) Hb[iq]![r - q] = Hb[iq]![r - q]! + 2 * w * a[q]! * a[r]!;
      }
    };
    // Each point's curvature at the line so far and its slopes in its three offsets (κ ≈ κ̄ + Σ d_j (n_j − n̄_j)).
    const kb = new Float64Array(N), len = new Float64Array(N);
    const dk = Array.from({ length: N }, () => [0, 0, 0]);
    const d = 1e-4;
    for (let i = 1; i + 1 < N; i++) {
      const a0 = n[i - 1]!, b0 = n[i]!, c0 = n[i + 1]!;
      const m = menger(i, a0, b0, c0);
      kb[i] = m.k; len[i] = m.len;
      dk[i] = [
        (menger(i, a0 + d, b0, c0).k - menger(i, a0 - d, b0, c0).k) / (2 * d),
        (menger(i, a0, b0 + d, c0).k - menger(i, a0, b0 - d, c0).k) / (2 * d),
        (menger(i, a0, b0, c0 + d).k - menger(i, a0, b0, c0 - d).k) / (2 * d),
      ];
    }
    const constOf = (i: number) => kb[i]! - dk[i]![0]! * n[i - 1]! - dk[i]![1]! * n[i]! - dk[i]![2]! * n[i + 1]!;
    for (let i = 1; i + 1 < N; i++) addSq(i - 1, dk[i]!, constOf(i), len[i]! * wK[i]!);
    if (Lr > 0) for (let i = 1; i + 2 < N; i++) {
      // (κ_{i+1} − κ_i) / h over n_{i−1} … n_{i+2}.
      const a = dk[i]!, b = dk[i + 1]!;
      addSq(i - 1, [-a[0]! / h, (b[0]! - a[1]!) / h, (b[1]! - a[2]!) / h, b[2]! / h], (constOf(i + 1) - constOf(i)) / h, Lr * Lr * h);
    }
    // The line's length ≈ ∫ (1 − κ₀ n + ½ n′²) ds.
    if (wd > 0) for (let i = 0; i < N; i++) {
      g[i] = g[i]! - wd * k0[i]! * h;
      if (i + 1 < N) addSq(i, [-1 / h, 1 / h], 0, (wd / 2) * h);
    }
    for (let i = 0; i < N; i++) Hb[i]![0] = Hb[i]![0]! + 2 * CENTER_WEIGHT * h;
    const r = solveBoxQP(Hb, g, lo, hi);
    rounds += r.rounds;
    // A step toward it that lowers the objective (halved until it does: Gauss–Newton alone can overshoot and swing).
    let full = 0;
    for (let i = 0; i < N; i++) full = Math.max(full, Math.abs(r.x[i]! - n[i]!));
    let a = 1, took = false;
    for (; a > 1 / 64; a /= 2) {
      const cand = Float64Array.from(n, (v, i) => v + a * (r.x[i]! - v));
      const Jc = cost(cand);
      if (Jc < J - 1e-12 * Math.max(1, Math.abs(J))) { n = cand; J = Jc; took = true; break; }
    }
    if (!took || a * full < 2e-3) break;
  }

  // The line's points, heading and curvature.
  const x = new Float64Array(N), y = new Float64Array(N), heading = new Float64Array(N), k = new Float64Array(N);
  for (let i = 0; i < N; i++) { x[i] = cx[i]! + n[i]! * nx[i]!; y[i] = cy[i]! + n[i]! * ny[i]!; }
  for (let i = 0; i < N; i++) {
    const a = Math.max(0, i - 1), b = Math.min(N - 1, i + 1);
    const dx = x[b]! - x[a]!, dy = y[b]! - y[a]!;
    heading[i] = Math.atan2(dy, dx);
    if (i > 0 && i < N - 1) {
      const ux = x[i]! - x[i - 1]!, uy = y[i]! - y[i - 1]!, vx = x[i + 1]! - x[i]!, vy = y[i + 1]! - y[i]!;
      const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy), lw = Math.hypot(dx, dy);
      k[i] = lu > 0 && lv > 0 && lw > 0 ? (2 * (ux * vy - uy * vx)) / (lu * lv * lw) : 0;
    }
  }
  if (N > 2) { k[0] = k[1]!; k[N - 1] = k[N - 2]!; }
  const stretch = new Float64Array(N);
  for (let i = 0; i + 1 < N; i++) stretch[i] = h > 0 ? Math.hypot(x[i + 1]! - x[i]!, y[i + 1]! - y[i]!) / h : 1;
  stretch[N - 1] = N > 1 ? stretch[N - 2]! : 1;
  return { total, segment, s, n, half, x, y, heading, k, k0, stretch, rounds };
}

/** The line's offset (m) and curvature (1/m) at a distance along the road (linear between its points). */
export function lineAt(line: PlannedLine, total: number): { n: number; k: number; heading: number; stretch: number } {
  const N = line.total.length, L = line.total[N - 1]!;
  const u = N > 1 && L > 0 ? (Math.min(Math.max(total, 0), L) / L) * (N - 1) : 0;
  const i = Math.min(N - 2, Math.max(0, Math.floor(u))), f = u - i;
  const lerp = (a: Float64Array) => (N > 1 ? a[i]! + (a[i + 1]! - a[i]!) * f : a[0]!);
  return { n: lerp(line.n), k: lerp(line.k), heading: line.heading[f < 0.5 ? i : Math.min(N - 1, i + 1)]!, stretch: line.stretch[i]! };
}

/**
 * min ½ xᵀ H x + gᵀ x with lo ≤ x ≤ hi, H symmetric positive definite and banded (Hb[i][d] = H(i, i + d)).
 * Active set: solve for the free ones with the others at their bounds; clamp the free ones past a bound; release a
 * held one whose gradient points into the box; until nothing changes.
 */
export function solveBoxQP(Hb: Float64Array[], g: Float64Array, lo: Float64Array, hi: Float64Array): { x: Float64Array; rounds: number } {
  const N = g.length, p = Hb[0] ? Hb[0].length - 1 : 0;
  const Hij = (i: number, j: number) => { const a = Math.min(i, j), d = Math.abs(i - j); return d <= p ? Hb[a]![d]! : 0; };
  // ADMM first (x − z = 0, z in the box): robust; its answer gives the active set to start from.
  let rho = 0;
  for (let i = 0; i < N; i++) rho += Hb[i]![0]!;
  rho = Math.max(1e-12, rho / Math.max(1, N));
  const F = Hb.map((r, i) => { const c = Float64Array.from(r); c[0] = c[0]! + rho; void i; return c; });
  const fac = bandedFactor(F);
  const z = new Float64Array(N), u = new Float64Array(N), rhs = new Float64Array(N);
  for (let it = 0; it < 400; it++) {
    for (let i = 0; i < N; i++) rhs[i] = rho * (z[i]! - u[i]!) - g[i]!;
    const xs = bandedSolveWith(fac, rhs);
    let move = 0;
    for (let i = 0; i < N; i++) {
      const zi = Math.min(hi[i]!, Math.max(lo[i]!, xs[i]! + u[i]!));
      move = Math.max(move, Math.abs(zi - z[i]!));
      u[i] = u[i]! + xs[i]! - zi;
      z[i] = zi;
    }
    if (move < 1e-7 && it > 10) break;
  }
  // Then a primal active set from there (feasible all along): solve with the held ones at their bounds; if that
  // leaves the box, step as far as it can toward it and hold the bound that stops it; else release the held one whose
  // gradient points furthest into the box; done when none does.
  const x = Float64Array.from(z);
  // -1 at lo, +1 at hi, 0 free; a fixed point (lo = hi) stays held.
  const held = new Int8Array(N);
  for (let i = 0; i < N; i++) {
    if (hi[i]! - lo[i]! < 1e-12) { held[i] = -1; x[i] = lo[i]!; }
    else if (x[i]! <= lo[i]! + 1e-9) { held[i] = -1; x[i] = lo[i]!; }
    else if (x[i]! >= hi[i]! - 1e-9) { held[i] = 1; x[i] = hi[i]!; }
  }
  let rounds = 0;
  for (; rounds < 4 * N + 50; rounds++) {
    const free: number[] = [];
    for (let i = 0; i < N; i++) if (!held[i]) free.push(i);
    const m = free.length;
    let target: Float64Array | null = null;
    if (m) {
      const rhs = new Float64Array(m);
      for (let q = 0; q < m; q++) {
        const i = free[q]!;
        let r = -g[i]!;
        for (let j = Math.max(0, i - p); j <= Math.min(N - 1, i + p); j++) if (held[j]) r -= Hij(i, j) * x[j]!;
        rhs[q] = r;
      }
      // The free ones' matrix is banded too (index gaps only shrink the band).
      const A = Array.from({ length: m }, () => new Float64Array(p + 1));
      for (let q = 0; q < m; q++) for (let w = q; w < Math.min(m, q + p + 1); w++) A[q]![w - q] = Hij(free[q]!, free[w]!);
      target = bandedCholeskySolve(A, rhs);
    }
    // How far toward it before a free one meets a bound.
    let alpha = 1, block = -1, side = 0;
    if (target) for (let q = 0; q < m; q++) {
      const i = free[q]!, t = target[q]!, xi = x[i]!;
      if (t < lo[i]! - 1e-12 && t < xi) { const a = (lo[i]! - xi) / (t - xi); if (a < alpha) { alpha = a; block = i; side = -1; } }
      else if (t > hi[i]! + 1e-12 && t > xi) { const a = (hi[i]! - xi) / (t - xi); if (a < alpha) { alpha = a; block = i; side = 1; } }
    }
    if (target) for (let q = 0; q < m; q++) { const i = free[q]!; x[i] = Math.min(hi[i]!, Math.max(lo[i]!, x[i]! + Math.max(0, alpha) * (target[q]! - x[i]!))); }
    if (block >= 0) { held[block] = side; x[block] = side < 0 ? lo[block]! : hi[block]!; continue; }
    // At the free ones' optimum: release the held one whose gradient points furthest into the box.
    let worst = -1, worstG = 1e-10;
    for (let i = 0; i < N; i++) {
      if (!held[i] || hi[i]! - lo[i]! < 1e-12) continue;
      let gr = g[i]!;
      for (let j = Math.max(0, i - p); j <= Math.min(N - 1, i + p); j++) gr += Hij(i, j) * x[j]!;
      const into = held[i] === -1 ? -gr : gr;
      if (into > worstG) { worstG = into; worst = i; }
    }
    if (worst < 0) break;
    held[worst] = 0;
  }
  return { x, rounds };
}

/** Solve A x = b for A symmetric positive definite, banded (A[i][d] = A(i, i + d)), by a banded Cholesky (LDLᵀ). */
export function bandedCholeskySolve(A: Float64Array[], b: Float64Array): Float64Array {
  return bandedSolveWith(bandedFactor(A), b);
}

interface BandedLDL { L: Float64Array[]; D: Float64Array; p: number }
/** The banded LDLᵀ factors of A (A[i][d] = A(i, i + d)). */
function bandedFactor(A: Float64Array[]): BandedLDL {
  const m = A.length, p = A[0] ? A[0].length - 1 : 0;
  // L[i][d] = L(i + d, i) below the diagonal (unit diagonal), D[i].
  const L = Array.from({ length: m }, () => new Float64Array(p + 1));
  const D = new Float64Array(m);
  for (let j = 0; j < m; j++) {
    let dj = A[j]![0]!;
    for (let k = Math.max(0, j - p); k < j; k++) { const l = L[k]![j - k]!; dj -= l * l * D[k]!; }
    D[j] = dj > 1e-300 ? dj : 1e-300;
    for (let i = j + 1; i <= Math.min(m - 1, j + p); i++) {
      let v = A[j]![i - j]!;
      for (let k = Math.max(0, i - p); k < j; k++) v -= L[k]![i - k]! * L[k]![j - k]! * D[k]!;
      L[j]![i - j] = v / D[j]!;
    }
  }
  return { L, D, p };
}
function bandedSolveWith({ L, D, p }: BandedLDL, b: Float64Array): Float64Array {
  const m = b.length;
  const y = Float64Array.from(b);
  for (let i = 0; i < m; i++) for (let k = Math.max(0, i - p); k < i; k++) y[i] = y[i]! - L[k]![i - k]! * y[k]!;
  for (let i = 0; i < m; i++) y[i] = y[i]! / D[i]!;
  for (let i = m - 1; i >= 0; i--) for (let k = i + 1; k <= Math.min(m - 1, i + p); k++) y[i] = y[i]! - L[i]![k - i]! * y[k]!;
  return y;
}
