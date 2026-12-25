// Round 27, P9: the car posed in Fusion. The app keeps the pose (the user: "Fusion is a puppet with feedback"): it
// sends the pose's points; a sketch point dragged while the app has it posed is taken back to the design here.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useApp, defaultDesign, mergedCorners } from '../src/app/store';
import { initHistory, resetHistory } from '../src/app/history';
import { connectLive, disconnectLive, setSocketMaker, useLive, POSE_MS } from '../src/app/live/liveLink';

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

describe('the car posed in Fusion', () => {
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

  const linked = () => { connectLive('fusion', '123456', 47913); pair(); vi.advanceTimersByTime(1000); };
  const poses = () => last().sent.filter((m) => m.type === 'pose');
  const designMsg = () => last().sent.filter((m) => m.type === 'design').at(-1);
  const pt = (key: 'ucaOut' | 'ucaFwd') => mergedCorners(useApp.getState()).FL.geom.points[key]!.map((f) => f.value);
  const dist = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
  const posedTo = (travel: number) => { useApp.setState({ travel }); vi.advanceTimersByTime(POSE_MS + 10); return poses().at(-1)!; };

  it('the Corner sliders: the pose sent, the arms\' outer points moved, the chassis points not', () => {
    linked();
    expect(poses()).toHaveLength(0); // (at the design position: the design is enough)
    const d = designMsg();
    const p = posedTo(25);
    expect(p).toMatchObject({ type: 'pose', units: 'mm', design: false, rev: d.rev });
    const param = (n: string) => ['X', 'Y', 'Z'].map((a) => parseFloat(d.parameters.find((q: any) => q.name === `${n}_${a}`).expr));
    expect(dist(p.points.FL_UCA_Out, param('FL_UCA_Out'))).toBeGreaterThan(20);
    expect(dist(p.points.FL_UCA_Fwd, param('FL_UCA_Fwd'))).toBeLessThan(1e-3);
    const back = posedTo(0);
    expect(back.design).toBe(true);
    expect(dist(back.points.FL_UCA_Out, param('FL_UCA_Out'))).toBeLessThan(1e-3);
  });

  it('a sketch point dragged while posed: taken back to the design (moved as far, on the arm), said, one Undo', () => {
    linked();
    const p = posedTo(25);
    const was = pt('ucaOut');
    const at = p.points.FL_UCA_Out as number[];
    // (Sent back where the pose put it: no change at all.)
    last().recv({ type: 'points', units: 'mm', via: 'sketch', points: [['FL_UCA_Out', ...at]] });
    expect(dist(pt('ucaOut'), was)).toBeLessThan(1e-6);
    last().recv({ type: 'points', units: 'mm', via: 'sketch', points: [['FL_UCA_Out', at[0]!, at[1]!, at[2]! + 5]] });
    const now = pt('ucaOut');
    expect(dist(now, was)).toBeCloseTo(5, 3); // (the arm's turn: as far, not 25 mm of travel more)
    expect(useApp.getState().notice?.text).toContain('while the car was posed');
    expect(useApp.getState().notice?.action?.label).toBe('Undo');
  });

  it('a parameter typed while posed: a design value, set as it is', () => {
    linked();
    posedTo(25);
    const was = pt('ucaOut');
    const d = designMsg();
    const param = (n: string) => ['X', 'Y', 'Z'].map((a) => parseFloat(d.parameters.find((q: any) => q.name === `${n}_${a}`).expr));
    const v = param('FL_UCA_Out');
    last().recv({ type: 'points', units: 'mm', via: 'params', points: [['FL_UCA_Out', v[0]!, v[1]!, v[2]! + 5]] });
    expect(dist(pt('ucaOut'), was)).toBeCloseTo(5, 3);
    expect(useApp.getState().notice?.text ?? '').not.toContain('while the car was posed');
  });

  it('a chassis point dragged while posed: not moved by the pose, so set as it is', () => {
    linked();
    const p = posedTo(25);
    const was = pt('ucaFwd');
    const at = p.points.FL_UCA_Fwd as number[];
    last().recv({ type: 'points', units: 'mm', via: 'sketch', points: [['FL_UCA_Fwd', at[0]! + 3, at[1]!, at[2]!]] });
    expect(dist(pt('ucaFwd'), was)).toBeCloseTo(3, 3);
  });

  it('a design while posed: the pose follows it', () => {
    linked();
    posedTo(25);
    const n = poses().length;
    useApp.setState({ droop: (useApp.getState().droop ?? 50) + 1 });
    vi.advanceTimersByTime(400);
    expect(poses().length).toBe(n + 1);
    expect(poses().at(-1)!.rev).toBe(designMsg().rev);
  });
});
