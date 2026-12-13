import { describe, it, expect, vi } from 'vitest';

// The user (after round 11): the dynamic view gets the Vehicle view's quick views and loses Overhead (chase's Top now).
describe('the dynamic view\'s cameras', () => {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };

  it('a saved overhead camera opens as chase; chase and free otherwise kept', async () => {
    for (const [saved, want] of [['overhead', 'chase'], ['free', 'free'], ['chase', 'chase']] as const) {
      localStorage.setItem('susp.testView', JSON.stringify({ camera: saved, follow: 'track' }));
      vi.resetModules();
      const { useTestView } = await import('../src/app/viewport/CourseView');
      expect(useTestView.getState().camera).toBe(want);
      expect(useTestView.getState().follow).toBe('track');
    }
    localStorage.removeItem('susp.testView');
  });

  it('locked rides with the frame by default, or a wheel\'s hub; the choice is kept', async () => {
    store.clear();
    vi.resetModules();
    let m = await import('../src/app/viewport/CourseView');
    expect(m.useTestView.getState().lockTo).toBe('frame');
    expect(m.COURSE_LOCKS).toEqual(['frame', 'FL', 'FR', 'RL', 'RR']);
    m.setTestView({ camera: 'locked', lockTo: 'RR' });
    vi.resetModules();
    m = await import('../src/app/viewport/CourseView');
    expect(m.useTestView.getState().camera).toBe('locked');
    expect(m.useTestView.getState().lockTo).toBe('RR');
    store.clear();
  });

  it('the quick views are the Vehicle view\'s: Top looks straight down with the front at the top, Bottom straight up', async () => {
    const { VIEWS } = await import('../src/app/viewport/Viewport');
    expect(Object.values(VIEWS).map((v) => v.label)).toEqual(['Front', 'Rear', 'Outboard', 'Inboard', 'Top', 'Bottom', 'Iso']);
    expect(VIEWS.top.polar).toBeLessThan(1e-3);
    expect(VIEWS.top.azimuth).toBeCloseTo(Math.PI, 9); // a hair behind: the front toward the screen's top
    expect(VIEWS.bottom.polar).toBeGreaterThan(Math.PI - 1e-3);
  });
});
