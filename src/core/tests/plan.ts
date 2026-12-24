/**
 * Speeds as maximums (user review 4, U4e): plan the speed along a whole test from what the car can do at a
 * grip target, never above a segment's set speeds.
 *
 * The car's limits at the grip target t (a share of the tires' peak grip, default 95 %):
 *   cornering   a_y ≤ t · min(μ_front, μ_rear) · g   (bank helps: v² ≤ g (a_y,max + sign(κ) sin θ) / (|κ| cos θ))
 *   braking     each braked axle carries its share of the braking (the bias) within its grip, with the load
 *               moving forward by x·h/L: front β x ≤ t μ_f (f + x h/L), rear (1 − β) x ≤ t μ_r (r − x h/L), and
 *               within the brake system's force per axle (when modeled)
 *   driving     the driven axles (split d to the front): d x ≤ t μ_f (f − x h/L), (1 − d) x ≤ t μ_r (r + x h/L)
 * with f, r the static load shares and x in g. Braking and driving share each axle's tires with its cornering
 * (combinedLimit: the grip ellipse at the axle's load after the weight transfer); grade and rolling
 * resistance add or take away.
 * The profile v(s) on a ≈ 1 m grid: v ≤ the set speed (each segment's v₀ → v₁, as maximums) and the cornering
 * speed; a forward pass accelerates as the drive allows, a backward pass brakes as the brakes allow, so the car
 * brakes **earlier** (in the segments before) to arrive at what a turn or a braking segment needs.
 *
 * Shapes (the driver's ways of taking a segment, tried in turn when one fails over time): the plan as above
 * (brake before, hold, accelerate out); brake in / accelerate out (no throttle in the first half); coast in /
 * accelerate out (no pedals in the first half); hold the segment's lowest speed throughout; speed up in /
 * slow down out (lower at the ends, its lowest speed at the middle).
 */
import { G, type SegmentSpec, gradeAlong, vertCurvature } from './segments';

/** What the car can do (from its static grip). */
export interface PlanCar {
  /** Peak side grip ÷ load per axle at static (the tire model, load sensitivity included). */
  muFront: number;
  muRear: number;
  /** Peak braking / driving grip ÷ load per axle (default: the side grip). */
  muLongFront?: number;
  muLongRear?: number;
  /** Static front load share (0–1), CG height and wheelbase (mm). */
  frontShare: number;
  cgHeight: number;
  wheelbase: number;
  /** Track (mm): cornering moves load to the outside wheels (the inside one locks / spins first). */
  track?: number;
  /** Front shares of the braking and of the drive (0–1). */
  brakeBias: number;
  driveSplit: number;
  /** Round 24, W4: a center differential that isn't open: the front shares of the drive it allows (the best is taken). */
  driveBand?: [number, number];
  brakesFront: boolean;
  brakesRear: boolean;
  drivenFront: boolean;
  drivenRear: boolean;
  /** Brake system: the most braking force per axle (N), when modeled. */
  brakeForce?: { front: number; rear: number };
  mass: number;
  rollingResistance?: number;
  /** Powertrain (F5): the most force it pushes the car with at speed v (m/s), N. None: only the tires limit the drive. */
  drive?: (v: number) => number;
  /**
   * Powertrain: the most speed its one gear allows (m/s, the most rpm). The plan never goes faster: down a hill
   * the driver brakes to hold it (round 4, F26 — the riding lawnmower, governed to 9 km/h, was planned to roll
   * down the Rally stage's 8 % downhill to 28 km/h and spun in the next turn).
   */
  gearTop?: number;
  /**
   * Round 24, W6: several motors — the most each axle's motors push at speed v (N; Infinity: the tires only). The drive's
   * front share is then whatever the tires and these allow (`drive` the most of all of them together).
   */
  driveAxles?: (v: number) => { front: number; rear: number };
  /** Aero drag ÷ speed², N/(m/s)² (½ ρ CdA; 0 / none = no drag). */
  dragArea?: number;
  /**
   * Side grip ÷ load per axle measured in turns of these radii (m, ascending) at the planned push — e.g. a
   * locked axle scrubs more in a tight turn. Between them by curvature, beyond them the nearest; none: the
   * constant `muFront` / `muRear`.
   */
  lateralAt?: { radius: number; front: number; rear: number }[];
}

