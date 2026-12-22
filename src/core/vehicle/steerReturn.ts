/**
 * Round 21, V3: the steering let go mid-turn at speed (docs/MATH.md § Return to center). The user: a caster target isn't
 * how to find the right caster — it should come from how the wheel returns: too much and it overshoots and oscillates,
 * too little and it is slow to come back.
 *
 * The car's turning (a bicycle model: sideslip velocity v and yaw rate r at a speed u, linear tires) with the steering's
 * own motion (the road-wheel angle δ, its inertia, damping and friction), the trail's torque turning the wheels back:
 *
 *     α_f = (v + a r) / u − δ,   α_r = (v − b r) / u,   F_f = −C_f α_f,   F_r = −C_r α_r
 *     m (v̇ + u r) = F_f + F_r,   I_z ṙ = a F_f − b F_r
 *     I_s δ̈ = −(e + t_p) F_f − k_s δ̇ − friction
 *
 * From a steady turn at the check's lateral g, the driver's hands come off (δ̇ = 0): how long until the steering is back
 * within 10 % of where it was (the time), and how far past center it then swings (the overshoot, % of the start). The
 * friction is Coulomb's: it holds the wheel while the trail's torque is under it, so a weak return stops short.
 */

export interface SteerReturnParams {
  /** Speed (m/s) and the turn's lateral acceleration at release (m/s²). */
  u: number;
  ay: number;
  /** Mass (kg), yaw inertia (kg·m²), the CG to the front and rear axles (m). */
  m: number;
  Iz: number;
  a: number;
  b: number;
  /** Each axle's cornering stiffness (both tires, N/rad). */
  Cf: number;
  Cr: number;
  /** The front's trail, mechanical + pneumatic (m), and the steering's inertia (kg·m²), damping (N·m·s/rad) and friction (N·m), all at the road wheels (both). */
  trail: number;
  inertia: number;
  damping: number;
  friction: number;
}

export interface SteerReturn {
  /** Time back within 10 % of the start (s; Infinity: not within the check's 5 s). */
  time: number;
  /** Past center after it, % of the start. */
  overshoot: number;
  /** Where it stopped (friction) or was at the end, % of the start. */
  rest: number;
  /** The road-wheel angle at release, rad. */
  delta0: number;
  /**
   * The trail's torque at release toward center, as a multiple of the friction (over 1: it starts back; −1 to 1: the
   * friction holds it; under −1: it turns further in). What the goal reads when the wheel doesn't come back (returnTimeValue).
   */
  pull: number;
}

/**
 * Round 21: the *Back to center* goal's reading (s): the time back; not back within the check, 5 + where it ended ÷ 10
 * plus 10 × how far the trail's pull at release is short of the friction (0 once it beats it). The last part gives a
 * wheel the friction holds a slope toward more trail (else every caster short of moving it read the same, and the
 * optimizer, freeing 33 points on the default car, saw nothing to follow). It meets the other readings at pull ±1.
 */
export function returnTimeValue(r: Pick<SteerReturn, 'time' | 'rest' | 'pull'>): number {
  return Number.isFinite(r.time) ? r.time : 5 + r.rest / 10 + 10 * Math.max(0, 1 - r.pull);
}

const T_END = 5, DT = 0.0005;

export function steerReturn(q: SteerReturnParams): SteerReturn | null {
  const { u, ay, m, Iz, a, b, Cf, Cr, trail, inertia, damping, friction } = q;
  if (!(u > 0.5) || !(Cf > 0) || !(Cr > 0) || !(m > 0) || !(Iz > 0) || !(inertia > 0)) return null;
  const L = a + b;
  // The steady turn: the axles' side forces share m·ay by the CG's place; the slips from them; the sideslip and steer.
  const r0 = ay / u, Ff0 = (m * ay * b) / L, Fr0 = (m * ay * a) / L;
  const ar0 = -Fr0 / Cr, af0 = -Ff0 / Cf;
  const v0 = u * ar0 + b * r0;
  const d0 = (v0 + a * r0) / u - af0;
  if (!(Math.abs(d0) > 1e-6)) return null;
  // (The trail's torque at release toward center, −sign(δ0)·(−trail·Ff0), against the friction.)
  const pull = Math.max(-100, Math.min(100, (trail * Ff0 * Math.sign(d0)) / Math.max(friction, 1e-9)));
  const f = (s: number[], stuck: boolean): number[] => {
    const [v, r, d, w] = s as [number, number, number, number];
    const Ff = -Cf * ((v + a * r) / u - d), Fr = -Cr * ((v - b * r) / u);
    const Tt = -trail * Ff - damping * w;
    // Friction against the motion; at rest, holding up to its size.
    const Tf = stuck ? -Tt : Math.abs(w) > 1e-6 ? -Math.sign(w) * friction : -Math.sign(Tt) * Math.min(friction, Math.abs(Tt));
    return [(Ff + Fr) / m - u * r, (a * Ff - b * Fr) / Iz, w, stuck ? 0 : (Tt + Tf) / inertia];
  };
  let s = [v0, r0, d0, 0];
  const sg = Math.sign(d0);
  let time = Infinity, overshoot = 0, stuck = false;
  for (let t = 0; t < T_END; t += DT) {
    // Stuck while the trail's torque can't beat the friction (the wheel at rest).
    const [v, r, d] = s as [number, number, number, number];
    const Tt = -trail * -Cf * ((v + a * r) / u - d);
    stuck = Math.abs(s[3]!) < 1e-4 && Math.abs(Tt) <= friction;
    if (stuck) s[3] = 0;
    const k1 = f(s, stuck), k2 = f(s.map((x, i) => x + (DT / 2) * k1[i]!), stuck), k3 = f(s.map((x, i) => x + (DT / 2) * k2[i]!), stuck), k4 = f(s.map((x, i) => x + DT * k3[i]!), stuck);
    const w0 = s[3]!;
    s = s.map((x, i) => x + (DT / 6) * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!));
    // The wheel slowing through rest against the friction stops there (it doesn't swing on through the friction).
    if (!stuck && w0 !== 0 && Math.sign(s[3]!) !== Math.sign(w0)) s[3] = 0;
    const d1 = s[2]! * sg;
    if (time === Infinity && d1 <= 0.1 * Math.abs(d0)) time = t + DT;
    if (time !== Infinity) overshoot = Math.max(overshoot, -d1 / Math.abs(d0));
    if (!s.every(Number.isFinite)) return null;
  }
  return { time, overshoot: 100 * overshoot, rest: (100 * Math.abs(s[2]!)) / Math.abs(d0), delta0: d0, pull };
}
