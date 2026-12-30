/**
 * Round 24, Y1: the node view, like Blender's node editor — every part a node, wires for how they connect, the
 * car's level with a group node per corner design (double-click or Tab to open one, Tab or the path at the top
 * left to go back). Clicking a node picks its part (and makes its corner the active one), clicking a point's row
 * picks the point, as clicking them in the 3D view does; what's picked there is lit here. Nodes can be dragged:
 * where they were left is saved with the project. Y2: the values are edited on the nodes (nodes/edits.ts).
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent } from 'react';
import {
  ReactFlow, ReactFlowProvider, Background, BackgroundVariant, Controls, Handle, Panel, Position, useNodesState, useReactFlow,
  BaseEdge, EdgeLabelRenderer, getBezierPath,
  type Edge, type EdgeProps, type OnEdgesChange, type Node, type NodeProps, type Connection, type FinalConnectionState, type HandleType,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { useApp, pickDesign, rootOf, selectedPoints, resolvedCorner, layoutOf, activePointKeys, type ComponentId, type DesignState, type NodeMode } from '../store';
import { pointLabel } from '../components';
import { sensitivities, OUTPUT_META, type OutputKey, type Sensitivity } from './outputs';
import {
  nodeGraph, placed, layoutKey, designGroups, designTypeName, nodeWidth, nodeHeight, wireFor,
  type GraphNode, type GraphEdge, type NodeRow, type NodeLevel, type SocketKind, type NodeTone, type NodeModeSwitch, type WireOp,
} from './graph';
import {
  activate, applyEdit, applyChoice, applyWire, applyMode, applyAct, removeDiffNode, renameLinkBody, addVersions, putSwitchIn, groupNodes, ungroupNodes, openGroup, renameGroup, expandCorner, ungroupCorner, colorNodes, makeCustom,
} from './edits';
import { addMenu, type AddItem } from './addMenu';
import { withGroups, realSocket, isGroupId, type GroupFrame } from './nodeGroups';
import { withCorners, wireShown, reached, splitNode, frameId, plainId, cardKey, originKey, type ShownGraph } from './cornerExpand';
import { wireInfo, type WireInfo } from './wireInfo';
import { NODE_PALETTE, inkOn } from './nodeColors';
import { ask } from '../ask';
import { isBodyNode, JOINT_KINDS, JOINT_KIND_LABEL, JOINT_KIND_HINT } from './linkageNodes';
import type { CustomJointKind } from '../../core/suspension/customLinkage';
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';
import { useNodeView, setNodeLevel } from './nodeViewStore';
import { COLORS } from '../viewport/Scene';
import { Local } from '../panels/UnitText';
import { Slider } from '../panels/Slider';
import { ValueInput, LockButton } from '../panels/ValueInput';
import { openWindow } from '../windows/windowStore';

/** Each socket kind's colour (what the wire carries). */
export const SOCKET_COLORS: Record<SocketKind, string> = {
  pivot: '#9aa3b2', ball: '#e9c46a', mount: '#ff7eb6', hub: '#8ecae6', body: '#e76f51', steer: '#f5d547', drive: '#06d6a0',
  brake: '#ef476f', hand: '#f4a261', steerBrake: '#ff9f9f', abs: '#4cc9f0', bar: '#c77dff', grip: '#ffb347', contact: '#90be6d', link: '#c77dff', air: '#adb5bd', hitch: '#bc8a5f', signal: '#b8f2e6', any: '#c9d1dc',
};
const TONE_COLORS: Record<NodeTone, string> = {
  ...COLORS, rack: COLORS.steering,
  body: '#b5523b', system: '#3f6fa8', axle: '#7a5aa8', grip: '#b7832f', group: '#2f8a5c', road: '#55606e', groupIo: '#4a5160', linkage: '#6b7f3a', signal: '#2c7a7b', switch: '#8a5a2b', userGroup: '#6a6f7a',
} as Record<NodeTone, string>;

interface NodeData extends Record<string, unknown> {
  node: GraphNode;
  /** Its part is the one picked (or, for a group, it holds the active corner). */
  picked: boolean;
  /** Rows whose point is picked. */
  lit: string[];
  onRow: (node: GraphNode, row: NodeRow) => void;
  /** Y3: the pointer is over a result (its sensitivities shown). */
  onResult: (row: NodeRow) => void;
  /** The color the user gave it. */
  color?: string;
}
type PartFlow = Node<NodeData, 'part'>;
/** Round 38: the frame round an open group of the user's. */
type FrameFlow = Node<{ frame: GroupFrame; color?: string }, 'frame'>;
type FlowNode = PartFlow | FrameFlow;
const isPart = (n: FlowNode): n is PartFlow => n.type === 'part';
/** Where a node's sockets are on it. */
const socketsOf = (n: GraphNode) => n.rows.map((r) => (r.in || r.out ? `${r.id}${r.in ? '<' : ''}${r.out ? '>' : ''}` : '')).join();
/** A wire, with the graph's edge (what taking it away does). */
type WireEdge = Edge<{ edge: GraphEdge; info: () => WireInfo }>;
/** A header's color, and its text's. */
const toned = (color: string) => ({ ['--tone' as string]: color, ['--ink' as string]: inkOn(color) });
/** The color menu asked for: for these nodes (their keys), at this place on the page. */
const useColorMenu = create<{ at: { id: string; x: number; y: number } | null }>(() => ({ at: null }));
const ColorButton = ({ id }: { id: string }) => (
  <button className="gnode-color nodrag" title="Its color (the picked nodes’ too, when it’s one of them)" aria-label="Color" onDoubleClick={(e) => e.stopPropagation()}
    onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); useColorMenu.setState({ at: { id, x: r.left, y: r.bottom + 4 } }); }} />
);

/**
 * W3: what a connection the user is drawing would do (its sockets' ids are `row:in` / `row:out`). W4: checked on the
 * design as it is (a drive the simulation can't share is refused, with why).
 */
const wireOfConnection = (c: { source: string | null; sourceHandle?: string | null; target: string | null; targetHandle?: string | null }, level: NodeLevel) =>
  (c.source && c.target
    ? wireBetween({ node: c.source, row: (c.sourceHandle ?? '').replace(/:out$/, '') }, { node: c.target, row: (c.targetHandle ?? '').replace(/:in$/, '') }, level)
    : { refused: '' });
/** (Round 38: a closed group's socket is one of its nodes'; on the car's level, a corner may be expanded there.) */
const wireBetween = (from: { node: string; row: string }, to: { node: string; row: string }, level: NodeLevel) =>
  (level === 'car' ? wireShown(from, to, useApp.getState()) : wireFor(realSocket(from), realSocket(to), useApp.getState(), level));

/**
 * W4 (the user: "Some of the opacities are making some nodes hard to read. Perhaps add some opacity settings"): how
 * faint a node that's off and a wire that carries nothing are drawn. A view setting: kept in this browser.
 */
interface NodeDisplay { offNodes: number; offWires: number }
const DISPLAY_KEY = 'susp.nodeDisplay.v1';
export const DISPLAY_DEFAULT: NodeDisplay = { offNodes: 0.55, offWires: 0.35 };
const clampOpacity = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0.1, v)) : d);
function readDisplay(): NodeDisplay {
  try {
    const r = JSON.parse(localStorage.getItem(DISPLAY_KEY) ?? 'null') as Partial<NodeDisplay> | null;
    return { offNodes: clampOpacity(r?.offNodes, DISPLAY_DEFAULT.offNodes), offWires: clampOpacity(r?.offWires, DISPLAY_DEFAULT.offWires) };
  } catch { return { ...DISPLAY_DEFAULT }; }
}
export const useNodeDisplay = create<NodeDisplay & { setDisplay: (p: Partial<NodeDisplay>) => void }>((set, get) => ({
  ...readDisplay(),
  setDisplay: (p) => {
    set({ ...(p.offNodes !== undefined ? { offNodes: clampOpacity(p.offNodes, get().offNodes) } : {}), ...(p.offWires !== undefined ? { offWires: clampOpacity(p.offWires, get().offWires) } : {}) });
    try { localStorage.setItem(DISPLAY_KEY, JSON.stringify({ offNodes: get().offNodes, offWires: get().offWires })); } catch { /* (private mode: this session only) */ }
  },
}));
/** W4: the node whose name is being typed (double-click its title, or F2 with it picked). */
const useRenaming = create<{ id: string | null }>(() => ({ id: null }));

