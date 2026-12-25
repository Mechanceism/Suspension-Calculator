/** Round 30, A5: the aero sweep plan for this car, from the Aero panel or the console (`file export aero-sweep`). */
import { assembleVehicle } from '../core';
import { sweepPlan, sweepCsv } from '../core/vehicle/aeroSweep';
import { useApp } from './store';
import { buildVehicleProblem } from './optimizer';
import { downloadText } from './fileActions';

/**
 * Round 30, A5: the conditions a CFD project should run for this car (its design ride heights, travel, the tests'
 * fastest speed), as the importer's CSV with the components to fill in.
 */
export function aeroSweepCsv(): { csv: string; runs: number } | null {
  const s = useApp.getState();
  const prob = buildVehicleProblem(s).problem;
  const asm = assembleVehicle(prob, Object.fromEntries(Object.entries(prob.designs).map(([r, d]) => [r, d!.geometry])));
  if (!asm) return null;
  const top = Math.max(0, ...s.tests.flatMap((t) => t.segments.flatMap((g) => [g.speedStart.value, g.speedEnd.value])).filter((v) => Number.isFinite(v)));
  const car = { rideHeight: { front: -asm.groundY, rear: -asm.groundY }, wheelbase: prob.wheelbase, bump: s.bump, droop: s.droop, speed: 100 / 3.6, ...(top > 0 ? { topSpeed: top } : {}) };
  const rows = sweepPlan(car);
  const name = s.fileName?.replace(/\.[^.]+$/, '') || 'this car';
  return { csv: sweepCsv(rows, car, name), runs: rows.length };
}

export function exportAeroSweep(): string | null {
  const r = aeroSweepCsv();
  if (!r) { useApp.getState().notify('The car can’t be built, so there is no sweep plan for it.', 'error'); return null; }
  const file = downloadText(r.csv, 'aero-sweep-plan.csv', 'text/csv');
  useApp.getState().notify(`Aero sweep plan: ${r.runs} runs (${file}). Run them, fill in the components and import it here.`, 'info');
  return file;
}