/** Each axle's side grip ÷ load in a turn of curvature `kappa` (1/m; 0 = straight). */
export function lateralMu(car: PlanCar, kappa = 0): { front: number; rear: number } {
  const t = car.lateralAt;
  const k = Math.abs(kappa);
  if (!t?.length || k < 1e-9) return { front: car.muFront, rear: car.muRear };
  // By curvature: the widest turn (smallest 1/R) last.
  const pts = t.map((x) => ({ k: 1 / x.radius, front: x.front, rear: x.rear })).sort((a, b) => a.k - b.k);
  if (k <= pts[0]!.k) return { front: pts[0]!.front, rear: pts[0]!.rear };
  const last = pts[pts.length - 1]!;
  if (k >= last.k) return { front: last.front, rear: last.rear };
  let i = 0;
  while (i + 1 < pts.length && pts[i + 1]!.k < k) i++;
  const a = pts[i]!, b = pts[i + 1]!, u = (k - a.k) / (b.k - a.k);
  return { front: a.front + (b.front - a.front) * u, rear: a.rear + (b.rear - a.rear) * u };
}

export type PlanShape = 'plan' | 'brakeIn' | 'coastIn' | 'hold' | 'accelIn';

export interface PlanOptions {
  /**
   * Grip only (round 4, F6): the segments' set speeds aren't caps — the turns, braking and accelerating are
   * limited by the grip alone, the straights by the powertrain, the drag and the rolling resistance; without a
   * powertrain by the grip and the drag alone (round 13, O5b: the top speed that stood in for it is gone — it held
   * back optimizing). The test still starts at its first segment's start speed and ends at most at its last
   * segment's end speed.
   */
  gripOnly?: { /** Segments the ladder drives at their own set speeds after all (round 4, F11). */ capped?: boolean[] };
  /**
   * Per segment (round 5): keep the wheels down over a crest (the pass rules want at least 3 on the ground): the plan
   * slows so the tires keep 30 % of their load — over a transition by its own curvature, at an abrupt crest by the
   * grade change spread over the wheelbase. Absent / false: the car may take a crest flat out (and fly).
   */
  wheelsDown?: boolean[];
  /**
   * Round 17, R12a: per segment, the share of the tires' load (0–1) to keep over a crest where `wheelsDown` (at an abrupt
   * one between two segments, the more of theirs): the ladder's crest rungs (CREST_KEEPS). Absent: 0.3.
   */
  crestKeep?: number[];
  /**
   * Round 12, N8 (the user: "a segment can be broken into smaller accelerate and braking chunks … the segments were
   * designed to be building blocks for the user, not necessarily the driver's limitation"): per segment, where (m into
   * it) its grip target and way of taking it begin — from there to its end; before it the car is driven at `base`
   * (the test's push) its own planned way. Absent / 0: the whole segment.
   */
  from?: number[];
  /** The push outside a segment's stretch (`from`); absent: the segment's own target throughout. */
  base?: number;
  /**
   * Round 13, O4: the planned line (line.ts): its curvature (1/m, + left) and its length per metre of road at a distance s
   * along segment i. The cornering limits then come from the line's curvature at each point (not the segment's one
   * radius) and the speeds change over the line's length; the plans carry both (`k`, `l`). Absent: the road's center.
   * (A segment with a lateral g set keeps it.)
   */
  line?: (segment: number, s: number) => { k: number; stretch: number };
  /**
   * Round 13, O11: per segment, the speed through its turns as a share of what its push corners at (within its stretch,
   * `from`): the turn taken slower while the braking into it and the accelerating out keep the push. Absent / 1: all of it.
   */
  corner?: number[];
  /**
   * Round 18, S9: per segment, its steady drift's acceleration toward the turn's centre (V² / R, m/s²; null: not a
   * drift): through its turn no faster than the drift holds there (√(that ÷ the curvature)).
   */
  drift?: (number | null)[];
  /**
   * Round 18, S12: per segment, the share of their grip the tires have at their temperature as the driver feels it (the
   * last drive's as it began the segment; on the first, soaked at the air's): its grip targets that much lower (cold
   * slicks taken gently, warm ones pushed). Absent / 1: all of it.
   */
  gripFeel?: number[];
  /**
   * Round 18, S13: the wind along the course felt (m/s, + against the car's motion) at a distance s along segment i: the
   * drag on the speed through the air (v + it). Absent: still air.
   */
  headwind?: (segment: number, s: number) => number;
}

