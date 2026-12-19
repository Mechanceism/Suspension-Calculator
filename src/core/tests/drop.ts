/**
 * Round 11, M4d: the drop height — the highest flat drop the car takes with nothing broken and the driver unhurt.
 *
 * The world car (world.ts) is set level in its rest pose (its wheels at their static travel) over level ground, raised H
 * and let go from a standstill: it falls (its wheels drooping as their springs push them down), lands on its four tires
 * and is followed for a while after. Each step is judged as a run judges it (rideWorld.ts): each corner's force at its
 * tire against its static load, past *Part overloaded*'s rating (4.5×) part by part against their own ratings (a break),
 * (round 18, S7: and the frame giving way past *Frame gave way*'s 6× at a wheel on its bump travel stop) and the driver on the seat by Brinkley's model against the limits for about 5 % risk of injury. The height is found by
 * dropping from heights in turn: doubling from 10 cm until one fails (to 3 m at most), then halving the gap to 1 cm.
 */
import { assembleVehicle, vehicleInputOf, type VehicleProblem, type AssembledVehicle } from '../optimize/vehicle';
import { solveVehicle } from '../vehicle/vehicle';
import { dropEnergy, calibrationFor } from '../vehicle/dropEnergy';
import type { DoubleWishboneGeometry } from '../suspension/doubleWishbone';
import { CORNER_IDS, type CornerId } from '../vehicle/vehicle';
import { G } from './segments';
import { PROFILES } from './checks';
import { surfaceMap } from './surface';
import { worldCar, type WorldCar, type WorldState, type V3 } from './world';
import { newSpine, spineStep, dynamicResponse, riskCriterion, type Axis } from './injury';
import { worstPart, turn, energyText } from './rideWorld';

/** One drop. */
export interface DropOutcome {
  /** How far it was raised, m. */
  height: number;
  /** The body's speed down when its first tire touched, m/s (0: it never did). */
  landing: number;
  /** The first part past its own rating (a corner without parts of its own: its rating, part null): which, × its rating, the force at its tire (× its static load), when (s from letting go). */
  broke: { id: CornerId; part: string | null; ratio: number; r: number; t: number } | null;
  /** The driver past the limits for about 5 % risk (β > 1): the axis that gives the most, its dynamic response and limit, when. */
  hurt: { beta: number; axis: Axis; dr: number; limit: number; t: number } | null;
  /** Round 18, S7: the first corner whose frame gave way at its bump travel stop (past *Frame gave way*'s rating): by the end of the drop, how far it bent (mm) and the energy it took (J); when it began. */
  bent?: { id: CornerId; mm: number; J: number; t: number } | null;
  /** The most force at a tire (× its static load) and where. */
  peak: { r: number; id: CornerId };
  /** The driver's most β against the 5 % limits. */
  beta: number;
  /** The simulation became unstable (counts as a fail). */
  unstable?: boolean;
}

export interface DropHeight {
  /** The highest drop with nothing broken and the driver unhurt, m (to 1 cm). */
  height: number;
  /** None failed up to the search's top: `height` is the top. */
  above: boolean;
  /** The drop at `height`. */
  at: DropOutcome;
  /** The lowest drop found to fail (what limits it), or null with `above`. */
  past: DropOutcome | null;
}
/** The drop height, or why there is none (the car doesn't rest on all four tires: a tire's force can't be rated against its static load). */
export type DropResult = DropHeight | { why: string };

export interface DropOptions {
  /** The rating a corner breaks at (× its static load), default *Part overloaded*'s 4.5×. */
  breakAt?: number;
  /** Round 18, S7: the rating the frame gives way at, at a wheel on its bump travel stop (× its static load), default *Frame gave way*'s 6×; null: it never gives. */
  giveAt?: number | null;
  /** The highest drop tried, m (default 3). */
  top?: number;
  /** The search's resolution, m (default 0.01). */
  res?: number;
  /** How long after the first touch it is followed, s (default 1). */
  after?: number;
  /** Time step, s (default 0.002, as a run). */
  dt?: number;
}

const failed = (d: DropOutcome) => !!(d.broke || d.hurt || d.bent || d.unstable);

/** The level ground it falls on: a long flat straight (the car placed 10 m along it). */
const FLAT = /* @__PURE__ */ surfaceMap([{ distance: 40, path: 'straight', radius: 0, grade: 0, bank: 0 }]);

