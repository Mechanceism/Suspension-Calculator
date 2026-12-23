/**
 * Round 24, Y1: the node view, like Blender's node editor — every part a node, wires for how they connect, the
 * car's level with a group node per corner design (double-click or Tab to open one, Tab or the path at the top
 * left to go back). Clicking a node picks its part (and makes its corner the active one), clicking a point's row
 * picks the point, as clicking them in the 3D view does; what's picked there is lit here. Nodes can be dragged:
 * where they were left is saved with the project. Y2: the values are edited on the nodes (nodes/edits.ts).
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  ReactFlow, ReactFlowProvider, Background, BackgroundVariant, Controls, Handle, Panel, Position, useNodesState, useReactFlow,
  type Edge, type Node, type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useShallow } from 'zustand/react/shallow';
import { useApp, pickDesign, rootOf, selectedPoints, resolvedCorner, layoutOf, activePointKeys, type ComponentId, type DesignState } from '../store';
import { pointLabel } from '../components';
import { sensitivities, OUTPUT_META, type OutputKey, type Sensitivity } from './outputs';
import {
  nodeGraph, placed, layoutKey, designGroups, designTypeName, nodeWidth, nodeHeight,
  type GraphNode, type NodeRow, type NodeLevel, type SocketKind, type NodeTone,
} from './graph';
import { activate, applyEdit, applyChoice } from './edits';
import { useNodeView, setNodeLevel } from './nodeViewStore';
import { COLORS } from '../viewport/Scene';
import { Local } from '../panels/UnitText';
import { ValueInput, LockButton } from '../panels/ValueInput';
import { useStrengthMenu } from '../strengthTable';

/** Each socket kind's colour (what the wire carries). */
export const SOCKET_COLORS: Record<SocketKind, string> = {
  pivot: '#9aa3b2', ball: '#e9c46a', mount: '#ff7eb6', hub: '#8ecae6', body: '#e76f51', steer: '#f5d547', drive: '#06d6a0',
  brake: '#ef476f', bar: '#c77dff', grip: '#ffb347', contact: '#90be6d', link: '#c77dff', air: '#adb5bd', hitch: '#bc8a5f',
};
const TONE_COLORS: Record<NodeTone, string> = {
  ...COLORS, rack: COLORS.steering,
  body: '#b5523b', system: '#3f6fa8', axle: '#7a5aa8', grip: '#b7832f', group: '#2f8a5c', road: '#55606e', groupIo: '#4a5160', linkage: '#6b7f3a',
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
}
type FlowNode = Node<NodeData, 'part'>;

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
      {r.action && (
        <button className="chip" title={r.action.title} onClick={(e) => {
          e.stopPropagation();
          if (corner) activate(corner);
          if (n.pick?.component) useApp.getState().select({ kind: 'component', id: n.pick.component });
          useStrengthMenu.setState({ open: true });
        }}>{r.action.label}</button>
      )}
    </span>
  );
}

const PartNode = memo(function PartNode({ data }: NodeProps<FlowNode>) {
  const n = data.node;
  return (
    <div className={`gnode${n.off ? ' off' : ''}${data.picked ? ' picked' : ''}${n.opens ? ' group' : ''}`} style={{ ['--tone' as string]: TONE_COLORS[n.tone], width: nodeWidth(n) }}
      title={n.opens ? 'Double-click (or Tab) to open this corner design' : undefined}>
      <div className="gnode-head">
        <b>{n.opens ? '▣ ' : ''}{n.title}</b>
        {n.subtitle && <small>{n.subtitle}</small>}
      </div>
      {n.rows.map((r) => (
        <div key={r.id} className={`gnode-row${data.lit.includes(r.id) ? ' lit' : ''}${r.point ? ' pickable' : ''}${r.result ? ' result' : ''}${r.out && !r.in && !r.inputs && !r.choice && !r.checks ? ' out' : ''}`}
          onClick={r.point ? (e) => { e.stopPropagation(); data.onRow(n, r); } : undefined} title={r.point ? 'Pick this point' : undefined}>
          {r.in && <Handle type="target" position={Position.Left} id={`${r.id}:in`} isConnectable={false} className="sock" style={{ background: SOCKET_COLORS[r.in] }} />}
          <span className="gnode-label">{r.label}</span>
          <RowValue n={n} r={r} onResult={data.onResult} />
          {r.out && <Handle type="source" position={Position.Right} id={`${r.id}:out`} isConnectable={false} className="sock" style={{ background: SOCKET_COLORS[r.out] }} />}
        </div>
      ))}
    </div>
  );
});
const NODE_TYPES = { part: PartNode };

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
      const pts = activePointKeys(kind, layout, g.steerMechanism ?? 'rack', !!g.steeredAxle);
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

