/**
 * Undo / redo for every design edit (Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z).
 *
 * The store is watched: when the design changes, the design as it was before is pushed onto the
 * undo stack. Quick bursts (typing, nudging, slider steps within 600 ms) count as one step, and a
 * whole drag counts as one step (recorded when the drag ends). Switching the active corner is not an
 * edit (the saved design is unchanged). New / Open start a fresh history.
 */
import { create } from 'zustand';
import { activePointKeys, layoutOf, selectedPoints, useApp, pickDesign, type DesignState, type EditableGeometry, type Selection } from './store';
import { componentDefs } from './components';
import { designSnapshot } from './project';

const LIMIT = 200;
const BURST_MS = 600;

export const useHistory = create<{ canUndo: boolean; canRedo: boolean }>(() => ({ canUndo: false, canRedo: false }));

const past: DesignState[] = [];
const future: DesignState[] = [];
let committed: DesignState | null = null;
let committedKey = '';
let lastChange = 0;
let restoring = false;
let started = false;
/** Round 29, K1: a console command running (its changes are one step), and whether it has made its step yet. */
let grouping = 0;
let groupPushed = false;

const publish = () => useHistory.setState({ canUndo: past.length > 0, canRedo: future.length > 0 });

/** Round 18, S4: the driving search's learning isn't an edit (no undo step, and undo keeps it). */
const withoutLearning = (d: DesignState): DesignState => (d.vehicleOptimizer?.heldLearning ? { ...d, vehicleOptimizer: { ...d.vehicleOptimizer, heldLearning: undefined } } : d);

function snapshot(): { d: DesignState; key: string } {
  const d = pickDesign(useApp.getState());
  return { d, key: designSnapshot(withoutLearning(d)) };
}

/** Start watching the store (once). */
export function initHistory(): void {
  if (started) return;
  started = true;
  ({ d: committed, key: committedKey } = snapshot());
  const keys = Object.keys(committed) as (keyof DesignState)[];
  useApp.subscribe((s, prev) => {
    if (restoring || s.interacting) return;
    const dragEnded = prev.interacting && !s.interacting;
    if (!dragEnded && keys.every((k) => s[k] === prev[k])) return;
    const { d, key } = snapshot();
    if (key === committedKey) { committed = d; return; } // e.g. corner switch: same design
    const now = performance.now();
    if (dragEnded || (grouping ? !groupPushed : now - lastChange > BURST_MS) || !past.length) {
      past.push(committed!);
      if (past.length > LIMIT) past.shift();
      if (grouping) groupPushed = true;
    }
    future.length = 0;
    committed = d;
    committedKey = key;
    lastChange = dragEnded ? 0 : now;
    publish();
  });
}

function stillThere(g: EditableGeometry, sel: NonNullable<Selection>): boolean {
  const on = activePointKeys(g.kind, layoutOf(g), g.steerMechanism, g.steeredAxle, g.second);
  if (sel.kind !== 'component') return selectedPoints(sel, () => []).every((k) => on.includes(k));
  return !componentDefs(g.damperArm, g.kind, layoutOf(g), g.pushrodOn ?? 'lca', g.steerMechanism, !!g.steeredAxle, g.second)[sel.id].absent;
}

function restore(d: DesignState) {
  restoring = true;
  const learning = useApp.getState().vehicleOptimizer?.heldLearning;
  const next: DesignState = d.vehicleOptimizer ? { ...d, vehicleOptimizer: { ...d.vehicleOptimizer, heldLearning: learning } } : d;
  // (What was picked stays picked while the corner still has it: a turn undone, the part is still in hand.)
  const { selection: sel, activeCorner } = useApp.getState();
  try {
    useApp.setState({ ...next, selection: null });
    const s = useApp.getState();
    if (sel && s.activeCorner === activeCorner && stillThere(s.geom, sel)) useApp.setState({ selection: sel });
  } finally { restoring = false; }
  committed = next;
  committedKey = designSnapshot(withoutLearning(next));
  lastChange = 0;
  publish();
}

export function undo(): void {
  const d = past.pop();
  if (!d || !committed) return;
  future.push(committed);
  restore(d);
}

export function redo(): void {
  const d = future.pop();
  if (!d || !committed) return;
  past.push(committed);
  restore(d);
}

/**
 * Round 29, K1: everything `fn` changes is one undo step of its own (a console command): not merged with an edit just
 * before it, nor with the next.
 */
export async function asOneStep<T>(fn: () => T | Promise<T>): Promise<T> {
  grouping++;
  if (grouping === 1) groupPushed = false;
  try { return await fn(); } finally {
    grouping--;
    if (!grouping) lastChange = 0;
  }
}

/** Forget the history (after New / Open). */
export function resetHistory(): void {
  past.length = 0;
  future.length = 0;
  ({ d: committed, key: committedKey } = snapshot());
  lastChange = 0;
  publish();
}
