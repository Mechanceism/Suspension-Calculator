/**
 * Pre-computed corner kinematics (L6).
 *
 * A corner has one degree of freedom (travel q) for a given rack position. The vehicle solve
 * evaluates corners thousands of times, so each corner is solved once on a grid of q and then
 * interpolated with a Catmull–Rom spline (smooth values and derivatives) — fast and accurate.
 * An optional extra point fixed to an arm (e.g. an anti-roll-bar drop-link mount) is tracked too.
 */
import { type Vec3, vec3, normalize } from '../math/vec3';
import type { DoubleWishbone } from '../suspension/doubleWishbone';
import { springLength } from '../suspension/spring';

export interface CornerSampleAt {
  /** Wheel center, rigid contact point and unit spin axis (corner frame). */
  wc: Vec3;
  cp: Vec3;
  axis: Vec3;
  /** Spring mount-to-mount length (NaN if no spring). */
  L: number;
  /** Tracked extra point (corner frame), or the wheel center if none was given. */
  ex: Vec3;
  /** Derivatives with respect to q (per mm of wheel-center travel). */
  dwc: Vec3;
  /** Path of the lowest point of the wheel (slides around the tire as it rises / tilts). */
  dcp: Vec3;
  /**
   * Velocity (per mm of travel) of the material point of the wheel/upright that is touching the
   * ground. This — not the lowest-point path — is what the tire forces do virtual work through.
   */
  dcpm: Vec3;
  dL: number;
  dex: Vec3;
}

export interface TrackedPoint {
  body: 'uca' | 'lca' | 'upright' | 'rocker';
  /** Design position, corner frame. */
  point: Vec3;
}

const K = 16; // wc(3) cp(3) axis(3) L(1) ex(3) contact material velocity(3)

/** The channels `read` gives, the first SLOPES of them with their slopes. */
const READ_CHANNELS = Int32Array.of(0, 1, 2, 9, 11, 6, 7, 8, 13, 14, 15), WC_CHANNELS = Int32Array.of(0, 1, 2), SLOPES = 5;

/** Row j's channel k, past either end extrapolated linearly from the last two. */
function rowAt(d: Float64Array, n: number, j: number, k: number): number {
  if (j < 0) return 2 * d[k]! - d[(n > 1 ? 1 : 0) * K + k]!;
  if (j > n - 1) return 2 * d[(n - 1) * K + k]! - d[Math.max(0, n - 2) * K + k]!;
  return d[j * K + k]!;
}

/** Three channels from k into a vector's own fields (atInto). */
const put = (v: Vec3, o: Float64Array, k: number) => { const w = v as { x: number; y: number; z: number }; w.x = o[k]!; w.y = o[k + 1]!; w.z = o[k + 2]!; };

export class CornerTable {
  readonly lo: number;
  readonly hi: number;
  private readonly step: number;
  private readonly data: Float64Array;
  private readonly n: number;
  private readonly val = new Float64Array(K);
  private readonly der = new Float64Array(K);

  /**
   * @param range wheel-center travel range to tabulate (mm); trimmed if the linkage can't reach it
   * @param n     number of grid points
   * @param extra a point on one of the moving bodies to track through travel
   */
  constructor(corner: DoubleWishbone, rack: number, range: [number, number], n = 41, extra?: TrackedPoint) {
    const qs = Array.from({ length: n }, (_, i) => range[0] + ((range[1] - range[0]) * i) / (n - 1));
    const states = corner.sweep(qs, (q) => ({ travel: q, rack, driver: 'wheelCenter' }));
    // Keep the contiguous run of converged solutions around the design position.
    const ok = states.map((s) => s.solve.status === 'converged' || s.solve.status === 'singular');
    let a = qs.findIndex((q) => q >= 0);
    if (a < 0) a = n - 1;
    let first = a;
    let last = a;
    while (first > 0 && ok[first - 1]) first--;
    while (last < n - 1 && ok[last + 1]) last++;
    this.n = last - first + 1;
    this.lo = qs[first]!;
    this.hi = qs[last]!;
    this.step = (range[1] - range[0]) / (n - 1);
    this.data = new Float64Array(this.n * K);
    for (let i = 0; i < this.n; i++) {
      const s = states[first + i]!;
      const p = s.points;
      const L = springLength(s);
      const ex = extra ? corner.pointOn(s, extra.body, extra.point) : p.wheelCenter;
      // Material velocity of the upright point at the contact: follow that point to the neighbours.
      const iA = Math.max(first, first + i - 1);
      const iB = Math.min(last, first + i + 1);
      const material = corner.designPointOf(s, 'upright', p.contact);
      const pa = corner.pointOn(states[iA]!, 'upright', material);
      const pb = corner.pointOn(states[iB]!, 'upright', material);
      const dq = qs[iB]! - qs[iA]!;
      this.data.set([p.wheelCenter.x, p.wheelCenter.y, p.wheelCenter.z, p.contact.x, p.contact.y, p.contact.z,
        s.spinAxis.x, s.spinAxis.y, s.spinAxis.z, L ?? NaN, ex.x, ex.y, ex.z,
        (pb.x - pa.x) / dq, (pb.y - pa.y) / dq, (pb.z - pa.z) / dq], i * K);
    }
  }

  /** Interpolated values and derivatives at travel q (clamped to the table range). */
  at(q: number): CornerSampleAt {
    this.fill(q, K);
    const val = this.val, der = this.der;
    return {
      wc: vec3(val[0]!, val[1]!, val[2]!),
      cp: vec3(val[3]!, val[4]!, val[5]!),
      axis: normalize(vec3(val[6]!, val[7]!, val[8]!)),
      L: val[9]!,
      ex: vec3(val[10]!, val[11]!, val[12]!),
      dwc: vec3(der[0]!, der[1]!, der[2]!),
      dcp: vec3(der[3]!, der[4]!, der[5]!),
      dcpm: vec3(val[13]!, val[14]!, val[15]!),
      dL: der[9]!,
      dex: vec3(der[10]!, der[11]!, der[12]!),
    };
  }