function NodeCanvas({ level, setNodeLevel }: { level: NodeLevel; setNodeLevel: (l: NodeLevel) => void }) {
  const design = useApp(useShallow(pickDesign));
  const selection = useApp((s) => s.selection);
  const rf = useReactFlow();
  // A corner design that's gone (a link was made): back to the car.
  const groups = useMemo(() => designGroups(design), [design]);
  const shownLevel: NodeLevel = level !== 'car' && !groups.some((g) => g.root === level) ? 'car' : level;
  useEffect(() => { if (shownLevel !== level) setNodeLevel(shownLevel); }, [shownLevel, level, setNodeLevel]);

  const graph = useMemo(() => placed(nodeGraph(design, shownLevel), shownLevel, design.nodeLayout), [design, shownLevel]);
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

  const flowNodes = useMemo<FlowNode[]>(() => graph.nodes.map((n) => {
    const inActive = n.pick ? rootOf(n.pick.corner, design.links) === activeRoot : false;
    const picked = n.opens ? inActive : !!n.pick?.component && inActive && selection?.kind === 'component' && selection.id === n.pick.component;
    const lit = inActive ? n.rows.filter((r) => r.point && pickedPoints.includes(r.point)).map((r) => r.id) : [];
    return { id: n.id, type: 'part', position: { x: n.x, y: n.y }, data: { node: n, picked, lit, onRow, onResult }, deletable: false, connectable: false };
  }), [graph, selection, pickedPoints, activeRoot, design.links, onRow, onResult]);

  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(flowNodes);
  // The graph changed (an edit, the level, a pick): the new nodes, keeping what React Flow measured and a drag in hand.
  useEffect(() => {
    setNodes((prev) => flowNodes.map((n) => {
      const p = prev.find((q) => q.id === n.id);
      return p ? { ...p, data: n.data, position: p.dragging ? p.position : n.position } : n;
    }));
  }, [flowNodes, setNodes]);

  const edges = useMemo<Edge[]>(() => graph.edges.map((e) => ({
    id: e.id, source: e.from, sourceHandle: `${e.fromRow}:out`, target: e.to, targetHandle: `${e.toRow}:in`,
    // A wire whose feature is off: faint and dashed, still connected.
    style: e.off ? { stroke: SOCKET_COLORS[e.kind], strokeWidth: 1.5, strokeDasharray: '5 5', opacity: 0.35 } : { stroke: SOCKET_COLORS[e.kind], strokeWidth: 2 },
    focusable: false, selectable: false,
  })), [graph]);

  // Opening a group (or coming back) shows all of it — no smaller than the text stays readable: a graph too wide
  // for that starts at its left (where the car's side is) and pans. On first showing with a part picked, that part.
  const box = useRef<HTMLDivElement>(null);
  const graphRef = useRef(graph);
  graphRef.current = graph;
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
    if (s.selection) setNodeLevel(rootOf(s.activeCorner, s.links));
  }, []);
  const first = useRef(true);
  useEffect(() => {
    const t = window.setTimeout(() => {
      const sel = useApp.getState().selection;
      const pts = selectedPoints(sel, () => []);
      const target = !first.current || !sel || shownLevel === 'car' ? undefined
        : sel.kind === 'component' ? graphRef.current.nodes.find((n) => n.pick?.component === sel.id)
          : graphRef.current.nodes.find((n) => n.rows.some((r) => r.point && pts.includes(r.point)));
      first.current = false;
      if (target) void rf.fitView({ nodes: [{ id: target.id }], padding: 0.6, maxZoom: 1.1, duration: 200 });
      else fit();
    }, 60);
    return () => window.clearTimeout(t);
  }, [shownLevel, rf, fit]);

  const onNodeClick = useCallback((_: unknown, node: FlowNode) => {
    const pick = node.data.node.pick;
    if (!pick) return;
    activate(pick.corner);
    if (pick.component) useApp.getState().select({ kind: 'component', id: pick.component as ComponentId });
  }, []);
  const onNodeDoubleClick = useCallback((_: unknown, node: FlowNode) => {
    const opens = node.data.node.opens;
    if (opens) { activate(opens); setNodeLevel(opens); }
  }, [setNodeLevel]);
  const onNodeDragStop = useCallback((_: unknown, _node: FlowNode, moved: FlowNode[]) => {
    const s = useApp.getState();
    const layout = { ...(s.nodeLayout ?? {}) };
    for (const m of moved) layout[layoutKey(shownLevel, m.id)] = [Math.round(m.position.x), Math.round(m.position.y)];
    useApp.setState({ nodeLayout: layout });
  }, [shownLevel]);
  const onKeyDown = useCallback((e: KeyboardEvent) => {
    // (By tag name: in a window of its own the boxes belong to that window's document.)
    if (e.key !== 'Tab' || /^(INPUT|SELECT|TEXTAREA)$/.test((e.target as HTMLElement).tagName)) return;
    e.preventDefault();
    if (shownLevel === 'car') setNodeLevel(rootOf(useApp.getState().activeCorner, useApp.getState().links));
    else setNodeLevel('car');
  }, [shownLevel, setNodeLevel]);

  const group = shownLevel === 'car' ? null : groups.find((g) => g.root === shownLevel);
  const dragged = Object.keys(design.nodeLayout ?? {}).some((k) => k.startsWith(`${shownLevel}/`));
  const resetLayout = () => {
    const layout = Object.fromEntries(Object.entries(useApp.getState().nodeLayout ?? {}).filter(([k]) => !k.startsWith(`${shownLevel}/`)));
    useApp.setState({ nodeLayout: Object.keys(layout).length ? layout : undefined });
    window.setTimeout(() => fit(), 60);
  };

  return (
    <div className="node-view" ref={box} tabIndex={0} onKeyDown={onKeyDown}>
      <ReactFlow<FlowNode, Edge>
        nodes={nodes} edges={edges} nodeTypes={NODE_TYPES} onNodesChange={onNodesChange}
        onNodeClick={onNodeClick} onNodeDoubleClick={onNodeDoubleClick} onNodeDragStop={onNodeDragStop}
        onPaneClick={() => useApp.getState().select(null)}
        nodesConnectable={false} deleteKeyCode={null} zoomOnDoubleClick={false} minZoom={0.15} maxZoom={2.5}
        forceColorMode="dark"
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1.2} color="#3a4150" />
        <Controls showInteractive={false} position="bottom-left" onFitView={() => fit()} />
        <Panel position="top-left" className="node-path">
          <button className={`chip${group ? '' : ' on'}`} onClick={() => setNodeLevel('car')} title="The whole car (Tab)">Car</button>
          {group && <><span className="muted">›</span><span className="chip on" title="This corner design's parts">{group.title} · {designTypeName(design, group.root)}</span></>}
          {dragged && <button className="chip" onClick={resetLayout} title="Put this level's nodes back where the layout puts them">Reset layout</button>}
        </Panel>
        {hoveredRow?.result && (
          <Panel position="top-right"><SensitivityPanel row={hoveredRow} design={design} onClose={() => setHovered(null)} /></Panel>
        )}
        <Panel position="bottom-center" className="node-hint muted">
          {group ? 'Click a part or a point to pick it · drag to move · Tab or Car to go back' : 'Double-click a corner design (or Tab) to open it · click to pick · drag to move'}
        </Panel>
      </ReactFlow>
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
      <NodeCanvas level={own ? mine : shared} setNodeLevel={own ? setMine : setNodeLevel} />
    </ReactFlowProvider>
  );
}
