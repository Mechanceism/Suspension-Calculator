/**
 * Powertrain curves for the graphs (round 10, L1): torque and power against rpm, and the push at the driven
 * wheels against road speed (with the drag it works against). Sampled from the same model the runs use
 * (`motorTorque`, `wheelDrive`), so the graph and the tests can't disagree.
 */
import { motorTorque, wheelDrive, type Powertrain } from './powertrain';

export interface CurvePoint { rpm: number; torque: number; /** kW */ power: number }

/** The rpm the curve starts at: idle for gas (the engine doesn't run below it), 0 for electric. */
export const curveStartRpm = (pt: Powertrain): number =>
  pt.kind === 'gas' ? Math.max(0, Math.min(pt.idleRpm ?? 0.15 * pt.maxRpm, pt.maxRpm)) : 0;

/** Torque (N·m) and power (kW) from the start rpm to the most rpm, `n` + 1 points, plus the kinks of the model. */
export function torqueCurve(pt: Powertrain, n = 80): CurvePoint[] {
  const max = Math.max(1, pt.maxRpm), lo = curveStartRpm(pt);
  const rpms = new Set<number>();
  for (let i = 0; i <= n; i++) rpms.add(lo + ((max - lo) * i) / n);
  // Corners of the model, so the peaks are drawn where they are (not between samples).
  for (const r of [pt.torqueRpm, pt.powerRpm, electricBase(pt)]) if (r !== undefined && r > lo && r < max) rpms.add(r);
  return [...rpms].sort((a, b) => a - b).map((rpm) => {
    const torque = motorTorque(pt, rpm);
    return { rpm, torque, power: (torque * rpm * 2 * Math.PI) / 60 / 1000 };
  });
}

/** Electric: the rpm where the full torque reaches the peak power (constant power above it). */
function electricBase(pt: Powertrain): number | undefined {
  if (pt.kind !== 'electric' || pt.peakTorque <= 0) return undefined;
  return (pt.peakPower * 1000) / pt.peakTorque * (60 / (2 * Math.PI));
}

/** The highest point of a curve (the first, when it's flat). */
export function peakOf(points: CurvePoint[], key: 'torque' | 'power'): CurvePoint | null {
  let best: CurvePoint | null = null;
  for (const p of points) if (!best || p[key] > best[key] + 1e-9) best = p;
  return best;
}

export interface PushPoint { v: number; push: number; drag: number }

/**
 * The powertrain's push at the driven wheels (N) and the drag + rolling resistance (N) from standstill to
 * `vMax` (m/s): `dragArea`·v² + `rolling` (aero drag per (m/s)², rolling resistance N).
 */
export function pushCurve(pt: Powertrain, radius: number, dragArea: number, rolling: number, vMax: number, n = 80): PushPoint[] {
  const out: PushPoint[] = [];
  for (let i = 0; i <= n; i++) {
    const v = (vMax * i) / n;
    out.push({ v, push: wheelDrive(pt, v, radius).force, drag: dragArea * v * v + rolling });
  }
  return out;
}
