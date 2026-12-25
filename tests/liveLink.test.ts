// Round 26: the live link: the server's Python, what Blender is sent, and the app's side against a stand-in socket.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { useApp, defaultDesign } from '../src/app/store';
import { initHistory, resetHistory, undo } from '../src/app/history';
import { LIVE_SERVER_PY, LIVE_PORT } from '../src/app/live/liveServerPy';
import { liveBlender } from '../src/app/live/liveBlender';
import { connectLive, disconnectLive, setSocketMaker, useLive, DESIGN_MS, POSE_MS } from '../src/app/live/liveLink';
import { blenderAddonPy, blenderAddonZip, BLENDER_ADDON } from '../src/app/live/blenderAddon';
import { fusionAddinPy, fusionAddinManifest, fusionAddinZip, FUSION_ADDIN } from '../src/app/live/fusionAddin';
import { fusionData, DEFAULT_FUSION } from '../src/app/fusionExport';
import { cadModel } from '../src/app/cadExport';
import { lockKeys } from '../src/app/locks';
import { applyHardpointCsv, writeHardpoints } from '../src/app/hardpointCsv';
import { blenderFrame } from '../src/app/blenderExport';
import { defaultMeasureFrame } from '../src/app/measureFrame';

type V3 = [number, number, number];
const st = () => useApp.getState();
const dist = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
const restOf = (name: string): V3 => liveBlender(st()).rig.points.find((p) => p.name === name)!.rest;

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

describe('the live link: its server and what Blender is sent', () => {
  beforeEach(() => { useApp.setState({ ...defaultDesign(), travel: 0, rack: 0, rideView: null }); });

  it('the server: this computer only, local pages only, the code first', () => {
    expect(LIVE_SERVER_PY).toContain("s.bind(('127.0.0.1', self.port))");
    expect(LIVE_SERVER_PY).toContain('_LOCAL_ORIGIN');
    expect(LIVE_SERVER_PY).toContain('SO_EXCLUSIVEADDRUSE');
    expect(LIVE_SERVER_PY).toContain("msg.get('type') != 'hello' or str(msg.get('code', '')).strip() != self.code");
    expect(LIVE_SERVER_PY).toContain('PROTOCOL = 3');
    expect(LIVE_PORT).toBeGreaterThan(1024);
  });

  it('the rig: no keys; at the design every point at rest and every part still', () => {
    const live = liveBlender(st());
    expect(live.rig.points.every((p) => p.keys === null)).toBe(true);
    expect(live.rig.bodies).toEqual([]);
    expect(live.rig.frameEnd).toBe(1);
    expect(live.rig.liveBodies).toContain('FL_upright');
    expect(live.rig.bones.some((b) => b.body === 'FL_lca')).toBe(true);
    const pose = live.pose({ travel: { FL: 0, FR: 0, RL: 0, RR: 0 }, rack: 0 });
    expect(pose.design).toBe(true);
    for (const p of live.rig.points) expect(dist(pose.points[p.name]!, p.rest)).toBeLessThan(2e-5);
    for (const v of Object.values(pose.bodies)) { expect(Math.hypot(v[0]!, v[1]!, v[2]!)).toBeLessThan(1e-5); expect(Math.abs(Math.abs(v[3]!) - 1)).toBeLessThan(1e-6); }
  });

  it('a pose: the hubs rise by the travel; a point moved while posed taken back through its part', () => {
    const live = liveBlender(st());
    const hub = live.rig.wheels.find((w) => w.corner === 'FL')!.hub;
    const pose = live.pose({ travel: { FL: 30, FR: 30, RL: 30, RR: 30 }, rack: 0 });
    expect(pose.design).toBe(false);
    const rest = live.rig.points.find((p) => p.name === hub)!.rest;
    expect(pose.points[hub]![2] - rest[2]).toBeCloseTo(0.03, 2);
    // Not moved: back to its design position. Moved 10 mm: 10 mm from it on the design (the part is rigid).
    const lca = live.rig.points.find((p) => p.name === 'FL_LCA_Out')!;
    const posed = pose.points['FL_LCA_Out']!;
    expect(dist(posed, lca.rest)).toBeGreaterThan(0.01);
    expect(dist(live.takeBack('FL_LCA_Out', posed)!, lca.rest)).toBeLessThan(2e-5);
    const moved: V3 = [posed[0] + 0.01, posed[1], posed[2]];
    expect(dist(live.takeBack('FL_LCA_Out', moved)!, lca.rest)).toBeCloseTo(0.01, 5);
    // A chassis point is where it was moved to.
    const chs = live.rig.points.find((p) => p.name === 'FL_LCA_Fwd')!;
    expect(live.takeBack('FL_LCA_Fwd', [chs.rest[0], chs.rest[1] + 0.02, chs.rest[2]])).toEqual([chs.rest[0], chs.rest[1] + 0.02, chs.rest[2]]);
  });
});

