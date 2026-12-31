/**
 * The contact patch's drawing: one closed loop per tire (a dually has two, with the road showing between them).
 */
import type { Vec3 } from '../../core/math/vec3';

/** A loop's cross lines (front and back edge at each place along the axle), and the loop itself, closed. */
export interface PatchLoop { rungs: [Vec3, Vec3][]; loop: Vec3[] }

/** `outline`: the front edge along the axle, the back edge the other way, and its first point again (contactPatch). */
export function patchLoops(outline: Vec3[]): PatchLoop[] {
  const n = (outline.length - 1) / 2;
  const rungs = Array.from({ length: n }, (_, i): [Vec3, Vec3] => [outline[i]!, outline[2 * n - 1 - i]!]);
  const wide = rungs.map(([a, b]) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) > 1e-3);
  const out: PatchLoop[] = [];
  for (let i = 0; i < n; i++) {
    if (!wide[i]) continue;
    let j = i;
    while (j + 1 < n && wide[j + 1]) j++;
    // (With the narrow end on each side, so it closes to a point.)
    const r = rungs.slice(Math.max(0, i - 1), Math.min(n, j + 2));
    out.push({ rungs: r, loop: [...r.map((x) => x[0]), ...r.map((x) => x[1]).reverse(), r[0]![0]] });
    i = j;
  }
  return out;
}
