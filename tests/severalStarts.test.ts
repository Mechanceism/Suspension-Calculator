/** Round 48, C2: several starts at once — their trees joined to the page's (src/app/severalStarts.ts). */
import { describe, expect, it } from 'vitest';
import { joinTrees, isStartFrame } from '../src/app/severalStarts';
import type { TryNode } from '../src/app/testOptimize';

const node = (id: number, parent: number | null, kept: boolean, kind: TryNode['kind'] = 'near', score = 100 - id): TryNode =>
  ({ id, parent, start: 0, round: 1, kind, label: `#${id}`, score, lap: 13, fails: 0, kept, t: id });

describe('several starts', () => {
  it('each start’s tries hang from the page’s start, with ids of their own and their start marked', () => {
    const mine = [node(0, null, true, 'start', 130), node(1, 0, true), node(2, 0, false)];
    const theirs = [node(0, null, true, 'start', 130), node(1, 0, false), node(2, 0, true), node(3, 2, true)];
    const j = joinTrees(mine, [{ index: 1, tree: theirs }, { index: 2, tree: [node(0, null, true, 'start', 130), node(1, 0, true)] }]);
    // The page's own first, untouched.
    expect(j.slice(0, 3)).toEqual(mine);
    // Their own starts left out (the same design as the page's): 3 + 2 of theirs.
    expect(j.length).toBe(3 + 3 + 1);
    const s1 = j.filter((n) => n.start === 1);
    expect(s1.map((n) => n.id)).toEqual([3, 4, 5]);
    expect(s1.map((n) => n.parent)).toEqual([0, 0, 4]);
    expect(s1.map((n) => n.kept)).toEqual([false, true, true]);
    const s2 = j.filter((n) => n.start === 2);
    expect(s2.map((n) => [n.id, n.parent])).toEqual([[6, 0]]);
    // Every id once; every parent a node of the tree.
    expect(new Set(j.map((n) => n.id)).size).toBe(j.length);
    expect(j.every((n) => n.parent === null || j.some((m) => m.id === n.parent))).toBe(true);
  });

  it('a start that sent no tree adds nothing; this page isn’t a start', () => {
    const mine = [node(0, null, true, 'start')];
    expect(joinTrees(mine, [{ index: 1, tree: [] }])).toEqual(mine);
    expect(isStartFrame()).toBe(false);
  });
});