describe('the live link: the app side', () => {
  let sock: FakeSock;
  beforeEach(() => {
    vi.useFakeTimers();
    useApp.setState({ ...defaultDesign(), travel: 0, rack: 0, rideView: null, notice: null });
    initHistory();
    resetHistory();
    setSocketMaker((url) => (sock = new FakeSock(url)) as any);
  });
  afterEach(() => { disconnectLive(); useLive.setState({ status: 'off', error: null }); vi.useRealTimers(); });

  const pair = () => {
    connectLive('blender', ' 123456 ');
    sock.open();
    sock.recv({ type: 'welcome', target: 'blender', protocol: 3, host: 'Blender 4.2.23', file: 'car.blend' });
    sock.recv({ type: 'state', points: {}, params: {}, synced: null });
  };

  it('pairs with the code; sends the design and pose, and again as they change', () => {
    connectLive('blender', ' 123456 ');
    expect(sock.url).toBe(`ws://127.0.0.1:${LIVE_PORT}/`);
    expect(useLive.getState().status).toBe('connecting');
    sock.open();
    expect(sock.sent[0]).toMatchObject({ type: 'hello', code: '123456', protocol: 3 });
    sock.recv({ type: 'welcome', target: 'blender', protocol: 3, host: 'Blender 4.2.23' });
    sock.recv({ type: 'state', points: {}, params: {}, synced: null });
    expect(useLive.getState()).toMatchObject({ status: 'paired', host: 'Blender 4.2.23' });
    expect(sock.of('design')).toHaveLength(1);
    expect(sock.of('design')[0].rig.points.length).toBeGreaterThan(20);
    expect(sock.of('pose')[0].design).toBe(true);
    // A design change: sent again a little after (one for a burst).
    st().setPoint('lcaOut', 1, '150'); st().setPoint('lcaOut', 1, '151');
    expect(sock.of('design')).toHaveLength(1);
    vi.advanceTimersByTime(DESIGN_MS + 5);
    expect(sock.of('design')).toHaveLength(2);
    // The Corner slider: the pose only.
    useApp.setState({ travel: 25 });
    vi.advanceTimersByTime(POSE_MS + 5);
    expect(sock.of('design')).toHaveLength(2);
    expect(sock.of('pose').at(-1).design).toBe(false);
    // Closed by Blender: said.
    sock.close();
    expect(useLive.getState().status).toBe('off');
    expect(st().notice?.text).toContain('closed');
  });

  it('refuses the wrong add-on, and says when the add-on refuses the code', () => {
    connectLive('blender', '1');
    sock.open();
    sock.recv({ type: 'welcome', target: 'fusion', protocol: 3 });
    expect(useLive.getState().status).toBe('error');
    expect(useLive.getState().error).toContain('Fusion');
    connectLive('blender', '1');
    sock.open();
    sock.recv({ type: 'error', text: 'Wrong code: type the code shown in Blender.' });
    expect(useLive.getState()).toMatchObject({ status: 'error', error: 'Wrong code: type the code shown in Blender.' });
  });

  it('a point moved in Blender: the design changes (the mirrored side too), one Undo', () => {
    pair();
    const r = restOf('FL_LCA_Out'), rFR = restOf('FR_LCA_Out');
    sock.recv({ type: 'points', units: 'm', points: [['FL_LCA_Out', r[0] + 0.01, r[1], r[2]]], posed: false });
    expect(dist(restOf('FL_LCA_Out'), [r[0] + 0.01, r[1], r[2]])).toBeLessThan(1e-6);
    expect(dist(restOf('FR_LCA_Out'), rFR)).toBeCloseTo(0.01, 6);
    expect(st().notice).toBeNull();
    // The app sends the design back (the rig follows the new point).
    vi.advanceTimersByTime(DESIGN_MS + 5);
    expect(sock.of('design')).toHaveLength(2);
    undo();
    expect(dist(restOf('FL_LCA_Out'), r)).toBeLessThan(1e-6);
  });

  it('a locked point holds: put back, said, and Blender told', () => {
    pair();
    st().setLocks([0, 1, 2].map((a) => lockKeys.point('FL', 'lcaOut', a as 0 | 1 | 2)), true);
    const r = restOf('FL_LCA_Out');
    const designs = sock.of('design').length;
    sock.recv({ type: 'points', units: 'm', points: [['FL_LCA_Out', r[0] + 0.01, r[1], r[2]]] });
    expect(dist(restOf('FL_LCA_Out'), r)).toBeLessThan(1e-9);
    expect(st().notice?.kind).toBe('warn');
    expect(st().notice?.text).toContain('locked');
    expect(sock.of('rejected')[0]).toMatchObject({ names: ['FL_LCA_Out'], why: 'locked' });
    expect(sock.of('design').length).toBe(designs + 1);
  });

  it('a point moved while posed: taken back to the design, with a notice and Undo', () => {
    pair();
    const r = restOf('FL_LCA_Out');
    useApp.setState({ travel: 30 });
    vi.advanceTimersByTime(POSE_MS + 5);
    const posed = sock.of('pose').at(-1).points['FL_LCA_Out'] as V3;
    sock.recv({ type: 'points', units: 'm', points: [['FL_LCA_Out', posed[0] + 0.01, posed[1], posed[2]]], posed: true });
    expect(dist(restOf('FL_LCA_Out'), r)).toBeCloseTo(0.01, 5);
    expect(st().notice?.text).toContain('while the car was posed');
    expect(st().notice?.action?.label).toBe('Undo');
    st().notice!.action!.run();
    expect(dist(restOf('FL_LCA_Out'), r)).toBeLessThan(1e-6);
  });

  it('points it does not know are said, and the design sent back', () => {
    pair();
    const designs = sock.of('design').length;
    sock.recv({ type: 'points', units: 'm', points: [['FL_Nonsense', 0, 0, 0]] });
    expect(st().notice?.text).toContain('FL_Nonsense');
    expect(sock.of('design').length).toBe(designs + 1);
  });
});

