/**
 * Round 39, T9 (the user: "Strengths dropdown really should be a section in the design left window"): the parts'
 * strengths are a topic of the Design tab's inputs, One corner's and Whole car's. From any other tab, whose left window
 * is something else, they open in their own window (as Window → Part strengths does anywhere).
 */
import { useApp } from './store';
import { openWindow } from './windows/windowStore';

export function openStrength() {
  const s = useApp.getState();
  if (s.workspace !== 'corner' && s.workspace !== 'vehicle') { openWindow('strength'); return; }
  if (s.workspace === 'corner') s.set('leftTab', 'strength'); else s.set('vehicleTab', 'strength');
  openWindow('inputs');
}
