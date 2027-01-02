/**
 * Starting choice (round 9, K5): File → New… and an untitled app start ask what the project is for.
 *   Design a car  → a fresh default layout, the Vehicle workspace's Key dimensions page (choose the numbers,
 *                   the points follow).
 *   Model my car  → a fresh default layout and the setup wizard (enter a car that exists).
 *   Just explore  → a car profile as a fresh project with nothing locked (a profile normally locks what it
 *                   set as the wizard's "profile" values), in the Corner workspace.
 * Each replaces the whole project (model and tests) like File → New, after the usual "discard unsaved
 * changes?" question. The window can be closed to keep the current project.
 */
import { create } from 'zustand';
import { useApp, defaultDesign, type DesignState } from './store';
import { CAR_PROFILES, carProfileDesign } from './carProfiles';
import { confirmDiscard, type Dirty } from './fileActions';
import { modelSnapshot, testsSnapshot } from './project';
import { resetHistory } from './history';
import { openWizard } from './panels/SetupWizard';

export type StartPath = 'design' | 'model' | 'explore';

/** The window: open, and whether it was opened by the app starting (its close button then says so). */
export const useStartChoice = create<{ open: boolean; startup: boolean }>(() => ({ open: false, startup: false }));
export const openStartChoice = (startup = false) => useStartChoice.setState({ open: true, startup });
export const closeStartChoice = () => useStartChoice.setState({ open: false, startup: false });

const PREF = 'susp.startChoice';
/** Show the starting choice when the app opens (a preference, on unless turned off in the window). */
export const showAtStart = (): boolean => { try { return localStorage.getItem(PREF) !== '0'; } catch { return true; } };
export const setShowAtStart = (on: boolean) => { try { localStorage.setItem(PREF, on ? '1' : '0'); } catch { /* private mode */ } };

/**
 * Should the app open with the starting choice: the preference is on, the project is untitled and the
 * address has no options (a link with ?preset=… or ?view=… asks for a particular start already).
 */
export function startsWithChoice(search: string, fileName: string | null, pref = showAtStart()): boolean {
  return pref && fileName === null && new URLSearchParams(search).toString() === '';
}

/** Replace the project with `d` (saved as is: nothing to lose yet). False when the user kept their changes. */
async function fresh(d: DesignState, dirty: Dirty): Promise<boolean> {
  if (!await confirmDiscard(dirty)) return false;
  useApp.getState().applyDesign(d, null, modelSnapshot(d), testsSnapshot(d));
  resetHistory();
  return true;
}

/** A car profile with nothing locked. */
export function exploreDesign(id: string): DesignState {
  return { ...carProfileDesign(id), locks: {}, wizardLocks: {}, tests: [] };
}

/** Take one of the three paths (`profile`: the car profile for Just explore). Closes the window when done. */
export async function startWith(path: StartPath, dirty: Dirty, profile = CAR_PROFILES[0]!.id): Promise<boolean> {
  const p = CAR_PROFILES.find((c) => c.id === profile);
  if (path === 'explore' && !p) return false;
  if (!await fresh(path === 'explore' ? exploreDesign(profile) : defaultDesign(), dirty)) return false;
  closeStartChoice();
  const s = useApp.getState();
  if (path === 'design') {
    s.set('workspace', 'vehicle');
    s.set('vehicleTab', 'keydims');
    s.notify('New design: set the key dimensions (wheelbase, track, frame widths, ground clearance) and the points follow. Start from the default car shown (the FSAE car).');
  } else if (path === 'model') {
    s.set('workspace', 'corner');
    openWizard();
    s.notify('New model: the setup wizard walks through entering your car, easy values first. Skip a step to keep an estimate.');
  } else {
    s.set('workspace', 'corner');
    s.notify(`Exploring the ${p!.label}: ${p!.hint} Nothing is locked; every value is yours to change.`);
  }
  return true;
}
