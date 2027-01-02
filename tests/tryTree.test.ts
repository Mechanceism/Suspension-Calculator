/** Round 48, C3: the tree of tries laid out (src/app/tryTreeLayout.ts). */
import { describe, expect, it } from 'vitest';
import { layoutTree, whyText, TREE_DX, TREE_CARD_H } from '../src/app/tryTreeLayout';
import type { TryNode } from '../src/app/testOptimize';

const n = (id: number, parent: number | null, kept: boolean, start = 0, score = 100 - id, extra: Partial<TryNode> = {}): TryNode =>
  ({ id, parent, start, round: 1, kind: parent === null ? 'start' : 'near', label: `#${id}`, score, lap: 13, fails: 0, kept, t: id, ...extra });

// The start (0); this page: 1 kept from it, 2 and 3 not; 4 kept from 1, 5 not. Start 2 (index 1): 6 kept from the start, 7 not.
const tree = [n(0, null, true, 0, 130), n(1, 0, true), n(2, 0, false), n(3, 0, false), n(4, 1, true), n(5, 1, false), n(6, 0, true, 1), n(7, 6, false, 1)];

describe('the tree of tries', () => {
  it('each start a lane, its kept designs along it one step apart; the tries not kept folded', () => {
    const { boxes, lines } = layoutTree(tree, new Set(), false);
    const at = (id: number) => boxes.find((b) => b.node.id === id)!;
    expect(boxes.map((b) => b.node.id).sort((a, b) => a - b)).toEqual([0, 1, 4, 6]);
    expect([at(0).x, at(1).x, at(4).x]).toEqual([0, TREE_DX, 2 * TREE_DX]);
    expect(at(1).y).toBe(at(0).y);
    expect(at(6).x).toBe(TREE_DX);
    expect(at(6).y).toBeGreaterThan(at(1).y + TREE_CARD_H);
    // Folded: the start has two not kept of this page's, 1 has one; 6 has one.
    expect([at(0).folded, at(1).folded, at(6).folded]).toEqual([2, 1, 1]);
    expect(lines.filter((l) => l.kept).map((l) => [l.from, l.to])).toEqual([[0, 1], [1, 4], [0, 6]]);
  });

  it('opened, a kept design’s tries not kept in a column under the next step', () => {
    const { boxes } = layoutTree(tree, new Set([0]), false);
    const at = (id: number) => boxes.find((b) => b.node.id === id)!;
    expect(at(2).x).toBe(TREE_DX);
    expect(at(3).x).toBe(TREE_DX);
    expect(at(3).y).toBeGreaterThan(at(2).y);
    expect(at(2).y).toBeGreaterThan(at(1).y);
    // (The lane below moved down to make room.)
    expect(at(6).y).toBeGreaterThan(at(3).y);
    expect(at(2).parentScore).toBe(130);
    expect(boxes.some((b) => b.node.id === 5)).toBe(false);
    // Every try.
    expect(layoutTree(tree, new Set(), true).boxes.length).toBe(tree.length);
  });

  it('why a try was kept or not', () => {
    expect(whyText(tree[0]!, null, null)).toMatch(/began from/);
    expect(whyText(tree[1]!, 130, 0)).toMatch(/^Kept/);
    expect(whyText(n(9, 1, false, 0, 120, { fails: 1 }), 99, 0)).toMatch(/fails 1 more/);
    expect(whyText(n(9, 1, false, 0, 120), 99, 0)).toMatch(/no better/);
    expect(whyText(n(9, 1, false, 0, 90), 99, 0)).toMatch(/another try of its batch/);
    expect(whyText(n(9, 1, false, 0, 90, { label: 'A near try (screened only)' }), 99, 0)).toMatch(/screened/);
  });
});
