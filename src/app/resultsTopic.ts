/** Round 38, step 3: which topic of the results is shown, for one corner, the whole car and a test. */
import { create } from 'zustand';

export type CornerResultTopic = 'all' | 'geometry' | 'spring' | 'steering' | 'tire' | 'strength';
export type VehicleResultTopic = 'all' | 'grip' | 'aero' | 'body' | 'transfer' | 'braking' | 'corners';
export type TestResultTopic = 'result' | 'power' | 'parts';
export const useResultsTopic = create<{ corner: CornerResultTopic; vehicle: VehicleResultTopic; test: TestResultTopic }>(() => ({ corner: 'all', vehicle: 'all', test: 'result' }));
