import { describe, it, expect, beforeAll } from 'vitest';
import { useApp } from '../src/app/store';
import { installWorkspacePoses, carryPoseOver, resetWorkspacePoses } from '../src/app/workspacePose';
import { usePlayback } from '../src/app/panels/Playback';

const go = (w: 'vehicle' | 'tests' | 'corner' | 'compare') => useApp.getState().set('workspace', w);
const g = () => useApp.getState();
const use = { FL: 0.9, FR: 0.8, RL: 0.7, RR: 0.6 };

describe('Tests keep their own pose (round 10, L2 review)', () => {
  beforeAll(() => { installWorkspacePoses(); resetWorkspacePoses(); });

  it('a played run stays in Tests: the Vehicle view gets its own pose back, Tests its own', () => {
    go('vehicle');
    useApp.setState({ lateralG: 0.4, longitudinalG: 0, roadBank: 0, gripView: null, loadView: null });
    go('tests');
    expect(g().lateralG).toBe(0.4); // first time in: the design's pose
    // Playback poses the car.
    useApp.setState({ lateralG: 1.2, longitudinalG: -0.5, roadBank: 8, gripView: use, loadView: use });
    usePlayback.setState({ playing: true });
    go('vehicle');
    expect(g().lateralG).toBe(0.4);
    expect(g().longitudinalG).toBe(0);
    expect(g().roadBank).toBe(0);
    expect(g().gripView).toBeNull();
    expect(g().loadView).toBeNull();
    expect(usePlayback.getState().playing).toBe(false);
    // Back to Tests: the frame it was on.
    go('tests');
    expect(g().lateralG).toBe(1.2);
    expect(g().gripView).toEqual(use);
    // Tests ↔ Results share the playback side; Corner is on the design side.
    go('compare');
    expect(g().lateralG).toBe(1.2);
    go('corner');
    expect(g().lateralG).toBe(0.4);
  });

  it('Show in Vehicle view carries the state over', () => {
    go('tests');
    useApp.setState({ lateralG: 0.95, gripView: use, testView: { segment: 1, sample: 0 } });
    carryPoseOver();
    go('vehicle');
    expect(g().lateralG).toBe(0.95);
    expect(g().gripView).toBeNull();
    expect(g().testView).toBeNull();
    // Only that once: the next trip out of Tests restores again.
    go('tests');
    useApp.setState({ lateralG: 0.2 });
    go('vehicle');
    expect(g().lateralG).toBe(0.95);
  });
});
