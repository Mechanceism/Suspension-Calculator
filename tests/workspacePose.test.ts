import { describe, it, expect, beforeAll } from 'vitest';
import { useApp } from '../src/app/store';
import { installWorkspacePoses, carryPoseOver, resetWorkspacePoses } from '../src/app/workspacePose';
import { usePlayback } from '../src/app/panels/Playback';
import { useCompareView } from '../src/app/compareView';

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

  it('Results at the sliders never shows a playback frame; Tests gets it back (round 38)', () => {
    const frame = { pose: { heave: 1, roll: 0.02, pitch: 0 }, travel: { FL: 1, FR: 2, RL: 3, RR: 4 } } as unknown as NonNullable<ReturnType<typeof g>['rideView']>;
    useCompareView.setState({ mode: 'vehicles' });
    go('tests');
    useApp.setState({ lateralG: 0.5, rideView: frame, gripView: use });
    usePlayback.setState({ playing: true });
    go('compare');
    expect(g().rideView).toBeNull();
    expect(g().gripView).toBeNull();
    expect(usePlayback.getState().playing).toBe(false);
    useApp.setState({ lateralG: 1 }); // (a slider moved in Results)
    go('tests');
    expect(g().rideView).toBe(frame);
    expect(g().lateralG).toBe(0.5);
    // By way of the Design tab, both ways.
    go('compare'); go('vehicle'); go('compare');
    expect(g().rideView).toBeNull();
    go('vehicle'); go('tests');
    expect(g().rideView).toBe(frame);
    // Results' own Tests page plays runs: the frame stays.
    useCompareView.setState({ mode: 'tests' });
    go('compare');
    expect(g().rideView).toBe(frame);
    useCompareView.setState({ mode: 'vehicles' });
    go('vehicle');
    useApp.setState({ rideView: null, gripView: null });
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