/** The most speed over a crest of curvature κ (1/m, < 0) that leaves the tires `keep` of their load (30 %): √((1 − keep)·g·cos γ ÷ |κ|). */
export const crestSpeed = (kappa: number, grade = 0, keep = 0.3) => (kappa < 0 ? Math.sqrt((Math.max(0, 1 - keep) * G * Math.cos(grade)) / -kappa) : Infinity);
export const SHAPE_LABEL: Record<PlanShape, string> = {
  plan: 'brake before, accelerate out', brakeIn: 'brake in, accelerate out', coastIn: 'coast in, accelerate out',
  hold: 'hold the speed', accelIn: 'speed up in, slow down out',
};

/**
 * A segment's planned speeds: v at distances s along it (m, m/s; s from 0 to its distance, piecewise constant acceleration).
 * Round 13, O4, on the planned line: `k` the line's curvature at each point (1/m, + left) and `l` the distance along the
 * line from the segment's start (m) — the time and the acceleration are over the line's length.
 */
export interface SegmentPlan { s: number[]; v: number[]; k?: number[]; l?: number[] }

/** The most braking and driving (in g, before cornering takes its share) at a grip target. */
export function longLimits(car: PlanCar, target: number, kappa = 0): { brake: number; drive: number; lateral: number } {
  const f = car.frontShare, r = 1 - f, hL = car.cgHeight / Math.max(car.wheelbase, 1);
  const mf = target * (car.muLongFront ?? car.muFront), mr = target * (car.muLongRear ?? car.muRear);
  const top = Math.max(mf, mr);
  // Braking.
  let brake = top;
  const beta = !car.brakesRear ? 1 : !car.brakesFront ? 0 : Math.min(1, Math.max(0, car.brakeBias));
  if (!car.brakesFront && !car.brakesRear) brake = 0;
  else {
    if (beta > 0) { const den = beta - mf * hL; if (den > 1e-9) brake = Math.min(brake, (mf * f) / den); }
    if (beta < 1) brake = Math.min(brake, (mr * r) / ((1 - beta) + mr * hL));
    const W = car.mass * G;
    if (car.brakeForce) {
      if (beta > 0 && car.brakeForce.front > 0) brake = Math.min(brake, car.brakeForce.front / (beta * W));
      if (beta < 1 && car.brakeForce.rear > 0) brake = Math.min(brake, car.brakeForce.rear / ((1 - beta) * W));
    }
  }
  // Driving.
  let drive = top;
  const d = !car.drivenRear ? 1 : !car.drivenFront ? 0 : Math.min(1, Math.max(0, car.driveSplit));
  const driveAt = (d: number) => {
    let x = top;
    if (d > 0) x = Math.min(x, (mf * f) / (d + mf * hL));
    if (d < 1) { const den = (1 - d) - mr * hL; if (den > 1e-9) x = Math.min(x, (mr * r) / den); }
    return x;
  };
  if (!car.drivenFront && !car.drivenRear) drive = 0;
  else if (car.drivenFront && car.drivenRear && car.driveBand) drive = bestInBand(driveAt, car.driveBand);
  else drive = driveAt(d);
  const lat = lateralMu(car, kappa);
  return { brake: Math.max(0, brake), drive: Math.max(0, drive), lateral: target * Math.min(lat.front, lat.rear) };
}

/**
 * The most braking or driving (g) while cornering at a_y (g): each axle within its grip ellipse at its load
 * after the fore-aft weight transfer, (F_x / μ_x W_axle)² + (F_y / μ_y W_axle)² ≤ t², with the cornering
 * split by the static loads (F_y = share · a_y) and the braking / driving by the bias / split; within the
 * brake system's force. Solved by bisection (the use grows with x).
 */
