// Round 27, P4: the link remembered (this browser) and made again by itself; the add-ons keep their code.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useApp, defaultDesign } from '../src/app/store';
import { initHistory, resetHistory } from '../src/app/history';
import { connectLive, disconnectLive, setSocketMaker, useLive, savedLink, startAutoLink, RETRY_MS } from '../src/app/live/liveLink';
import { LIVE_SERVER_PY } from '../src/app/live/liveServerPy';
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

describe('the link remembered and made again', () => {
  let socks: FakeSock[];
  const last = () => socks.at(-1)!;
  const pair = (s = last()) => { s.open(); s.recv({ type: 'welcome', target: 'fusion', protocol: 2, host: 'Fusion', up: 'Y' }); s.recv({ type: 'state', params: {}, points: {}, synced: null }); };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', fakeStorage);
    store.clear();
    useApp.setState({ ...defaultDesign(), measureFrame: undefined, placement: undefined, travel: 0, rack: 0, rideView: null });
    useLive.setState({ status: 'off', error: null, sync: null, seenUp: null });
    initHistory();
    resetHistory();
    socks = [];
    setSocketMaker((url) => { const s = new FakeSock(url); socks.push(s); return s as any; });
  });
  afterEach(() => { disconnectLive(); useLive.setState({ status: 'off', error: null }); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('kept once it pairs: the add-on, its code and port, and Fusion\'s up axis', () => {
    connectLive('fusion', ' 123456 ', 47913);
    expect(savedLink()).toBeNull();
    pair();
    expect(savedLink()).toEqual({ target: 'fusion', code: '123456', port: 47913, auto: true, up: 'Y' });
  });

  it('the add-on closes: waiting, then linked again when it\'s back', () => {
    connectLive('fusion', '123456', 47913);
    pair();
    last().close();
    expect(useLive.getState().status).toBe('waiting');
    expect(useApp.getState().notice?.text).toContain('links again by itself');
    // Not there yet: still waiting, trying every few seconds.
    vi.advanceTimersByTime(RETRY_MS + 5);
    expect(socks).toHaveLength(2);
    last().refuse();
    expect(useLive.getState().status).toBe('waiting');
    vi.advanceTimersByTime(RETRY_MS + 5);
    expect(socks).toHaveLength(3);
    last().open();
    expect(last().sent[0]).toMatchObject({ type: 'hello', code: '123456' });
    pair(last());
    expect(useLive.getState().status).toBe('paired');
  });

  it('at the app\'s start: linked again by itself; Disconnect stops that (the code kept)', () => {
    connectLive('fusion', '123456', 47913);
    pair();
    disconnectLive();
    expect(savedLink()).toMatchObject({ code: '123456', auto: false });
    startAutoLink();
    expect(socks).toHaveLength(1);
    connectLive('fusion', '123456', 47913);
    pair();
    useLive.setState({ status: 'off' });
    startAutoLink();
    expect(socks).toHaveLength(3);
    expect(useLive.getState().status).toBe('waiting');
    last().refuse();
    vi.advanceTimersByTime(RETRY_MS + 5);
    expect(socks).toHaveLength(4);
  });

  it('a new code in the add-on: refused, so it stops trying and says so', () => {
    connectLive('fusion', '123456', 47913);
    pair();
    last().close();
    vi.advanceTimersByTime(RETRY_MS + 5);
    last().open();
    last().recv({ type: 'error', text: 'Wrong code: type the code shown in Fusion.' });
    last().close();
    expect(useLive.getState().status).toBe('error');
    expect(savedLink()?.auto).toBe(false);
    vi.advanceTimersByTime(3 * RETRY_MS);
    expect(socks).toHaveLength(2);
  });

  it('the add-ons keep their code and start again with Fusion or Blender', () => {
    expect(LIVE_SERVER_PY).toContain("self.code = code if isinstance(code, str) and re.fullmatch(r'[0-9]{6}', code) else self._new_code()");
    expect(LIVE_SERVER_PY).toContain('def new_code(self):');
    const f = fusionAddinPy();
    expect(f).toContain("_save_settings(code=srv.code, running=True)");
    expect(f).toContain("if _settings().get('running'):");
    expect(f).toContain('stop_link(forget=False)');
    const b = blenderAddonPy();
    expect(b).toContain("_save_settings(code=srv.code, port=srv.port, running=True)");
    expect(b).toContain('bpy.app.timers.register(_autostart, first_interval=1.0)');
    expect(b).toContain('bpy.app.handlers.load_post.append(_loaded)');
    expect(b).toContain("bl_idname = 'suspension.live_new_code'");
  });

  it('Fusion\'s start: the code in a dialog that says Connected once linked; pressed while linked, asks to stop', () => {
    const f = fusionAddinPy();
    expect(f).toContain('<b>Connected to Suspension Calculator.</b>');
    expect(f).toContain("ins.addTextBoxCommandInput('sc_text'");
    expect(f).toContain("ins.addBoolValueInput('sc_new_code', 'New code'");
    expect(f).toContain("return  # (no inputs: Fusion runs execute at once, which asks whether to stop)");
    expect(f).toContain('Stop the live link?');
  });
});