/** The name box takes the keyboard as soon as it can: a node just made isn't visible yet, and can't. */
const focusSoon = (el: HTMLInputElement | null) => {
  if (!el) return;
  const w = el.ownerDocument.defaultView ?? window;
  let left = 30;
  const go = () => { if (!el.isConnected) return; el.focus(); if (el.ownerDocument.activeElement !== el && left-- > 0) w.requestAnimationFrame(go); };
  go();
};
/** W4: a node's title — its own name or its usual one; double-click (or F2) to type another, empty for the usual. */
function NodeTitle({ n }: { n: GraphNode }) {
  const renaming = useRenaming((s) => s.id === n.id);
  const done = (text: string | null) => {
    useRenaming.setState({ id: null });
    if (text === null || !n.nameKey) return;
    // (Round 28, C3: a custom linkage's body: its own name.)
    if (isBodyNode(plainId(n.id))) return renameLinkBody(plainId(n.id), text);
    if (n.userGroup) return renameGroup(n.id, text);
    useApp.getState().renameNode(n.nameKey, text.trim() === n.defaultTitle ? '' : text);
  };
  if (renaming) {
    return (
      <input className="gnode-rename nodrag" ref={focusSoon} defaultValue={n.title} placeholder={n.defaultTitle} aria-label="Node name" maxLength={60}
        onFocus={(e) => e.currentTarget.select()} onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') done(e.currentTarget.value); else if (e.key === 'Escape') done(null); }}
        onBlur={(e) => done(e.currentTarget.value)} />
    );
  }
  return (
    <b title={n.opens ? 'F2 (with it picked) or ✎ to rename' : 'Double-click (or F2) to rename'} onDoubleClick={n.opens ? undefined : (e) => { e.stopPropagation(); useRenaming.setState({ id: n.id }); }}>
      {n.opens || n.userGroup ? '▣ ' : ''}{n.title}
    </b>
  );
}
/** The same, from the two sockets a drag ended between (started at either end). */
/** Why a wire can't be drawn — C4: with what's offered instead (beyond the type: Make it a custom linkage). */
const refuse = (r: { refused: string; offer?: WireOp }) => {
  if (!r.refused) return;
  const offer = r.offer;
  useApp.getState().notify(offer ? `${r.refused} Make this corner a custom linkage that moves as it does now, with the joint?` : r.refused, 'warn',
    offer ? { label: 'Make it a custom linkage', run: () => applyWire(offer) } : undefined);
};

const wireOfHandles = (a: { nodeId: string; id?: string | null; type: HandleType }, b: { nodeId: string; id?: string | null; type: HandleType }, level: NodeLevel) => {
  const [src, dst] = a.type === 'source' ? [a, b] : [b, a];
  if (src.type !== 'source' || dst.type !== 'target') return { refused: 'A wire goes from an output (right side) to an input (left side).' };
  return wireOfConnection({ source: src.nodeId, sourceHandle: src.id, target: dst.nodeId, targetHandle: dst.id }, level);
};

