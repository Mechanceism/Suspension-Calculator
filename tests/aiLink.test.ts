// Round 29, K3: the AI link — the bridge (an MCP server on stdio, a WebSocket server on 127.0.0.1) run in Node, the
// app's side linked to it by its code; the AI's commands run in the console marked as its own.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { useApp, defaultDesign, pickDesign } from '../src/app/store';
import { bridgeScript } from '../src/app/ai/aiBridge';
import { connectAi, disconnectAi, useAiLink, replyText, setAiScripts } from '../src/app/ai/aiLink';
import { useConsole, answerAsk } from '../src/app/console/consoleStore';
import { commandReference } from '../src/app/console/commands';
import { initHistory, resetHistory } from '../src/app/history';

const PORT = 47990 + Math.floor(Math.random() * 8);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-ai-'));
const file = path.join(dir, 'bridge.mjs');
let bridge: ChildProcessWithoutNullStreams;
let nextId = 1;
const pending = new Map<number, (m: unknown) => void>();

interface Rpc { result?: { content?: { text: string }[]; isError?: boolean; tools?: { name: string }[]; serverInfo?: { name: string }; capabilities?: object }; error?: { message: string } }
const rpc = (method: string, params?: object): Promise<Rpc> => new Promise((resolve) => {
  const id = nextId++;
  pending.set(id, resolve as (m: unknown) => void);
  bridge.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
});
const tool = async (name: string, args: object = {}) => {
  const r = await rpc('tools/call', { name, arguments: args });
  return { text: r.result?.content?.[0]?.text ?? '', isError: r.result?.isError === true };
};
const until = async (f: () => boolean, ms = 5000) => {
  const t0 = Date.now();
  while (!f()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 20)); }
};
const codeNow = async () => /code (\d{6})/.exec((await tool('link_status')).text)![1]!;

beforeAll(async () => {
  fs.writeFileSync(file, bridgeScript());
  bridge = spawn(process.execPath, [file], { env: { ...process.env, SC_AI_PORT: String(PORT), SC_AI_STATE_DIR: dir } });
  let buf = '';
  bridge.stdout.setEncoding('utf8');
  bridge.stdout.on('data', (c: string) => {
    buf += c;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, nl)) as { id: number };
      buf = buf.slice(nl + 1);
      pending.get(m.id)?.(m);
      pending.delete(m.id);
    }
  });
  const ready = new Promise<void>((r) => bridge.stderr.on('data', (c: Buffer) => { if (String(c).includes('waiting for the app')) r(); }));
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } });
  expect(init.result?.serverInfo?.name).toBe('suspension-calculator');
  await ready;
}, 20000);

afterAll(() => {
  disconnectAi();
  bridge.stdin.end();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* */ }
});

beforeEach(() => {
  useApp.getState().applyDesign(defaultDesign(), null, null);
  initHistory();
  resetHistory();
});

describe('the bridge', () => {
  it('lists its tools; not linked, says the code to type in the app, and won’t run anything', async () => {
    const tools = (await rpc('tools/list')).result!.tools!.map((t) => t.name);
    expect(tools).toEqual(['link_status', 'get_reference', 'run_commands', 'run_script']);
    const st = await tool('link_status');
    expect(st.text).toMatch(/not linked[\s\S]*AI link[\s\S]*code \d{6}/);
    const r = await tool('run_commands', { commands: 'show car/body' });
    expect(r.isError).toBe(true);
    expect((await rpc('nope/method')).error?.message).toMatch(/No method/);
  });

  it('the code is kept for next time (its folder)', async () => {
    const code = await codeNow();
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'ai-link.json'), 'utf8'))).toEqual({ code });
  });
});

