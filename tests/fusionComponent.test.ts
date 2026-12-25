// Round 27, P7: Fusion's sketch in its own component, moved there as any component; its position is Placement in
// Fusion's turn and move, both ways.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useApp, defaultDesign } from '../src/app/store';
import { initHistory, resetHistory, undo } from '../src/app/history';
import { defaultPlacement, postOf, splitPost, eulerOf, placementFromPlace, applyPost, type Placement, type V3 } from '../src/app/placement';
import { placedModel, fusionModel, placementOf } from '../src/app/cadExport';
import { fusionData, fusionPython, DEFAULT_FUSION, FUSION_COMPONENT } from '../src/app/fusionExport';
import { connectLive, disconnectLive, setSocketMaker, useLive, resolveSync, DESIGN_MS } from '../src/app/live/liveLink';

const st = () => useApp.getState();
const place = (p: Partial<Placement>) => st().setPlacement('fusion', { ...defaultPlacement('fusion'), ...p });
const mul = (a: number[], b: number[]) => [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!));
const near = (a: number[], b: number[], d = 9) => { expect(a.length).toBe(b.length); a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, d)); };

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

const CASES: Partial<Placement>[] = [
  { rotate: [0, 0, 90], move: [100, -20, 5] },
  { rotate: [12, -30, 75], mirror: [true, false, false], move: [1, 2, 3] },
  { rotate: [90, 0, 0], mirror: [false, true, true] },
  { rotate: [-45, 90, 10], move: [0, 0, -300] },
  { rotate: [170, 20, -160], mirror: [true, true, false] },
];

describe('the component\'s position', () => {
  beforeEach(() => { useApp.setState({ ...defaultDesign(), measureFrame: undefined, placement: undefined }); useLive.setState({ seenUp: null }); });

  it('split: the mirror inside the component, a rotation and the move outside; together the placement', () => {
    for (const c of CASES) {
      const p = { ...defaultPlacement('fusion'), ...c };
      const q = postOf(p);
      const { inner, place: pl } = splitPost(q, p.mirror);
      near(mul(pl.m, inner.m), q.m);
      expect(pl.t).toEqual(q.t);
      // A rotation: orthonormal, no mirror (det +1).
      const m = pl.m;
      const det = m[0]! * (m[4]! * m[8]! - m[5]! * m[7]!) - m[1]! * (m[3]! * m[8]! - m[5]! * m[6]!) + m[2]! * (m[3]! * m[7]! - m[4]! * m[6]!);
      expect(det).toBeCloseTo(1, 12);
    }
  });

  it('back from Fusion: the same position gives a placement that places the car the same', () => {
    for (const c of CASES) {
      const p = { ...defaultPlacement('fusion'), ...c };
      const pl = splitPost(postOf(p), p.mirror).place;
      const back = placementFromPlace({ ...p, rotate: [0, 0, 0], move: [0, 0, 0] }, pl.m, pl.t)!;
      expect(back.mirror).toEqual(p.mirror);
      near(postOf(back).m, postOf(p).m, 6);
      near(back.move, p.move, 6);
    }
    // At the gimbal (90° about Y) too.
    const R = postOf({ ...defaultPlacement('fusion'), rotate: [33, 90, 0] }).m;
    near(postOf({ ...defaultPlacement('fusion'), rotate: eulerOf(R) }).m, R, 9);
  });

  it('not a rotation (scaled or skewed there): refused', () => {
    expect(placementFromPlace(defaultPlacement('fusion'), [2, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0])).toBeNull();
    expect(placementFromPlace(defaultPlacement('fusion'), [1, 0.3, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0])).toBeNull();
    expect(placementFromPlace(defaultPlacement('fusion'), [-1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0])).toBeNull();
  });

  it('the points in the component, and its position, together are where the placement puts the car', () => {
    place({ rotate: [10, 20, 30], mirror: [true, false, false], move: [50, 60, 70] });
    const inside = fusionModel(st());
    const world = placedModel(st(), 'fusion');
    for (const q of inside.points) near(applyPost(inside.place, q.p), world.points.find((w) => w.name === q.name)!.p, 6);
    // The point parameters are in the component's frame: no turn or move in them.
    place({ rotate: [0, 0, 90], move: [1000, 0, 0] });
    const a = fusionModel(st());
    useApp.setState({ placement: undefined });
    const b = fusionModel(st());
    near(a.points[0]!.p, b.points[0]!.p);
  });

  it('the Fusion data and script: the component, its position (mm), the sketch in it', () => {
    place({ rotate: [0, 0, 90], move: [10, 20, 30] });
    const d = fusionData(st(), DEFAULT_FUSION, 'Car');
    expect(d.component).toBe(FUSION_COMPONENT);
    near(d.place.m, [0, -1, 0, 1, 0, 0, 0, 0, 1]);
    expect(d.place.t).toEqual([10, 20, 30]);
    const py = fusionPython(d);
    expect(py).toContain('addNewComponent');
    expect(py).toContain('occ.transform2 = mx');
    expect(py).toContain('design.snapshots.add()');
    expect(py).toContain('comp.sketches.add(comp.xYConstructionPlane)');
  });
});

