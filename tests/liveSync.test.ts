// Round 27, P3: picking up where you left off: on linking, what differs and which side changed since the last link.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useApp, defaultDesign } from '../src/app/store';
import { initHistory, resetHistory, undo } from '../src/app/history';
import { connectLive, disconnectLive, setSocketMaker, useLive, resolveSync, STATE_MS, DESIGN_MS } from '../src/app/live/liveLink';
import { fusionAddinPy } from '../src/app/live/fusionAddin';
import { blenderAddonPy } from '../src/app/live/blenderAddon';

const st = () => useApp.getState();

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
  of(type: string) { return this.sent.filter((m) => m.type === type); }
}

const num = (d: any, n: string) => Number(d.parameters.find((p: any) => p.name === n).expr.split(' ')[0]);

/** What Fusion would hold after the design `d` was applied there: its parameters, its sketch, the record. */
function fusionHolding(d: any) {
  const params: Record<string, number> = Object.fromEntries(d.parameters.map((p: any) => [p.name, Number(p.expr.split(' ')[0])]));
  const points: Record<string, number[]> = Object.fromEntries(d.points.map((n: string) => [n, ['X', 'Y', 'Z'].map((a) => params[`${n}_${a}`]!)]));
  return { params, points, synced: { time: '2026-12-24 10:00', project: 'Untitled', params: { ...params }, points: JSON.parse(JSON.stringify(points)) } };
}

describe('picking up: Fusion', () => {
  let sock: FakeSock;
  let first: any;
  beforeEach(() => {
    vi.useFakeTimers();
    useApp.setState({ ...defaultDesign(), measureFrame: undefined, placement: undefined, travel: 0, rack: 0, rideView: null, fileName: null });
    useLive.setState({ seenUp: null, sync: null });
    initHistory();
    resetHistory();
    setSocketMaker((url) => (sock = new FakeSock(url)) as any);
    // The design as it was last sent (a first link).
    connectLive('fusion', '42');
    sock.open();
    sock.recv({ type: 'welcome', target: 'fusion', protocol: 2, host: 'Fusion', up: 'Z' });
    sock.recv({ type: 'state', params: {}, points: {}, synced: null });
    first = sock.of('design')[0];
    disconnectLive();
  });
  afterEach(() => { disconnectLive(); useLive.setState({ status: 'off', error: null, sync: null }); vi.useRealTimers(); });

  const link = (state: object) => {
    connectLive('fusion', '42');
    sock.open();
    sock.recv({ type: 'welcome', target: 'fusion', protocol: 2, host: 'Fusion', up: 'Z' });
    expect(sock.of('design')).toHaveLength(0); // (the state first)
    sock.recv({ type: 'state', file: 'Car v3', ...state });
  };

  it('the same on both sides: the design is sent, nothing asked', () => {
    expect(first.parameters.length).toBeGreaterThan(100);
    link(fusionHolding(first));
    expect(useLive.getState().sync).toBeNull();
    expect(sock.of('design')).toHaveLength(1);
    expect(useLive.getState().file).toBe('Car v3');
  });

  it('an add-on that says nothing: the design after a while', () => {
    connectLive('fusion', '42');
    sock.open();
    sock.recv({ type: 'welcome', target: 'fusion', protocol: 2, host: 'Fusion' });
    vi.advanceTimersByTime(STATE_MS - 10);
    expect(sock.of('design')).toHaveLength(0);
    vi.advanceTimersByTime(20);
    expect(sock.of('design')).toHaveLength(1);
  });

  it('Fusion changed while apart (a sketch point dragged): Fusion\'s recommended; taken, one Undo', () => {
    const h = fusionHolding(first);
    h.points.FL_LCA_Out = [h.points.FL_LCA_Out![0]! + 10, h.points.FL_LCA_Out![1]!, h.points.FL_LCA_Out![2]!];
    const before = st().geom.points.lcaOut.map((f) => f.value);
    link(h);
    const sync = useLive.getState().sync!;
    expect(sync.diffs.map((d) => d.name)).toEqual(['FL_LCA_Out']);
    expect(sync).toMatchObject({ cadChanged: true, appChanged: false, recommend: 'cad', syncedAt: '2026-12-24 10:00' });
    // Nothing sent meanwhile, even with a change here.
    st().setPoint('ucaOut', 1, String(st().geom.points.ucaOut[1].value + 1));
    vi.advanceTimersByTime(DESIGN_MS + 5);
    expect(sock.of('design')).toHaveLength(0);
    st().setPoint('ucaOut', 1, String(st().geom.points.ucaOut[1].value - 1));
    vi.advanceTimersByTime(700);
    resolveSync('cad');
    const after = st().geom.points.lcaOut.map((f) => f.value);
    expect(Math.hypot(after[0]! - before[0]!, after[1]! - before[1]!, after[2]! - before[2]!)).toBeCloseTo(10, 3);
    expect(useLive.getState().sync).toBeNull();
    vi.advanceTimersByTime(DESIGN_MS + 5);
    expect(num(sock.of('design').at(-1), 'FL_LCA_Out_X')).toBeCloseTo(h.points.FL_LCA_Out![0]!, 3);
    undo();
    expect(st().geom.points.lcaOut.map((f) => f.value)).toEqual(before);
  });

  it('a point typed in its parameters while apart (the sketch as it was): the parameters\' value', () => {
    const h = fusionHolding(first);
    h.params.FL_LCA_Out_Z = h.params.FL_LCA_Out_Z! + 5;
    link(h);
    const d = useLive.getState().sync!.diffs[0]!;
    expect(d.name).toBe('FL_LCA_Out');
    expect(d.cad[2]).toBeCloseTo(h.params.FL_LCA_Out_Z!, 6);
  });

  it('the app changed while apart: the app\'s recommended; sent', () => {
    st().setPoint('lcaOut', 1, String(st().geom.points.lcaOut[1].value + 7));
    link(fusionHolding(first));
    const sync = useLive.getState().sync!;
    expect(sync).toMatchObject({ cadChanged: false, appChanged: true, recommend: 'app' });
    resolveSync('app');
    expect(sock.of('design')).toHaveLength(1);
    expect(useLive.getState().sync).toBeNull();
  });

  it('both changed: no recommendation; no record: can\'t tell', () => {
    st().setPoint('lcaOut', 1, String(st().geom.points.lcaOut[1].value + 7));
    const h = fusionHolding(first);
    h.points.FL_UCA_Out = [h.points.FL_UCA_Out![0]! + 3, h.points.FL_UCA_Out![1]!, h.points.FL_UCA_Out![2]!];
    link(h);
    expect(useLive.getState().sync).toMatchObject({ cadChanged: true, appChanged: true, recommend: null });
    disconnectLive();
    expect(useLive.getState().sync).toBeNull();
    link({ ...h, synced: null });
    expect(useLive.getState().sync).toMatchObject({ cadChanged: null, appChanged: null, recommend: null });
  });

  it('Fusion\'s wheelbase changed while apart: taken as Key dimensions sets it, the rear hubs moving with it', () => {
    const h = fusionHolding(first);
    const wb = st().vehicle.wheelbase.value;
    h.params.Wheelbase = wb - 250;
    link(h);
    const sync = useLive.getState().sync!;
    expect(sync.diffs.map((d) => d.name)).toEqual(['Wheelbase']);
    resolveSync('cad');
    expect(st().vehicle.wheelbase.value).toBe(wb - 250);
    vi.advanceTimersByTime(DESIGN_MS + 5);
    const d = sock.of('design').at(-1);
    expect(Math.abs(num(d, 'FL_Hub_Ctr_Y') - num(d, 'RL_Hub_Ctr_Y'))).toBeCloseTo(wb - 250, 2);
  });

  it('the add-in keeps the record in the design and reports what it holds', () => {
    const py = fusionAddinPy();
    expect(py).toContain("d.attributes.add(ATTR, 'synced', json.dumps(rec))");
    expect(py).toContain('_server.send(_state_msg())');
    expect(py).toContain("out['params'][q.name] = round(_val(q, _unit_kind(q.unit)), 6)");
  });
});

