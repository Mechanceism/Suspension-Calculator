/**
 * Round 29, K1: the console's commands — everything the app does, typed (the user: "allowing a console window so
 * users can directly make changes", and an AI linked to it doing "everything a user can do with the app").
 *
 * Most of the app is the node view's rows (round 24): every value, choice, tick box, mode and wire, at the car's
 * level and inside each corner design. So `show`, `get`, `set`, `mode`, `wire`, `unwire`, `add`, `remove` and
 * `rename` work on those rows by their paths (`car/body/mass`, `FL/part-uca/pt-ucaOut.y`), making the same store calls
 * the nodes and panels make — the locks, held dimensions and checks work as there. The rest: types, corner links, the
 * tests and their results, the characteristics, the views, undo, files; and `state` / `call`, any of the app's
 * settings (as JSON) and any of its actions, so nothing the app can do is out of reach.
 *
 * Each command that changes something is one Undo step. Values are in base units (mm, kg, N/mm, °), as the nodes
 * keep them; a unit can be typed with a value where the app takes one ("13 in").
 */
import { useApp, pickDesign, rootOf, resolvedCorner, type CornerLinks } from '../store';
import { FILE_COMMAND } from './fileCommands';
import { nodeGraph, wireFor, designGroups, layoutKey, ADDABLE, type GraphNode, type NodeRow, type NodeLevel, type WireOp, type GraphEdge } from '../nodes/graph';
import { addSwitch, addVersions, applyAct,
  applyEdit, applyChoice, applyWire, applyMode, addDiff, addMotor, addAero, addSteerRack, addAssist, addBrakePart, addSignal, addTireModel,
  removeDiffNode, addLinkBody, renameLinkBody,
} from '../nodes/edits';
import { isBodyNode } from '../nodes/linkageNodes';
import { outputsOf, OUTPUT_META, type OutputKey } from '../nodes/outputs';
import { undo, redo, asOneStep } from '../history';
import { setNodesOn, setNodeLevel } from '../nodes/nodeViewStore';
import { SUSPENSION_KINDS, SUSPENSION_LABELS, type SuspensionKind } from '../../core/suspension/doubleWishbone';
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';
import { TEST_PRESETS, newTestId, type TestDesign } from '../tests';
import type { SignalKind } from '../signalNodes';
import type { TestRun } from '../../core/tests/run';

/** Who typed it: you, or an AI through the link (round 29, K3). */
export type Source = 'user' | 'ai';
/** What a command does: reads, changes the design or setup (one Undo step), or touches files. */
export type Effect = 'read' | 'change' | 'file';
export interface CommandResult { ok: boolean; text: string; data?: unknown }

export interface Command {
  name: string;
  usage: string;
  help: string;
  effect: Effect | ((args: string[]) => Effect);
  /** (`line`: as typed — a JSON value is the rest of it.) */
  run(args: string[], ctx: { source: Source; line?: string }): CommandResult | Promise<CommandResult>;
}

const ok = (text: string, data?: unknown): CommandResult => ({ ok: true, text, ...(data !== undefined ? { data } : {}) });
const fail = (text: string): CommandResult => ({ ok: false, text });

// ── Words ─────────────────────────────────────────────────────────────────────────────────────────────────────

interface Token { text: string; quoted: boolean; start: number; end: number }

/**
 * A line's words: spaces split them; a word starting with a "double" or 'single' quote runs to its closing quote
 * (spaces and all); quotes inside a word stay (`{"on":true}`); `#` starts a comment.
 */
function tokens(line: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && /\s/.test(line[i]!)) i++;
    if (i >= line.length || line[i] === '#') break;
    const start = i, q = line[i];
    if (q === '"' || q === "'") {
      const close = line.indexOf(q, i + 1);
      const end = close < 0 ? line.length : close + 1;
      out.push({ text: line.slice(i + 1, close < 0 ? line.length : close), quoted: true, start, end });
      i = end;
      continue;
    }
    while (i < line.length && !/\s/.test(line[i]!)) i++;
    out.push({ text: line.slice(start, i), quoted: false, start, end: i });
  }
  return out;
}

export const words = (line: string): string[] => tokens(line).map((t) => t.text);

/** A value given as JSON: the line after its first `n` words, as typed (a word not JSON: as text). */
function jsonAfter(line: string, n: number): { value?: unknown; error?: string } {
  const ts = tokens(line);
  if (ts.length <= n) return { error: 'Give a value.' };
  const raw = line.slice(ts[n]!.start, ts.at(-1)!.end).trim();
  try { return { value: JSON.parse(raw) }; } catch {
    if (ts.length === n + 1) return { value: ts[n]!.text };
    return { error: 'The value is JSON: a number, "text", true / false, [ … ] or { … }.' };
  }
}

