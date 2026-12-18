/**
 * What Results shows (its own module so the model hooks can read it without the panels): Corners (round 16, R2: the
 * Corner page's view, sliders, curves and results for every car), Vehicles, Tests or Character; the pinned rows,
 * the test row picked, and (Corners) whether every corner's table is shown, not only the active corner's.
 */
import { create } from 'zustand';

export type CompareMode = 'corners' | 'vehicles' | 'tests' | 'character';
const loadPins = (): string[] => { try { return JSON.parse(localStorage.getItem('susp.comparePins') ?? '[]') as string[]; } catch { return []; } };
export const useCompareView = create<{ mode: CompareMode; pins: string[]; onlyDiff: boolean; picked: string | null; allCorners: boolean }>(() => ({
  mode: 'vehicles', pins: loadPins(), onlyDiff: false, picked: null, allCorners: false,
}));