/** One drop from H (m): followed to `after` seconds past the first touch, or (`stopAtFail`) until it fails. */
export function dropOnce(p: VehicleProblem, asm: AssembledVehicle, car: WorldCar, H: number, o: DropOptions & { stopAtFail?: boolean } = {}): DropOutcome {
  const h = o.dt ?? 0.002, breakAt = o.breakAt ?? PROFILES.default.checks.partOverload?.threshold ?? 4.5;
  const st: WorldState = car.place(10);
  st.p = [st.p[0], st.p[1], st.p[2] + H];
  st.v = [0, 0, 0]; st.w = [0, 0, 0]; st.qd = [0, 0, 0, 0];
  const staticLoad = car.staticLoad;
  // Round 18, S7: the frame gives way past *Frame gave way*'s rating at a wheel on its bump travel stop (a fail).
  const giveX = o.giveAt === undefined ? PROFILES.default.checks.frameGive?.threshold ?? 6 : o.giveAt;
  car.setFrameGive(giveX === null ? null : Object.fromEntries(CORNER_IDS.map((id) => [id, giveX * Math.max(staticLoad[id], 1)])));
  const seatB: V3 = [p.cg.x / 1000, (asm.groundY + p.cg.height + (p.seat?.above ?? 0)) / 1000, (p.cg.z + (p.seat?.ahead ?? 0)) / 1000];
  const seatVel = (s: WorldState): V3 => { const r = turn(s.o, seatB), w = s.w; return [s.v[0] + w[1] * r[2] - w[2] * r[1], s.v[1] + w[2] * r[0] - w[0] * r[2], s.v[2] + w[0] * r[1] - w[1] * r[0]]; };
  // The driver sat at rest before it was let go: settled under 1 g.
  const spine = newSpine();
  spineStep(spine, [0, 0, G], h);
  const out: DropOutcome = { height: H, landing: 0, broke: null, hurt: null, peak: { r: 0, id: 'FL' }, beta: 0 };
  const spell = Object.fromEntries(CORNER_IDS.map((id) => [id, { max: 0, last: -Infinity }])) as Record<CornerId, { max: number; last: number }>;
  const fall = Math.sqrt((2 * Math.max(H, 0)) / G);
  let touched = -1;
  const maxT = fall + 0.5 + (o.after ?? 1);
  for (let n = 1; n * h <= maxT; n++) {
    const t = n * h;
    const v0 = seatVel(st), vz = st.v[2];
    const e = car.step(st, h);
    if (![...st.p, ...st.o, ...st.q].every(Number.isFinite)) { out.unstable = true; return out; }
    if (touched < 0 && CORNER_IDS.some((id) => e.tires[id].load > 1)) { touched = t; out.landing = Math.max(0, -vz); }
    const v1 = seatVel(st);
    const f = turn(st.o, [(v1[0] - v0[0]) / h, (v1[1] - v0[1]) / h, (v1[2] - v0[2]) / h + G], true);
    spineStep(spine, [f[2], f[0], f[1]], h);
    const m = riskCriterion(dynamicResponse(spine), 'medium');
    if (m.beta > out.beta) out.beta = m.beta;
    if (m.beta > 1 && !out.hurt) out.hurt = { ...m, t };
    for (let k = 0; k < CORNER_IDS.length; k++) {
      const id = CORNER_IDS[k]!, T = e.tires[id];
      const r = Math.sqrt(T.load * T.load + T.fx * T.fx + T.fy * T.fy) / Math.max(staticLoad[id], 1);
      if (r > out.peak.r) out.peak = { r, id };
      const sp = spell[id];
      if (!(r > breakAt)) { sp.max = 0; continue; }
      if (!(r > sp.max) && t - sp.last < 0.01) continue;
      sp.max = Math.max(sp.max, r); sp.last = t;
      if (out.broke) continue;
      const worst = worstPart(p, asm, id, { fx: T.fx, fy: T.fy, load: T.load, travel: st.q[k]! * 1000, rack: 0 }, staticLoad[id], breakAt);
      const past = worst ? worst.past.reduce<{ part: string; ratio: number } | null>((a, b) => (!a || b.ratio > a.ratio ? b : a), null) : r / breakAt > 1 ? { part: null, ratio: r / breakAt } : null;
      if (past) out.broke = { id, part: past.part, ratio: past.ratio, r, t };
    }
    {
      const g = car.frameGave();
      for (const id of CORNER_IDS) if (g[id].mm > 0) {
        if (!out.bent) out.bent = { id, mm: g[id].mm, J: g[id].J, t };
        else if (out.bent.id === id) { out.bent.mm = g[id].mm; out.bent.J = g[id].J; }
      }
    }
    if (o.stopAtFail && failed(out)) return out;
    if (touched >= 0 && t > touched + (o.after ?? 1)) break;
  }
  return out;
}

/** Why a car can't be dropped (a corner carries under 5 % of a quarter of its weight at rest: a tire's force can't be rated against its static load), or null. */
export function notOnAllFour(staticLoad: Record<CornerId, number>, totalMass: number): string | null {
  const each = (totalMass * G) / 4;
  const light = CORNER_IDS.filter((id) => !(staticLoad[id] > 0.05 * each));
  return light.length ? `${light.join(', ')} carr${light.length > 1 ? 'y' : 'ies'} almost no load at rest: the car doesn't rest on all four tires` : null;
}

