/** Round 38, step 3: which topic of the Tests tab's inputs is shown. */
import { create } from 'zustand';

export type TestTopic = 'list' | 'setup' | 'segments' | 'driver' | 'road' | 'rules';
export const useTestTopic = create<{ topic: TestTopic }>(() => ({ topic: 'list' }));
export const setTestTopic = (topic: TestTopic) => useTestTopic.setState({ topic });