export function combinedLimit(car: PlanCar, target: number, ay: number, kind: 'brake' | 'drive', kappa = 0): number {
  const f = car.frontShare, r = 1 - f, hL = car.cgHeight / Math.max(car.wheelbase, 1);
  const mxF = car.muLongFront ?? car.muFront, mxR = car.muLongRear ?? car.muRear;
  const brake = kind === 'brake';
  const onF = brake ? car.brakesFront : car.drivenFront, onR = brake ? car.brakesRear : car.drivenRear;
  if (!onF && !onR) return 0;
  // (W4: through a center differential that isn't open, the best front share in its band.)
  if (!brake && onF && onR && car.driveBand && car.driveBand[1] - car.driveBand[0] > 1e-9) {
    const { driveBand: _, ...fixed } = car;
    return bestInBand((s) => combinedLimit({ ...fixed, driveSplit: s }, target, ay, kind, kappa), car.driveBand);
  }
  const share = !onR ? 1 : !onF ? 0 : Math.min(1, Math.max(0, brake ? car.brakeBias : car.driveSplit));
  const W = car.mass * G;
  // Each axle's lighter (inside) wheel: half the axle's braking / driving (shared equally between its wheels)
  // on its load after the sideways transfer (a_y · h / track, split by the axle's static share).
  const hT = car.track && car.track > 0 ? car.cgHeight / car.track : 0;
  const lat = lateralMu(car, kappa);
  const wheelUse = (fx: number, axleLoad: number, axleShare: number, mx: number, my: number) => {
    const inside = Math.max(1e-6, axleLoad / 2 - axleShare * ay * hT);
    const lat = (axleShare * ay) / (my * Math.max(axleLoad, 1e-6)); // the axle's cornering use (each wheel's force ∝ its load)
    return Math.max(Math.hypot(fx / (mx * Math.max(axleLoad, 1e-6)), lat), Math.hypot(fx / 2 / (mx * inside), lat));
  };
  const use = (x: number) => {
    const wf = Math.max(1e-6, brake ? f + x * hL : f - x * hL), wr = Math.max(1e-6, brake ? r - x * hL : r + x * hL);
    const uf = wheelUse(share * x, wf, f, mxF, lat.front);
    const ur = wheelUse((1 - share) * x, wr, r, mxR, lat.rear);
    let u = Math.max(uf, ur) / target;
    if (brake && car.brakeForce) {
      if (share > 0 && car.brakeForce.front > 0) u = Math.max(u, (share * x * W) / car.brakeForce.front);
      if (share < 1 && car.brakeForce.rear > 0) u = Math.max(u, ((1 - share) * x * W) / car.brakeForce.rear);
    }
    return u;
  };
  if (use(0) >= 1) return 0;
  let lo = 0, hi = 2.5 * Math.max(mxF, mxR);
  if (use(hi) <= 1) return hi;
  for (let k = 0; k < 30; k++) { const m = (lo + hi) / 2; if (use(m) <= 1) lo = m; else hi = m; }
  return lo;
}

/**
 * Round 24, W6: the most driving (g) with each axle's own motors (`push`, N): the best front share s within the tires'
 * combined limit, with F·s ≤ the front's push and F·(1 − s) ≤ the rear's.
 */
export function axlesDriveLimit(car: PlanCar, target: number, ay: number, kappa: number, push: { front: number; rear: number }): number {
  const { driveBand: _, ...fixed } = car;
  const W = car.mass * G;
  const f = car.drivenFront && push.front > 0, r = car.drivenRear && push.rear > 0;
  if (!f && !r) return 0;
  if (!f) return Math.min(combinedLimit({ ...fixed, drivenFront: false }, target, ay, 'drive', kappa), push.rear / W);
  if (!r) return Math.min(combinedLimit({ ...fixed, drivenRear: false }, target, ay, 'drive', kappa), push.front / W);
  return bestInBand((s) => Math.min(combinedLimit({ ...fixed, driveSplit: s }, target, ay, 'drive', kappa), push.front / (Math.max(s, 1e-9) * W), push.rear / (Math.max(1 - s, 1e-9) * W)), [0, 1]);
}

/**
 * W4: the most of `limit(share)` over a band of front shares. Each axle's own limit falls (the front) or rises (the
 * rear) with the share, so their smaller one has a single peak: a golden-section search, the band's ends checked.
 */
function bestInBand(limit: (share: number) => number, [lo, hi]: [number, number]): number {
  if (hi - lo <= 1e-9) return limit(lo);
  const g = (Math.sqrt(5) - 1) / 2;
  let a = lo, b = hi, c = b - g * (b - a), d = a + g * (b - a), fc = limit(c), fd = limit(d);
  for (let k = 0; k < 24; k++) {
    if (fc < fd) { a = c; c = d; fc = fd; d = a + g * (b - a); fd = limit(d); }
    else { b = d; d = c; fd = fc; c = b - g * (b - a); fc = limit(c); }
  }
  return Math.max(fc, fd, limit(lo), limit(hi));
}

