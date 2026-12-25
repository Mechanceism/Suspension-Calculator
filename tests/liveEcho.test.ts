// Round 27, P7c: the link can't keep Fusion busy. The add-in asks for a tick only once the last is done, spaced to a
// share of Fusion's main thread, keeping what it watches; the app answers moves that change nothing a few times only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useApp, defaultDesign } from '../src/app/store';
import { initHistory, resetHistory } from '../src/app/history';
import { connectLive, disconnectLive, setSocketMaker, useLive, ECHO_LIMIT, ECHO_MS } from '../src/app/live/liveLink';
import { fusionAddinPy } from '../src/app/live/fusionAddin';

/* eslint-disable @typescript-eslint/no-explicit-any */
class FakeSock {
  readyState = 0;
  sent: any[] = [];
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  constructor(public url: string) {}
  send(t: string) { this.sent.push(JSON.parse(t)); }
  close() { this.readyState = 3; this.onclose?.({} as CloseEvent); }
  open() { this.readyState = 1; this.onopen?.({} as Event); }
  recv(m: object) { this.onmessage?.({ data: JSON.stringify(m) } as MessageEvent); }
  /** Nothing listening: the socket just closes. */
  refuse() { this.readyState = 3; this.onclose?.({} as CloseEvent); }
}

const store = new Map<string, string>();
const fakeStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };

describe('the link never keeps Fusion busy', () => {
  let socks: FakeSock[];
  const last = () => socks.at(-1)!;
  const pair = (s = last()) => { s.open(); s.recv({ type: 'welcome', target: 'fusion', protocol: 3, host: 'Fusion', up: 'Y' }); s.recv({ type: 'state', params: {}, points: {}, synced: null }); };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', fakeStorage);
    useApp.setState({ notice: null });
    store.clear();
    useApp.setState({ ...defaultDesign(), measureFrame: undefined, placement: undefined, travel: 0, rack: 0, rideView: null });
    useLive.setState({ status: 'off', error: null, sync: null, seenUp: null });
    initHistory();
    resetHistory();
    socks = [];
    setSocketMaker((url) => { const s = new FakeSock(url); socks.push(s); return s as any; });
  });
  afterEach(() => { disconnectLive(); useLive.setState({ status: 'off', error: null }); vi.useRealTimers(); vi.unstubAllGlobals(); });

  const designs = () => last().sent.filter((m) => m.type === 'design').length;
  const linked = () => { connectLive('fusion', '123456', 47913); pair(); vi.advanceTimersByTime(1000); };

  it('moves that change nothing: answered with the design a few times, then not, said once', () => {
    linked();
    const d0 = designs();
    expect(d0).toBeGreaterThan(0);
    for (let i = 0; i < ECHO_LIMIT + 3; i++) {
      last().recv({ type: 'points', units: 'mm', points: [] });
      vi.advanceTimersByTime(100);
    }
    expect(designs() - d0).toBe(ECHO_LIMIT);
    expect(useApp.getState().notice?.kind).toBe('warn');
    expect(useApp.getState().notice?.text).toContain('keeps sending back changes that change nothing');
    // Parameters likewise: still not answered while it keeps on.
    last().recv({ type: 'params', params: [] });
    expect(designs() - d0).toBe(ECHO_LIMIT);
  });

  it('answered again once it has been quiet a while, and on a new link', () => {
    linked();
    for (let i = 0; i < ECHO_LIMIT + 1; i++) last().recv({ type: 'points', units: 'mm', points: [] });
    const d1 = designs();
    vi.advanceTimersByTime(ECHO_MS + 10);
    last().recv({ type: 'points', units: 'mm', points: [] });
    expect(designs()).toBe(d1 + 1);
    for (let i = 0; i < ECHO_LIMIT + 1; i++) last().recv({ type: 'params', params: [] });
    linked();
    const d2 = designs();
    last().recv({ type: 'params', params: [] });
    expect(designs()).toBe(d2 + 1);
  });

  it('a move put back (unknown here) is always answered', () => {
    linked();
    const d0 = designs();
    for (let i = 0; i < ECHO_LIMIT + 3; i++) last().recv({ type: 'points', units: 'mm', points: [['NO_SUCH_POINT', 1, 2, 3]] });
    expect(designs() - d0).toBe(ECHO_LIMIT + 3);
  });

  it('the add-in: one tick at a time, spaced to a share of Fusion, what it watches kept', () => {
    const py = fusionAddinPy();
    expect(py).toContain('_tick_free.wait(10.0)');
    expect(py).toContain('_tick_free.clear()');
    expect(py).toMatch(/finally:\n\s+_st\['tick_s'\] = time\.perf_counter\(\) - a\n\s+_tick_free\.set\(\)/);
    expect(py).toContain("gap = min(5.0, max(TICK, _st.get('tick_s', 0.0) * (1.0 - DUTY) / DUTY))");
    expect(py).toContain('DUTY = 0.2');
    expect(py).toContain('def _refs(d, data, now):');
    // (Where Fusion put the points after a design, not where they were asked to go: no echo of a solver's offset.)
    expect(py).toContain("_st['sketch'][n] = _sketch_xyz(sk, pts[n])");
  });
});
