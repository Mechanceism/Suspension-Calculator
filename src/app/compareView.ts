/**
 * What Results shows (its own module so the model hooks can read it without the panels): Corners (round 16, R2: the
 * Corner page's view, sliders, curves and results for every car), Vehicles, Tests or Character; the pinned rows,
 * the test row picked, and (Corners) whether every corner's table is shown, not only the active corner's.
 */
import { create } from 'zustand';
import type { CornerId } from '../core/vehicle/vehicle';

/**
 * Round 22, W3: All four's colors — each corner its own line in the curves and its label in the 3D grid (four hues
 * told apart with any colour vision, checked on the panels' background); each car its own dashes.
 */
export const CORNER_COLORS: Record<CornerId, string> = { FL: '#338ced', FR: '#e76624', RL: '#00a888', RR: '#d28e05' };
export const CAR_DASHES = ['', '6 4', '2 3', '10 3 2 3'];
export const carDash = (i: number) => CAR_DASHES[i % CAR_DASHES.length]!;

/** Round 23, step 4: Strength — the current design's parts coloured by the tests' worst loads. */
export type CompareMode = 'corners' | 'vehicles' | 'tests' | 'character' | 'strength';
const loadPins = (): string[] => { try { return JSON.parse(localStorage.getItem('susp.comparePins') ?? '[]') as string[]; } catch { return []; } };
export const useCompareView = create<{ mode: CompareMode; pins: string[]; onlyDiff: boolean; picked: string | null; allCorners: boolean }>(() => ({
  mode: 'vehicles', pins: loadPins(), onlyDiff: false, picked: null, allCorners: false,
}));