/** The drop height of a car (assembled). */
export function dropHeight(p: VehicleProblem, asm: AssembledVehicle, o: DropOptions = {}): DropResult {
  // The car alone (a trailer would hang from the ball).
  const q: VehicleProblem = p.trailer ? { ...p, trailer: undefined } : p;
  const car = worldCar(q, asm, FLAT);
  const why = notOnAllFour(car.staticLoad, car.totalMass);
  if (why) return { why };
  const top = o.top ?? 3, res = o.res ?? 0.01;
  const ok = (H: number) => !failed(dropOnce(q, asm, car, H, { ...o, stopAtFail: true }));
  let lo = 0, hi = NaN;
  for (let H = 0.1; ; H = Math.min(top, H * 2)) {
    if (ok(H)) lo = H; else { hi = H; break; }
    if (H >= top) break;
  }
  if (Number.isNaN(hi)) return { height: top, above: true, at: dropOnce(q, asm, car, top, o), past: null };
  while (hi - lo > res + 1e-9) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) lo = mid; else hi = mid;
  }
  return { height: lo, above: false, at: dropOnce(q, asm, car, lo, o), past: dropOnce(q, asm, car, hi, o) };
}

/**
 * Round 16, R4: the *Survives a drop* goal's real check — one drop of a design from H (followed through, not stopped
 * at the first fail, for the margin): whether nothing broke and the driver was unhurt, and how close it came (`used`:
 * the larger of the most force at a tire against the break rating and the driver's β; ≥ 1 near or past a limit).
 */
export interface DropCheck {
  height: number;
  passes: boolean;
  used: number;
  outcome: DropOutcome | null;
  /** Why it couldn't be dropped (doesn't rest on all four tires, can't be assembled). */
  why?: string;
}
export function dropCheck(p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, H: number, o: DropOptions = {}): DropCheck {
  const asm = assembleVehicle(p, geometries);
  if (!asm) return { height: H, passes: false, used: NaN, outcome: null, why: 'the design can’t be assembled' };
  const q: VehicleProblem = p.trailer ? { ...p, trailer: undefined } : p;
  const car = worldCar(q, asm, FLAT);
  const why = notOnAllFour(car.staticLoad, car.totalMass);
  if (why) return { height: H, passes: false, used: NaN, outcome: null, why };
  const d = dropOnce(q, asm, car, H, o);
  const breakAt = o.breakAt ?? PROFILES.default.checks.partOverload?.threshold ?? 4.5;
  return { height: H, passes: !failed(d), used: Math.max(d.peak.r / breakAt, d.beta), outcome: d };
}

/** The check in words: "passes (62 % of the limits: FL 2.8× its static load, driver 0.31)" or what failed. */
export function dropCheckText(c: DropCheck): string {
  if (c.why) return `not driven: ${c.why}`;
  const d = c.outcome!;
  const peak = `${d.peak.id} ${d.peak.r.toFixed(1)}× its static load, driver ${d.beta.toFixed(2)} of the injury limit`;
  if (c.passes) return `passes (${Math.round(100 * c.used)} % of the limits: ${peak})`;
  if (d.unstable) return 'fails (the simulation went unstable)';
  if (d.broke) return `fails: ${d.broke.id}${d.broke.part ? ` ${d.broke.part}` : ''} broke (${d.broke.ratio.toFixed(2)}× its rating, ${d.broke.t.toFixed(2)} s)${d.hurt ? ', and the driver is hurt' : ''}`;
  if (d.bent) return `fails: the ${d.bent.id} frame gave way at its bump travel stop (${energyText(d.bent.J)}, about ${d.bent.mm.toFixed(0)} mm, ${d.bent.t.toFixed(2)} s)${d.hurt ? ', and the driver is hurt' : ''}`;
  return `fails: the driver is hurt (β ${d.hurt!.beta.toFixed(2)}, ${d.hurt!.t.toFixed(2)} s)`;
}

/**
 * R4: the Survives-a-drop goal's calibration for a design: its real drop height and the energy estimate's factor that
 * matches it (dropEnergy.ts). null: no drop height (it can't be assembled or doesn't rest on all four) or no energy.
 */
export function dropCalibrationOf(p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, o: DropOptions = {}): { k: number; real: number } | null {
  const asm = assembleVehicle(p, geometries);
  if (!asm) return null;
  const real = dropHeight(p, asm, o);
  if ('why' in real) return null;
  const input = vehicleInputOf(p, asm, { lateralG: 0, brakingG: 0, accelG: 0 });
  const e = dropEnergy(input, solveVehicle(input));
  const k = e ? calibrationFor(e, real.height, input.totalMass) : null;
  return k === null ? null : { k, real: real.height };
}

/** The drop height of a design (assembled here), or null if its geometry can't be assembled. */
export function dropHeightOf(p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, o: DropOptions = {}): DropResult | null {
  const asm = assembleVehicle(p, geometries);
  return asm ? dropHeight(p, asm, o) : null;
}