/** Arguments as JSON, each a word (a quoted word is text unless it's an object or a list; a bare word not JSON: text). */
function jsonArgs(line: string, n: number): unknown[] {
  return tokens(line).slice(n).map((t) => {
    if (t.quoted && !/^[[{]/.test(t.text)) return t.text;
    try { return JSON.parse(t.text); } catch { return t.text; }
  });
}

const norm = (s: string) => s.toLowerCase().replace(/[\s_’'-]+/g, '');
const ON = new Set(['on', 'true', 'yes', '1']);
const OFF = new Set(['off', 'false', 'no', '0']);
const bool = (s: string | undefined): boolean | null => (s === undefined ? null : ON.has(s.toLowerCase()) ? true : OFF.has(s.toLowerCase()) ? false : null);

// ── Paths: level / node / row ─────────────────────────────────────────────────────────────────────────────────

const design = () => pickDesign(useApp.getState());

/** A level: `car`, or a corner (its design's). */
function levelOf(word: string): NodeLevel | null {
  if (norm(word) === 'car') return 'car';
  const c = CORNER_IDS.find((id) => id.toLowerCase() === word.toLowerCase());
  return c ? rootOf(c, useApp.getState().links) : null;
}

/** A node at a level, by its id or its name (case and spaces ignored). */
function nodeAt(level: NodeLevel, word: string): GraphNode | null {
  const g = nodeGraph(design(), level);
  return g.nodes.find((n) => n.id === word) ?? g.nodes.find((n) => norm(n.id) === norm(word))
    ?? g.nodes.find((n) => norm(n.title) === norm(word)) ?? g.nodes.find((n) => !!n.defaultTitle && norm(n.defaultTitle) === norm(word)) ?? null;
}

/** A row of a node, by its id or its label. */
const rowOf = (n: GraphNode, word: string): NodeRow | null =>
  n.rows.find((r) => r.id === word) ?? n.rows.find((r) => norm(r.id) === norm(word)) ?? n.rows.find((r) => norm(r.label) === norm(word)) ?? null;

interface Path { level: NodeLevel; node: GraphNode | null; row: NodeRow | null; part: string | null; error?: string }

/** `level/node/row.part` (the node and row optional). */
function pathOf(text: string | undefined): Path {
  if (!text) return { level: 'car', node: null, row: null, part: null, error: 'A path is needed: level/node/row (e.g. car/body/mass, FL/part-uca/pt-ucaOut.y). `nodes car` lists the car’s nodes.' };
  const [lw, nw, ...rest] = text.split('/');
  const level = levelOf(lw ?? '');
  if (!level) return { level: 'car', node: null, row: null, part: null, error: `“${lw}” isn’t a level: car, or a corner (${CORNER_IDS.join(', ')}).` };
  if (!nw) return { level, node: null, row: null, part: null };
  const node = nodeAt(level, nw);
  if (!node) return { level, node: null, row: null, part: null, error: `No node “${nw}” at ${level}: \`nodes ${level}\` lists them.` };
  let rw = rest.join('/');
  if (!rw) return { level, node, row: null, part: null };
  let part: string | null = null;
  let row = rowOf(node, rw);
  const dot = rw.lastIndexOf('.');
  if (!row && dot > 0) { part = rw.slice(dot + 1); rw = rw.slice(0, dot); row = rowOf(node, rw); }
  if (!row) return { level, node, row: null, part, error: `No row “${rw}” on ${node.title}: \`show ${level}/${node.id}\` lists its rows.` };
  return { level, node, row, part };
}

/** A row's value(s), as text. */
function rowText(r: NodeRow): string {
  const bits: string[] = [];
  if (r.inputs?.length) bits.push(r.inputs.map((i) => `${r.inputs!.length > 1 ? `${i.title ?? ''}=` : ''}${Number(i.field.value.toFixed(4))}${i.unit && i.unit !== '' ? ` ${i.unit}` : ''}`).join(' '));
  if (r.choice) bits.push(`${r.choice.value} (of ${r.choice.options.map(([k]) => k).join(' | ')})`);
  if (r.checks?.length) bits.push(r.checks.map((c) => `${c.label}: ${c.value ? 'on' : 'off'}${c.disabled ? ' (fixed)' : ''}`).join(', '));
  if (r.text && !r.inputs?.length && !r.choice) bits.push(r.text);
  if (r.in || r.out) bits.push(`[${r.in ? `in ${r.in}` : ''}${r.in && r.out ? ', ' : ''}${r.out ? `out ${r.out}` : ''}${r.wire ? ', wirable' : ''}]`);
  return bits.join(' · ');
}

const nodeLine = (n: GraphNode) => `${n.id}  ${n.title}${n.mode ? `  [${n.mode.value}]` : ''}${n.off ? '  (off)' : ''}${n.removable ? '  (removable)' : ''}`;

function edgesInto(level: NodeLevel, node: string, row: string): GraphEdge[] {
  return nodeGraph(design(), level).edges.filter((e) => e.to === node && e.toRow === row);
}

// ── The commands ──────────────────────────────────────────────────────────────────────────────────────────────

const KIND_WORDS = new Map<string, SuspensionKind>(SUSPENSION_KINDS.flatMap((k) => [[norm(k), k], [norm(SUSPENSION_LABELS[k].replace(/\s*\(.*$/, '')), k]] as [string, SuspensionKind][]));
const LINK_KEYS: (keyof CornerLinks)[] = ['frontPair', 'rearPair', 'rearFromFront'];
const WORKSPACES = ['corner', 'vehicle', 'tests', 'optimize', 'aero', 'compare'] as const;

function testOf(word: string | undefined): TestDesign | null {
  const ts = useApp.getState().tests;
  if (!word) return null;
  return ts.find((t) => t.id === word) ?? ts.find((t) => norm(t.name) === norm(word)) ?? ts[Number(word) - 1] ?? null;
}

/** A test's result in a few lines. */
export function runSummary(t: TestDesign, r: TestRun | null | undefined): string {
  if (!r) return `${t.name}: not run`;
  if (r.error) return `${t.name}: couldn’t run — ${r.error}`;
  const lines = [`${t.name}: ${r.passed ? 'PASS' : 'FAIL'} (${r.severity})${r.time !== undefined ? ` · ${r.time.toFixed(2)} s` : ''}${r.distance !== undefined ? ` · ${r.distance.toFixed(0)} m` : ''}`];
  if (r.ended) lines.push(`  ended: ${r.ended.text}`);
  r.segments.forEach((s) => {
    const worst = s.findings.filter((f) => f.severity !== 'pass').slice(0, 3).map((f) => f.text);
    lines.push(`  segment ${s.index + 1}: ${s.passed ? 'pass' : 'fail'} (${s.severity}) · grip use ${(s.maxUtilization * 100).toFixed(0)} %${worst.length ? ` · ${worst.join('; ')}` : ''}`);
  });
  return lines.join('\n');
}

/** The Tests page's runner (loaded when first needed: it's the page's). */
const testsPage = () => import('../panels/TestsPanels');

export const COMMANDS: Command[] = [
  {
    name: 'help', usage: 'help [command|reference]', effect: 'read',
    help: 'The commands, or one command in full; `help reference`: the whole reference (what an AI reads first: the paths, how to work, every command, examples).',
    run: ([name]) => {
      if (name?.toLowerCase() === 'reference') return ok(commandReference());
      if (name) {
        const c = COMMANDS.find((x) => x.name === name.toLowerCase());
        return c ? ok(`${c.usage}\n  ${c.help}`) : fail(`No command “${name}”: \`help\` lists them.`);
      }
      return ok(COMMANDS.map((c) => `${c.usage.padEnd(46)} ${c.help.split('\n')[0]}`).join('\n'));
    },
  },
  {
    name: 'levels', usage: 'levels', effect: 'read',
    help: 'The car’s level and each corner design (corners sharing a design share its level).',
    run: () => ok(['car', ...designGroups(design()).map((g) => `${g.root}  ${g.title} · ${resolvedCorner(design(), g.root).geom.kind ?? 'doubleWishbone'} (corners ${g.corners.join(', ')})`)].join('\n')),
  },
  {
    name: 'nodes', usage: 'nodes <level>', effect: 'read',
    help: 'The nodes at a level: car, or a corner (FL, FR, RL, RR) for its design’s parts.',
    run: ([lw]) => {
      const level = levelOf(lw ?? 'car');
      if (!level) return fail(`“${lw}” isn’t a level: car, or ${CORNER_IDS.join(', ')}.`);
      const g = nodeGraph(design(), level);
      return ok(g.nodes.map(nodeLine).join('\n'), g.nodes.map((n) => ({ id: n.id, title: n.title, mode: n.mode?.value })));
    },
  },
  {
    name: 'show', usage: 'show <level>/<node>', effect: 'read',
    help: 'A node’s rows with their values, choices, tick boxes and sockets, and the wires into and out of it.',
    run: ([p]) => {
      const path = pathOf(p);
      if (path.error) return fail(path.error);
      if (!path.node) return COMMANDS.find((c) => c.name === 'nodes')!.run([p!.split('/')[0]!], { source: 'user' });
      const n = path.node;
      const g = nodeGraph(design(), path.level);
      const wires = g.edges.filter((e) => e.from === n.id || e.to === n.id).map((e) => `  ${e.from}:${e.fromRow} → ${e.to}:${e.toRow} (${e.kind}${e.off ? ', off' : ''}${e.cut ? ', can be taken away' : ''}${e.joint ? `, ${e.joint.kind}` : ''})`);
      const head = `${n.title}${n.subtitle ? ` — ${n.subtitle}` : ''}${n.mode ? `\n  mode: ${n.mode.value} (of ${n.mode.options.join(' | ')})` : ''}`;
      return ok([head, ...n.rows.map((r) => `  ${r.id}  ${r.label}: ${rowText(r)}`), ...(wires.length ? ['wires:', ...wires] : [])].join('\n'));
    },
  },
  {
    name: 'get', usage: 'get <level>/<node>/<row>', effect: 'read',
    help: 'A row’s value(s).',
    run: ([p]) => {
      const path = pathOf(p);
      if (path.error) return fail(path.error);
      if (!path.row) return fail('Name a row: level/node/row.');
      const r = path.row;
      return ok(`${r.label}: ${rowText(r)}`, { inputs: r.inputs?.map((i) => ({ value: i.field.value, unit: i.unit })), choice: r.choice?.value, checks: r.checks?.map((c) => ({ label: c.label, value: c.value })), text: r.text });
    },
  },
  {
    name: 'set', usage: 'set <level>/<node>/<row>[.x|.y|.z|.<n>] <value…>', effect: 'change',
    help: 'Type a row’s value (a point: .x/.y/.z, or all three), choose its option, or tick a box (`set FL/corner-FL/flags Powered on`).',
    run: ([p, ...vals]) => {
      const path = pathOf(p);
      if (path.error) return fail(path.error);
      const r = path.row, n = path.node;
      if (!r || !n) return fail('Name a row: level/node/row.');
      if (!vals.length) return fail('Give a value.');
      const corner = n.pick?.corner;
      if (r.inputs?.length) {
        const axis = path.part ? ['x', 'y', 'z'].indexOf(path.part.toLowerCase()) : -1;
        const pick = path.part !== null ? (axis >= 0 ? axis : Number(path.part)) : null;
        if (pick !== null && !(pick >= 0 && pick < r.inputs.length)) return fail(`${r.label} has ${r.inputs.length} value(s): .${r.inputs.length === 3 ? 'x, .y, .z' : '0'}.`);
        const targets = pick !== null ? [r.inputs[pick]!] : r.inputs;
        const texts = pick !== null || r.inputs.length === 1 ? [vals.join(' ')] : vals;
        if (texts.length !== targets.length) return fail(`${r.label} takes ${targets.length} values (or one with .x / .y / .z).`);
        targets.forEach((i, k) => applyEdit(i.to, texts[k]!, corner));
        const after = rowOf(nodeAt(path.level, n.id) ?? n, r.id);
        return ok(`${r.label}: ${after ? rowText(after) : 'set'}`);
      }
      // (Round 38: a Switch's input or a node's version: this one in use.)
      if (r.radio) {
        if (r.radio.disabled) return fail(`${r.label}: ${r.radio.title}.`);
        if (bool(vals[0]) !== true) return fail(`\`set ${p} on\`: use this one.`);
        applyAct(r.radio.to);
        return ok(`In use: ${r.label}`);
      }
      if (r.choice) {
        const want = vals.join(' ');
        const opt = r.choice.options.find(([k]) => k === want) ?? r.choice.options.find(([k, l]) => norm(k) === norm(want) || norm(l) === norm(want));
        if (!opt) return fail(`${r.label}: one of ${r.choice.options.map(([k, l]) => `${k} (${l})`).join(', ')}.`);
        applyChoice(r.choice.to, opt[0], corner);
        return ok(`${r.label}: ${opt[1]}`);
      }
      if (r.checks?.length) {
        const single = r.checks.length === 1 && vals.length === 1;
        const check = single ? r.checks[0]! : r.checks.find((c) => norm(c.label) === norm(vals.slice(0, -1).join(' ')));
        const v = bool(vals.at(-1));
        if (!check || v === null) return fail(`${r.label}: \`set ${p} <${r.checks.map((c) => c.label).join(' | ')}> on|off\`.`);
        if (check.disabled) return fail(`${check.label} can’t be changed here${check.title ? `: ${check.title}` : ''}.`);
        applyChoice(check.to, v, corner);
        return ok(`${check.label}: ${v ? 'on' : 'off'}`);
      }
      return fail(`${r.label} has nothing to type or choose (${rowText(r) || 'a socket'}).`);
    },
  },
  {
    name: 'mode', usage: 'mode <level>/<node> on|off|bypass', effect: 'change',
    help: 'A node’s On / Off / Bypass switch (those it has).',
    run: ([p, m]) => {
      const path = pathOf(p);
      if (path.error) return fail(path.error);
      const sw = path.node?.mode;
      if (!sw) return fail(`${path.node?.title ?? 'That'} has no mode switch.`);
      const want = sw.options.find((o) => o === (m ?? '').toLowerCase());
      if (!want) return fail(`${path.node!.title}: ${sw.options.join(' | ')}.`);
      applyMode(sw.to, want);
      return ok(`${path.node!.title}: ${want}`);
    },
  },
  {
    name: 'wire', usage: 'wire <level> <node>:<row> <node>:<row> [accept]', effect: 'change',
    help: 'Draw a wire from an output to an input, as dragging it in the node view. A wire beyond a corner’s type is refused with an offer: add `accept` to take it (makes it a custom linkage).',
    run: ([lw, a, b, accept]) => {
      const level = levelOf(lw ?? '');
      if (!level || !a || !b) return fail('`wire <level> <node>:<row> <node>:<row>` (rows by their ids: `show` lists them).');
      const end = (s: string) => { const i = s.lastIndexOf(':'); const node = nodeAt(level, s.slice(0, i)); return node && i > 0 ? { node: node.id, row: rowOf(node, s.slice(i + 1))?.id ?? s.slice(i + 1) } : null; };
      const from = end(a), to = end(b);
      if (!from || !to) return fail('Each end is node:row (e.g. powertrain:drive corner-FL:drive).');
      const w = wireFor(from, to, design(), level);
      if ('refused' in w) {
        if (w.offer && accept === 'accept') { applyWire(w.offer); return ok(`${w.refused} Accepted: done.`); }
        return fail(`${w.refused}${w.offer ? ' Add `accept` to the command to take the offer.' : ''}`);
      }
      applyWire(w);
      return ok(`Wired ${from.node}:${from.row} → ${to.node}:${to.row}.`);
    },
  },
  {
    name: 'unwire', usage: 'unwire <level> <node>:<row>', effect: 'change',
    help: 'Take away the wires into an input (those that can be taken away).',
    run: ([lw, b]) => {
      const level = levelOf(lw ?? '');
      if (!level || !b) return fail('`unwire <level> <node>:<row>` (the input end).');
      const i = b.lastIndexOf(':');
      const node = nodeAt(level, b.slice(0, i));
      const row = node ? rowOf(node, b.slice(i + 1)) : null;
      if (!node || !row) return fail(`No input “${b}” at ${level}.`);
      const cuts = edgesInto(level, node.id, row.id).map((e) => e.cut).filter((c): c is WireOp => !!c);
      if (!cuts.length) return fail(`Nothing to take away into ${node.title} · ${row.label} (fixed wires stay).`);
      for (const c of cuts) applyWire(c);
      return ok(`Took ${cuts.length} wire(s) away from ${node.title} · ${row.label}.`);
    },
  },
  {
    name: 'add', usage: 'add <kind> [<level>]', effect: 'change',
    help: `Add a node: ${ADDABLE.map((a) => a.kind).join(', ')} on the car (switch: in a corner too, \`add switch FL\`); body in a custom corner (\`add body FL\`).`,
    run: ([kind, lw]) => {
      const before = new Set(nodeGraph(design(), levelOf(lw ?? 'car') ?? 'car').nodes.map((n) => n.id));
      const k = (kind ?? '').toLowerCase();
      if (k === 'body') {
        const level = levelOf(lw ?? '');
        if (!level || level === 'car') return fail('`add body <corner>`: a body of that corner’s custom linkage.');
        if (!addLinkBody(level)) return fail('That corner isn’t a custom linkage (`type <corner> custom` first).');
      } else if (k === 'diff') addDiff();
      else if (k === 'motor') addMotor();
      else if (k === 'aero') addAero();
      else if (k === 'steering') addSteerRack();
      else if (k === 'psteer') addAssist();
      else if (k === 'mc' || k === 'valve' || k === 'abs') addBrakePart(k);
      else if (k === 'tire') addTireModel();
      else if (k.startsWith('signal:')) addSignal(k.slice(7) as SignalKind);
      // (Round 38: a Switch, on the car or in a corner.)
      else if (k === 'switch') addSwitch(levelOf(lw ?? 'car') ?? 'car');
      else return fail(`Kinds: ${ADDABLE.map((a) => a.kind).join(', ')}, body.`);
      const added = nodeGraph(design(), levelOf(lw ?? 'car') ?? 'car').nodes.filter((n) => !before.has(n.id));
      return ok(added.length ? `Added ${added.map((n) => `${n.id} (${n.title})`).join(', ')}.` : 'Added.');
    },
  },
  {
    name: 'versions', usage: 'versions <level>/<node>', effect: 'change',
    help: 'Keep two versions of a node’s values, to switch between (`set <level>/ver-1/v0 on` uses the first).',
    run: ([p]) => {
      const path = pathOf(p);
      if (path.error) return fail(path.error);
      if (!path.node?.versions) return fail(`${path.node?.title ?? 'That'} can’t have versions${path.node ? ' (it has them already, or two of it can be wired into a Switch)' : ''}.`);
      return ok(`Added ${addVersions(path.level, path.node.versions)}: Version B is in use.`);
    },
  },
  {
    name: 'remove', usage: 'remove <level>/<node>', effect: 'change',
    help: 'Take out a node you added (what’s wired from it loses it).',
    run: ([p]) => {
      const path = pathOf(p);
      if (path.error) return fail(path.error);
      if (!path.node?.removable) return fail(`${path.node?.title ?? 'That'} can’t be taken out (only the nodes added).`);
      removeDiffNode(path.node.id);
      return ok(`Took out ${path.node.title}.`);
    },
  },
  {
    name: 'rename', usage: 'rename <level>/<node> <name…>', effect: 'change',
    help: 'Give a node a name of its own (empty: its usual one).',
    run: ([p, ...name]) => {
      const path = pathOf(p);
      if (path.error) return fail(path.error);
      if (!path.node) return fail('Name a node.');
      if (isBodyNode(path.node.id)) renameLinkBody(path.node.id, name.join(' '));
      else useApp.getState().renameNode(layoutKey(path.level, path.node.id), name.join(' '));
      return ok(`Renamed ${path.node.id}: ${name.join(' ') || '(its usual name)'}.`);
    },
  },
  {
    name: 'type', usage: 'type <corner> <kind>', effect: 'change',
    help: `A corner’s suspension type: ${SUSPENSION_KINDS.join(', ')}.`,
    run: ([cw, ...kw]) => {
      const c = CORNER_IDS.find((id) => id.toLowerCase() === (cw ?? '').toLowerCase());
      const kind = KIND_WORDS.get(norm(kw.join(' ')));
      if (!c || !kind) return fail(`\`type <${CORNER_IDS.join('|')}> <${SUSPENSION_KINDS.join('|')}>\`.`);
      useApp.getState().setSuspensionKindFor(c, kind);
      return ok(`${c}: ${resolvedCorner(design(), rootOf(c, useApp.getState().links)).geom.kind === kind ? SUSPENSION_LABELS[kind] : `not changed (${useApp.getState().notice?.text ?? 'refused'})`}`);
    },
  },
  {
    name: 'link', usage: 'link <frontPair|rearPair|rearFromFront> on|off', effect: 'change',
    help: 'Corners sharing a design: FR from FL, RR from RL, the rear from the front.',
    run: ([k, v]) => {
      const key = LINK_KEYS.find((x) => norm(x) === norm(k ?? ''));
      const b = bool(v);
      if (!key || b === null) return fail(`\`link <${LINK_KEYS.join('|')}> on|off\`.`);
      useApp.getState().setLink(key, b);
      return ok(`${key}: ${b ? 'on' : 'off'}`);
    },
  },
  {
    name: 'corner', usage: 'corner <FL|FR|RL|RR>', effect: 'read',
    help: 'Make a corner the active one (the Corner page and the 3D view show it).',
    run: ([cw]) => {
      const c = CORNER_IDS.find((id) => id.toLowerCase() === (cw ?? '').toLowerCase());
      if (!c) return fail(`One of ${CORNER_IDS.join(', ')}.`);
      useApp.getState().setActiveCorner(c);
      return ok(`Active corner: ${c}.`);
    },
  },
  {
    name: 'results', usage: 'results <corner>', effect: 'read',
    help: 'A corner design’s characteristics at ride height (KPI, caster, scrub, trail, motion ratio, wheel rate, camber gain, bump steer, roll center…).',
    run: ([cw]) => {
      const c = CORNER_IDS.find((id) => id.toLowerCase() === (cw ?? '').toLowerCase());
      if (!c) return fail(`One of ${CORNER_IDS.join(', ')}.`);
      const d = resolvedCorner(design(), rootOf(c, useApp.getState().links));
      const out = outputsOf(d.geom, d.spring.springRate.value);
      if (!out) return fail(`${c}: its design doesn’t solve (\`show ${c}/linkage\` for a custom linkage’s problems).`);
      const keys = Object.keys(out) as OutputKey[];
      return ok(keys.map((k) => `${OUTPUT_META[k].label}: ${Number(out[k]!.toFixed(OUTPUT_META[k].digits))} ${OUTPUT_META[k].unit}`).join('\n'), out);
    },
  },
  {
    name: 'tests', usage: 'tests', effect: 'read',
    help: 'The tests, in order, with their last results.',
    run: async () => {
      const { useRun } = await testsPage();
      const res = useRun.getState().results;
      const ts = useApp.getState().tests;
      if (!ts.length) return ok(`No tests yet: \`test add <preset>\` (${TEST_PRESETS.map((p) => `“${p.label}”`).join(', ')}).`);
      return ok(ts.map((t, i) => `${i + 1}. ${t.name}  (${t.id})${t.enabled === false ? ' (unticked)' : ''} — ${res[t.id] ? (res[t.id]!.result.passed ? 'PASS' : 'FAIL') : 'not run'}`).join('\n'));
    },
  },
  {
    name: 'test', usage: 'test <add|run|results|show|set|remove|stop> …', effect: (a) => (['run', 'results', 'show', 'stop'].includes((a[0] ?? '').toLowerCase()) ? 'read' : 'change'),
    help: [
      'test add <preset>          a test from a preset (`test add` lists them)',
      'test run <test|all>        drive it (or every ticked test) and give the result',
      'test results <test>        its last result',
      'test show <test>           the test itself, as JSON (its segments, speeds, checks…)',
      'test set <test> <field> <json>  one of its settings (e.g. `test set 1 speedMode "max"`, segments as JSON)',
      'test remove <test>         take it out',
      'test stop                  stop the runs',
      '(<test>: its name, its id, or its number in `tests`.)',
    ].join('\n  '),
    run: async ([sub, ...rest], ctx) => {
      const s = useApp.getState();
      const page = await testsPage();
      switch ((sub ?? '').toLowerCase()) {
        case 'add': {
          // (A preset by its number, its name, the start of it, or a part of it.)
          const want = rest.join(' '), w = norm(want), n = Number(want);
          const p = want && (Number.isInteger(n) && n >= 1 ? TEST_PRESETS[n - 1]
            : TEST_PRESETS.find((x) => norm(x.label) === w) ?? TEST_PRESETS.find((x) => norm(x.label).startsWith(w)) ?? TEST_PRESETS.find((x) => norm(x.label).includes(w)));
          const list = TEST_PRESETS.map((x, i) => `${i + 1}. ${x.label}`).join('\n');
          if (!p) return want ? fail(`No preset “${want}”. The presets:\n${list}`) : ok(`The presets (\`test add <number or name>\`):\n${list}`);
          const t = { ...p.make(), id: newTestId('test') };
          s.updateTests((ts) => [...ts, t]);
          s.set('activeTestId', t.id);
          return ok(`Added “${t.name}” (${t.id}).`);
        }
        case 'run': {
          const all = (rest[0] ?? '').toLowerCase() === 'all';
          const list = all ? s.tests.filter((t) => t.enabled !== false) : [testOf(rest.join(' '))].filter((t): t is TestDesign => !!t);
          if (!list.length) return fail(all ? 'No ticked tests.' : `No test “${rest.join(' ')}”: \`tests\` lists them.`);
          const runs = await page.runTestsTogether(list);
          return ok(list.map((t, i) => runSummary(t, runs[i])).join('\n'), runs.map((r, i) => ({ test: list[i]!.name, passed: r?.passed ?? null, severity: r?.severity ?? null, time: r?.time ?? null })));
        }
        case 'results': {
          const t = testOf(rest.join(' '));
          if (!t) return fail(`No test “${rest.join(' ')}”.`);
          return ok(runSummary(t, page.useRun.getState().results[t.id]?.result));
        }
        case 'show': {
          const t = testOf(rest.join(' '));
          if (!t) return fail(`No test “${rest.join(' ')}”.`);
          return ok(JSON.stringify(t, null, 1), t);
        }
        case 'set': {
          const [tw, field] = rest;
          const t = testOf(tw);
          if (!t || !field || field === 'id') return fail('`test set <test> <field> <json>`.');
          const j = jsonAfter(ctx.line ?? '', 4);
          if (j.error) return fail(j.error);
          const v = j.value;
          s.updateTests((ts) => ts.map((x) => (x.id === t.id ? { ...x, [field]: v } as TestDesign : x)));
          return ok(`${t.name}: ${field} set.`);
        }
        case 'remove': {
          const t = testOf(rest.join(' '));
          if (!t) return fail(`No test “${rest.join(' ')}”.`);
          s.updateTests((ts) => ts.filter((x) => x.id !== t.id));
          return ok(`Took out “${t.name}”.`);
        }
        case 'stop': page.stopRuns(); return ok('Stopped.');
        default: return fail(COMMANDS.find((c) => c.name === 'test')!.help);
      }
    },
  },
  {
    name: 'view', usage: 'view <corner|vehicle|tests|compare|3d|nodes> [<level>]', effect: 'read',
    help: 'Show a page, the 3D view or the node view (`view nodes FL`: inside FL’s design).',
    run: ([v, lw]) => {
      const w = (v ?? '').toLowerCase();
      if ((WORKSPACES as readonly string[]).includes(w)) { useApp.getState().set('workspace', w as (typeof WORKSPACES)[number]); return ok(`Showing ${w}.`); }
      if (w === '3d') { setNodesOn(false); return ok('Showing the 3D view.'); }
      if (w === 'nodes') {
        setNodesOn(true);
        if (lw) { const level = levelOf(lw); if (!level) return fail(`“${lw}” isn’t a level.`); setNodeLevel(level); }
        return ok(`Showing the nodes${lw ? ` at ${lw}` : ''}.`);
      }
      return fail(`One of ${[...WORKSPACES, '3d', 'nodes'].join(', ')}.`);
    },
  },
  { name: 'undo', usage: 'undo', effect: 'change', help: 'Undo the last change.', run: () => { undo(); return ok('Undone.'); } },
  { name: 'redo', usage: 'redo', effect: 'change', help: 'Redo it.', run: () => { redo(); return ok('Redone.'); } },
  {
    name: 'state', usage: 'state [<key> [<json>]]', effect: (a) => (a.length > 1 ? 'change' : 'read'),
    help: 'The design’s settings: their keys, one as JSON, or one set from JSON (anything the panels keep, e.g. `state vehicle`, `state brakes {"on": false}`: an object’s keys go into the setting, the others stay).',
    run: ([key, ...json], ctx) => {
      const d = design() as unknown as Record<string, unknown>;
      if (!key) return ok(Object.keys(d).sort().join(' '));
      if (!(key in d)) return fail(`No setting “${key}”: \`state\` lists them.`);
      if (!json.length) { const text = JSON.stringify(d[key], null, 1) ?? 'undefined'; return ok(text.length > 60000 ? `${text.slice(0, 60000)}\n… (cut at 60 000 characters)` : text, d[key]); }
      const j = jsonAfter(ctx.line ?? '', 2);
      if (j.error) return fail(j.error);
      // (An object goes into the setting's own — the keys not given stay; if the app can't take it, it's put back.)
      const prev = d[key];
      const plain = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
      const next = plain(prev) && plain(j.value) ? { ...prev, ...j.value } : j.value;
      try { useApp.getState().set(key as never, next as never); } catch (e) {
        useApp.getState().set(key as never, prev as never);
        return fail(`${key} not set: the app couldn’t take it (${e instanceof Error ? e.message : String(e)}).`);
      }
      return ok(`${key} set.`);
    },
  },
  {
    name: 'call', usage: 'call [<action> [<json> …]]', effect: 'change',
    help: 'Any of the app’s actions with its arguments as JSON (`call` lists them; e.g. `call setPoint "ucaOut" 1 "330"`). For what no other command does.',
    run: ([name], ctx) => {
      const s = useApp.getState() as unknown as Record<string, unknown>;
      const actions = Object.keys(s).filter((k) => typeof s[k] === 'function').sort();
      if (!name) return ok(actions.join(' '));
      if (!actions.includes(name)) return fail(`No action “${name}”: \`call\` lists them.`);
      const vals = jsonArgs(ctx.line ?? '', 2);
      const r = (s[name] as (...a: unknown[]) => unknown)(...vals);
      return ok(`${name} done${r !== undefined && typeof r !== 'object' ? `: ${String(r)}` : ''}.`);
    },
  },
];

/** A command's effect for these words. */
// Round 29, K4: the project's files (new, open, save, export), as the File menu.
COMMANDS.push(FILE_COMMAND);

export function effectOf(line: string): Effect {
  const [name, ...args] = words(line);
  const c = COMMANDS.find((x) => x.name === (name ?? '').toLowerCase());
  if (!c) return 'read';
  return typeof c.effect === 'function' ? c.effect(args) : c.effect;
}

/** Run one line (a change is one Undo step). */
export async function runLine(line: string, source: Source = 'user'): Promise<CommandResult> {
  const [name, ...args] = words(line);
  if (!name) return ok('');
  const c = COMMANDS.find((x) => x.name === name.toLowerCase());
  if (!c) return fail(`No command “${name}”: \`help\` lists them.`);
  const effect = typeof c.effect === 'function' ? c.effect(args) : c.effect;
  try {
    return effect === 'change' ? await asOneStep(() => c.run(args, { source, line })) : await c.run(args, { source, line });
  } catch (e) {
    return fail(`${name}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Tab completion: the commands, then the levels, nodes and rows of a path. */
export function complete(line: string): string[] {
  const ws = words(line);
  const ends = /\s$/.test(line);
  if (ws.length <= 1 && !ends) return COMMANDS.map((c) => c.name).filter((n) => n.startsWith((ws[0] ?? '').toLowerCase()));
  const last = ends ? '' : ws.at(-1)!;
  const parts = last.split('/');
  if (parts.length === 1) return ['car', ...CORNER_IDS].filter((x) => x.toLowerCase().startsWith(last.toLowerCase()));
  const level = levelOf(parts[0]!);
  if (!level) return [];
  if (parts.length === 2) return nodeGraph(design(), level).nodes.map((n) => `${parts[0]}/${n.id}`).filter((x) => x.toLowerCase().startsWith(last.toLowerCase()));
  const node = nodeAt(level, parts[1]!);
  return node ? node.rows.map((r) => `${parts[0]}/${parts[1]}/${r.id}`).filter((x) => x.toLowerCase().startsWith(last.toLowerCase())) : [];
}

/**
 * Round 29, K5: the command reference the AI reads first (the AI link's get_reference, and `help reference`): what the
 * app is, how rows are named, how to work, every command in full, examples.
 */
export function commandReference(): string {
  return [
    '# The Suspension Calculator console',
    '',
    'The Suspension Calculator designs and tests a car\'s suspension: the corner geometry (points in 3D), the whole car',
    '(mass, springs, bars, tires, aero, brakes, powertrain), and driving tests on courses, with a simulated driver.',
    'You drive it through its console, as the user can: each command you send shows in their console, marked AI, as it',
    'runs, and each command that changes something is one Undo step for them. You see only what commands give back.',
    'Depending on the user\'s setting, some requests wait for them to Allow them (they may Deny, or pause you).',
    '',
    '## How the design is laid out',
    'The design is the app\'s node view, as text. There are levels: `car` (the body, aero, steering, powertrain, brakes,',
    'differentials, each axle\'s shared parts, the tire models, a node per corner, the road), and one level per corner',
    'design (`FL`, `FR`, `RL`, `RR`). Corners can share a design (by default all four do, through the corner links: see',
    '`link`); `levels` lists the designs and which corners share each. Inside a corner design each part is a node (chassis,',
    'arms, tie rod, coilover, upright, wheel…) and each point a row.',
    '',
    '## Paths',
    '`level/node/row`: the level as above, the node and the row by their id or their name as `show` prints them (case and',
    'spaces ignored; a path with spaces in "quotes"). A point is one row of three values (`set … x y z`), or one axis with',
    '`.x` / `.y` / `.z`. Values are typed as in the app\'s boxes: in the unit `show` prints beside them, or with a unit',
    '(`set car/body/mass 2200 lb`, `… .y 13 in`), converted.',
    'Axes (a corner\'s points): X outboard, Y up, Z forward, from the chassis; base units mm, degrees, N (`show` prints each row\'s unit).',
    '',
    '## How to work',
    '1. Look first: `levels`, `nodes car`, `show car/body`, `nodes FL`, `show FL/<node>`. `results FL` gives a corner\'s',
    '   characteristics (camber gain, roll centre, bump steer…). `help <command>` says more about one command.',
    '2. Change: `set`, `mode`, `wire` / `unwire`, `add` / `remove`, `type`, `link`. Read back what changed (`get`, `results`).',
    '3. Test: `tests`, `test add <preset>`, `test run <test|all>` (a run takes seconds to minutes), `test results <test>`.',
    '4. Save when asked: `file save <name>`. `file new` / `file open` replace the project: never without the user asking,',
    '   and with unsaved changes they need `discard` (say so to the user first).',
    'Send a few lines at a time and read what came back: a line that fails stops the lines after it. If a command is',
    'refused, its message says what to do. `state <key>` (any setting as JSON) and `call <action> <args>` (any of the',
    'app\'s actions) reach what the other commands don\'t: use them last.',
    '',
    '## Scripts (only if the user has let you)',
    'For a sweep that would take many requests, `run_script` sends JavaScript: the body of an async function of `app`.',
    'It\'s off unless the user turns on *Let the AI run scripts*, and each script waits for them to read it and Allow it,',
    'so keep it short and plain, and say what it does. `await app.run(\'<command>\')` (gives `{ ok, text, data }`),',
    '`app.get(\'<path>\')` (a number, `[x, y, z]`, a choice), `await app.set(\'<path>\', value)`, `app.state(\'<key>\')` (a copy),',
    '`app.results(\'FL\')` (`.camberGain`, `.kpi`, …), `app.print(…)`. The whole script is one Undo step; what it printed and',
    'returned comes back. Use commands for anything else.',
    '',
    '## Commands',
    ...COMMANDS.map((c) => `### ${c.usage}\n${c.help}`),
    '',
    '## Examples',
    '```',
    'show car/body',
    'set car/body/mass 1250',
    'type RL multilink',
    'set "FL/Upper control arm/Upper ball joint".y 330',
    'results FL',
    'link frontPair off',
    'test add drag strip',
    'test run 1',
    'file save My car',
    '```',
  ].join('\n');
}
