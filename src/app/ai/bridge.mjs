#!/usr/bin/env node
// Suspension Calculator — AI link (round 29, K3).
//
// An MCP server (stdio) for your AI client (Claude Code, Claude Desktop, …), and a small WebSocket server on this
// computer only (127.0.0.1) that the Suspension Calculator links to with a six-digit code. The AI sends the app's
// console commands and sees only what they give back: never your files. If you let it (the app's AI link dialog),
// it can also send JavaScript scripts, each shown to you in full to Allow or Deny. Node 18 or later; nothing to install.
//
//   Claude Code:     claude mcp add suspension-calculator -- node "<this file>"
//   Claude Desktop:  "mcpServers": { "suspension-calculator": { "command": "node", "args": ["<this file>"] } }
//
// The code is kept in ~/.suspension-calculator/ai-link.json, so the app can link again by itself next time.
// SC_AI_PORT sets the port (default 47914); SC_AI_STATE_DIR where the code is kept.

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// (2: run_script, round 29 K6.)
const VERSION = '2';
const PROTOCOL = 1;
const BASE_PORT = Number(process.env.SC_AI_PORT) || 47914;
const STATE_DIR = process.env.SC_AI_STATE_DIR || path.join(os.homedir(), '.suspension-calculator');
const STATE_FILE = path.join(STATE_DIR, 'ai-link.json');
/** The command reference, put in when the app gives you this file (null: ask the app, once linked). */
const REFERENCE = /*REFERENCE*/null;
/** How long a command may take (a test run, an approval) before the AI is told it's still going. */
const RUN_MS = 30 * 60 * 1000;
/** Wrong codes allowed before a new one is made. */
const TRIES = 5;

const log = (...x) => process.stderr.write(`[suspension-calculator-ai] ${x.join(' ')}\n`);

// ── The code ─────────────────────────────────────────────────────────────────────────────────────────────────
const newCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
function readCode() {
  try { const c = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).code; if (/^\d{6}$/.test(c)) return c; } catch { /* none yet */ }
  return null;
}
function keepCode(c) {
  try { fs.mkdirSync(STATE_DIR, { recursive: true }); fs.writeFileSync(STATE_FILE, JSON.stringify({ code: c }) + '\n'); } catch (e) { log('code not kept:', e.message); }
}
let code = readCode() ?? newCode();
keepCode(code);
let wrong = 0;

// ── The WebSocket server (only what the app needs: text messages, ping, close) ─────────────────────────────────
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
let port = BASE_PORT;
let app = null; // { sock, send(obj), host }
let clientName = 'your AI';
const waiting = new Map(); // id → { resolve, timer }
let nextId = 1;

function frame(text) {
  const body = Buffer.from(text, 'utf8');
  const n = body.length;
  const head = n < 126 ? Buffer.from([0x81, n]) : n < 65536 ? Buffer.from([0x81, 126, n >> 8, n & 255]) : Buffer.alloc(10);
  if (n >= 65536) { head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, body]);
}
const control = (op, body = Buffer.alloc(0)) => Buffer.concat([Buffer.from([0x80 | op, body.length]), body]);

function onSocket(sock) {
  let buf = Buffer.alloc(0);
  let parts = [];
  let me = null;
  const send = (obj) => { if (!sock.destroyed) sock.write(frame(JSON.stringify(obj))); };
  const end = () => {
    if (app && app.sock === sock) {
      app = null;
      log('the app closed the link');
      for (const [, w] of waiting) { clearTimeout(w.timer); w.resolve({ closed: true }); }
      waiting.clear();
    }
    sock.destroy();
  };
  sock.on('close', end);
  sock.on('error', end);
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0, op = buf[0] & 0x0f, masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f, at = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); at = 10; }
      if (len > 64 * 1024 * 1024) { end(); return; }
      if (buf.length < at + (masked ? 4 : 0) + len) return;
      const mask = masked ? buf.subarray(at, at + 4) : null;
      at += masked ? 4 : 0;
      const body = Buffer.from(buf.subarray(at, at + len));
      if (mask) for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
      buf = buf.subarray(at + len);
      if (op === 8) { sock.write(control(8)); end(); return; }
      if (op === 9) { sock.write(control(10, body.subarray(0, 125))); continue; }
      if (op === 10) continue;
      if (op === 1 || op === 0) {
        parts.push(body);
        if (!fin) continue;
        const text = Buffer.concat(parts).toString('utf8');
        parts = [];
        let msg;
        try { msg = JSON.parse(text); } catch { continue; }
        me = onAppMessage(msg, sock, send, me);
      }
    }
  });
}