/** A segment starting slower than this (m/s) starts from rest: only its own plan applies (see planSpeeds). */
export const LAUNCH_SPEED = 1;

const hasLatG = (sg: SegmentSpec) => sg.latG !== null && sg.latG !== undefined && Number.isFinite(sg.latG);
const kappaOf = (sg: SegmentSpec) => (sg.path === 'straight' || hasLatG(sg) ? 0 : (sg.path === 'left' ? 1 : -1) / Math.max(sg.radius, 0.1));

/**
 * Plan the speeds of a chain of segments. `target` and `shape` per segment (a grip target and a way of taking
 * it); the result has each segment's planned speeds and the whole test's time.
 */
export function planSpeeds(segments: SegmentSpec[], car: PlanCar, target: number[], shapeIn: PlanShape[] = [], opts: PlanOptions = {}): { plans: SegmentPlan[]; time: number } {
  // A segment that starts from rest (a launch) is only taken its own way: braking or coasting in, holding its
  // lowest speed or easing up from it all mean staying at 0 there (round 5: the trophy truck's launch failed at
  // the full push, the ladder tried "hold the speed" — 0 km/h — and the driver crawled 100 s at its 0.5 m/s
  // minimum, which passed every check). The ladder skips a way that plans the same speeds, so it goes on to push less.
  const shape = segments.map((sg, i) => (sg.v0 < LAUNCH_SPEED ? 'plan' : shapeIn[i] ?? 'plan')) as PlanShape[];
  // Grip only: nothing caps the straights (the powertrain, the drag and the rolling resistance limit them; without
  // a powertrain the tires' push and the drag — O5b).
  const free = !!opts.gripOnly;
  const dragA = Math.max(0, car.dragArea ?? 0), mass = Math.max(car.mass, 1e-6);
  const last = segments.length - 1;
  // The grid: each segment from 0 to its distance in ≈ 1 m steps (shared boundary points).
  /** capT: the grip target of the segment whose limit `cap` is (at a boundary, the stricter side's). */
  /** t: the grip target here; zone: within its segment's stretch (`from`: its target and shape apply). */
  /** st: the line's length per metre of road from here to the next point (1 on the road's center). */
  type P = { seg: number; s: number; cap: number; capT: number; t: number; zone: boolean; kappa: number; grade: number; bank: number; coast: boolean; st: number; hw: number };
  const pts: P[] = [];
  const crr = car.rollingResistance ?? 0;
  segments.forEach((sg, i) => {
    const n = Math.max(2, Math.ceil(sg.distance / 1));
    const k0 = Math.abs(kappaOf(sg));
    const latAtK = (t: number, kap: number) => {
      const ka = Math.abs(kap);
      if (!(ka > 1e-9)) return Infinity;
      const lim = longLimits(car, t, ka);
      return Math.sqrt(Math.max(0.01, (G * (lim.lateral + Math.sign(kap) * Math.sin(sg.bank))) / (ka * Math.max(Math.cos(sg.bank), 0.2))));
    };
    const latAt = (t: number) => (k0 > 1e-9 ? latAtK(t, kappaOf(sg)) : Infinity);
    const onLine = !!opts.line && !hasLatG(sg);
    // (S12: the grip felt at the tires' temperature.)
    const feel = Math.min(1, Math.max(0.05, opts.gripFeel?.[i] ?? 1));
    const tIn = (target[i] ?? 0.95) * feel, from = Math.max(0, opts.from?.[i] ?? 0), tOut = opts.base !== undefined ? opts.base * feel : tIn;
    const vLatIn = latAt(tIn), vLatOut = from > 0 && Math.abs(tOut - tIn) > 1e-12 ? latAt(tOut) : vLatIn;
    for (let k = 0; k <= n; k++) {
      const s = (sg.distance * k) / n;
      // N8: within the stretch its target (and shape), before it the test's push.
      const zone = !(from > 0 && s < from - 1e-9), tHere = zone ? tIn : tOut;
      // O4: on the line, its curvature here.
      const ln = onLine ? opts.line!(i, s) : null;
      const kHere = ln ? ln.k : kappaOf(sg);
      const vLat = ln ? latAtK(tHere, kHere) : zone ? vLatIn : vLatOut;
      // Grip only: no set speeds — but the test's end speed (e.g. a stop box) at its end.
      const capped = !free || !!opts.gripOnly?.capped?.[i];
      const vSet = !capped
        ? (i === last && k === n ? sg.v1 : Infinity)
        : Math.sqrt(Math.max(0, sg.v0 * sg.v0 + ((sg.v1 * sg.v1 - sg.v0 * sg.v0) * k) / n));
      // Keeping the wheels down over a transition's crest (round 5).
      const vCrest = opts.wheelsDown?.[i] ? crestSpeed(vertCurvature(sg, s), gradeAlong(sg, s), opts.crestKeep?.[i]) : Infinity;
      const cf = zone ? Math.min(1, Math.max(0.1, opts.corner?.[i] ?? 1)) : 1;
      const ad = opts.drift?.[i], vDrift = ad && ad > 0 && Math.abs(kHere) > 1e-6 ? Math.sqrt(ad / Math.abs(kHere)) : Infinity;
      const p: P = { seg: i, s, cap: Math.min(vSet, vLat * cf, vDrift, car.gearTop ?? Infinity, vCrest), capT: tHere, t: tHere, zone, kappa: kHere, grade: gradeAlong(sg, s), bank: sg.bank, coast: !!sg.coast, st: ln ? Math.max(0.2, ln.stretch) : 1, hw: opts.headwind ? opts.headwind(i, s) : 0 };
      if (k === 0 && pts.length) {
        // The boundary: the lower of both sides' limits.
        const prev = pts[pts.length - 1]!;
        // An abrupt crest here (the grade drops with no transition): its change spread over the wheelbase (round 5).
        if (opts.wheelsDown?.[i] || opts.wheelsDown?.[i - 1]) {
          const before = segments[i - 1]!, drop = gradeAlong(sg, 0) - gradeAlong(before, before.distance);
          const keep = Math.max(opts.wheelsDown?.[i] ? opts.crestKeep?.[i] ?? 0.3 : 0, opts.wheelsDown?.[i - 1] ? opts.crestKeep?.[i - 1] ?? 0.3 : 0);
          if (drop < -1e-6) p.cap = Math.min(p.cap, crestSpeed(drop / Math.max(car.wheelbase / 1000, 0.5), gradeAlong(sg, 0), keep));
        }
        if (p.cap < prev.cap) { prev.cap = p.cap; prev.capT = p.capT; }
        if (Math.abs(p.kappa) > Math.abs(prev.kappa)) prev.kappa = p.kappa;
        continue;
      }
      pts.push(p);
    }
  });
  const N = pts.length;
  if (!N) return { plans: segments.map(() => ({ s: [0], v: [0] })), time: 0 };
  const sAbs: number[] = [];
  { let base = 0; let last = -1; for (const p of pts) { if (p.seg !== last) { if (last >= 0) base += segments[last]!.distance; last = p.seg; } sAbs.push(base + p.s); } }
  // Per point: the most acceleration / deceleration (m/s²) at speed v, with the cornering's share of the grip.
  // (N8: the shapes act within the segment's stretch; its first half is the stretch's.)
  const fromOf = (i: number) => Math.min(Math.max(0, opts.from?.[i] ?? 0), segments[i]!.distance);
  const firstHalf = (p: P) => { const a = fromOf(p.seg); return p.s < a + (segments[p.seg]!.distance - a) / 2; };
  const tOf = (p: P) => p.t;
  const shapeAt = (p: P) => (p.zone ? shape[p.seg] ?? 'plan' : 'plan');
  const accel = (p: P, v: number) => {
    const sh = shapeAt(p);
    const resist = Math.sin(p.grade) + crr;
    const va = v + p.hw, drag = (dragA * va * Math.abs(va)) / mass; // (S13: on the speed through the air)
    if (p.coast || ((sh === 'brakeIn' || sh === 'coastIn') && firstHalf(p))) return -G * resist - drag; // no throttle
    const ay = (v * v * Math.abs(p.kappa)) / G;
    // The tires' drive at the push, within what the powertrain gives at this speed.
    // (W6: several motors — each axle within its own motors' push.)
    let push = G * (car.driveAxles ? axlesDriveLimit(car, tOf(p), ay, p.kappa, car.driveAxles(v)) : combinedLimit(car, tOf(p), ay, 'drive', p.kappa));
    if (car.drive) push = Math.min(push, Math.max(0, car.drive(v)) / mass);
    return push - G * resist - drag;
  };
  const decel = (p: P, v: number, t = tOf(p)) => {
    const sh = shapeAt(p);
    const resist = Math.sin(p.grade) + crr;
    const va = v + p.hw, drag = (dragA * va * Math.abs(va)) / mass; // (S13: on the speed through the air)
    if (p.coast || (sh === 'coastIn' && firstHalf(p))) return Math.max(0, G * resist + drag); // no brakes
    const ay = (v * v * Math.abs(p.kappa)) / G;
    return Math.max(0, G * (combinedLimit(car, t, ay, 'brake', p.kappa) + resist) + drag);
  };
  const pass = (cap: number[]) => {
    const caps0 = cap;
    const v = cap.slice();
    v[0] = Math.min(v[0]!, segments[0]!.v0);
    for (let i = 0; i + 1 < N; i++) {
      const ds = (sAbs[i + 1]! - sAbs[i]!) * pts[i]!.st;
      v[i + 1] = Math.min(v[i + 1]!, Math.sqrt(Math.max(0, v[i]! * v[i]! + 2 * accel(pts[i]!, v[i]!) * ds)));
    }
    // Braking for what comes later is done at the grip target of the segment that needs it (`carry`: where
    // the braking began), when that is lower: a segment taken at a lowered target keeps its margin while the
    // car slows for it, so a turn before it isn't braked at the turn's own (higher) target — the car enters
    // that turn slower and does the slowing on the straight before.
    // N8: a segment eased off over a stretch only (`from`) is braked for at its own push before that stretch (the car
    // brakes harder, later, into it) — and so are the segments before it, the braking having left the lowered part.
    let carry = tOf(pts[N - 1]!), carrySeg = pts[N - 1]!.seg;
    for (let i = N - 1; i > 0; i--) {
      const ds = (sAbs[i]! - sAbs[i - 1]!) * pts[i - 1]!.st;
      const p = pts[i - 1]!, own = tOf(p);
      if (!p.zone && p.seg === carrySeg && carry < own) carry = own;
      const braked = Math.sqrt(v[i]! * v[i]! + 2 * decel(p, v[i]!, Math.min(own, carry)) * ds);
      if (braked < v[i - 1]!) v[i - 1] = braked; // slowing for later on: keep its target
      else { carry = v[i - 1]! >= caps0[i - 1]! - 1e-9 ? Math.min(own, p.capT) : own; carrySeg = p.seg; } // held at a limit: that limit's target
    }
    return v;
  };
  let caps = pts.map((p) => p.cap);
  let v = pass(caps);
  // Shapes that set the speeds inside a segment from its lowest planned speed.
  if (shape.some((x) => x === 'hold' || x === 'accelIn')) {
    caps = caps.slice();
    segments.forEach((sg, i) => {
      const sh = shape[i];
      if (sh !== 'hold' && sh !== 'accelIn') return;
      const idx = pts.map((p, k) => (p.seg === i && p.zone ? k : -1)).filter((k) => k >= 0);
      if (!idx.length) return;
      const lo = Math.min(...idx.map((k) => v[k]!));
      const a = fromOf(i), len = sg.distance - a;
      for (const k of idx) {
        const u = len > 0 ? (pts[k]!.s - a) / len : 0;
        caps[k] = Math.min(caps[k]!, sh === 'hold' ? lo : lo * (0.9 + 0.1 * (1 - Math.abs(2 * u - 1))));
      }
    });
    v = pass(caps);
  }
  // Back to segments (the shared boundary point is each segment's end and the next one's start).
  const lined = !!opts.line;
  const plans: SegmentPlan[] = segments.map(() => (lined ? { s: [], v: [], k: [], l: [] } : { s: [], v: [] }));
  // O4: the distance along the line from each segment's start.
  const lAt: number[] = [0];
  for (let k = 1; k < N; k++) lAt.push(lAt[k - 1]! + (sAbs[k]! - sAbs[k - 1]!) * pts[k - 1]!.st);
  const lStart = segments.map(() => 0);
  pts.forEach((p, k) => {
    const pl = plans[p.seg]!;
    if (lined && !pl.s.length) lStart[p.seg] = lAt[k]!;
    pl.s.push(p.s);
    pl.v.push(v[k]!);
    if (lined) { pl.k!.push(p.kappa); pl.l!.push(lAt[k]! - lStart[p.seg]!); }
    const next = segments[p.seg + 1];
    if (next && Math.abs(p.s - segments[p.seg]!.distance) < 1e-9) {
      const nx = plans[p.seg + 1]!;
      nx.s.push(0); nx.v.push(v[k]!);
      if (lined) { lStart[p.seg + 1] = lAt[k]!; nx.k!.push(p.kappa); nx.l!.push(0); }
    }
  });
  let time = 0;
  for (const pl of plans) time += planDuration(pl);
  return { plans, time };
}

