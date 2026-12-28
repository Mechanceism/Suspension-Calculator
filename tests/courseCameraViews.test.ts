import { describe, it, expect, vi } from 'vitest';

// The user (after round 11): the dynamic view gets the Vehicle view's quick views and loses Overhead (chase's Top now).
describe('the dynamic view\'s cameras', () => {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };

  it('a saved overhead camera opens as chase; chase and free otherwise kept', async () => {
    for (const [saved, want] of [['overhead', 'chase'], ['free', 'free'], ['chase', 'chase']] as const) {
      localStorage.setItem('susp.testView', JSON.stringify({ camera: saved, follow: 'track' }));
      vi.resetModules();
     await import('./engineSetup');
      await import('./engineSetup'); // (The engine again, for the fresh modules.)
      const { useTestView } = await import('../src/app/viewport/CourseView');
      expect(useTestView.getState().camera).toBe(want);
      expect(useTestView.getState().follow).toBe('track');
    }
    localStorage.removeItem('susp.testView');
  });

  it('locked rides with the frame by default, or a part picked on the car; the choice is kept', async () => {
    store.clear();
    vi.resetModules();
    await import('./engineSetup');
    let m = await import('../src/app/viewport/CourseView');
    expect(m.useTestView.getState().lockTo).toBe('frame');
    m.setTestView({ camera: 'locked', lockTo: 'RR:lca' });
    vi.resetModules();
    await import('./engineSetup');
    m = await import('../src/app/viewport/CourseView');
    expect(m.useTestView.getState().camera).toBe('locked');
    expect(m.useTestView.getState().lockTo).toBe('RR:lca');
    // A lock to a corner saved before parts could be picked: its hub. Something unknown: the frame.
    for (const [saved, want] of [['FL', 'FL:hub'], ['nonsense', 'frame']] as const) {
      store.set('susp.testView', JSON.stringify({ camera: 'locked', lockTo: saved }));
      vi.resetModules();
      await import('./engineSetup');
      m = await import('../src/app/viewport/CourseView');
      expect(m.useTestView.getState().lockTo).toBe(want);
    }
    expect(['frame', 'FL:hub', 'FR:lca', 'RL:uca', 'RL:lca1', 'FL:tieRod', 'RR:spring'].map(m.lockLabel))
      .toEqual(['Frame', 'FL wheel and upright', 'FR lower arm', 'RL upper arm', 'RL lower link 2', 'FL tie rod', 'RR coilover']);
    store.clear();
  });

  it("a part's frame turns with its points: an arm by its triangle, a link along its length with the frame's up", async () => {
    const THREE = await import('three');
    const { frameFromPoints } = await import('../src/app/viewport/CourseView');
    const tri = [new THREE.Vector3(0, 0, 300), new THREE.Vector3(0, 0, -300), new THREE.Vector3(500, 20, 0)];
    const q0 = frameFromPoints(tri, new THREE.Quaternion());
    // Moved and turned as one body: its frame turned the same (the camera then sees it still).
    const R = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, -0.4, 0.1));
    const moved = tri.map((v) => v.clone().applyQuaternion(R).add(new THREE.Vector3(100, -50, 2000)));
    const q1 = frameFromPoints(moved, new THREE.Quaternion());
    expect(q1.angleTo(R.clone().multiply(q0))).toBeLessThan(1e-6);
    // A link: along it, the frame's up completing it (a turn of the frame about the link's own length turns it too).
    const link = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(400, 0, 0)];
    const ql = frameFromPoints(link, new THREE.Quaternion());
    expect(new THREE.Vector3(1, 0, 0).applyQuaternion(ql).toArray().map((v) => +v.toFixed(9))).toEqual([1, 0, 0]);
    expect(new THREE.Vector3(0, 1, 0).applyQuaternion(ql).y).toBeCloseTo(1, 9);
    // Too few points: the frame's own turn.
    expect(frameFromPoints([link[0]!], R).angleTo(R)).toBeLessThan(1e-6); // acos near 1: ~1e-8 noise
  });

  it('the quick views are the Vehicle view\'s: Top looks straight down with the front at the top, Bottom straight up', async () => {
    const { VIEWS } = await import('../src/app/viewport/Viewport');
    expect(Object.values(VIEWS).map((v) => v.label)).toEqual(['Front', 'Rear', 'Outboard', 'Inboard', 'Top', 'Bottom', 'Iso']);
    expect(VIEWS.top.polar).toBeLessThan(1e-3);
    expect(VIEWS.top.azimuth).toBeCloseTo(Math.PI, 9); // a hair behind: the front toward the screen's top
    expect(VIEWS.bottom.polar).toBeGreaterThan(Math.PI - 1e-3);
  });
});
