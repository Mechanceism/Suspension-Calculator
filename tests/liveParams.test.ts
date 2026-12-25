// Round 27, P2: Fusion's parameters back to the app (the wheelbase, tracks, ride heights, sizes, camber and toe, springs).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useApp, defaultDesign, mergedCorners } from '../src/app/store';
import { initHistory, resetHistory, undo } from '../src/app/history';
import { connectLive, disconnectLive, setSocketMaker, useLive, DESIGN_MS } from '../src/app/live/liveLink';
import { paramTarget } from '../src/app/live/liveParams';
import { fusionAddinPy } from '../src/app/live/fusionAddin';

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

describe('Fusion\'s parameters, both ways', () => {
  let sock: FakeSock;
  beforeEach(() => {
    vi.useFakeTimers();
    useApp.setState({ ...defaultDesign(), measureFrame: undefined, placement: undefined, travel: 0, rack: 0, rideView: null });
    useLive.setState({ seenUp: null });
    initHistory();
    resetHistory();
    setSocketMaker((url) => (sock = new FakeSock(url)) as any);
    connectLive('fusion', '42');
    sock.open();
    sock.recv({ type: 'welcome', target: 'fusion', protocol: 3, host: 'Fusion', up: 'Z' });
    sock.recv({ type: 'state', points: {}, params: {}, synced: null });
  });
  afterEach(() => { disconnectLive(); useLive.setState({ status: 'off', error: null }); vi.useRealTimers(); });

  const params = (p: [string, number, string][]) => { sock.recv({ type: 'params', params: p }); vi.advanceTimersByTime(DESIGN_MS + 5); return sock.of('design').at(-1); };

  it('every parameter the app sends is one it takes back', () => {
    const d = sock.of('design')[0];
    const others = d.parameters.filter((p: any) => !/_[XYZ]$/.test(p.name) || !d.points.includes(p.name.slice(0, -2)));
    expect(others.length).toBeGreaterThan(20);
    for (const p of others) expect(paramTarget(p.name), p.name).not.toBeNull();
  });

  it('the wheelbase: as Key dimensions sets it (the CG at its share), the rear hubs moved in Fusion', () => {
    const wb = st().vehicle.wheelbase.value, cg = st().vehicle.cgZ.value;
    const d0 = sock.of('design').at(-1);
    expect(Math.abs(num(d0, 'FL_Hub_Ctr_Y') - num(d0, 'RL_Hub_Ctr_Y'))).toBeCloseTo(wb, 2);
    const d = params([['Wheelbase', wb - 250, 'mm']]);
    expect(st().vehicle.wheelbase.value).toBe(wb - 250);
    expect(st().vehicle.cgZ.value).toBeCloseTo(cg * (wb - 250) / wb, 6);
    expect(num(d, 'Wheelbase')).toBe(wb - 250);
    expect(Math.abs(num(d, 'FL_Hub_Ctr_Y') - num(d, 'RL_Hub_Ctr_Y'))).toBeCloseTo(wb - 250, 2);
    // One Undo.
    undo();
    expect(st().vehicle.wheelbase.value).toBe(wb);
  });

  it('a track: the hubs move out (both sides); a size, camber and a spring on their corner\'s design', () => {
    const d0 = sock.of('design').at(-1);
    const track = num(d0, 'Front_Track');
    let d = params([['Front_Track', track + 40, 'mm']]);
    expect(num(d, 'Front_Track')).toBeCloseTo(track + 40, 3);
    expect(num(d, 'FL_Hub_Ctr_X') - num(d, 'FR_Hub_Ctr_X')).toBeCloseTo(track + 40, 2);
    d = params([['FL_Tire_Dia', 600, 'mm'], ['FL_Whl_Camber', -2.5, 'deg'], ['FL_Sprg_Rate', 61.5, '']]);
    const fl = mergedCorners(st()).FL;
    expect(fl.geom.scalars.tireDiameter.value).toBe(600);
    expect(fl.geom.scalars.staticCamber.value).toBe(-2.5);
    expect(fl.spring.springRate.value).toBe(61.5);
    expect(num(d, 'FL_Tire_Dia')).toBe(600);
    expect(num(d, 'FL_Sprg_Rate')).toBe(61.5);
  });

  it('a ride height: set (on)', () => {
    params([['Ride_Height_Front', 87, 'mm']]);
    expect(st().rideHeight.on).toBe(true);
    expect(st().rideHeight.front.value).toBe(87);
  });

  it('locked: held, put back, and said', () => {
    useApp.setState({ locks: { ...st().locks, 'vehicle.wheelbase': true } });
    const wb = st().vehicle.wheelbase.value;
    const n = sock.of('design').length;
    sock.recv({ type: 'params', params: [['Wheelbase', wb - 100, 'mm']] });
    expect(st().vehicle.wheelbase.value).toBe(wb);
    expect(sock.of('rejected').at(-1).names).toEqual(['Wheelbase']);
    expect(st().notice?.text).toContain('Wheelbase is locked');
    expect(sock.of('design').length).toBe(n + 1);
    expect(num(sock.of('design').at(-1), 'Wheelbase')).toBe(wb);
  });

  it('not the app\'s: said', () => {
    sock.recv({ type: 'params', params: [['My_Own_Param', 3, 'mm']] });
    expect(st().notice?.text).toContain("parameters the app doesn't know: My_Own_Param");
  });

  it('the add-in sends them, in the app\'s units', () => {
    const py = fusionAddinPy();
    expect(py).toContain("_server.send({'type': 'params', 'params': changed})");
    expect(py).toContain("return _mm(param) if unit == 'mm' else math.degrees(param.value) if unit == 'deg' else param.value");
    expect(py).not.toContain('only the points go to the app');
  });
});