describe('the live link: the Blender add-on', () => {
  it('one add-on: its info, the server, the rig builder and the live layer', () => {
    const py = blenderAddonPy();
    expect(py).toContain("bl_info = {");
    expect(py).toContain("'blender': (4, 2, 0)");
    expect(py).toContain('class LiveServer(object):');
    expect(py).toContain('def build_models(rig, models_coll):');
    expect(py).toContain('def run(live=False):');
    expect(py).toContain('def tick():');
    expect(py).toContain(`PORT = ${LIVE_PORT}`);
    expect(py).not.toContain('${');
    const text = new TextDecoder().decode(blenderAddonZip());
    expect(text).toContain(`${BLENDER_ADDON}/__init__.py`);
    expect(text).toContain(`${BLENDER_ADDON}/README.txt`);
    if (process.env.SC_LIVE_OUT) {
      writeFileSync(`${process.env.SC_LIVE_OUT}/sc_addon.py`, py);
      writeFileSync(`${process.env.SC_LIVE_OUT}/${BLENDER_ADDON}.zip`, blenderAddonZip());
      // (For the check in Blender: the rig, a pose in bump, and the rig after FL_LCA_Out moves 10 mm along X.)
      useApp.setState({ ...defaultDesign() });
      const live = liveBlender(st());
      writeFileSync(`${process.env.SC_LIVE_OUT}/rig.json`, JSON.stringify(live.rig));
      writeFileSync(`${process.env.SC_LIVE_OUT}/pose-bump.json`, JSON.stringify(live.pose({ travel: { FL: 30, FR: 30, RL: 30, RR: 30 }, rack: 0 })));
      const r = live.rig.points.find((p) => p.name === 'FL_LCA_Out')!.rest;
      const frame = { ...defaultMeasureFrame(), mode: 'cad' as const, cad: blenderFrame(st(), '-Y') };
      writeHardpoints(applyHardpointCsv(st(), { rows: [{ corner: 'FL', key: 'lcaOut', v: [(r[0] + 0.01) * 1000, r[1] * 1000, r[2] * 1000] }], units: 'mm', warnings: [] }, 'mm', { frame }));
      writeFileSync(`${process.env.SC_LIVE_OUT}/rig2.json`, JSON.stringify(liveBlender(st()).rig));
    }
  });
});