/** A row's values: typed boxes, a drop-down, tick boxes, a button, or its plain value. */
function RowValue({ n, r, onResult }: { n: GraphNode; r: NodeRow; onResult: (row: NodeRow) => void }) {
  const corner = n.pick?.corner;
  const many = (r.inputs?.length ?? 0) > 1;
  if (r.result) {
    return <span className="gnode-val result" title={`${r.result.hint} · hover: what moves it`} onMouseEnter={() => onResult(r)}>{r.text && <Local text={r.text} />}</span>;
  }
  return (
    <span className="gnode-edit nodrag nowheel" onDoubleClick={(e) => e.stopPropagation()}>
      {r.inputs?.map((i, ix) => (
        <span key={ix} title={i.title}>
          <ValueInput field={i.field} unit={i.unit} width={many ? 52 : 62} lockKey={i.lockKey} onCommit={(t) => applyEdit(i.to, t, corner)} />
        </span>
      ))}
      {r.lockKeys && <LockButton keys={r.lockKeys} />}
      {r.choice && (
        <select value={r.choice.value} onChange={(e) => applyChoice(r.choice!.to, e.target.value, corner)} onClick={(e) => e.stopPropagation()}>
          {r.choice.options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
      )}
      {r.checks?.map((c) => (
        <label key={c.label} className="gnode-check" title={c.title} onClick={(e) => e.stopPropagation()}>
          <input type="checkbox" checked={c.value} disabled={c.disabled} onChange={(e) => applyChoice(c.to, e.target.checked, corner)} />{c.label}
        </label>
      ))}
      {r.text && !r.inputs && !r.choice && <span className="gnode-val"><Local text={r.text} /></span>}
      {/* Round 38: a Switch's or a node's versions' small buttons. */}
      {r.acts?.map((a) => <button key={a.label} className="chip" title={a.title} aria-label={a.title} onClick={(e) => { e.stopPropagation(); applyAct(a.to); }}>{a.label}</button>)}
      {r.action && (
        <button className="chip" title={r.action.title} onClick={(e) => {
          e.stopPropagation();
          if (corner) activate(corner);
          if (n.pick?.component) useApp.getState().select({ kind: 'component', id: n.pick.component });
          openWindow('strength');
        }}>{r.action.label}</button>
      )}
    </span>
  );
}

const MODE_WORDS: Record<NodeMode, string> = { on: 'On', off: 'Off', bypass: 'Bypass' };

/** W3: a node's mode in its header — On, Off, Bypass (those it has), each with what it means there. */
function ModeSwitch({ m }: { m: NodeModeSwitch }) {
  return (
    <span className="gnode-mode nodrag" role="radiogroup" aria-label="Mode" onDoubleClick={(e) => e.stopPropagation()}>
      {m.options.map((o) => (
        <button key={o} role="radio" aria-checked={m.value === o} className={`${o}${m.value === o ? ' on-now' : ''}`} title={`${MODE_WORDS[o]}: ${m.hints[o] ?? ''}`}
          onClick={(e) => { e.stopPropagation(); applyMode(m.to, o); }}>{MODE_WORDS[o]}</button>
      ))}
    </span>
  );
}

/** Round 38: an open group of the user's — a frame with its name; dragging its bar moves its nodes with it. */
const FrameNode = memo(function FrameNode({ data }: NodeProps<FrameFlow>) {
  const f = data.frame;
  const renaming = useRenaming((s) => s.id === f.id);
  const done = (text: string | null) => { useRenaming.setState({ id: null }); if (text) renameGroup(f.id, text); };
  return (
    <div className={`gframe${data.color ? ' colored' : ''}`} style={{ width: f.w, height: f.h, ...(data.color ? toned(data.color) : {}) }}>
      <div className="gframe-head" onDoubleClick={(e) => { e.stopPropagation(); if (f.corner) expandCorner([f.corner], false); else openGroup(f.id, false); }} title={`Drag to move the ${f.corner ? 'corner' : 'group'} · double-click to close it`}>
        {renaming && !f.corner
          ? <input className="gnode-rename nodrag" ref={focusSoon} defaultValue={f.name} aria-label="Group name" maxLength={60} onFocus={(e) => e.currentTarget.select()} onDoubleClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') done(e.currentTarget.value); else if (e.key === 'Escape') done(null); }} onBlur={(e) => done(e.currentTarget.value)} />
          : <b>{f.name}</b>}
        {f.corner ? <span className="nodrag">
          <ColorButton id={f.id} />
          <button className="chip" title="Show only this corner’s nodes, on a page of their own" onClick={() => { activate(f.corner!); setNodeLevel(f.corner!); }}>Own page</button>
          <button className="chip" title="Close it to one node" onClick={() => expandCorner([f.corner!], false)}>Close</button>
          <button className="chip" title="Take the corner apart: its parts free among the car’s nodes, wired straight to them (Ctrl+Shift+G). ▣ Group makes it one node again." onClick={() => ungroupCorner([f.corner!])}>Ungroup</button>
        </span> : <span className="nodrag">
          <ColorButton id={f.id} />
          <button className="chip" title="Rename the group" onClick={() => useRenaming.setState({ id: f.id })}>✎</button>
          <button className="chip" title="Close it to one node" onClick={() => openGroup(f.id, false)}>Close</button>
          <button className="chip" title="Take the group apart: its nodes stay as they are (Ctrl+Shift+G)" onClick={() => ungroupNodes(f.id)}>Ungroup</button>
        </span>}
      </div>
    </div>
  );
});

const PartNode = memo(function PartNode({ data }: NodeProps<PartFlow>) {
  const renaming = useRenaming((x) => x.id === data.node.id);
  const n = data.node;
  return (
    <div className={`gnode${n.off ? ' off' : ''}${n.mode?.value === 'bypass' ? ' bypass' : ''}${data.picked ? ' picked' : ''}${n.opens ? ' group' : ''}`} style={{ ...(data.color ? toned(data.color) : { ['--tone' as string]: TONE_COLORS[n.tone] }), width: nodeWidth(n) }}
      title={n.loose ? 'Ungrouped: its parts are among the car’s nodes · double-click (or Tab): the corner on a page of its own' : n.opens ? 'Double-click (or Tab): this corner’s design on a page of its own · ⤢: its parts here' : n.userGroup ? 'Double-click to open this group' : undefined}>
      <div className="gnode-head">
        <span className="gnode-title">
          {n.tag && <span className="gnode-tag" title="The corner it is of">{n.tag}</span>}
          <NodeTitle n={n} />
          {!renaming && <ColorButton id={n.id} />}
          {/* (Always shown: a node that holds others, opened where it is.) */}
          {(n.opens || n.userGroup) && !n.expanded && !renaming && <button className="gnode-expand nodrag" title={n.opens ? 'Expand: this corner’s parts here, among the car’s nodes' : 'Expand: the group’s nodes here'} aria-label="Expand"
            onClick={(e) => { e.stopPropagation(); if (n.opens) expandCorner([n.pick!.corner], true); else openGroup(n.id, true); }} onDoubleClick={(e) => e.stopPropagation()}>⤢ Expand</button>}
          {n.opens && !n.loose && !n.expanded && !renaming && <button className="gnode-expand nodrag" title="Take the corner apart: its parts free among the car’s nodes, wired straight to them (Ctrl+Shift+G)"
            onClick={(e) => { e.stopPropagation(); ungroupCorner([n.pick!.corner]); }} onDoubleClick={(e) => e.stopPropagation()}>Ungroup</button>}
          {n.loose && !renaming && <button className="gnode-expand nodrag" title="Make the corner one node again" onClick={(e) => { e.stopPropagation(); expandCorner([n.pick!.corner], false); }} onDoubleClick={(e) => e.stopPropagation()}>▣ Group</button>}
          {n.userGroup && !renaming && <button className="gnode-expand nodrag" title="Take the group apart: its nodes stay as they are (Ctrl+Shift+G)"
            onClick={(e) => { e.stopPropagation(); ungroupNodes(n.id); }} onDoubleClick={(e) => e.stopPropagation()}>Ungroup</button>}
          {/* W4: rename, and take out a node that can be (a differential). */}
          <span className="gnode-tools nodrag">
            {n.nameKey && <button title={`Rename (F2)${n.defaultTitle && n.title !== n.defaultTitle ? ` · its usual name: ${n.defaultTitle}` : ''}`} aria-label="Rename" onClick={(e) => { e.stopPropagation(); useRenaming.setState({ id: n.id }); }} onDoubleClick={(e) => e.stopPropagation()}>✎</button>}
            {/* Round 38: two versions of its values; a closed group opened, or taken apart. */}
            {n.versions && <button title={`Two versions of ${n.opens ? 'this corner’s design' : 'its values'}, to switch between`} aria-label="Two versions" onClick={(e) => { e.stopPropagation(); addVersions(n.pick && !n.opens ? n.pick.corner : 'car', n.versions!); }} onDoubleClick={(e) => e.stopPropagation()}>⇄</button>}
            {n.removable && <button title="Take it out (Delete): what's wired from it loses it" aria-label="Take it out" onClick={(e) => { e.stopPropagation(); removeDiffNode(n.id); }} onDoubleClick={(e) => e.stopPropagation()}>✕</button>}
          </span>
        </span>
        {n.mode && <ModeSwitch m={n.mode} />}
        {n.subtitle && <small>{n.subtitle}</small>}
      </div>
      {n.rows.map((r) => (
        <div key={r.id} className={`gnode-row${data.lit.includes(r.id) ? ' lit' : ''}${r.point ? ' pickable' : ''}${r.result ? ' result' : ''}${r.wrap ? ' wrap' : ''}${r.out && !r.in && !r.inputs && !r.choice && !r.checks ? ' out' : ''}`}
          onClick={r.point ? (e) => { e.stopPropagation(); data.onRow(n, r); } : undefined} title={r.point ? 'Pick this point' : undefined}>
          {/* W3: a socket that takes wires is round and ringed: drag from an output to it, or off it to take the wire away. */}
          {r.in && <Handle type="target" position={Position.Left} id={`${r.id}:in`} isConnectable={!!r.wire} className={`sock${r.wire ? ' wire' : ''}`} style={{ background: SOCKET_COLORS[r.in] }} title={r.hint} />}
          {r.radio
            ? <label className={`gnode-label gnode-radio nodrag${r.radio.on ? ' on' : ''}`} title={r.radio.title}>
                <input type="radio" checked={r.radio.on} disabled={r.radio.disabled} onChange={() => applyAct(r.radio!.to)} />{r.label}
              </label>
            : <span className="gnode-label">{r.label}</span>}
          <RowValue n={n} r={r} onResult={data.onResult} />
          {r.out && <Handle type="source" position={Position.Right} id={`${r.id}:out`} isConnectable={r.outWire ?? !!r.wire} className={`sock${r.outWire ?? r.wire ? ' wire' : ''}`} style={{ background: SOCKET_COLORS[r.out] }}
            title={r.outWire !== undefined ? r.outHint ?? 'To this corner’s parts' : r.hint ?? (r.wire ? (r.out === 'drive' ? 'Drag from here to a corner’s Drive or a differential’s input' : 'Drag from here to a corner to wire it') : undefined)} />}
        </div>
      ))}
    </div>
  );
});
const NODE_TYPES = { part: PartNode, frame: FrameNode };

/** Round 38: a wire a Switch can be put in: one the user draws, between two nodes (not a joint, a signal's, or a Switch's own). */
const switchable = (e: GraphEdge) => !!e.cut && ['steer', 'brake', 'driveCut', 'tire', 'lever', 'absIn'].includes(e.cut.op);

/** W5: the wire the pointer is over (its ✕ shown), kept a moment after it leaves so the ✕ can be reached. */
const useWireHover = create<{ id: string | null }>(() => ({ id: null }));
let hoverTimer = 0;
const hoverWire = (id: string | null) => {
  window.clearTimeout(hoverTimer);
  if (id) useWireHover.setState({ id });
  else hoverTimer = window.setTimeout(() => useWireHover.setState({ id: null }), 250);
};

/**
 * W5 (the user: "I need a way to remove wires to a node"): a wire the user drew, with a ✕ at its middle while the
 * pointer is over it or it's picked — click it to take the wire away. A click on any wire opens its menu: what it is, and why when it can't be taken away.
 */
function WireEdgeView({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, style, selected, data, interactionWidth }: EdgeProps<WireEdge>) {
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  const hovered = useWireHover((s) => s.id === id);
  const cut = data?.edge.cut;
  return (
    <>
      <BaseEdge id={id} path={path} style={style} interactionWidth={interactionWidth} />
      {cut && (selected || hovered) && (
        <EdgeLabelRenderer>
          <button className="wire-cut nodrag nopan" style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}
            title="Take this wire away (or right-click it; Ctrl+right-drag across wires cuts them)" aria-label="Take this wire away"
            onMouseEnter={() => hoverWire(id)} onMouseLeave={() => hoverWire(null)}
            onClick={(e) => { e.stopPropagation(); hoverWire(null); applyWire(cut); }}>✕</button>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
const EDGE_TYPES = { wire: WireEdgeView };

/** Two segments cross (page coordinates). */
function crosses(a: [number, number], b: [number, number], c: [number, number], d: [number, number]): boolean {
  const o = (p: [number, number], q: [number, number], r: [number, number]) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}
/** W5, as Blender's knife: the drawn wires (their ids) a stroke across the view (page px) crosses. */
function wiresCrossed(root: HTMLElement, stroke: [number, number][]): string[] {
  const out: string[] = [];
  root.querySelectorAll<SVGGElement>('.react-flow__edge').forEach((g) => {
    const id = g.getAttribute('data-id');
    const p = g.querySelector<SVGPathElement>('path.react-flow__edge-path');
    const m = p?.getScreenCTM();
    if (!id || !p || !m) return;
    const L = p.getTotalLength();
    const n = Math.max(8, Math.ceil(L / 10));
    const pts: [number, number][] = [];
    for (let k = 0; k <= n; k++) {
      const q = p.getPointAtLength((L * k) / n);
      pts.push([m.a * q.x + m.c * q.y + m.e, m.b * q.x + m.d * q.y + m.f]);
    }
    for (let i = 1; i < stroke.length; i++) for (let j = 1; j < pts.length; j++) {
      if (crosses(stroke[i - 1]!, stroke[i]!, pts[j - 1]!, pts[j]!)) { out.push(id); return; }
    }
  });
  return out;
}

/** The wire nearest a point on the page, of those within reach of it (side by side, the one on top isn't always the one meant). */
function wireNear(root: HTMLElement | null, x: number, y: number, otherwise: string): string {
  let best = Infinity, id = otherwise;
  root?.querySelectorAll<SVGGElement>('.react-flow__edge').forEach((g) => {
    const p = g.querySelector<SVGPathElement>('path.react-flow__edge-path'), m = p?.getScreenCTM(), r = p?.getBoundingClientRect();
    if (!p || !m || !r || x < r.left - 12 || x > r.right + 12 || y < r.top - 12 || y > r.bottom + 12) return;
    const L = p.getTotalLength(), n = Math.max(20, Math.min(400, Math.ceil((L * m.a) / 3)));
    for (let k = 0; k <= n; k++) {
      const q = p.getPointAtLength((L * k) / n), at = Math.hypot(m.a * q.x + m.e - x, m.d * q.y + m.f - y);
      if (at < best - 0.01) { best = at; id = g.getAttribute('data-id') ?? id; }
    }
  });
  return id;
}

const AXIS = ['X', 'Y', 'Z'] as const;
/** A signed number to two significant figures (a sensitivity). */
const sig = (v: number) => (v > 0 ? '+' : v < 0 ? '−' : '') + Number(Math.abs(v).toPrecision(2)).toString();

/**
 * Y3: what moves a result — the design's points' coordinates, the largest first (per mm each is moved). Stays shown
 * until another result is hovered or it is closed; a row picks its point.
 */
function SensitivityPanel({ row, design, onClose }: { row: NodeRow; design: DesignState; onClose: () => void }) {
  const res = row.result!;
  const [list, setList] = useState<Sensitivity[] | null | 'working'>('working');
  const c = resolvedCorner(design, res.corner);
  const g = c.geom;
  const kind = g.kind ?? 'doubleWishbone';
  const layout = layoutOf(g);
  useEffect(() => {
    if (res.key === 'rollStiffness') { setList(null); return; }
    setList('working');
    // (After a frame: worked out once per design, and kept.)
    const t = window.setTimeout(() => {
      const pts = activePointKeys(kind, layout, g.steerMechanism ?? 'rack', !!g.steeredAxle, g.second);
      const all = sensitivities(g, c.spring.springRate.value, pts)?.[res.key as OutputKey] ?? null;
      // (The ones that matter: a thousandth of the largest or more.)
      const top = Math.abs(all?.[0]?.perMm ?? 0);
      setList(all ? all.filter((x) => Math.abs(x.perMm) > Math.max(1e-9, top * 1e-3)).slice(0, 6) : null);
    }, 30);
    return () => window.clearTimeout(t);
  }, [row, g, c.spring.springRate.value, kind, layout, res.key]);
  const unit = res.key === 'rollStiffness' ? '' : OUTPUT_META[res.key].unit;
  return (
    <div className="node-sens">
      <div className="node-sens-head"><b>{row.label}</b> <span className="gnode-val result"><Local text={row.text ?? ''} /></span><button className="icon-btn" onClick={onClose} aria-label="Close">✕</button></div>
      <div className="muted node-sens-hint">{res.hint}</div>
      {res.key === 'rollStiffness' ? <div className="muted">Set by the corners’ wheel rates, the bar and the track: change the spring rates or the bar.</div>
        : list === 'working' ? <div className="muted">Working out what moves it…</div>
          : !list?.length ? <div className="muted">Nothing moves it here (or the linkage can’t be solved).</div>
            : (
              <>
                <div className="muted">Moving a point 1 mm changes it by:</div>
                <table><tbody>
                  {list.map((s) => (
                    <tr key={`${s.point}${s.axis}`} className="pickable" title="Pick this point" onClick={() => { activate(res.corner); useApp.getState().select({ kind: 'point', id: s.point }); }}>
                      <td>{pointLabel(s.point, kind, layout)} {AXIS[s.axis]}</td>
                      <td className="num">{sig(s.perMm)} {unit}</td>
                    </tr>
                  ))}
                </tbody></table>
              </>
            )}
    </div>
  );
}

function NodeCanvas({ level, setNodeLevel, hint = false }: { level: NodeLevel; setNodeLevel: (l: NodeLevel) => void; hint?: boolean }) {
  const design = useApp(useShallow(pickDesign));
  const selection = useApp((s) => s.selection);
  const rf = useReactFlow();
  // A corner design that's gone (a link was made): back to the car.
  const groups = useMemo(() => designGroups(design), [design]);
  const shownLevel: NodeLevel = level !== 'car' && !groups.some((g) => g.root === level) ? 'car' : level;
  useEffect(() => { if (shownLevel !== level) setNodeLevel(shownLevel); }, [shownLevel, level, setNodeLevel]);
  // (Round 28, C1: the level a wire is drawn at — inside a corner, it moves a mount.)
  const levelRef = useRef<NodeLevel>(shownLevel);
  levelRef.current = shownLevel;

  // (Round 38: with the user's groups, closed to a node each or framed.)
  const graph = useMemo(() => {
    const g = withGroups(placed(nodeGraph(design, shownLevel), shownLevel, design.nodeLayout), design, shownLevel);
    return shownLevel === 'car' ? withCorners(g, design) : { ...g, origins: {}, areas: {} } as ShownGraph;
  }, [design, shownLevel]);
  const graphRef = useRef(graph);
  graphRef.current = graph;
  const activeRoot = rootOf(design.activeCorner, design.links);
  const pickedPoints = useMemo(() => selectedPoints(selection, () => []), [selection]);

  const onRow = useCallback((node: GraphNode, row: NodeRow) => {
    if (!row.point || !node.pick) return;
    activate(node.pick.corner);
    useApp.getState().select({ kind: 'point', id: row.point });
  }, []);

  // Y3: the result hovered (its sensitivities shown in the top-right panel), by its node and row.
  const [hovered, setHovered] = useState<{ node: string; row: string } | null>(null);
  const onResult = useCallback((row: NodeRow) => {
    const node = graphRef.current.nodes.find((n) => n.rows.includes(row));
    if (node) setHovered({ node: node.id, row: row.id });
  }, []);
  const hoveredRow = hovered ? graph.nodes.find((n) => n.id === hovered.node)?.rows.find((r) => r.id === hovered.row) : undefined;
  useEffect(() => setHovered(null), [shownLevel]);

  const flowNodes = useMemo<FlowNode[]>(() => [...graph.frames.map((f): FlowNode => ({
    id: f.id, type: 'frame', position: { x: f.x, y: f.y }, data: { frame: f, ...(f.nameKey && design.nodeColors?.[f.nameKey] ? { color: design.nodeColors[f.nameKey]! } : {}) }, deletable: false, connectable: false, zIndex: -1, dragHandle: '.gframe-head',
  })), ...graph.nodes.map((n): FlowNode => {
    // (A corner's parts expanded here: lit in the active corner's own set of them, when it's expanded too.)
    const own = splitNode(n.id).corner && design.openCorners?.includes(design.activeCorner);
    const inActive = n.pick ? (own ? n.pick.corner === design.activeCorner : rootOf(n.pick.corner, design.links) === activeRoot) : false;
    const picked = n.opens ? inActive : !!n.pick?.component && inActive && selection?.kind === 'component' && selection.id === n.pick.component;
    const lit = inActive ? n.rows.filter((r) => r.point && pickedPoints.includes(r.point)).map((r) => r.id) : [];
    // (W3: its sockets say whether they take wires.)
    // (W4: a node that can be taken out can be picked and deleted.)
    return { id: n.id, type: 'part', position: { x: n.x, y: n.y }, data: { node: n, picked, lit, onRow, onResult, ...(n.nameKey && design.nodeColors?.[n.nameKey] ? { color: design.nodeColors[n.nameKey]! } : {}) }, deletable: !!n.removable, connectable: n.rows.some((r) => r.wire || r.outWire) };
  })], [graph, selection, pickedPoints, activeRoot, design.links, design.openCorners, design.activeCorner, design.nodeColors, onRow, onResult]);

  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(flowNodes);
  // The graph changed (an edit, the level, a pick): the new nodes, keeping what React Flow measured and a drag in hand.
  useEffect(() => {
    setNodes((prev) => flowNodes.map((n) => {
      const p = prev.find((q) => q.id === n.id);
      // (Other sockets, or in another order, at the same size: measured again, or its wires end where they were.)
      return p && p.type === n.type && !(isPart(p) && isPart(n) && socketsOf(p.data.node) !== socketsOf(n.data.node)) ? { ...p, data: n.data, position: p.dragging ? p.position : n.position } as FlowNode : n;
    }));
  }, [flowNodes, setNodes]);

  // The wire picked (to Delete): the edges are drawn from the design, so React Flow's own pick is kept here.
  const [pickedWire, setPickedWire] = useState<string | null>(null);
  const edgesRef = useRef<WireEdge[]>([]);
  const onEdgesChange = useCallback<OnEdgesChange<WireEdge>>((changes) => {
    setPickedWire(changes.applyTo(edgesRef.current).find((e) => e.selected)?.id ?? null);
  }, []);
  const edges = useMemo<WireEdge[]>(() => graph.edges.map((e) => ({
    id: e.id, source: e.from, sourceHandle: `${e.fromRow}:out`, target: e.to, targetHandle: `${e.toRow}:in`,
    selected: e.id === pickedWire,
    // A wire whose feature is off: faint and dashed, still connected.
    // (W4: how faint, the Display menu's setting.)
    style: e.off ? { stroke: SOCKET_COLORS[e.kind], strokeWidth: 1.5, strokeDasharray: '5 5', opacity: 'var(--off-wire, 0.35)' as unknown as number } : { stroke: SOCKET_COLORS[e.kind], strokeWidth: 2 },
    // W3: a wire the user drew can be dragged off its input (to another corner, or away to take it out) or picked
    // and deleted; the others are fixed: picked, they say what they are and why.
    // (W5: with a ✕ to take it away.)
    data: { edge: e, info: () => wireInfo(e, graph, design, shownLevel) }, deletable: !!e.cut, reconnectable: e.cut ? 'target' as const : false,
    interactionWidth: 18, className: 'wire-edge', type: 'wire',
  })), [graph, design, shownLevel, pickedWire]);
  edgesRef.current = edges;

  // W3: wiring. A wire may be drawn where `wireFor` says what it does; dropped on a socket it can't go to, the
  // reason is shown.
  const isValidConnection = useCallback((c: Connection | Edge) => !('refused' in wireOfConnection(c, levelRef.current)), []);
  const onConnect = useCallback((c: Connection) => {
    const w = wireOfConnection(c, levelRef.current);
    if (!('refused' in w)) applyWire(w);
  }, []);
  const onConnectEnd = useCallback((_: MouseEvent | TouchEvent, st: FinalConnectionState) => {
    if (st.isValid || !st.fromHandle) return;
    // From a wired input dropped on nothing (as in Blender, dragging a wire off its input): that wire is taken away.
    if (!st.toHandle) {
      if (st.fromHandle.type !== 'target') return;
      const row = (st.fromHandle.id ?? '').replace(/:in$/, '');
      const e = graphRef.current.edges.find((x) => x.to === st.fromHandle!.nodeId && x.toRow === row && x.cut);
      if (e?.cut) applyWire(e.cut);
      return;
    }
    const w = wireOfHandles(st.fromHandle, st.toHandle, levelRef.current);
    if ('refused' in w) refuse(w);
  }, []);
  // Dragged off its input: onto another corner's socket, the wire moves there; dropped on nothing, it's taken away.
  const onReconnect = useCallback((old: WireEdge, c: Connection) => {
    const w = wireOfConnection(c, levelRef.current);
    if ('refused' in w) return;
    // (Onto another part of the same corner: what it's on moves, the wire stays.)
    if (old.data?.edge.cut && w.op !== 'mount') applyWire(old.data.edge.cut);
    applyWire(w);
  }, []);
  const onReconnectEnd = useCallback((_: MouseEvent | TouchEvent, e: WireEdge, _h: HandleType, st: FinalConnectionState) => {
    if (st.isValid) return;
    if (st.toHandle && st.fromHandle) {
      const w = wireOfHandles(st.fromHandle, st.toHandle, levelRef.current);
      if ('refused' in w) refuse(w);
      return;
    }
    if (e.data?.edge.cut) applyWire(e.data.edge.cut);
  }, []);
  // Picked and deleted: wires taken away; W4, a differential taken out (its own wires go with it).
  const onDelete = useCallback(({ nodes: goneNodes, edges: gone }: { nodes: FlowNode[]; edges: WireEdge[] }) => {
    setWireMenu(null);
    const ids = new Set(goneNodes.map((n) => n.id));
    for (const e of gone) if (e.data?.edge.cut && !ids.has(e.source) && !ids.has(e.target)) applyWire(e.data.edge.cut);
    for (const id of ids) removeDiffNode(id);
  }, []);

  // W5 (the user: "I need a way to remove wires to a node"): besides dragging a wire off its input and Delete, its ✕,
  // its right-click menu, and Blender's knife — Ctrl+right-drag across wires cuts every wire the stroke crosses.
  const [wireMenu, setWireMenu] = useState<{ x: number; y: number; cut?: WireOp; info: WireInfo; edge: GraphEdge; joint?: { corner: CornerId; id: string; kind: CustomJointKind } } | null>(null);
  const openWire = useCallback((x: number, y: number, on: string) => {
    const id = wireNear(box.current, x, y, on), d = edgesRef.current.find((e) => e.id === id)?.data;
    if (!d) return;
    setAddAt(null); setPickedWire(id);
    setWireMenu({ x: x + 6, y: y + 6, ...(d.edge.cut ? { cut: d.edge.cut } : {}), info: d.info(), edge: d.edge, ...(d.edge.joint ? { joint: d.edge.joint } : {}) });
  }, []);
  const [knife, setKnife] = useState<[number, number][] | null>(null);
  const knifeRef = useRef<[number, number][] | null>(null);
  const knifeEnded = useRef(0);
  const onKnifeDown = useCallback((e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 2 || !e.ctrlKey) return;
    e.preventDefault(); e.stopPropagation();
    knifeRef.current = [[e.clientX, e.clientY]];
    setKnife(knifeRef.current);
    e.currentTarget.setPointerCapture(e.pointerId);
  }, []);
  const onKnifeMove = useCallback((e: RPointerEvent<HTMLDivElement>) => {
    const k = knifeRef.current;
    if (!k) return;
    const last = k[k.length - 1]!;
    if (Math.hypot(e.clientX - last[0], e.clientY - last[1]) < 4) return;
    knifeRef.current = [...k, [e.clientX, e.clientY]];
    setKnife(knifeRef.current);
  }, []);
  const onKnifeUp = useCallback(() => {
    const k = knifeRef.current;
    if (!k) return;
    knifeRef.current = null;
    setKnife(null);
    knifeEnded.current = Date.now();
    if (!box.current || k.length < 2) return;
    const ids = wiresCrossed(box.current, k);
    const cuts = ids.map((id) => graphRef.current.edges.find((x) => x.id === id)?.cut).filter((c): c is WireOp => !!c);
    for (const c of cuts) applyWire(c);
  }, []);

  /** An expanded corner kept where it stands: what is moved or added in it doesn't move the rest. */
  const pinned = (corner: CornerId): Record<string, [number, number]> => {
    const g = graphRef.current, card = g.nodes.find((n) => n.expanded && n.pick?.corner === corner), o = g.origins[corner];
    return card && o ? { [cardKey(corner)]: [Math.round(card.x), Math.round(card.y)], [originKey(corner)]: [Math.round(o[0]), Math.round(o[1])] } : {};
  };
  const pinCorner = (corner: CornerId) => useApp.setState({ nodeLayout: { ...(useApp.getState().nodeLayout ?? {}), ...pinned(corner) } });

  // W4: the Add menu (the + Add button, Shift+A, or a right-click on the background), where it opens (page px).
  const [addAt, setAddAt] = useState<{ x: number; y: number } | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const openAdd = useCallback((x: number, y: number) => setAddAt({ x, y }), []);
  // (Round 38: what can be added here, as the design is.)
  // (In the frame of a corner expanded here: that corner's.)
  const addLevel = useMemo<NodeLevel>(() => {
    if (!addAt || shownLevel !== 'car') return shownLevel;
    const p = rf.screenToFlowPosition(addAt);
    return CORNER_IDS.find((c) => { const f = graphRef.current.areas[c]; return f && p.x > f.x && p.x < f.x + f.w && p.y > f.y && p.y < f.y + f.h; }) ?? 'car';
  }, [addAt, shownLevel, rf]);
  // (Among an ungrouped corner's parts there's no frame to tell: the corner's, then the car's.)
  const addSections = useMemo(() => (addAt ? [addLevel, ...(addLevel !== 'car' && shownLevel === 'car' && design.looseCorners?.includes(addLevel) ? ['car' as const] : [])]
    .map((at) => ({ at, sections: addMenu(design, at) })) : []), [addAt, design, addLevel, shownLevel]);
  // (The menu moved in when it would reach past the view's edge.)
  const keepIn = useCallback((el: HTMLDivElement | null) => {
    const r = el?.parentElement?.getBoundingClientRect(), m = el?.getBoundingClientRect();
    if (!el || !r || !m) return;
    if (m.right > r.right - 6) el.style.left = `${Math.max(6, r.width - m.width - 6)}px`;
    if (m.bottom > r.bottom - 6) el.style.top = `${Math.max(6, r.height - m.height - 6)}px`;
  }, []);
  const addNode = useCallback((item: AddItem, to: NodeLevel) => {
    if (!addAt) return;
    const p = rf.screenToFlowPosition(addAt);
    // (W7: not on top of a node already there — added twice at one spot, the second covered the first: moved down
    // until it's clear.)
    // (W8: room for it to grow a little — a valve given four outputs — before it reaches the next.)
    const w = 240, h = 200;
    const bottom = (n: { position: { y: number }; measured?: { height?: number } }) => n.position.y + (n.measured?.height ?? h);
    for (let k = 0; k < 40; k++) {
      const under = rf.getNodes().filter((n) => n.type !== 'frame' && p.x < n.position.x + (n.measured?.width ?? w) && p.x + w > n.position.x && p.y < bottom(n) && p.y + h > n.position.y);
      if (!under.length) break;
      p.y = Math.max(...under.map(bottom)) + 24;
    }
    const o = shownLevel === 'car' && to !== 'car' ? graphRef.current.origins[to] : undefined;
    if (o) { pinCorner(to as CornerId); activate(to as CornerId); }
    item.run(o ? [p.x - o[0], p.y - o[1]] : [p.x, p.y]);
    setAddAt(null);
  }, [addAt, rf, shownLevel]);

  // Opening a group (or coming back) shows all of it — no smaller than the text stays readable: a graph too wide
  // for that starts at its left (where the car's side is) and pans. On first showing with a part picked, that part.
  const box = useRef<HTMLDivElement>(null);
  const fit = useCallback((duration = 200) => {
    const el = box.current;
    const ns = graphRef.current.nodes;
    if (!el || !ns.length) return;
    const pad = 40, W = el.clientWidth, H = el.clientHeight;
    const x0 = Math.min(...ns.map((n) => n.x)), y0 = Math.min(...ns.map((n) => n.y));
    const bw = Math.max(...ns.map((n) => n.x + nodeWidth(n))) - x0, bh = Math.max(...ns.map((n) => n.y + nodeHeight(n))) - y0;
    // (Y2: no smaller than 0.8 — the values typed on the nodes must stay readable.)
    const zoom = Math.min(1.1, Math.max(0.8, Math.min((W - 2 * pad) / bw, (H - 2 * pad - 40) / bh)));
    const x = bw * zoom <= W - 2 * pad ? (W - bw * zoom) / 2 - x0 * zoom : pad - x0 * zoom;
    const y = bh * zoom <= H - 2 * pad - 40 ? (H - bh * zoom) / 2 - y0 * zoom + 10 : pad + 40 - y0 * zoom;
    void rf.setViewport({ x, y, zoom }, { duration });
  }, [rf]);
  // Shown with something picked (in 3D): open the active corner's design, centred on its part.
  useEffect(() => {
    const s = useApp.getState();
    if (s.selection && !s.openCorners?.includes(s.activeCorner)) setNodeLevel(rootOf(s.activeCorner, s.links));
  }, []);
  // A corner or a group expanded: shown whole, if the text stays readable; closed again: its node in the middle.
  const framed = [...graph.frames.filter((f) => !f.corner).map((f) => f.id), ...CORNER_IDS.filter((c) => graph.areas[c]).map(frameId)].join();
  const wasOpen = useRef({ level: shownLevel, ids: framed });
  useEffect(() => {
    const last = wasOpen.current, was = last.ids.split(',').filter(Boolean), now = framed.split(',').filter(Boolean);
    wasOpen.current = { level: shownLevel, ids: framed };
    const changed = [...now.filter((c) => !was.includes(c)), ...was.filter((c) => !now.includes(c))];
    if (last.level !== shownLevel || !changed.length) return;
    const t = window.setTimeout(() => {
      const g = graphRef.current;
      const f = changed.length === 1 ? g.frames.find((x) => x.id === changed[0]) ?? CORNER_IDS.filter((c) => frameId(c) === changed[0]).map((c) => g.areas[c])[0] : undefined;
      const n = changed.length === 1 ? g.nodes.find((x) => x.id === changed[0] || (x.opens && frameId(x.pick!.corner) === changed[0])) : undefined;
      const el = box.current;
      if (!el) return;
      if (!f && !n) { if (changed.length > 1) fit(); return; } // (Taken apart: its nodes are where they were.)
      const W = el.clientWidth, H = el.clientHeight, r = f ?? { x: n!.x, y: n!.y, w: nodeWidth(n!), h: nodeHeight(n!) };
      const zoom = f ? Math.min(1, Math.max(0.6, Math.min((W - 60) / r.w, (H - 100) / r.h))) : rf.getZoom();
      const x = r.w * zoom <= W - 40 ? (W - r.w * zoom) / 2 - r.x * zoom : 20 - r.x * zoom, y = r.h * zoom <= H - 80 ? (H - r.h * zoom) / 2 + 20 - r.y * zoom : 60 - r.y * zoom;
      void rf.setViewport({ x, y, zoom }, { duration: 200 });
    }, 60);
    return () => window.clearTimeout(t);
  }, [framed, shownLevel, rf, fit]);
  const first = useRef(true);
  useEffect(() => {
    const t = window.setTimeout(() => {
      const sel = useApp.getState().selection;
      const pts = selectedPoints(sel, () => []);
      const target = !first.current || !sel || (shownLevel === 'car' && !useApp.getState().openCorners?.includes(useApp.getState().activeCorner)) ? undefined
        : sel.kind === 'component' ? graphRef.current.nodes.find((n) => n.pick?.component === sel.id && (shownLevel !== 'car' || n.pick.corner === useApp.getState().activeCorner))
          : graphRef.current.nodes.find((n) => n.rows.some((r) => r.point && pts.includes(r.point)));
      first.current = false;
      if (target) void rf.fitView({ nodes: [{ id: target.id }], padding: 0.6, maxZoom: 1.1, duration: 200 });
      else fit();
    }, 60);
    return () => window.clearTimeout(t);
  }, [shownLevel, rf, fit]);

  const onNodeClick = useCallback((_: unknown, node: FlowNode) => {
    if (!isPart(node)) return;
    const pick = node.data.node.pick;
    if (!pick) return;
    activate(pick.corner);
    if (pick.component) useApp.getState().select({ kind: 'component', id: pick.component as ComponentId });
  }, []);
  const onNodeDoubleClick = useCallback((_: unknown, node: FlowNode) => {
    if (!isPart(node)) return;
    if (node.data.node.userGroup) return openGroup(node.id, true);
    const opens = node.data.node.opens;
    if (opens) { activate(opens); setNodeLevel(opens); }
  }, [setNodeLevel]);
  // (Round 38: a frame dragged takes its nodes with it.)
  const frameFrom = useRef<{ x: number; y: number; of: Map<string, { x: number; y: number }> } | null>(null);
  const onNodeDragStart = useCallback((_: unknown, node: FlowNode) => {
    frameFrom.current = isPart(node) ? null : { ...node.position, of: new Map(rf.getNodes().filter((n) => node.data.frame.nodes.includes(n.id)).map((n) => [n.id, n.position])) };
  }, [rf]);
  const onNodeDrag = useCallback((_: unknown, node: FlowNode) => {
    const f = frameFrom.current;
    if (!f || isPart(node)) return;
    const dx = node.position.x - f.x, dy = node.position.y - f.y;
    setNodes((ns) => ns.map((n) => { const p = f.of.get(n.id); return p ? { ...n, position: { x: p.x + dx, y: p.y + dy } } : n; }));
  }, [setNodes]);
  const onNodeDragStop = useCallback((_: unknown, node: FlowNode, all: FlowNode[]) => {
    const s = useApp.getState();
    const layout = { ...(s.nodeLayout ?? {}) };
    const f = isPart(node) ? null : frameFrom.current;
    const moved = [...all.filter(isPart), ...(f ? [...f.of].map(([id, p]) => ({ id, position: { x: p.x + node.position.x - f.x, y: p.y + node.position.y - f.y } })) : [])];
    frameFrom.current = null;
    // (A corner expanded here: its frame moved moves its place, the parts in it keep theirs on its page; a part moved is
    // moved on its page too.)
    const g = graphRef.current, frame = isPart(node) ? undefined : node.data.frame.corner;
    if (frame) {
      const at = pinned(frame), dx = node.position.x - (f?.x ?? node.position.x), dy = node.position.y - (f?.y ?? node.position.y);
      for (const [k, p] of Object.entries(at)) layout[k] = [Math.round(p[0] + dx), Math.round(p[1] + dy)];
    } else for (const m of moved) {
      const { corner, id } = splitNode(m.id);
      const card = g.nodes.find((n) => n.id === m.id && n.expanded)?.pick?.corner;
      const o = corner ? g.origins[corner] : undefined;
      if (card) Object.assign(layout, pinned(card), { [cardKey(card)]: [Math.round(m.position.x), Math.round(m.position.y)] });
      else if (corner && o) {
        for (const [k, p] of Object.entries(pinned(corner))) layout[k] ??= p;
        layout[layoutKey(rootOf(corner, s.links), id)] = [Math.round(m.position.x - o[0]), Math.round(m.position.y - o[1])];
      } else layout[layoutKey(shownLevel, m.id)] = [Math.round(m.position.x), Math.round(m.position.y)];
    }
    useApp.setState({ nodeLayout: layout });
  }, [shownLevel]);
  /** The user's groups picked: closed to a node, open (its frame), or by a node in an open one. */
  const pickedGroupsOf = useCallback((ids: string[]) => {
    const open = graphRef.current.frames.filter((f) => !f.corner && (ids.includes(f.id) || f.nodes.some((n) => ids.includes(n)))).map((f) => f.id);
    return [...new Set([...ids.filter((x) => isGroupId(plainId(x))), ...open])];
  }, []);
  /** The corners picked, by their node, their frame or a part (not one in a group of the user's): still grouped, or not. */
  const pickedCornersOf = useCallback((ids: string[], loose: boolean) => {
    const g = graphRef.current;
    const inner = new Set(g.frames.filter((f) => !f.corner).flatMap((f) => f.nodes));
    return CORNER_IDS.filter((c) => !!useApp.getState().looseCorners?.includes(c) === loose
      && ids.some((x) => x === frameId(c) || g.nodes.some((n) => n.id === x && n.opens && n.pick?.corner === c) || (splitNode(x).corner === c && (loose || (!inner.has(x) && !isGroupId(plainId(x)))))));
  }, []);
  const ungroupPicked = useCallback((ids: string[]) => {
    const mine = pickedGroupsOf(ids), corners = pickedCornersOf(ids, false);
    if (!mine.length && !corners.length) return;
    mine.forEach(ungroupNodes);
    if (corners.length) ungroupCorner(corners);
  }, [pickedGroupsOf, pickedCornersOf]);
  const makeGroup = useCallback((ids: string[]) => {
    // (An ungrouped corner's own node picked with its parts: only its parts go in.)
    const parts = new Set(ids.map((x) => splitNode(x).corner));
    const mine = ids.filter((x) => !graphRef.current.frames.some((f) => f.id === x) && !graphRef.current.nodes.some((n) => n.id === x && n.loose && parts.has(n.pick!.corner))).map(splitNode);
    const corner = mine[0]?.corner ?? null;
    if (mine.some((x) => x.corner !== corner)) return useApp.getState().notify('A group holds nodes of the car, or parts of one corner, not both.', 'info');
    const made = groupNodes(corner ?? shownLevel, mine.map((x) => x.id));
    const id = made && corner ? `${corner}~${made}` : made;
    if (id) useRenaming.setState({ id }); else useApp.getState().notify('Pick two nodes or more to group them: Shift+drag a box round them, or Ctrl+click each.', 'info');
  }, [shownLevel]);
  const onKeyDown = useCallback((e: KeyboardEvent) => {
    // (By tag name: in a window of its own the boxes belong to that window's document.)
    if (/^(INPUT|SELECT|TEXTAREA)$/.test((e.target as HTMLElement).tagName)) return;
    // W4: F2 renames the picked node (as in Blender); Shift+A opens the Add menu at the pointer; Esc closes it.
    if (e.key === 'F2') {
      const sel = rf.getNodes().find((n) => n.selected);
      if (sel) { e.preventDefault(); useRenaming.setState({ id: sel.id }); }
      return;
    }
    // Round 38: Ctrl+G groups the picked nodes; Ctrl+Shift+G takes the picked groups apart.
    if ((e.key === 'g' || e.key === 'G') && (e.ctrlKey || e.metaKey)) {
      e.preventDefault(); e.stopPropagation();
      const ids = rf.getNodes().filter((n) => n.selected).map((n) => n.id);
      if (e.shiftKey) ungroupPicked(ids); else makeGroup(ids);
      return;
    }
    if ((e.key === 'A' || e.key === 'a') && e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      const r = box.current?.getBoundingClientRect();
      const at = pointer.current ?? (r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: 200, y: 200 });
      openAdd(at.x, at.y);
      return;
    }
    if (e.key === 'Escape' && (addAt || wireMenu || useColorMenu.getState().at)) { setAddAt(null); setWireMenu(null); useColorMenu.setState({ at: null }); return; }
    if (e.key !== 'Tab') return;
    e.preventDefault();
    if (shownLevel === 'car') setNodeLevel(rootOf(useApp.getState().activeCorner, useApp.getState().links));
    else setNodeLevel('car');
  }, [shownLevel, setNodeLevel, rf, openAdd, addAt, wireMenu, makeGroup, ungroupPicked]);

  const group = shownLevel === 'car' ? null : groups.find((g) => g.root === shownLevel);
  const dragged = Object.keys(design.nodeLayout ?? {}).some((k) => k.startsWith(`${shownLevel}/`));
  const resetLayout = () => {
    const layout = Object.fromEntries(Object.entries(useApp.getState().nodeLayout ?? {}).filter(([k]) => !k.startsWith(`${shownLevel}/`)));
    useApp.setState({ nodeLayout: Object.keys(layout).length ? layout : undefined });
    window.setTimeout(() => fit(), 60);
  };

  const pickedNodes = nodes.filter((n) => n.selected && isPart(n)).map((n) => n.id);
  const pickedIds = nodes.filter((n) => n.selected).map((n) => n.id);
  const canUngroup = pickedGroupsOf(pickedIds).length + pickedCornersOf(pickedIds, false).length > 0;
  const looseOnes = pickedCornersOf(pickedIds, true);
  const cornerTitle = (c: CornerId) => graph.nodes.find((n) => n.opens && n.pick?.corner === c)?.title ?? c;
  // The color menu: for the node it was opened on, and the picked ones when it's one of them.
  const colorAt = useColorMenu((s) => s.at);
  const keyOf = (id: string) => graph.nodes.find((n) => n.id === id)?.nameKey ?? graph.frames.find((f) => f.id === id)?.nameKey;
  const colorKeys = !colorAt ? [] : [...new Set((colorAt.id && !pickedIds.includes(colorAt.id) ? [colorAt.id] : pickedIds).map(keyOf).filter((k): k is string => !!k))];
  const colorNow = colorKeys.map((k) => design.nodeColors?.[k])[0];
  const closeColors = () => useColorMenu.setState({ at: null });
  const allOpen = CORNER_IDS.every((c) => design.openCorners?.includes(c));
  const display = useNodeDisplay(useShallow((s) => ({ offNodes: s.offNodes, offWires: s.offWires })));
  const [showDisplay, setShowDisplay] = useState(false);
  const boxRect = box.current?.getBoundingClientRect();

  return (
    <div className="node-view" ref={box} tabIndex={0} onKeyDown={onKeyDown}
      style={{ ['--off-node' as string]: display.offNodes, ['--off-wire' as string]: display.offWires }}
      onMouseMove={(e) => { pointer.current = { x: e.clientX, y: e.clientY }; }}
      onPointerDownCapture={(e) => {
        // (A menu closes when anything else is pressed.)
        if (!(e.target as Element).closest?.('.node-add-menu')) { closeColors(); setAddAt(null); setWireMenu(null); }
        onKnifeDown(e);
      }} onPointerMove={onKnifeMove} onPointerUp={onKnifeUp}
      onContextMenuCapture={(e) => { if (knifeRef.current || Date.now() - knifeEnded.current < 400) { e.preventDefault(); e.stopPropagation(); } }}>
      <ReactFlow<FlowNode, WireEdge>
        nodes={nodes} edges={edges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
        onNodeClick={onNodeClick} onNodeDoubleClick={onNodeDoubleClick} onNodeDragStart={onNodeDragStart} onNodeDrag={onNodeDrag} onNodeDragStop={onNodeDragStop}
        onPaneClick={() => { setShowDisplay(false); useApp.getState().select(null); }}
        onPaneContextMenu={(e) => { e.preventDefault(); setWireMenu(null); openAdd(e.clientX, e.clientY); }}
        onEdgeClick={(e, ed) => openWire(e.clientX, e.clientY, ed.id)}
        onEdgeContextMenu={(e, ed) => { e.preventDefault(); openWire(e.clientX, e.clientY, ed.id); }}
        onEdgeMouseEnter={(_, ed) => { if (ed.data?.edge.cut) hoverWire(ed.id); }} onEdgeMouseLeave={() => hoverWire(null)} onMoveStart={(e) => { if (e) closeColors(); }}
        isValidConnection={isValidConnection} onConnect={onConnect} onConnectEnd={onConnectEnd}
        onReconnect={onReconnect} onReconnectEnd={onReconnectEnd} onDelete={onDelete}
        connectionLineStyle={{ stroke: '#e4e7ec', strokeWidth: 2, strokeDasharray: '6 4' }}
        deleteKeyCode={['Delete', 'Backspace']} zoomOnDoubleClick={false} minZoom={0.15} maxZoom={2.5}
        forceColorMode="dark"
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1.2} color="#3a4150" />
        <Controls showInteractive={false} position="bottom-left" onFitView={() => fit()} />
        <Panel position="top-left" className="node-path">
          <button className={`chip${group ? '' : ' on'}`} onClick={() => setNodeLevel('car')} title="The whole car (Tab)">Car</button>
          {group && <><span className="muted">›</span><span className="chip on" title="This design's parts (the corners that share it all change with it)">Design {'ABCD'[groups.indexOf(group)]}: {group.corners.join(', ')} · {designTypeName(design, group.root)}</span></>}
          {dragged && <button className="chip" onClick={resetLayout} title="Put this level's nodes back where the layout puts them">Reset layout</button>}
          <button className="chip" title="Add a node (Shift+A, or right-click the background)"
            onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); openAdd(r.left, r.bottom + 4); }}>+ Add</button>
          <button className="chip" title="Make the picked nodes one node, a group that can be expanded and closed (Ctrl+G). Pick them first: Ctrl+click each, or Shift+drag a box round them." onClick={() => makeGroup(pickedNodes)}>▣ Group{pickedNodes.length > 1 ? ` ${pickedNodes.length}` : ''}</button>
          {canUngroup && <button className="chip" title="Take the picked group or corner apart: its nodes stay as they are (Ctrl+Shift+G)" onClick={() => ungroupPicked(pickedIds)}>Ungroup</button>}
          {looseOnes.length > 0 && <button className="chip" title="Make this ungrouped corner one node again" onClick={() => expandCorner(looseOnes, false)}>▣ {looseOnes.map(cornerTitle).join(', ')} to one node</button>}
          <button className={`chip${colorAt && !colorAt.id ? ' on' : ''}`} title="The color of the picked nodes and groups (or the round button on a node’s title)" onClick={(e) => {
            if (!pickedIds.length) return useApp.getState().notify('Pick the nodes to color first (Ctrl+click for several), or click the round button on a node’s title.', 'info');
            const r = e.currentTarget.getBoundingClientRect(); useColorMenu.setState({ at: { id: '', x: r.left, y: r.bottom + 4 } });
          }}>Color</button>
          {!group && <button className={`chip${allOpen ? ' on' : ''}`} title={allOpen ? 'Close the corners to one node each' : 'Show every corner’s parts here, among the car’s nodes'} onClick={() => expandCorner([...CORNER_IDS], !allOpen)}>{allOpen ? '⤡ Close corners' : '⤢ Expand corners'}</button>}
          <button className={`chip${showDisplay ? ' on' : ''}`} title="How faint nodes that are off and wires that carry nothing are drawn" onClick={() => setShowDisplay((v) => !v)}>◐ Display</button>
        </Panel>
        {showDisplay && (
          <Panel position="top-left" className="node-display">
            <b>Display</b>
            <label title="A node that is off (Aero off, a differential not driven…)">
              <span>Nodes that are off</span>
              <Slider min={0.1} max={1} step={0.05} per={100} unit=" %" value={display.offNodes} onChange={(offNodes) => useNodeDisplay.getState().setDisplay({ offNodes })} />
              <span className="num">{Math.round(display.offNodes * 100)} %</span>
            </label>
            <label title="A wire that carries nothing now (dashed)">
              <span>Wires that carry nothing</span>
              <Slider min={0.1} max={1} step={0.05} per={100} unit=" %" value={display.offWires} onChange={(offWires) => useNodeDisplay.getState().setDisplay({ offWires })} />
              <span className="num">{Math.round(display.offWires * 100)} %</span>
            </label>
            <div className="node-display-foot">
              <button className="chip" onClick={() => useNodeDisplay.getState().setDisplay(DISPLAY_DEFAULT)}>Default</button>
              <button className="chip" onClick={() => setShowDisplay(false)}>Close</button>
            </div>
          </Panel>
        )}
        {hoveredRow?.result && (
          <Panel position="top-right"><SensitivityPanel row={hoveredRow} design={design} onClose={() => setHovered(null)} /></Panel>
        )}
        {/* (In the view's place the status bar says it.) */}
        {hint && <Panel position="bottom-center" className="node-hint muted">
            {group ? 'Click a part or a point to pick it · drag to move · Tab or Car to go back'
              : '⤢ on a corner expands it here, Ungroup takes it apart, a double-click (or Tab) opens it on its own page · drag from a ringed socket to wire it · a wire’s ✕, a right-click on it, dragging it off its end or Ctrl+right-drag across wires takes them away · Shift+A to add'}
          </Panel>}
      </ReactFlow>
      {knife && knife.length > 1 && (
        <svg className="node-knife" aria-hidden>
          <polyline points={knife.map(([x, y]) => `${x - (boxRect?.left ?? 0)},${y - (boxRect?.top ?? 0)}`).join(' ')} />
        </svg>
      )}
      {wireMenu && (
        <div className="node-add-menu" role="menu" ref={keepIn} key={`${wireMenu.x},${wireMenu.y}`} style={{ left: wireMenu.x - (boxRect?.left ?? 0), top: wireMenu.y - (boxRect?.top ?? 0) }}>
          <div className="node-wire-what"><b>{wireMenu.info.what}</b>{wireMenu.info.why && <span>{wireMenu.info.why}</span>}</div>
          {wireMenu.info.custom && <button role="menuitem" title="It moves exactly as it does now, and every joint can then be taken away, moved or added. Undo puts it back." onClick={() => {
            const c = wireMenu.info.custom!; setWireMenu(null);
            void ask('Make this corner a custom linkage?', { text: 'It moves exactly as it does now, and its joints can then be taken away, moved or added. Undo puts it back.', yes: 'Make it custom', no: 'Leave it' }).then((yes) => { if (yes) makeCustom(c); });
          }}>Change the joints: make it a custom linkage…</button>}
          {/* (Round 28, C3: a custom linkage's joint — its kind.) */}
          {wireMenu.joint && <div className="node-add-head">Joint kind</div>}
          {wireMenu.joint && JOINT_KINDS.map((k) => (
            <button key={k} role="menuitemradio" aria-checked={wireMenu.joint!.kind === k} title={JOINT_KIND_HINT[k]}
              onClick={() => { applyWire({ op: 'linkKind', corner: wireMenu.joint!.corner, joint: wireMenu.joint!.id, kind: k }); setWireMenu(null); }}>
              {wireMenu.joint!.kind === k ? '● ' : '○ '}{JOINT_KIND_LABEL[k]}
            </button>
          ))}
          {/* Round 38: a Switch put in the wire (its other input free for another). */}
          {switchable(wireMenu.edge) && <button role="menuitem" title="Then wire another like it into the Switch’s second input, to choose between them" onClick={() => {
            // (Onto a part of an ungrouped corner: the corner's own socket.)
            const from = { node: wireMenu.edge.from, row: wireMenu.edge.fromRow }, to = { node: wireMenu.edge.to, row: wireMenu.edge.toRow };
            const at = shownLevel === 'car' ? reached(from, to, design) : { level: shownLevel, from: realSocket(from), to: realSocket(to) };
            if ('refused' in at) return setWireMenu(null);
            const a = at.from, b = at.to;
            const p = rf.screenToFlowPosition({ x: wireMenu.x, y: wireMenu.y });
            putSwitchIn(at.level, `${a.node}:${a.row}`, `${b.node}:${b.row}`, [p.x - 120, p.y - 60]); setWireMenu(null);
          }}>⇄ Put a Switch in it</button>}
          {wireMenu.cut && <button role="menuitem" onClick={() => { applyWire(wireMenu.cut!); setWireMenu(null); }}>✕ {wireMenu.joint ? 'Take the joint away' : 'Take the wire away'}</button>}
        </div>
      )}
      {colorAt && colorKeys.length > 0 && (
        <div className="node-add-menu node-colors" role="menu" aria-label="Color" ref={keepIn} style={{ left: colorAt.x - (boxRect?.left ?? 0), top: colorAt.y - (boxRect?.top ?? 0) }}>
          <div className="node-add-head">{colorKeys.length > 1 ? `Color of ${colorKeys.length} nodes` : 'Color'}</div>
          <div className="node-swatches">
            {NODE_PALETTE.map(([name, c]) => <button key={c} role="menuitemradio" aria-checked={colorNow === c} title={name} aria-label={name} style={{ background: c }} onClick={() => { colorNodes(colorKeys, c); closeColors(); }} />)}
          </div>
          <label title="Any other color">Another color <input type="color" value={colorNow ?? '#77808e'} onChange={(e) => colorNodes(colorKeys, e.target.value)} /></label>
          <button role="menuitem" disabled={!colorKeys.some((k) => design.nodeColors?.[k])} title="Back to the color its kind has" onClick={() => { colorNodes(colorKeys, null); closeColors(); }}>Usual color</button>
        </div>
      )}
      {addAt && (
        <div className="node-add-menu wide" role="menu" ref={keepIn} style={{ left: addAt.x - (boxRect?.left ?? 0), top: addAt.y - (boxRect?.top ?? 0) }}>
          {addSections.map(({ at, sections }) => [at !== shownLevel || addSections.length > 1 ? <div key={at} className="muted node-add-in">{at === 'car' ? 'On the car' : `In ${graph.nodes.find((n) => n.expanded && n.pick?.corner === at)?.title ?? at}`}</div> : null, ...sections.map((a) => (a.items.length ? (
            <div key={`${at} ${a.head}`} className="node-add-section">
              <div className="node-add-head">{a.head}</div>
              {a.items.map((x) => <button key={x.label} role="menuitem" disabled={!!x.off} title={x.off ? `${x.off}. ${x.hint}.` : x.hint} onClick={() => addNode(x, at)}>{x.label}</button>)}
            </div>
          ) : null))])}
        </div>
      )}
    </div>
  );
}

/**
 * The node view (its own React Flow state). In the view area its level is the switch's (kept across tabs); as a
 * window (`own`) it keeps its own, so the two can show different levels.
 */
export function NodeView({ own = false }: { own?: boolean }) {
  const shared = useNodeView((s) => s.level);
  const [mine, setMine] = useState<NodeLevel>('car');
  return (
    <ReactFlowProvider>
      <NodeCanvas level={own ? mine : shared} setNodeLevel={own ? setMine : setNodeLevel} hint={own} />
    </ReactFlowProvider>
  );
}