function onAppMessage(msg, sock, send, me) {
  if (!me) {
    if (msg.type !== 'hello') { send({ type: 'refused', reason: 'Say hello first.' }); sock.end(); return null; }
    if (app && app.sock !== sock) { send({ type: 'refused', reason: 'Another Suspension Calculator is linked to this AI already.' }); sock.end(); return null; }
    if (String(msg.code ?? '').trim() !== code) {
      wrong++;
      const fresh = wrong >= TRIES;
      if (fresh) { code = newCode(); keepCode(code); wrong = 0; log('too many wrong codes: a new one made'); }
      // (A moment's wait, so codes can't be tried quickly.)
      setTimeout(() => { send({ type: 'refused', reason: fresh ? 'That code is wrong, too many times: the AI link made a new one (ask your AI for it).' : 'That code is wrong: ask your AI for the code again.' }); sock.end(); }, 800);
      return null;
    }
    wrong = 0;
    app = { sock, send, host: String(msg.app ?? 'Suspension Calculator') };
    send({ type: 'welcome', client: clientName, protocol: PROTOCOL, version: VERSION });
    log('linked to', app.host);
    return app;
  }
  if (msg.type === 'result' && waiting.has(msg.id)) {
    const w = waiting.get(msg.id);
    waiting.delete(msg.id);
    clearTimeout(w.timer);
    w.resolve(msg);
  }
  return me;
}

const server = http.createServer((req, res) => { res.writeHead(426, { 'content-type': 'text/plain' }); res.end('The Suspension Calculator AI link: the app connects here by WebSocket.\n'); });
server.on('upgrade', (req, sock) => {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') { sock.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  sock.setNoDelay(true);
  onSocket(sock);
});
// (Another AI session has the port: the next one, up to ten on.)
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE' && port < BASE_PORT + 9) { port++; server.listen(port, '127.0.0.1'); return; }
  log('the link server could not start:', e.message);
  port = 0;
});
server.on('listening', () => log(`waiting for the app on 127.0.0.1:${port}, code ${code}`));
server.listen(port, '127.0.0.1');

function ask(msg) {
  return new Promise((resolve) => {
    if (!app) { resolve({ closed: true }); return; }
    const id = nextId++;
    const timer = setTimeout(() => { waiting.delete(id); resolve({ timeout: true }); }, RUN_MS);
    waiting.set(id, { resolve, timer });
    app.send({ ...msg, id });
  });
}

// ── The MCP server (JSON-RPC 2.0, a message a line, on stdin / stdout) ─────────────────────────────────────────
const howToLink = () => [
  'The Suspension Calculator is not linked to this AI yet.',
  `Ask the user to open the app, then Window → Console → "AI link" (or File → AI link…), type the code ${code}${port !== BASE_PORT ? ` with the port ${port}` : ''}, and press Connect.`,
  'Then call run_commands. (The app links again by itself next time, with the same code.)',
].join('\n');

