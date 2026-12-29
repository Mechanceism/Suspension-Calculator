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
import { engine } from '../../sim/engine';
import type { SpringSpec } from '../suspension/spring';
import type { CornerId, VehicleInput, VehicleResult } from './vehicle';

/** The spring and bump stop's stored energy at mount length L, N·mm. */
export const springEnergy: (s: SpringSpec, L: number) => number = engine('springEnergy');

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
export const dropEnergy: (input: VehicleInput, rest: VehicleResult, k?: number) => DropEnergy | null = engine('dropEnergy');

/**
 * The calibration that makes the estimate read `real` (m, the real drop height) for this energy: k = (H + s)·m·g ÷ E,
 * kept within 1–10 (null: no energy to scale).
 */
export const calibrationFor: (d: DropEnergy, real: number, totalMass: number) => number | null = engine('calibrationFor');