describe('the live link: Fusion', () => {
  let sock: FakeSock;
  beforeEach(() => {
    vi.useFakeTimers();
    useApp.setState({ ...defaultDesign(), travel: 0, rack: 0, rideView: null, notice: null });
    initHistory();
    resetHistory();
    setSocketMaker((url) => (sock = new FakeSock(url)) as any);
  });
  afterEach(() => { disconnectLive(); useLive.setState({ status: 'off', error: null }); vi.useRealTimers(); });

  it('sends the parameters and sketch; a point changed in Fusion (mm, the CAD frame) changes the design', () => {
    connectLive('fusion', '42');
    sock.open();
    sock.recv({ type: 'welcome', target: 'fusion', protocol: 3, host: 'Fusion', file: 'Car v3' });
    sock.recv({ type: 'state', points: {}, params: {}, synced: null });
    const d = sock.of('design')[0];
    expect(d.parameters.find((p: any) => p.name === 'FL_LCA_Out_X')).toBeTruthy();
    expect(d.points).toContain('FL_LCA_Out');
    expect(d.sketch).toBe('Suspension hardpoints');
    expect(sock.of('pose')).toHaveLength(0);
    const mm = (n: string) => d.parameters.find((p: any) => p.name === n).expr.split(' ').map(Number)[0] as number;
    const x = mm('FL_LCA_Out_X'), y = mm('FL_LCA_Out_Y'), z = mm('FL_LCA_Out_Z');
    sock.recv({ type: 'points', units: 'mm', points: [['FL_LCA_Out', x + 10, y, z]] });
    vi.advanceTimersByTime(DESIGN_MS + 5);
    const d2 = sock.of('design').at(-1);
    const mm2 = (n: string) => Number(d2.parameters.find((p: any) => p.name === n).expr.split(' ')[0]);
    expect(mm2('FL_LCA_Out_X')).toBeCloseTo(x + 10, 3);
    expect(mm2('FL_LCA_Out_Y')).toBeCloseTo(y, 3);
    // A note from the add-in (a size changed there): shown.
    sock.recv({ type: 'note', text: 'Wheelbase changed in Fusion: only the points go to the app.' });
    expect(st().notice?.text).toContain('Fusion: Wheelbase changed');
  });

  it('the add-in: a manifest of an add-in, the server, the button, the tick', () => {
    const py = fusionAddinPy();
    expect(py).toContain('class LiveServer(object):');
    expect(py).toContain("PANEL_ID = 'SolidScriptsAddinsPanel'");
    expect(py).toContain('def run(context):');
    expect(py).toContain('def stop(context):');
    expect(py).toContain('_app.fireCustomEvent(EVENT_ID');
    expect(py).not.toContain('${');
    expect(JSON.parse(fusionAddinManifest()).type).toBe('addin');
    const text = new TextDecoder().decode(fusionAddinZip());
    expect(text).toContain(`${FUSION_ADDIN}/${FUSION_ADDIN}.py`);
    expect(text).toContain(`${FUSION_ADDIN}/${FUSION_ADDIN}.manifest`);
    if (process.env.SC_LIVE_OUT) {
      writeFileSync(`${process.env.SC_LIVE_OUT}/${FUSION_ADDIN}.py`, py);
      useApp.setState({ ...defaultDesign() });
      const one = fusionData(st(), DEFAULT_FUSION, 'Test car', cadModel(st()));
      writeFileSync(`${process.env.SC_LIVE_OUT}/fusion-design.json`, JSON.stringify({ type: 'design', rev: 1, ...one }));
      st().setPoint('lcaOut', 0, String(st().geom.points.lcaOut[0].value + 7));
      writeFileSync(`${process.env.SC_LIVE_OUT}/fusion-design2.json`, JSON.stringify({ type: 'design', rev: 2, ...fusionData(st(), DEFAULT_FUSION, 'Test car', cadModel(st())) }));
    }
  });
});