describe('picking up: Blender', () => {
  let sock: FakeSock;
  let first: any;
  beforeEach(() => {
    vi.useFakeTimers();
    useApp.setState({ ...defaultDesign(), measureFrame: undefined, placement: undefined, travel: 0, rack: 0, rideView: null, fileName: null });
    useLive.setState({ seenUp: null, sync: null });
    initHistory();
    resetHistory();
    setSocketMaker((url) => (sock = new FakeSock(url)) as any);
    connectLive('blender', '42');
    sock.open();
    sock.recv({ type: 'welcome', target: 'blender', protocol: 2, host: 'Blender 5.3.1' });
    sock.recv({ type: 'state', units: 'm', points: {}, synced: null });
    first = sock.of('design')[0].rig;
    disconnectLive();
  });
  afterEach(() => { disconnectLive(); useLive.setState({ status: 'off', error: null, sync: null }); vi.useRealTimers(); });

  it('an empty moved while apart: Blender\'s recommended, taken', () => {
    const points: Record<string, number[]> = Object.fromEntries(first.points.map((p: any) => [p.name, [...p.rest]]));
    const synced = { time: '2026-12-24 10:00', project: 'Untitled', points: JSON.parse(JSON.stringify(points)) };
    points.FL_LCA_Out = [points.FL_LCA_Out![0]! + 0.01, points.FL_LCA_Out![1]!, points.FL_LCA_Out![2]!];
    const before = st().geom.points.lcaOut.map((f) => f.value);
    connectLive('blender', '42');
    sock.open();
    sock.recv({ type: 'welcome', target: 'blender', protocol: 2, host: 'Blender 5.3.1' });
    sock.recv({ type: 'state', units: 'm', points, synced });
    expect(useLive.getState().sync).toMatchObject({ recommend: 'cad', diffs: [{ name: 'FL_LCA_Out' }] });
    resolveSync('cad');
    const after = st().geom.points.lcaOut.map((f) => f.value);
    expect(Math.hypot(after[0]! - before[0]!, after[1]! - before[1]!, after[2]! - before[2]!)).toBeCloseTo(10, 2);
  });

  it('the add-on keeps the record in the .blend (and a posed rig stands for its record)', () => {
    const py = blenderAddonPy();
    expect(py).toContain("coll['sc_synced'] = json.dumps(");
    expect(py).toContain("if coll.get('sc_posed') and synced:");
    expect(py).toContain('_server.send(_state_msg())');
  });
});