describe('linked', () => {
  it('a wrong code is refused, saying so', async () => {
    connectAi('000000' === (await codeNow()) ? '111111' : '000000', PORT);
    await until(() => useAiLink.getState().status === 'error');
    expect(useAiLink.getState().error).toMatch(/code is wrong/);
  });

  let linkedCode = '';
  it('the right code links (the client named); the AI’s commands run in the console, marked AI, and change the design', async () => {
    linkedCode = await codeNow();
    connectAi(linkedCode, PORT);
    await until(() => useAiLink.getState().status === 'paired');
    expect(useAiLink.getState().client).toBe('claude-code');
    expect((await tool('link_status')).text).toMatch(/^Linked to Suspension Calculator/);
    const r = await tool('run_commands', { commands: 'set car/body/mass 1250\nget car/body/mass' });
    expect(r.isError).toBe(false);
    expect(r.text).toBe('> set car/body/mass 1250\nMass (all of it): 1250 kg\n\n> get car/body/mass\nMass (all of it): 1250 kg');
    expect(pickDesign(useApp.getState()).vehicle.mass.value).toBe(1250);
    const log = useConsole.getState().entries.filter((e) => e.source === 'ai').map((e) => e.line);
    expect(log.slice(-2)).toEqual(['set car/body/mass 1250', 'get car/body/mass']);
  });

  it('a line that fails stops the rest, and says so', async () => {
    const r = await tool('run_commands', { commands: 'set car/body/nope 1\nset car/body/mass 900\nset car/body/mass 800' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/show car\/body[\s\S]*the 2 lines after it didn't run/);
    expect(pickDesign(useApp.getState()).vehicle.mass.value).toBe(300);
  });

  it('the reference comes from the app', async () => {
    expect((await tool('get_reference')).text).toBe(commandReference());
  });

  it('JavaScript isn’t a command; a script (run_script) only if the user lets it, and only once they Allow it', async () => {
    const r = await tool('run_commands', { commands: 'app.store.getState()' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/No command “app.store.getState\(\)”/);
    expect(useAiLink.getState().bridge).toBe(2);
    setAiScripts(false);
    const off = await tool('run_script', { code: `app.print('hi')` });
    expect(off).toEqual({ isError: true, text: expect.stringMatching(/hasn't let the AI run scripts/) });
    setAiScripts(true);
    const p = tool('run_script', { code: `await app.set('car/body/mass', 1500); app.print(app.get('car/body/mass'))` });
    await until(() => !!useConsole.getState().asking);
    expect(pickDesign(useApp.getState()).vehicle.mass.value).toBe(300);
    answerAsk(true);
    expect(await p).toEqual({ isError: false, text: '1500' });
    setAiScripts(false);
  });

  it('a second app is refused while one is linked; Disconnect closes the link', async () => {
    const other = new WebSocket(`ws://127.0.0.1:${PORT}/`);
    const said = await new Promise<string>((res) => {
      other.onopen = () => other.send(JSON.stringify({ type: 'hello', code: linkedCode, app: 'x', protocol: 1 }));
      other.onmessage = (e) => res(String(e.data));
    });
    expect(JSON.parse(said)).toMatchObject({ type: 'refused', reason: expect.stringMatching(/Another/) });
    disconnectAi();
    await new Promise((r) => setTimeout(r, 300));
    expect((await tool('link_status')).text).toMatch(/not linked/);
  });

  it('new_code: the old code stops working', async () => {
    const old = await codeNow();
    await tool('link_status', { new_code: true });
    const fresh = await codeNow();
    expect(fresh).not.toBe(old);
    connectAi(old, PORT);
    await until(() => useAiLink.getState().status === 'error');
    connectAi(fresh, PORT);
    await until(() => useAiLink.getState().status === 'paired');
    disconnectAi();
  });
}, 30000);

describe('what the AI gets back', () => {
  it('each line and what it gave', () => {
    expect(replyText([{ line: 'a', text: 'A', ok: true }, { line: 'b', text: 'B', ok: false }], 3)).toBe('> a\nA\n\n> b\nB\n\n(Stopped at the first that failed: the line after it didn\'t run.)');
  });
});
