// Round 27, P1: the placement in Fusion and Blender (up axis and facing, then a turn, mirror and move).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useApp, defaultDesign } from '../src/app/store';
import { initHistory, resetHistory } from '../src/app/history';
import { axesFor, postOf, applyPost, unapplyPost, defaultPlacement, cadAxisDirs, type Placement, type V3 } from '../src/app/placement';
import { rightHanded } from '../src/app/measureFrame';
import { placedModel, placementOf } from '../src/app/cadExport';
import { fusionData, DEFAULT_FUSION } from '../src/app/fusionExport';
import { blenderData, DEFAULT_BLENDER } from '../src/app/blenderExport';
import { serializeProject, importProject } from '../src/app/project';
import { connectLive, disconnectLive, setSocketMaker, useLive, DESIGN_MS } from '../src/app/live/liveLink';

const st = () => useApp.getState();
const pt = (m: ReturnType<typeof placedModel>, n: string) => m.points.find((p) => p.name === n)!.p;
const place = (p: Partial<Placement>, t: 'fusion' | 'blender' = 'fusion') => st().setPlacement(t, { ...defaultPlacement(t), ...p });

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

describe('the placement', () => {
  beforeEach(() => { useApp.setState({ ...defaultDesign(), measureFrame: undefined, placement: undefined }); useLive.setState({ seenUp: null }); });

  it('the base frames: up, the facing, and left or right to keep it right-handed', () => {
    expect(axesFor('Z', '-Y')).toEqual(['L', 'B', 'U']);
    expect(axesFor('Z', '+Y')).toEqual(['R', 'F', 'U']);
    expect(axesFor('Z', '+X')).toEqual(['F', 'L', 'U']);
    expect(axesFor('Z', '-X')).toEqual(['B', 'R', 'U']);
    expect(axesFor('Y', '+Z')).toEqual(['L', 'U', 'F']);
    expect(axesFor('Y', '-Z')).toEqual(['R', 'U', 'B']);
    expect(axesFor('Y', '+X')).toEqual(['F', 'U', 'R']);
    for (const [u, f] of [['Z', '-Y'], ['Z', '+X'], ['Y', '+Z'], ['Y', '-X']] as const) expect(rightHanded(axesFor(u, f))).toBe(true);
    // (A facing along the up axis: the front view's.)
    expect(axesFor('Z', '+Z')).toEqual(['L', 'B', 'U']);
  });

  it('the turn, mirror and move; and back', () => {
    const q = postOf({ ...defaultPlacement('fusion'), rotate: [0, 0, 90] });
    expect(applyPost(q, [1, 0, 0])).toEqual([0, 1, 0]);
    expect(applyPost(postOf({ ...defaultPlacement('fusion'), mirror: [true, false, false], move: [5, 6, 7] }), [1, 2, 3])).toEqual([4, 8, 10]);
    const r = postOf({ ...defaultPlacement('fusion'), rotate: [12, -33, 71], mirror: [false, true, false], move: [100, -50, 25] });
    const v: V3 = [123.4, -56.7, 890.1];
    const back = unapplyPost(r, applyPost(r, v));
    for (let i = 0; i < 3; i++) expect(back[i]).toBeCloseTo(v[i]!, 9);
    expect(cadAxisDirs(['L', 'B', 'U'], postOf({ ...defaultPlacement('fusion'), rotate: [0, 0, 90] }))).toEqual(['F', 'L', 'U']);
  });

  it('Fusion by default: Z up (Fusion\'s own), the car facing −Y on the ground under its middle', () => {
    const m = placedModel(st(), 'fusion');
    const fl = pt(m, 'FL_Hub_Ctr'), rl = pt(m, 'RL_Hub_Ctr'), fr = pt(m, 'FR_Hub_Ctr');
    expect(fl[2]).toBeGreaterThan(100); // (the hub a tire's radius above the ground)
    expect(fl[1]).toBeLessThan(rl[1]); // (the front toward −Y)
    expect(fl[1] + rl[1]).toBeCloseTo(0, 6); // (the middle of the wheelbase at the origin)
    expect(fl[0]).toBeGreaterThan(0); // (left +X)
    expect(fr[0]).toBeCloseTo(-fl[0], 6);
    // Fusion set to Y up (the add-in said so): Y up, the car facing +Z.
    const y = placedModel(st(), 'fusion', 'Y');
    expect(pt(y, 'FL_Hub_Ctr')[1]).toBeCloseTo(fl[2], 6);
    expect(pt(y, 'FL_Hub_Ctr')[2]).toBeGreaterThan(pt(y, 'RL_Hub_Ctr')[2]);
    // The parameters say so.
    const d = fusionData(st(), DEFAULT_FUSION, 'Car', m);
    expect(d.parameters.find((p) => p.name === 'FL_Hub_Ctr_Z')!.comment).toContain('(up)');
    expect(d.source).toContain('Z up');
  });

  it('My CAD\'s frame: what Measured from says (and the default when the points are entered in it)', () => {
    st().setMeasureFrame({ ...(st().measureFrame ?? { mode: 'tool', front: { x: 'centerline', faceX: 0, frameH: 0, plumbZ: 0 }, rear: { x: 'centerline', faceX: 0, frameH: 0, plumbZ: 0 }, cad: { axes: ['L', 'U', 'F'], origin: [0, 0, 0] } }), mode: 'cad', cad: { axes: ['F', 'L', 'U'], origin: [0, 0, 0] } });
    expect(placementOf(st(), 'fusion').frame).toBe('cad');
    const m = placedModel(st(), 'fusion');
    expect(m.frame.axes).toEqual(['F', 'L', 'U']);
    // Chosen as Z up (Fusion's own) all the same: kept.
    place({ frame: 'auto' });
    expect(placementOf(st(), 'fusion').frame).toBe('auto');
  });

  it('a turn moves every point by it', () => {
    const a = pt(placedModel(st(), 'fusion'), 'FL_LCA_Out');
    place({ rotate: [0, 0, 90], move: [0, 0, 1000] });
    const b = pt(placedModel(st(), 'fusion'), 'FL_LCA_Out');
    expect(b[0]).toBeCloseTo(-a[1], 6);
    expect(b[1]).toBeCloseTo(a[0], 6);
    expect(b[2]).toBeCloseTo(a[2] + 1000, 6);
  });

  it('saved with the project', () => {
    place({ frame: 'yUp', forward: '+Z', rotate: [0, 15, 0], mirror: [true, false, false], move: [1, 2, 3] });
    place({ forward: '+Y' }, 'blender');
    const file = JSON.parse(JSON.stringify(serializeProject(st(), 'Car')));
    expect(file.placement.fusion.rotate).toEqual([0, 15, 0]);
    useApp.setState({ placement: undefined });
    const r = importProject(file);
    expect(r.design.placement?.fusion).toEqual({ frame: 'yUp', ref: { at: 'middle', point: '', height: 'ground', center: true }, forward: '+Z', rotate: [0, 15, 0], mirror: [true, false, false], move: [1, 2, 3] });
    expect(r.design.placement?.blender?.forward).toBe('+Y');
    // The default is not saved.
    st().setPlacement('fusion', defaultPlacement('fusion'));
    st().setPlacement('blender', defaultPlacement('blender'));
    expect(st().placement).toBeUndefined();
  });

  it('Blender: the turn, mirror and move as the placement empty\'s matrix (metres)', () => {
    const none = blenderData(st(), DEFAULT_BLENDER, 'Car');
    expect(none.placement).toBeNull();
    const q = postOf({ ...defaultPlacement('blender'), rotate: [0, 0, 90], move: [1000, 0, 0] });
    const m = blenderData(st(), { ...DEFAULT_BLENDER, post: q }, 'Car').placement!;
    expect(m).toEqual([0, -1, 0, 1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  });
});

describe('the placement over the live link', () => {
  let sock: FakeSock;
  beforeEach(() => {
    vi.useFakeTimers();
    useApp.setState({ ...defaultDesign(), measureFrame: undefined, placement: undefined, travel: 0, rack: 0, rideView: null });
    useLive.setState({ seenUp: null });
    initHistory();
    resetHistory();
    setSocketMaker((url) => (sock = new FakeSock(url)) as any);
  });
  afterEach(() => { disconnectLive(); useLive.setState({ status: 'off', error: null }); vi.useRealTimers(); });

  it('Fusion: placed going out, taken back coming in (a 10 mm move along Fusion\'s X stays one)', () => {
    place({ rotate: [12, -33, 71], mirror: [false, true, false], move: [100, -50, 25] });
    connectLive('fusion', '42');
    sock.open();
    sock.recv({ type: 'welcome', target: 'fusion', protocol: 2, host: 'Fusion', up: 'Y' });
    sock.recv({ type: 'state', points: {}, params: {}, synced: null });
    expect(useLive.getState().seenUp).toBe('Y');
    const d = sock.of('design')[0];
    const mm = (dd: any, n: string) => Number(dd.parameters.find((p: any) => p.name === n).expr.split(' ')[0]);
    const x = mm(d, 'FL_LCA_Out_X'), y = mm(d, 'FL_LCA_Out_Y'), z = mm(d, 'FL_LCA_Out_Z');
    const before = st().geom.points.lcaOut.map((f) => f.value);
    // As it was: nothing changes.
    sock.recv({ type: 'points', units: 'mm', points: [['FL_LCA_Out', x, y, z]] });
    expect(st().geom.points.lcaOut.map((f) => f.value)).toEqual(before);
    sock.recv({ type: 'points', units: 'mm', points: [['FL_LCA_Out', x + 10, y, z]] });
    const after = st().geom.points.lcaOut.map((f) => f.value);
    expect(Math.hypot(after[0]! - before[0]!, after[1]! - before[1]!, after[2]! - before[2]!)).toBeCloseTo(10, 3);
    vi.advanceTimersByTime(DESIGN_MS + 5);
    const d2 = sock.of('design').at(-1);
    expect(mm(d2, 'FL_LCA_Out_X')).toBeCloseTo(x + 10, 3);
    expect(mm(d2, 'FL_LCA_Out_Y')).toBeCloseTo(y, 3);
    expect(mm(d2, 'FL_LCA_Out_Z')).toBeCloseTo(z, 3);
  });

  it('a change of placement sends the design again', () => {
    connectLive('fusion', '42');
    sock.open();
    sock.recv({ type: 'welcome', target: 'fusion', protocol: 2, host: 'Fusion', up: 'Z' });
    sock.recv({ type: 'state', points: {}, params: {}, synced: null });
    const n = sock.of('design').length;
    place({ move: [0, 0, 500] });
    vi.advanceTimersByTime(DESIGN_MS + 5);
    expect(sock.of('design').length).toBe(n + 1);
  });

  it('Blender: the rig carries the placement empty\'s matrix; its points stay in the rig\'s frame', () => {
    place({ rotate: [0, 0, 90] }, 'blender');
    connectLive('blender', '42');
    sock.open();
    sock.recv({ type: 'welcome', target: 'blender', protocol: 2, host: 'Blender 5.3.1' });
    sock.recv({ type: 'state', points: {}, params: {}, synced: null });
    const rig = sock.of('design')[0].rig;
    expect(rig.placement).toEqual([0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  });
});