describe('the component, live', () => {
  let sock: FakeSock;
  const pair = (state: object = { points: {}, params: {}, synced: null }) => {
    setSocketMaker((url) => (sock = new FakeSock(url)) as any);
    connectLive('fusion', '42');
    sock.open();
    sock.recv({ type: 'welcome', target: 'fusion', protocol: 3, host: 'Fusion', up: 'Z' });
    sock.recv({ type: 'state', ...state });
  };
  beforeEach(() => {
    vi.useFakeTimers();
    useApp.setState({ ...defaultDesign(), measureFrame: undefined, placement: undefined, travel: 0, rack: 0, rideView: null });
    useLive.setState({ seenUp: null, sync: null });
    initHistory();
    resetHistory();
  });
  afterEach(() => { disconnectLive(); useLive.setState({ status: 'off', error: null, sync: null }); vi.useRealTimers(); });

  it('the design carries the component\'s position; a new turn sends it again, the points unchanged', () => {
    pair();
    const d0 = sock.of('design').at(-1);
    expect(d0.place).toEqual({ m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] });
    place({ rotate: [0, 0, 90], move: [0, 0, 250] });
    vi.advanceTimersByTime(DESIGN_MS + 5);
    const d1 = sock.of('design').at(-1);
    near(d1.place.m, [0, -1, 0, 1, 0, 0, 0, 0, 1]);
    expect(d1.place.t).toEqual([0, 0, 250]);
    expect(d1.parameters.filter((p: any) => /_[XYZ]$/.test(p.name))).toEqual(d0.parameters.filter((p: any) => /_[XYZ]$/.test(p.name)));
  });

  it('moved in Fusion: the placement\'s turn and move set (said), one Undo; the reply the same position', () => {
    place({ mirror: [true, false, false] });
    pair();
    sock.recv({ type: 'placed', m: [0, -1, 0, 1, 0, 0, 0, 0, 1], t: [12.5, -40, 3] });
    const p = placementOf(st(), 'fusion');
    expect(p.mirror).toEqual([true, false, false]);
    expect(p.move).toEqual([12.5, -40, 3]);
    // (Mirrored in X: Fusion's +90° about Z is the placement's −90°.)
    near(p.rotate, [0, 0, -90], 6);
    expect(st().notice?.text).toMatch(/component was moved there/);
    vi.advanceTimersByTime(DESIGN_MS + 5);
    const d = sock.of('design').at(-1);
    near(d.place.m, [0, -1, 0, 1, 0, 0, 0, 0, 1]);
    expect(d.place.t).toEqual([12.5, -40, 3]);
    undo();
    expect(placementOf(st(), 'fusion').move).toEqual([0, 0, 0]);
  });

  it('where the app put it: nothing changes; scaled there: refused and put back', () => {
    place({ rotate: [0, 0, 30] });
    pair();
    const before = JSON.stringify(st().placement);
    const now = sock.of('design').at(-1).place;
    sock.recv({ type: 'placed', m: now.m, t: now.t });
    expect(JSON.stringify(st().placement)).toBe(before);
    const n = sock.of('design').length;
    sock.recv({ type: 'placed', m: [2, 0, 0, 0, 2, 0, 0, 0, 2], t: [0, 0, 0] });
    expect(JSON.stringify(st().placement)).toBe(before);
    expect(st().notice?.text).toMatch(/scaled or skewed/);
    expect(sock.of('design').length).toBe(n + 1);
  });

  it('picking up: the component moved while apart is a difference; Fusion\'s taken', () => {
    const rec = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
    const app = fusionModel(st());
    const points = Object.fromEntries(app.points.map((q) => [q.name, q.p.map((v) => Number(v.toFixed(3)))]));
    const d = fusionData(st(), DEFAULT_FUSION, 'Untitled', app);
    const params = Object.fromEntries(d.parameters.map((p) => [p.name, Number(p.expr.split(' ')[0])]));
    pair({ points, params, place: { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 500, 0] }, synced: { time: 't', project: 'Untitled', points, params, place: rec } });
    const sync = useLive.getState().sync!;
    expect(sync.diffs.map((x) => x.name)).toEqual(['Component position']);
    expect(sync.recommend).toBe('cad');
    resolveSync('cad');
    expect(placementOf(st(), 'fusion').move).toEqual([0, 500, 0]);
    expect(sock.of('design').at(-1).place.t).toEqual([0, 500, 0]);
  });
});
