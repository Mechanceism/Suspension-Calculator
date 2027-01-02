/**
 * Round 48, C3: the tree of tries (the user: "a tree diagram visual of how attempts are tried and kept/abandoned kinda
 * like how the node tree looks … would also help with me being able to debug and generate ideas"). Every design the run
 * scored, from the design it was tried from; each start its own lane; a try clicked says what it was and why it was kept
 * or not. Laid out in src/app/tryTreeLayout.ts.
 */
import { memo, useEffect, useMemo, useState } from 'react';
import { ReactFlow, ReactFlowProvider, Background, BackgroundVariant, Controls, Handle, Position, useReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useLoop, type TryNode } from '../testOptimize';
import { layoutTree, whyText } from '../tryTreeLayout';

type TryData = { node: TryNode; kept: boolean; folded: number; open: boolean; parentScore: number | null; picked: boolean };
type TryFlowNode = Node<TryData, 'try'>;

const KIND_TITLE: Record<TryNode['kind'], string> = {
  start: 'The start', brakes: 'Brakes sized', rates: 'Springs & dampers', road: 'A new road', step: "The points' step", wide: 'Wide screen',
  near: 'A near try', assembly: 'An assembly move', held: 'One characteristic', trend: 'Along the trend', far: 'A far move',
};
const START_TONES = ['#7fb8ff', '#f0b35a', '#c39bff', '#6fd3c0', '#ff8f8f', '#d6d36a', '#9fc4ff', '#f5a3d0'];

const TryCard = memo(function TryCard({ data }: NodeProps<TryFlowNode>) {
  const n = data.node;
  const d = data.parentScore === null ? null : n.score - data.parentScore;
  const tone = START_TONES[n.start % START_TONES.length]!;
  return (
    <div className={`gnode try-card${data.kept ? ' kept' : ' not-kept'}${data.picked ? ' picked' : ''}`} style={{ ['--tone' as string]: data.kept ? tone : '#59606b' }}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="gnode-head">
        <b>{KIND_TITLE[n.kind]}{n.start ? ` · start ${n.start + 1}` : ''}</b>
        <small>round {n.round}{n.lap !== null ? ` · ${n.lap.toFixed(2)} s` : ''}{n.fails ? ` · ${n.fails} fail${n.fails > 1 ? 's' : ''}` : ''}</small>
      </div>
      <div className="gnode-row">
        <span>{n.score.toFixed(2)}</span>
        {d !== null && <span className={d < 0 ? 'ok-text' : 'warn-text'}>{d < 0 ? '−' : '+'}{Math.abs(d).toFixed(2)}</span>}
        {data.folded > 0 && <span className="muted small-text">{data.open ? '▾' : '▸'} {data.folded} not kept</span>}
      </div>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
});
const NODE_TYPES = { try: TryCard };

/** The whole tree in view again when designs are added or opened (not when only one is picked). */
function FitOnChange({ shape }: { shape: string }) {
  const { fitView } = useReactFlow();
  useEffect(() => { const t = setTimeout(() => { void fitView({ padding: 0.12, duration: 200 }); }, 60); return () => clearTimeout(t); }, [shape, fitView]);
  return null;
}

export function TryTree() {
  const tree = useLoop((s) => s.tree);
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const [all, setAll] = useState(false);
  const [pick, setPick] = useState<number | null>(null);
  const [large, setLarge] = useState(false);
  const { boxes, lines } = useMemo(() => layoutTree(tree, open, all), [tree, open, all]);
  const byId = useMemo(() => new Map(tree.map((n) => [n.id, n])), [tree]);
  const nodes: TryFlowNode[] = useMemo(() => boxes.map((b) => ({
    id: String(b.node.id), type: 'try', position: { x: b.x, y: b.y }, draggable: false, selectable: false, connectable: false,
    data: { node: b.node, kept: b.kept, folded: b.folded, open: b.open, parentScore: b.parentScore, picked: b.node.id === pick },
  })), [boxes, pick]);
  const edges: Edge[] = useMemo(() => lines.map((l) => ({
    id: `${l.from}-${l.to}`, source: String(l.from), target: String(l.to), selectable: false,
    style: l.kept ? { stroke: '#8fd19a', strokeWidth: 2 } : { stroke: '#59606b', strokeWidth: 1.2, strokeDasharray: '4 4' },
  })), [lines]);
  if (tree.length < 2) return null;
  const picked = pick === null ? null : byId.get(pick) ?? null;
  const parent = picked?.parent === null || picked?.parent === undefined ? null : byId.get(picked.parent) ?? null;
  const starts = new Set(tree.map((n) => n.start)).size;
  const kept = tree.filter((n) => n.kept).length;
  return (
    <div className={`opt-result try-tree${large ? ' large' : ''}`}>
      <div className="try-tree-head">
        <span className="locks-head">Tree of tries</span>
        <span className="muted small-text">{tree.length} designs scored, {kept} kept{starts > 1 ? `, ${starts} starts` : ''} · click a kept design to open the tries not kept under it</span>
        <label className="small-text"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Every try</label>
        <button className="chip" onClick={() => setLarge((v) => !v)}>{large ? 'Smaller' : 'Larger'}</button>
      </div>
      <div className="try-tree-canvas">
        <ReactFlowProvider>
          <ReactFlow<TryFlowNode, Edge>
            key={large ? 'large' : 'small'} nodes={nodes} edges={edges} nodeTypes={NODE_TYPES} fitView minZoom={0.05} maxZoom={2}
            nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} zoomOnDoubleClick={false} forceColorMode="dark" proOptions={{ hideAttribution: true }}
            onNodeClick={(_, nd) => {
              const id = Number(nd.id);
              setPick(id);
              const b = boxes.find((q) => q.node.id === id);
              if (b?.kept && b.folded > 0 && !all) setOpen((s) => { const t = new Set(s); if (t.has(id)) t.delete(id); else t.add(id); return t; });
            }}
            onPaneClick={() => setPick(null)}
          >
            <Background variant={BackgroundVariant.Dots} gap={24} size={1.2} color="#3a4150" />
            <Controls showInteractive={false} position="bottom-left" />
            <FitOnChange shape={`${boxes.length}:${large}`} />
          </ReactFlow>
        </ReactFlowProvider>
      </div>
      {picked && (
        <div className="try-detail small-text">
          <b>{picked.label}</b>
          <span className="muted"> · {picked.start ? `start ${picked.start + 1}, ` : ''}round {picked.round}, {picked.t.toFixed(0)} s into the run</span>
          <div>Score {picked.score.toFixed(2)}{parent ? ` (the design it was tried from: ${parent.score.toFixed(2)})` : ''}{picked.lap !== null ? ` · lap ${picked.lap.toFixed(3)} s${parent?.lap != null ? ` (${picked.lap - parent.lap >= 0 ? '+' : '−'}${Math.abs(picked.lap - parent.lap).toFixed(3)} s)` : ''}` : ''}{picked.fails ? ` · ${picked.fails} failing` : ''}</div>
          <div>{whyText(picked, parent?.score ?? null, parent?.fails ?? null)}</div>
        </div>
      )}
    </div>
  );
}
