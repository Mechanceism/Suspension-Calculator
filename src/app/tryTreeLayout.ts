/**
 * Round 48, C3: the tree of tries laid out. Each start is a lane: its kept designs along it, left to right, one a step;
 * the tries not kept of a kept design folded under it (a count), or, opened, in a column under the next step. The
 * design at the start leads every lane.
 */
import type { TryNode } from './testOptimize';

export const TREE_DX = 240;
export const TREE_CARD_H = 78;
export const TREE_SMALL_H = 70;
const LANE_GAP = 36;

export interface TreeBox { node: TryNode; x: number; y: number; kept: boolean; folded: number; open: boolean; parentScore: number | null }
export interface TreeLine { from: number; to: number; kept: boolean }

/** The tries not kept that were tried from `n` (for the start: those of lane `lane`). */
const notKeptOf = (kids: readonly TryNode[], lane: number) => kids.filter((c) => !c.kept && c.start === lane);

export function layoutTree(tree: readonly TryNode[], open: ReadonlySet<number>, all: boolean): { boxes: TreeBox[]; lines: TreeLine[] } {
  const byId = new Map(tree.map((n) => [n.id, n]));
  const found = tree.find((n) => n.parent === null);
  if (!found) return { boxes: [], lines: [] };
  const root: TryNode = found;
  const kids = new Map<number, TryNode[]>();
  for (const n of tree) if (n.parent !== null) { const k = kids.get(n.parent); if (k) k.push(n); else kids.set(n.parent, [n]); }
  const depth = new Map<number, number>([[root.id, 0]]);
  const depthOf = (n: TryNode): number => {
    const d = depth.get(n.id);
    if (d !== undefined) return d;
    const p = n.parent === null ? undefined : byId.get(n.parent);
    const v = p ? depthOf(p) + 1 : 0;
    depth.set(n.id, v);
    return v;
  };
  const lanes = [...new Set(tree.map((n) => n.start))].sort((a, b) => a - b);
  // Each lane's kept designs (the start leads every lane).
  const keptIn = (lane: number) => tree.filter((n) => n.kept && n.id !== root.id && n.start === lane);
  const shown = (n: TryNode, lane: number) => (all || open.has(n.id) ? notKeptOf(kids.get(n.id) ?? [], lane).length : 0);
  const boxes: TreeBox[] = [];
  const lines: TreeLine[] = [];
  let top = 0;
  for (const lane of lanes) {
    const kept = keptIn(lane);
    const heads: TryNode[] = [root, ...kept];
    const tall = Math.max(0, ...heads.map((n) => shown(n, lane)));
    if (lane === lanes[0]) {
      const f = notKeptOf(kids.get(root.id) ?? [], root.start).length;
      boxes.push({ node: root, x: 0, y: top, kept: true, folded: f, open: all || open.has(root.id), parentScore: null });
    }
    for (const n of heads) {
      const d = depthOf(n);
      const p = n.parent === null ? null : byId.get(n.parent) ?? null;
      if (n !== root) {
        boxes.push({ node: n, x: d * TREE_DX, y: top, kept: true, folded: notKeptOf(kids.get(n.id) ?? [], lane).length, open: all || open.has(n.id), parentScore: p?.score ?? null });
        if (p) lines.push({ from: p.id, to: n.id, kept: true });
      }
      if (!(all || open.has(n.id))) continue;
      notKeptOf(kids.get(n.id) ?? [], lane).forEach((c, k) => {
        boxes.push({ node: c, x: (d + 1) * TREE_DX, y: top + TREE_CARD_H + 14 + k * TREE_SMALL_H, kept: false, folded: 0, open: false, parentScore: n.score });
        lines.push({ from: n.id, to: c.id, kept: false });
      });
    }
    top += TREE_CARD_H + 14 + tall * TREE_SMALL_H + LANE_GAP;
  }
  return { boxes, lines };
}

/** Why a try was kept or not, in words. */
export function whyText(n: TryNode, parentScore: number | null, parentFails: number | null): string {
  if (n.parent === null) return 'The design the run began from.';
  const from = parentScore === null ? '' : ` (score ${parentScore.toFixed(2)} → ${n.score.toFixed(2)})`;
  if (n.kept) return `Kept: better than the design it was tried from${from}; the next tries start from it.`;
  if (n.label.includes('(screened only)')) return `Not kept: screened with the round's plan only; only those driven in full can be kept${from}.`;
  if (parentFails !== null && n.fails > parentFails) return `Not kept: it fails ${n.fails - parentFails} more than the design it was tried from${from}.`;
  if (parentScore !== null && n.score >= parentScore) return `Not kept: no better than the design it was tried from${from}.`;
  return `Not kept: better than the design it was tried from${from}, but another try of its batch was better.`;
}
