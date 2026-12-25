// Round 27, P10: the poses going out paused (the badge's pause: "Paused: Fusion"), and held while a test plays (the
// user: "if a test is run, don't try to send all the updated poses to fusion ... If the run is paused then update
// fusion in the pose it is in"); the code copied in the add-on, pasted and linked in one press.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useApp, defaultDesign } from '../src/app/store';
import { initHistory, resetHistory } from '../src/app/history';
import { connectLive, disconnectLive, setSocketMaker, useLive, setLivePaused, setRunShowing, codeFromText, POSE_MS } from '../src/app/live/liveLink';
import { usePlayback } from '../src/app/panels/Playback';
import { fusionAddinPy } from '../src/app/live/fusionAddin';
import { blenderAddonPy } from '../src/app/live/blenderAddon';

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

describe('poses paused, and held while a test plays', () => {
  let socks: FakeSock[];
  const last = () => socks.at(-1)!;
  const pair = (s = last()) => { s.open(); s.recv({ type: 'welcome', target: 'fusion', protocol: 3, host: 'Fusion', up: 'Y' }); s.recv({ type: 'state', params: {}, points: {}, synced: null }); };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', fakeStorage);
    useApp.setState({ notice: null });
    store.clear();
    useApp.setState({ ...defaultDesign(), measureFrame: undefined, placement: undefined, travel: 0, rack: 0, rideView: null });
    useLive.setState({ status: 'off', error: null, sync: null, seenUp: null, paused: false });
    setRunShowing(false);
    usePlayback.setState({ playing: false, live: false, follow: false });
    initHistory();
    resetHistory();
    socks = [];
    setSocketMaker((url) => { const s = new FakeSock(url); socks.push(s); return s as any; });
  });
  afterEach(() => { disconnectLive(); useLive.setState({ status: 'off', error: null }); vi.useRealTimers(); vi.unstubAllGlobals(); });

  const linked = () => { connectLive('fusion', '123456', 47913); pair(); vi.advanceTimersByTime(1000); };
  const poses = () => last().sent.filter((m) => m.type === 'pose');
  const at = (p: any) => p.points.FL_UCA_Out as number[];
  const dist = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
  const travel = (t: number) => { useApp.setState({ travel: t }); vi.advanceTimersByTime(POSE_MS + 10); };

  it('paused: no poses go; carried on: the pose the app shows now', () => {
    linked();
    travel(10);
    expect(poses()).toHaveLength(1);
    setLivePaused(true);
    expect(useLive.getState().paused).toBe(true);
    travel(20);
    travel(30);
    expect(poses()).toHaveLength(1);
    setLivePaused(false);
    expect(poses()).toHaveLength(2);
    // (Where 30 mm of travel puts it, as if never paused: the same as going to 30 again, not where 10 mm put it.)
    const resumed = at(poses()[1]!);
    expect(dist(resumed, at(poses()[0]!))).toBeGreaterThan(15);
    travel(29);
    travel(30);
    expect(dist(at(poses().at(-1)!), resumed)).toBeLessThan(1e-3);
    expect(dist(at(poses().at(-2)!), resumed)).toBeGreaterThan(0.5);
  });

  it('paused: a design change still goes, in the pose it was in (not the sliders\' new one)', () => {
    linked();
    travel(25);
    const at25 = at(poses().at(-1)!);
    setLivePaused(true);
    travel(40);
    const designs = last().sent.filter((m) => m.type === 'design').length;
    useApp.setState({ droop: (useApp.getState().droop ?? 50) + 1 });
    vi.advanceTimersByTime(400);
    expect(last().sent.filter((m) => m.type === 'design').length).toBe(designs + 1);
    const p = poses().at(-1)!;
    expect(p.rev).toBe(last().sent.filter((m) => m.type === 'design').at(-1).rev);
    expect(dist(at(p), at25)).toBeLessThan(2); // (25 mm of travel on the changed design: near where it was)
    setLivePaused(false);
    expect(dist(at(poses().at(-1)!), at25)).toBeGreaterThan(10); // (carried on: the sliders' 40 mm)
  });

  it('a test playing, or a run followed as it computes: Fusion\'s poses held; paused or stopped: that frame goes', () => {
    linked();
    travel(10);
    const n = poses().length;
    usePlayback.setState({ playing: true });
    travel(20);
    travel(30);
    expect(poses()).toHaveLength(n);
    usePlayback.setState({ playing: false });
    expect(poses()).toHaveLength(n + 1);
    usePlayback.setState({ live: true, follow: true });
    travel(15);
    expect(poses()).toHaveLength(n + 1);
    usePlayback.setState({ follow: false });
    expect(poses()).toHaveLength(n + 2);
    // (Paused by the user too: stopping the playback sends nothing until carried on.)
    setLivePaused(true);
    usePlayback.setState({ playing: true });
    usePlayback.setState({ playing: false });
    expect(poses()).toHaveLength(n + 2);
  });

  it('a new link: not paused by the last one\'s pose', () => {
    linked();
    travel(10);
    disconnectLive();
    linked();
    const n = poses().length;
    travel(12);
    expect(poses()).toHaveLength(n + 1);
  });

  it('the code from pasted text', () => {
    expect(codeFromText('482913')).toBe('482913');
    expect(codeFromText('  Code: 482913\n')).toBe('482913');
    expect(codeFromText('1234567')).toBeNull();
    expect(codeFromText('12345')).toBeNull();
    expect(codeFromText('hello')).toBeNull();
    expect(codeFromText('')).toBeNull();
  });

  it('the add-ons: a Copy code button (Fusion through the clipboard API, Blender its own clipboard)', () => {
    const f = fusionAddinPy();
    expect(f).toContain("ins.addBoolValueInput('sc_copy', 'Copy code', False, '', False)");
    expect(f).toContain("u32.SetClipboardData(13, h)");
    expect(f).toContain("ctypes.WinDLL('user32', use_last_error=True)");
    expect(f).toContain("subprocess.run(['pbcopy']");
    const b = blenderAddonPy();
    expect(b).toContain('context.window_manager.clipboard = _server.code');
    expect(b).toContain("crow.operator('suspension.live_copy_code', text='Copy', icon='COPYDOWN')");
  });
});
