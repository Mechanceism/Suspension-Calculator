/**
 * Round 9, K4: measured key dimensions — any two-point dimension from the Measure tool (or a held one) added to the
 * Key dimensions page. Known = held (the held-dimension enforcer keeps it); Find it for me = kept within lo–hi by the
 * optimizers (it doesn't drive points); Not sure = only shown. They live in `s.dimensions` with `key: true`.
 */
import type { CornerId } from '../core/vehicle/vehicle';
import { useApp, mergedCorners, isHeld, layoutOf, type AppState, type HeldDimension, type PointKey } from './store';
import { pointAxisLocked } from './locks';
import { dimensionNow, keyDimSpan, resolveActive } from './heldDimensions';
import { vec3 } from '../core/math/vec3';
import { withDelta, withDistance, withViewAngle } from '../core/math/dimension';

export type MeasuredChoice = 'known' | 'find' | 'unsure';

/** The design a dimension belongs to (the working fields when it is the active one). */
const geomOf = (s: AppState, root: CornerId) => mergedCorners(s)[root].geom;

/** The measured key dimensions, in the order they were added. */
export const keyMeasures = (s: AppState) => s.dimensions.filter((d) => d.key);

export const measuredChoice = (d: HeldDimension): MeasuredChoice => (d.role === 'find' ? 'find' : d.role === 'watch' ? 'unsure' : 'known');

/** Its value in the design now (at its travel; null = can't be evaluated). */
export const measuredNow = (s: AppState, d: HeldDimension) => dimensionNow(geomOf(s, d.root), d);

/** Known (held at its value now) / Find it for me (a range around now, unless it has one) / Not sure. */
export function setMeasuredChoice(id: string, choice: MeasuredChoice): void {
  const s = useApp.getState();
  const d = s.dimensions.find((x) => x.id === id);
  if (!d) return;
  const now = measuredNow(s, d);
  if (choice === 'known') { s.updateDimension(id, { role: undefined, ...(now !== null ? { value: Number(now.toFixed(4)) } : {}) }); return; }
  if (choice === 'unsure') { s.updateDimension(id, { role: 'watch' }); return; }
  const span = keyDimSpan(d.measure), v = now ?? d.value;
  const range = d.lo !== undefined && d.hi !== undefined ? {} : { lo: Number((v - span).toFixed(2)), hi: Number((v + span).toFixed(2)) };
  s.updateDimension(id, { role: 'find', ...range });
}

/** A Find range bound. */
export function setMeasuredBound(id: string, which: 'lo' | 'hi', v: number): void {
  if (!Number.isFinite(v)) return;
  useApp.getState().updateDimension(id, { [which]: v });
}

/**
 * Type a value: the points move to it (the second point first, then the first; locked axes and the other held
 * dimensions stay; setDesignPoints rounds to 0.01 mm). A Known one is held at the new value. False when it can't be reached.
 */
export function setMeasuredValue(id: string, v: number): boolean {
  if (!Number.isFinite(v)) return false;
  let s = useApp.getState();
  const d = s.dimensions.find((x) => x.id === id);
  if (!d) return false;
  if (isHeld(d)) { s.updateDimension(id, { value: v }); s = useApp.getState(); }
  const geom = geomOf(s, d.root);
  const now = dimensionNow(geom, d);
  if (now !== null && Math.abs(now - v) < 1e-3) return true; // (the enforcer already moved it)
  const locked = (k: PointKey, ax: 0 | 1 | 2) => pointAxisLocked(s.locks, d.root, k, ax, geom.damperArm, geom.kind, layoutOf(geom), geom.steerMechanism, geom.steeredAxle, geom.second);
  const target: HeldDimension = { ...d, role: undefined, value: v };
  const others = s.dimensions.filter((x) => x.root === d.root && isHeld(x) && x.id !== id);
  // At ride height (or a part dimension) with no other held dimension on the point: the exact move, as the
  // Measure tool does it.
  if (!d.travel) {
    const at = (k: PointKey) => vec3(...(geom.points[k].map((f) => f.value) as [number, number, number]));
    const A = at(d.a), B = at(d.b);
    for (const [mover, k] of [['b', d.b], ['a', d.a]] as const) {
      if (others.some((x) => x.a === k || x.b === k)) continue;
      const next = d.measure === 'distance' ? withDistance(A, B, v, mover)
        : d.measure === 'dx' || d.measure === 'dy' || d.measure === 'dz' ? withDelta(A, B, d.measure === 'dx' ? 0 : d.measure === 'dy' ? 1 : 2, v, mover)
          : withViewAngle(A, B, d.measure, v, mover);
      if (!next) continue;
      const was = mover === 'a' ? A : B;
      const updates = ([0, 1, 2] as const).filter((ax) => Math.abs([next.x, next.y, next.z][ax]! - [was.x, was.y, was.z][ax]!) > 1e-9)
        .map((ax) => ({ key: k, axis: ax, value: [next.x, next.y, next.z][ax]! }));
      if (updates.some((u) => locked(k, u.axis))) continue;
      s.setDesignPoints(d.root, updates);
      return true;
    }
  }
  // Otherwise solve for one point at a time, keeping the other held dimensions.
  for (const mover of [d.b, d.a]) {
    const r = resolveActive(geom, [target, ...others], (k, ax) => k !== mover || locked(k, ax));
    if (r.violated.includes(id)) continue;
    const updates = (Object.keys(r.geom.points) as PointKey[]).flatMap((k) => ([0, 1, 2] as const)
      .filter((ax) => r.geom.points[k][ax].value !== geom.points[k][ax].value)
      .map((ax) => ({ key: k, axis: ax, value: r.geom.points[k][ax].value })));
    s.setDesignPoints(d.root, updates);
    return true;
  }
  s.notify(`Couldn't reach that value by moving either point (locked axes or other held dimensions).`, 'warn');
  return false;
}

/** Take it off the Key dimensions page: a held one stays held (Locks), the others are dropped. */
export function removeMeasured(id: string): void {
  const s = useApp.getState();
  const d = s.dimensions.find((x) => x.id === id);
  if (!d) return;
  if (isHeld(d)) s.updateDimension(id, { key: undefined });
  else s.removeDimension(id);
}

/** Add a dimension between two joints as a key dimension (Find it for me, ± a span around now). */
export function addMeasured(root: CornerId, a: PointKey, b: PointKey, measure: HeldDimension['measure'], travel: number | null = 0): string | null {
  const s = useApp.getState();
  const same = (x: HeldDimension) => x.root === root && x.measure === measure && ((x.a === a && x.b === b) || (x.a === b && x.b === a));
  const old = s.dimensions.find(same);
  if (old) { if (!old.key) s.updateDimension(old.id, { key: true }); return old.id; }
  const probe: HeldDimension = { id: '__probe', root, a, b, measure, value: 0, travel };
  const v = dimensionNow(geomOf(s, root), probe);
  if (v === null) return null;
  const span = keyDimSpan(measure);
  s.holdDimension({ root, a, b, measure, value: v, travel, role: 'find', key: true, lo: Number((v - span).toFixed(2)), hi: Number((v + span).toFixed(2)) });
  return useApp.getState().dimensions.find(same)?.id ?? null;
}
