/**
 * Round 21, V9 (the user: "use the real value maximums that were used in the test from the real wheel's rpm at that
 * moment"): through a drive over time, the torque and power the driveline actually delivered to the road — all the
 * driven wheels together, after every gear, so the gears and the final drive don't matter — against the driven wheels'
 * real rpm at that moment (spinning up in a burnout as they do), the most at each rpm. Only what the test used: no
 * target top speed, no reconstruction. A real car built to or above the curve can drive the test as it was driven.
 *
 * Each driven tire's drive force as delivered: what the driveline asked of it held at its grip (the world tire's
 * forward force, its drive's share of it while the brake also pulls); past the grip the rest spins the wheel up. Its
 * torque F·r (r the loaded radius), its power F × its tread's speed (the wheel's real spin, so a spinning wheel takes
 * more power for the same push). The driven wheels' rpm: their mean spin (as a differential's output turns).
 */
import { CORNER_IDS, type CornerId } from '../vehicle/vehicle';

/** rpm per bin. */
export const DRIVE_BIN = 5;

/** The most torque (N·m) and power (W) delivered at each rpm bin (its index × DRIVE_BIN), as gathered. */
export type DriveBins = Record<number, [number, number]>;

/** One point of the curve: the bin's rpm, the most torque (N·m) and power (W) delivered there. */
export interface DrivePoint { rpm: number; torque: number; power: number }

/** What one check of the drive gives: each driven corner's tire forces, its loaded radius (m) and its tread's speed (m/s). */
export interface DriveTire { driveAsk: number; brakeAsk: number; fx: number; radius: number; tread: number }

/** The driveline's delivered torque and power and the driven wheels' rpm now, or null when it isn't driving. */
export function driveNow(tires: Partial<Record<CornerId, DriveTire>>): { rpm: number; torque: number; power: number } | null {
  let torque = 0, power = 0, w = 0, n = 0;
  for (const id of CORNER_IDS) {
    const t = tires[id];
    if (!t) continue;
    const r = Math.max(t.radius, 0.05);
    w += t.tread / r; n++;
    if (!(t.driveAsk > 0)) continue;
    const want = t.driveAsk + t.brakeAsk;
    // (Held at the grip, the tire's force scales the drive and the brake alike: the drive's share of it.)
    const F = Math.abs(want) > 1e-9 ? Math.max(0, (t.fx * t.driveAsk) / want) : 0;
    torque += F * r;
    power += F * Math.max(0, t.tread);
  }
  if (!n || !(torque > 0)) return null;
  const rpm = ((w / n) * 60) / (2 * Math.PI);
  return rpm >= 0 ? { rpm, torque, power } : null;
}

/** Adds a moment to the bins (the most at its rpm). */
export function addDrive(bins: DriveBins, d: { rpm: number; torque: number; power: number } | null): void {
  if (!d) return;
  const k = Math.round(d.rpm / DRIVE_BIN);
  const b = bins[k];
  if (!b) bins[k] = [d.torque, d.power];
  else { if (d.torque > b[0]) b[0] = d.torque; if (d.power > b[1]) b[1] = d.power; }
}

/** The bins as a curve, by rpm. */
export function driveCurve(bins: DriveBins): DrivePoint[] {
  return Object.keys(bins).map(Number).sort((a, b) => a - b).map((k) => ({ rpm: k * DRIVE_BIN, torque: bins[k]![0], power: bins[k]![1] }));
}

/** Several runs' curves as one: the most of all at each rpm. */
export function driveEnvelope(curves: DrivePoint[][]): DrivePoint[] {
  const bins: DriveBins = {};
  for (const c of curves) for (const p of c) addDrive(bins, p);
  return driveCurve(bins);
}
