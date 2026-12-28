/** What a linkage's solve answers (the solver is the engine's: sim/src/solver.rs). */
import type { Vec3 } from '../math/vec3';
import type { Mat3 } from '../math/mat3';

export interface Pose {
  readonly position: Vec3;
  readonly rotation: Mat3;
}

export type Poses = Record<string, Pose>;

/**
 * - converged:          all relations satisfied, motion fully determined
 * - under-constrained:  satisfied, but fewer relations than unknowns (needs more inputs)
 * - singular:           satisfied, but at/near a toggle or redundant-and-insufficient position
 * - not-converged:      relations could not all be satisfied (conflicting or unreachable inputs)
 */
export type SolveStatus = 'converged' | 'under-constrained' | 'singular' | 'not-converged';

export interface SolveResult {
  status: SolveStatus;
  poses: Poses;
  iterations: number;
  /** RMS residual at the end (mm for length constraints). */
  residualRms: number;
  /** Equations vs. unknowns vs. Jacobian rank at the solution. */
  equations: number;
  unknowns: number;
  rank: number;
  /** Conditioning indicator in [0, 1]. Near 0 means near a toggle / singular position. */
  conditioning: number;
}
