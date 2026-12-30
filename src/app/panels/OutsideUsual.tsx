/**
 * Round 39, O5: no limit is on by itself, so a run may leave a characteristic where few would build it. Under a result: the
 * ones outside their usual range, each with a button that adds that range as a limit for the next run.
 */
import { useEffect, useState } from 'react';
import { boundValues, evaluateVehicle, type VehicleProblem, type VehicleReport } from '../../core/optimize/vehicle';
import { goalValue, sampleCorner, type CornerProblem } from '../../core/optimize/corner';
import type { DoubleWishboneGeometry } from '../../core/suspension/doubleWishbone';
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';
import { rootOf, useApp } from '../store';
import { cornerKindOf, isScoped, type ListKind } from '../goalList';
import { addUsual, carLimitsOf, cornerLimitsOf, limitMeta, newLimit, pastUsual, USUAL_KINDS } from '../limitList';
import { fmt } from './FieldRows';

export interface Outside { kind: ListKind; root: CornerId | null; value: number; side: 'min' | 'max'; end: number }
const usual = () => USUAL_KINDS.map((k) => newLimit(k));
const past = (kind: ListKind, root: CornerId | null, value: number | null): Outside[] => { const p = pastUsual(kind, value); return p ? [{ kind, root, value: value!, ...p }] : []; };

/** A car's characteristics outside their usual range. */
export function outsideOfCar(problem: VehicleProblem, geometries: VehicleReport['geometries']): Outside[] {
  const { designGoals: _d, ...rest } = problem;
  const p: VehicleProblem = { ...rest, goals: [], bounds: carLimitsOf(usual()) };
  const e = evaluateVehicle(p, geometries);
  return e ? boundValues(p, e).flatMap((v) => past(v.kind as ListKind, v.root, v.value)) : [];
}
/** One design's. */
export function outsideOfCorner(problem: CornerProblem, geometry: DoubleWishboneGeometry, steered: boolean): Outside[] {
  const kinds = cornerLimitsOf(usual(), 'FL', (id) => id).filter((b) => steered || !['kpi', 'caster', 'scrubRadius', 'trail'].includes(b.kind)).map((b) => b.kind as ListKind);
  const s = sampleCorner(geometry, { droop: problem.droop, bump: problem.bump, samples: problem.samples, goals: kinds.map((k) => ({ kind: cornerKindOf(k)!, target: 0, weight: 1 })) });
  return s ? kinds.flatMap((k) => past(k, null, goalValue(cornerKindOf(k)!, s, 0))) : [];
}

/** The list (worked out after the paint: a car takes a moment). `root`: the one design it is about, for the Corner optimizer. */
export function OutsideUsual({ find, of, root }: { find: () => Outside[]; /** Looked at again when this changes. */ of: unknown; root?: CornerId }) {
  const [list, setList] = useState<Outside[]>([]);
  const limits = useApp((s) => s.vehicleOptimizer.limits);
  const links = useApp((s) => s.links);
  const update = useApp((s) => s.updateVehicleOptimizer);
  useEffect(() => {
    setList([]);
    const t = setTimeout(() => { try { setList(find()); } catch { /* the design can't be put together */ } }, 30);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [of]);
  if (!list.length) return null;
  return (
    <div className="outside-usual">
      <p className="hint">Outside the usual range (no limit was on for it, or it started there):</p>
      <ul>
        {list.map((o) => {
          const m = limitMeta(o.kind), r = o.root ?? root;
          const corners = r && isScoped(o.kind) ? CORNER_IDS.filter((id) => rootOf(id, links) === r) : undefined;
          const on = limits.some((l) => l.on && l.kind === o.kind && l[o.side] && (!corners || !l.corners?.length || corners.some((c) => l.corners!.includes(c))));
          return (
            <li key={`${o.kind}.${o.root}`} className="small-text">
              <span className="warn-text">⚠ {m.short}{r && corners ? ` (${corners.join(', ')})` : ''} {fmt(o.value, 2)} {m.unit}</span>, usually {o.side === 'max' ? 'at most' : 'at least'} {o.end} {m.unit}{' '}
              {on ? <span className="muted">· limit on</span>
                : <button className="chip" onClick={() => update((v) => ({ ...v, limits: addUsual(v.limits, o.kind, corners) }))} title="Turn on a limit with the usual range for these corners. A value already past it is held to no worse than it is.">Add as a limit</button>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
