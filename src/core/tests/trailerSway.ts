/**
 * Trailer sway (docs/MATH.md § Towing, sway): how much the trailer swings, measured as the run goes. The trailer itself
 * is a body of the world model (world.ts, round 11, M3f); its motion gives the articulation φ (trailer heading − car
 * heading in the road's plane, + = trailer turned left). Round 11, M3f2: the old planar sway model (the trailer as a
 * second yawing body in the old road-frame handling model) is gone with that model.
 *
 * Sway is measured against a kinematic trailer driven by the same car (its axle never slips sideways): φ̇_k = v_hitch ·
 * n_k / L_t − r (n_k the kinematic trailer's left axis). The tires' steady slip offset is removed by a 1 s low pass, so
 * sway = |(φ − φ_k) − LP(φ − φ_k)|; past 30° from the kinematic trailer (or 70° from the car) it has jackknifed.
 */

export interface SwayState {
  /** The trailer's articulation, rad. */
  phi: number;
  /** The kinematic (no-slip) trailer's articulation, and the low-passed deviation from it, rad. */
  phiK: number;
  devLP: number;
}

export const newSwayState = (): SwayState => ({ phi: 0, phiK: 0, devLP: 0 });

/** Sway now (rad): the oscillation about the trailer's slow deviation from the kinematic one; jackknifed past 30° (or 70° from the car). */
export function swayOf(st: SwayState): { sway: number; jackknife: boolean } {
  const dev = st.phi - st.phiK;
  return { sway: Math.abs(dev - st.devLP), jackknife: Math.abs(dev) > 0.52 || Math.abs(st.phi) >= 1.2 };
}