  /**
   * As `at(q)`, written into `out`'s own vectors (Round 14, the restructure: the world model reads each corner here five
   * times a step; a new object of ten vectors a read was most of what the tables allocated). The same arithmetic, so the
   * same values. `out` is the caller's, one per corner (mirrored corners may share a table).
   */
  atInto(q: number, out: CornerSampleAt): CornerSampleAt {
    this.fill(q, K);
    const val = this.val, der = this.der;
    put(out.wc, val, 0);
    put(out.cp, val, 3);
    // normalize (vec3.ts): × 1 / √(x² + y² + z²).
    const ax = val[6]!, ay = val[7]!, az = val[8]!;
    const len = Math.sqrt(ax * ax + ay * ay + az * az);
    if (len < 1e-15) throw new Error('Cannot normalize a zero-length vector');
    const il = 1 / len, axis = out.axis as { x: number; y: number; z: number };
    axis.x = ax * il; axis.y = ay * il; axis.z = az * il;
    out.L = val[9]!;
    put(out.ex, val, 10);
    put(out.dwc, der, 0);
    put(out.dcp, der, 3);
    put(out.dcpm, val, 13);
    out.dL = der[9]!;
    put(out.dex, der, 10);
    return out;
  }

  /** As `wcAt(q)`, into `out` (Round 14). */
  wcInto(q: number, out: { x: number; y: number; z: number }): Vec3 {
    this.fill(q, 3);
    out.x = this.val[0]!; out.y = this.val[1]!; out.z = this.val[2]!;
    return out;
  }

  /** Only the wheel center at travel q (as `at(q).wc`, the same arithmetic; Round 11, M3g: the world model's wheel-path
   * curvature reads it three times per corner per evaluation). */
  wcAt(q: number): Vec3 {
    this.fill(q, 3);
    return vec3(this.val[0]!, this.val[1]!, this.val[2]!);
  }

  /**
   * Round 34, L2: what the driving model reads of a corner at travel q, into the caller's arrays by channel: the values of
   * the wheel center (0–2), the axis as tabulated (6–8), the spring's length (9), the tracked point's height (11) and the
   * contact's material velocity (13–15); the slopes of the wheel center, the spring's length and the tracked point's
   * height. `wcOnly`: the wheel center's values alone. The same arithmetic as `at`.
   */
  read(q: number, wcOnly: boolean, val: Float64Array, der: Float64Array): void {
    const f = (Math.min(this.hi, Math.max(this.lo, q)) - this.lo) / this.step, n = this.n, d = this.data;
    const i = Math.min(n - 2, Math.max(0, Math.floor(f))), t = f - i, t2 = t * t, t3 = t2 * t;
    const inside = i >= 1 && i + 2 <= n - 1, o = i * K;
    const list = wcOnly ? WC_CHANNELS : READ_CHANNELS, m = list.length;
    for (let j = 0; j < m; j++) {
      const k = list[j]!, P1 = d[o + k]!, P2 = d[o + K + k]!;
      const P0 = inside ? d[o - K + k]! : rowAt(d, n, i - 1, k), P3 = inside ? d[o + 2 * K + k]! : rowAt(d, n, i + 2, k);
      const a1 = -P0 + P2, a2 = 2 * P0 - 5 * P1 + 4 * P2 - P3, a3 = -P0 + 3 * P1 - 3 * P2 + P3;
      val[k] = 0.5 * (2 * P1 + a1 * t + a2 * t2 + a3 * t3);
      if (!wcOnly && j < SLOPES) der[k] = (0.5 * (a1 + 2 * a2 * t + 3 * a3 * t2)) / this.step;
    }
  }

  /** The first kn channels' values and derivatives at travel q, into val and der. */
  private fill(q: number, kn: number): void {
    const val = this.val, der = this.der;
    const qq = Math.min(this.hi, Math.max(this.lo, q));
    const f = (qq - this.lo) / this.step;
    const i = Math.min(this.n - 2, Math.max(0, Math.floor(f)));
    const t = f - i;
    // Samples past either end are extrapolated linearly from the last two (repeating the end sample would
    // halve the slope there: a motion ratio or wheel path at full droop / bump read as half of what it is).
    const n = this.n, d = this.data;
    const t2 = t * t, t3 = t2 * t;
    // (Round 11, M3g: the rows read straight from the table where all four are inside it — the world model reads this
    // table five times per corner per evaluation.)
    const inside = i >= 1 && i + 2 <= n - 1;
    const o1 = i * K;
    for (let k = 0; k < kn; k++) {
      const P0 = inside ? d[o1 - K + k]! : rowAt(d, n, i - 1, k), P1 = inside ? d[o1 + k]! : rowAt(d, n, i, k), P2 = inside ? d[o1 + K + k]! : rowAt(d, n, i + 1, k), P3 = inside ? d[o1 + 2 * K + k]! : rowAt(d, n, i + 2, k);
      const a1 = -P0 + P2;
      const a2 = 2 * P0 - 5 * P1 + 4 * P2 - P3;
      const a3 = -P0 + 3 * P1 - 3 * P2 + P3;
      val[k] = 0.5 * (2 * P1 + a1 * t + a2 * t2 + a3 * t3);
      der[k] = (0.5 * (a1 + 2 * a2 * t + 3 * a3 * t2)) / this.step;
    }
  }
}
