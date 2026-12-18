/**
 * Round 16, R4 (the user: "If a trophy truck needs to land 6ft then the user should be able to optimize to support
 * that"): the drop a car's suspension can take before it runs out of travel, by energy — the steady stage of the
 * *Survives a drop* goal (the Tests / Whole car optimizer also drives the real drop: drop.ts).
 *
 * Let go from H above its rest pose, the car lands and its body comes down until the suspension is at full bump. By
 * then gravity has done m·g·(H + s) (s: how far the body sinks below rest: each corner's travel to full bump and its
 * tire's extra squash, weighted by the corners' loads at rest), and the springs, bump stops and tires hold it:
 *
 *   E = Σ [U(L_bump) − U(L_rest)] + Σ ∫ F dδ (tire, from its rest load to its load at full bump)
 *   U(L) = ½·k·(L_free − L)² (L < L_free) + ½·k_stop·(L_stop − L)² (L < L_stop)
 *
 * so H_max = E ÷ (m·g) − s. The dampers' share is left out, as are what breaks and the driver, so on its own this is
 * far on the safe side (a quarter to a half of the real drop height: the dampers take most of a real landing). The
 * optimizer calibrates it: before a run the starting design's real drop height H₀ (drop.ts) sets k so that
 * k·E₀ ÷ (m·g) − s₀ = H₀, and the goal reads k·E ÷ (m·g) − s (`dropCalibration`).
 */
import { springForce, type SpringSpec } from '../suspension/spring';
import { solveLoadedHeight } from '../tire/model';
import { CORNER_IDS, type CornerId, type VehicleInput, type VehicleResult } from './vehicle';

const G = 9.80665;

/** The spring and bump stop's stored energy at mount length L, N·mm. */
export function springEnergy(s: SpringSpec, L: number): number {
  const a = Math.max(0, s.freeLength - L);
  const b = s.bumpStopLength !== undefined && s.bumpStopRate ? Math.max(0, s.bumpStopLength - L) : 0;
  return 0.5 * s.rate * a * a + (b > 0 ? 0.5 * s.bumpStopRate! * b * b : 0);
}

export interface DropEnergy {
  /** The drop it takes before the suspension runs out of travel, m (below 0: it bottoms standing still), with the calibration. */
  height: number;
  /** What the springs, bump stops and tires take between rest and full bump, J. */
  energy: number;
  /** How far the body sinks from rest to full bump, mm (load-weighted over the corners). */
  sink: number;
  /** Each corner: its share of the energy (J) and its sink (mm). */
  corners: Record<CornerId, { energy: number; sink: number }>;
}

/** `input`: the car (vehicleInputOf); `rest`: it solved at rest (no accelerations); `k`: the calibration (× the energy). */
export function dropEnergy(input: VehicleInput, rest: VehicleResult, k = 1): DropEnergy | null {
  if (!rest.converged) return null;
  let E = 0, sW = 0, W = 0;
  const corners = {} as DropEnergy['corners'];
  for (const c of input.corners) {
    const rc = rest.corners[c.id];
    const qs = rc.travel, qb = c.rigid ? qs : c.table.hi;
    const a = c.table.at(qs), b = c.table.at(qb);
    const travel = Math.max(0, qb - qs);
    const Es = c.rigid || !Number.isFinite(a.L) || !Number.isFinite(b.L) ? 0 : Math.max(0, springEnergy(c.spring, b.L) - springEnergy(c.spring, a.L));
    // The tire's load at full bump: the spring's force through the motion ratio, and the wheel's own weight.
    const Fs = Math.max(0, rc.tireLoad);
    const Fb = c.rigid || !Number.isFinite(b.L) ? Fs : Math.max(Fs, springForce(c.spring, b.L) * Math.max(0, -b.dL) + c.unsprungMass * G);
    // Its squash from Fs to Fb, and the work done on it (trapezoids over the load).
    const tilt = b.axis.y;
    const h = (F: number) => solveLoadedHeight(c.tire.model, c.tire.profile, tilt, F).centerHeight;
    const n = 8;
    let Et = 0, hPrev = h(Fs);
    const h0 = hPrev;
    for (let i = 1; i <= n; i++) {
      const F0 = Fs + ((Fb - Fs) * (i - 1)) / n, F1 = Fs + ((Fb - Fs) * i) / n;
      const hi = h(F1);
      Et += ((F0 + F1) / 2) * Math.max(0, hPrev - hi);
      hPrev = hi;
    }
    const sink = travel + Math.max(0, h0 - hPrev);
    const e = (Es + Et) / 1000;
    corners[c.id] = { energy: e, sink };
    E += e; sW += sink * Fs; W += Fs;
  }
  for (const id of CORNER_IDS) corners[id] ??= { energy: 0, sink: 0 };
  const sink = W > 0 ? sW / W : 0;
  return { height: (k * E) / (input.totalMass * G) - sink / 1000, energy: E, sink, corners };
}

/**
 * The calibration that makes the estimate read `real` (m, the real drop height) for this energy: k = (H + s)·m·g ÷ E,
 * kept within 1–10 (null: no energy to scale).
 */
export function calibrationFor(d: DropEnergy, real: number, totalMass: number): number | null {
  if (!(d.energy > 0) || !Number.isFinite(real)) return null;
  const k = ((real + d.sink / 1000) * totalMass * G) / d.energy;
  return Math.min(10, Math.max(1, k));
}