// ---------------------------------------------------------------- reading a plan

const MIN_V = 0.3;
/** Time to cover a plan (constant acceleration between its points). */
export function planDuration(pl: SegmentPlan): number {
  const d = pl.l && pl.l.length === pl.s.length ? pl.l : pl.s;
  let t = 0;
  for (let k = 1; k < d.length; k++) t += (2 * (d[k]! - d[k - 1]!)) / Math.max(MIN_V, pl.v[k]! + pl.v[k - 1]!);
  return t;
}
/** O4: the planned line's curvature at distance s along the segment (1/m, + left; null: planned on the road's center). */
export function planCurvature(pl: SegmentPlan, s: number): number | null {
  if (!pl.k || pl.k.length !== pl.s.length) return null;
  if (pl.s.length < 2) return pl.k[0] ?? 0;
  const k = pieceAt(pl, Math.min(Math.max(s, 0), pl.s[pl.s.length - 1]!));
  const s0 = pl.s[k]!, s1 = pl.s[k + 1]!, u = s1 > s0 ? Math.min(1, Math.max(0, (s - s0) / (s1 - s0))) : 0;
  return pl.k[k]! + (pl.k[k + 1]! - pl.k[k]!) * u;
}
const pieceAt = (pl: SegmentPlan, s: number) => {
  let lo = 0, hi = pl.s.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pl.s[m]! <= s) lo = m; else hi = m; }
  return lo;
};
/** Planned speed and acceleration at distance s along the segment. */
export function planAt(pl: SegmentPlan, s: number): { v: number; a: number } {
  if (pl.s.length < 2) return { v: pl.v[0] ?? 0, a: 0 };
  const k = pieceAt(pl, Math.min(Math.max(s, 0), pl.s[pl.s.length - 1]!));
  const s0 = pl.s[k]!, s1 = pl.s[k + 1]!, v0 = pl.v[k]!, v1 = pl.v[k + 1]!;
  // (On the line the speed changes over the line's length between the points: the acceleration per metre of it.)
  const dl = pl.l && pl.l.length === pl.s.length ? pl.l[k + 1]! - pl.l[k]! : s1 - s0;
  const a = dl > 0 ? (v1 * v1 - v0 * v0) / (2 * dl) : 0;
  const u = s1 > s0 ? (Math.min(Math.max(s, s0), s1) - s0) / (s1 - s0) : 0;
  return { v: Math.sqrt(Math.max(0, v0 * v0 + (v1 * v1 - v0 * v0) * u)), a };
}
/** Where the car is t seconds into the segment: distance, speed, acceleration. */
export function planAtTime(pl: SegmentPlan, t: number): { s: number; v: number; a: number } {
  let left = Math.max(0, t);
  const lined = !!pl.l && pl.l.length === pl.s.length;
  for (let k = 1; k < pl.s.length; k++) {
    // (On the line: the time over the line's length, the distance back in metres of road.)
    const ds = pl.s[k]! - pl.s[k - 1]!, dl = lined ? pl.l![k]! - pl.l![k - 1]! : ds, v0 = pl.v[k - 1]!, v1 = pl.v[k]!;
    const dt = (2 * dl) / Math.max(MIN_V, v0 + v1);
    const a = dl > 0 ? (v1 * v1 - v0 * v0) / (2 * dl) : 0;
    if (left <= dt || k === pl.s.length - 1) {
      const tt = Math.min(left, dt);
      const along = Math.min(dl, v0 * tt + 0.5 * a * tt * tt);
      return { s: pl.s[k - 1]! + (dl > 0 ? (along / dl) * ds : 0), v: Math.max(0, v0 + a * tt), a };
    }
    left -= dt;
  }
  return { s: pl.s[pl.s.length - 1] ?? 0, v: pl.v[pl.v.length - 1] ?? 0, a: 0 };
}