const TOOLS = [
  {
    name: 'link_status',
    description: 'Whether the Suspension Calculator app is linked to you, and if not, the code the user types in the app to link it. Call it first.',
    inputSchema: { type: 'object', properties: { new_code: { type: 'boolean', description: 'Make a new code (the old one stops working).' } } },
  },
  {
    name: 'get_reference',
    description: 'The Suspension Calculator console\'s command reference: every command, how rows are named (level/node/row), and examples. Read it before your first command.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'run_commands',
    description: 'Run console commands in the Suspension Calculator, one a line, in turn (stopping at the first that fails). Returns what each gave back. The user sees each command in the app\'s console as it runs, and may be asked to allow it. Each command that changes the design is one Undo step for the user.',
    inputSchema: { type: 'object', properties: { commands: { type: 'string', description: 'One or more commands, a line each, e.g. "show car/body" or "set car/body/mass 1250".' } }, required: ['commands'] },
  },
  {
    name: 'run_script',
    description: 'Run a JavaScript script in the Suspension Calculator (the body of an async function of `app`: await app.run(command), app.get(path), await app.set(path, value), app.state(key), app.results(corner), app.print(...); loops and maths), for sweeps that would take many run_commands calls. Only if the user has let you run scripts (otherwise it says so: use run_commands); each script waits for the user to read it and Allow it. The whole script is one Undo step. Returns what it printed and what it returned.',
    inputSchema: { type: 'object', properties: { code: { type: 'string', description: 'The script, e.g. "for (const y of [320, 330, 340]) { await app.set(\'FL/part-uca/pt-ucaOut.y\', y); app.print(y, app.results(\'FL\').camberGain) }".' } }, required: ['code'] },
  },
];

const out = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

async function callTool(name, args) {
  if (name === 'link_status') {
    if (args?.new_code) { code = newCode(); keepCode(code); wrong = 0; if (app) { try { app.sock.end(); } catch { /* */ } app = null; } }
    return text(app ? `Linked to ${app.host}. Call get_reference (once), then run_commands.` : howToLink());
  }
  if (name === 'get_reference') {
    if (app) {
      const r = await ask({ type: 'reference' });
      if (r.text) return text(r.text);
    }
    return text(REFERENCE ?? `${howToLink()}\n\n(The reference comes from the app once it's linked.)`);
  }
  if (name === 'run_commands') {
    const commands = String(args?.commands ?? '');
    if (!commands.trim()) return text('Give one or more commands (a line each).', true);
    if (!app) return text(howToLink(), true);
    const r = await ask({ type: 'run', commands });
    if (r.closed) return text('The app closed the link before the commands finished (what ran before that stays). Call link_status.', true);
    if (r.timeout) return text('Still running after 30 minutes (a long test, or waiting for the user to allow it): its result shows in the app\'s console.', true);
    return text(String(r.text ?? ''), r.ok === false);
  }
  if (name === 'run_script') {
    const code = String(args?.code ?? '');
    if (!code.trim()) return text('Give the script.', true);
    if (!app) return text(howToLink(), true);
    const r = await ask({ type: 'script', code });
    if (r.closed) return text('The app closed the link before the script finished. Call link_status.', true);
    if (r.timeout) return text('Still waiting or running after 30 minutes: its result shows in the app\'s console.', true);
    return text(String(r.text ?? ''), r.ok === false);
  }
  throw Object.assign(new Error(`No tool "${name}".`), { code: -32602 });
}

async function onRpc(msg) {
  const { id, method, params } = msg;
  const reply = (result) => { if (id !== undefined) out({ jsonrpc: '2.0', id, result }); };
  const error = (code, message) => { if (id !== undefined) out({ jsonrpc: '2.0', id, error: { code, message } }); };
  try {
    switch (method) {
      case 'initialize':
        clientName = params?.clientInfo?.name ?? clientName;
        return reply({
          protocolVersion: params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'suspension-calculator', version: VERSION },
          instructions: 'Drives the Suspension Calculator app (a car suspension design and test tool) through its console. Call link_status first (if not linked, tell the user the code to type in the app), then get_reference, then run_commands. You see only what commands give back, not the user\'s files.',
        });
      case 'ping': return reply({});
      case 'tools/list': return reply({ tools: TOOLS });
      case 'tools/call': return reply(await callTool(params?.name, params?.arguments ?? {}));
      default:
        if (method?.startsWith('notifications/')) return;
        return error(-32601, `No method ${method}`);
    }
  } catch (e) {
    return error(e.code ?? -32603, e.message);
  }
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  input += chunk;
  let nl;
  while ((nl = input.indexOf('\n')) >= 0) {
    const line = input.slice(0, nl).trim();
    input = input.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { out({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    void onRpc(msg);
  }
});
// (The AI client gone: so is the link.)
process.stdin.on('end', () => { try { app?.sock.end(); } catch { /* */ } server.close(); process.exit(0); });
