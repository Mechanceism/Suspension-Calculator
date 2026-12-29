/** Round 38 (U4): the step the Aero tab shows. */
import { create } from 'zustand';

export type AeroStep = 'use' | 'shape' | 'mesh' | 'conditions' | 'run';
export const useAeroStep = create<{ step: AeroStep }>(() => ({ step: 'use' }));
