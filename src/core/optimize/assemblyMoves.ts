/**
 * Round 14, P12 (the user: "move parts as an assembly vs as individual parts … adjusting camber, caster, kingpin angle,
 * ride height … as groups and then move to small changes … leave it as an optimizer choice: by point, assembly, both").
 * Directions over the free coordinates that move several points together: an assembly moved rigidly (the upright, an
 * arm's inner pivots, the tie rod, the damper), and twists that turn one angle (caster, kingpin inclination, an arm's
 * side-view angle). The driving search draws some of its tries along them (`assemblyCandidates`).
 */
import { gaussian } from './driveSearch';

/** A free coordinate: the corner design it belongs to, the point, the axis (0 across the car, 1 up, 2 forward). */
export interface MoveVar { root: string; point: string; axis?: number }
/** A direction: 1 mm (or −1) on each coordinate it moves, 0 elsewhere. */
export interface AssemblyMove { name: string; d: number[] }

const AXIS_NAME = ['in / out', 'up / down', 'fore / aft'];
/** Assemblies moved rigidly (the points of each that are free; at least two). */
const RIGID: { name: string; points: string[] }[] = [
  { name: 'upright', points: ['ucaOut', 'lcaOut', 'trOuter', 'wheelCenter'] },
  { name: 'upper arm (inner pivots)', points: ['ucaFwd', 'ucaAft'] },
  { name: 'lower arm (inner pivots)', points: ['lcaFwd', 'lcaAft'] },
  { name: 'tie rod', points: ['trInner', 'trOuter'] },
  { name: 'damper', points: ['damperChassis', 'damperArm'] },
];
/** Twists: two points moved opposite ways along one axis (both free). */
const TWIST: { name: string; axis: number; plus: string; minus: string }[] = [
  { name: 'caster', axis: 2, plus: 'lcaOut', minus: 'ucaOut' },
  { name: 'kingpin inclination', axis: 0, plus: 'lcaOut', minus: 'ucaOut' },
  { name: 'upper arm side-view angle', axis: 1, plus: 'ucaFwd', minus: 'ucaAft' },
  { name: 'lower arm side-view angle', axis: 1, plus: 'lcaFwd', minus: 'lcaAft' },
];

/** The moves the free coordinates allow; with designs for more than one axle, named "front" / "rear". */
export function assemblyMoves(vars: MoveVar[], free: (i: number) => boolean = () => true): AssemblyMove[] {
  const roots = [...new Set(vars.map((v) => v.root))];
  const idx = (root: string, point: string, axis: number) => vars.findIndex((v, i) => v.root === root && v.point === point && v.axis === axis && free(i));
  const label = (root: string) => (roots.length > 1 ? `${root.startsWith('F') ? 'front' : root.startsWith('R') ? 'rear' : root} ` : '');
  const out: AssemblyMove[] = [];
  for (const root of roots) {
    for (const g of RIGID) for (let a = 0; a < 3; a++) {
      const at = g.points.map((p) => idx(root, p, a)).filter((i) => i >= 0);
      if (at.length < 2) continue;
      const d = vars.map(() => 0);
      for (const i of at) d[i] = 1;
      out.push({ name: `${label(root)}${g.name} ${AXIS_NAME[a]}`, d });
    }
    for (const t of TWIST) {
      const p = idx(root, t.plus, t.axis), m = idx(root, t.minus, t.axis);
      if (p < 0 || m < 0) continue;
      const d = vars.map(() => 0);
      d[p] = 1; d[m] = -1;
      out.push({ name: `${label(root)}${t.name}`, d });
    }
  }
  return out;
}

/**
 * `count` designs around x along the moves, in mirrored pairs: each try mostly one move (each with probability
 * 1 ÷ moves, at least one: a move's own effect isn't hidden by another's), each by sigma × its coordinates' mean scale × a normal draw; clamped to [lo, hi],
 * drawn again when `ok` turns one down or it doesn't move. `names`: the moves of each try.
 */
export function assemblyCandidates(
  x: number[], lo: number[], hi: number[], scale: number[], moves: AssemblyMove[], sigma: number, count: number,
  { rand = Math.random, ok = () => true, maxDraws = count * 10 }: { rand?: () => number; ok?: (x: number[]) => boolean; maxDraws?: number } = {},
): { cands: number[][]; names: string[][] } {
  const cands: number[][] = [], names: string[][] = [];
  if (!moves.length || count < 1) return { cands, names };
  const p = Math.min(1, 1 / moves.length);
  const span = moves.map((m) => { const at = m.d.map((v, i) => (v ? scale[i]! : NaN)).filter(Number.isFinite); return at.reduce((a, b) => a + b, 0) / Math.max(at.length, 1); });
  const clamp = (v: number, i: number) => Math.min(hi[i]!, Math.max(lo[i]!, v));
  let draws = 0;
  while (cands.length < count && draws < maxDraws) {
    draws++;
    let picked = moves.map((_, j) => j).filter(() => rand() < p);
    if (!picked.length) picked = [Math.floor(rand() * moves.length) % moves.length];
    const step = x.map(() => 0);
    for (const j of picked) { const s = sigma * span[j]! * gaussian(rand); moves[j]!.d.forEach((v, i) => { step[i] += v * s; }); }
    for (const sign of [1, -1]) {
      if (cands.length >= count) break;
      const c = x.map((v, i) => clamp(v + sign * step[i]!, i));
      if (c.some((v, i) => Math.abs(v - x[i]!) > 1e-9) && ok(c)) { cands.push(c); names.push(picked.map((j) => moves[j]!.name)); }
    }
  }
  return { cands, names };
}
