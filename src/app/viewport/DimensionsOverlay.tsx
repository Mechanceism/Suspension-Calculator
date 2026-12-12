/**
 * Held dimensions drawn in the corner view: a dashed line between the two points (at their current,
 * moving positions) with the held value. Amber = met, red = not met. Values held at ride height or a
 * travel position show where they apply. Round 9, K4: measured key dimensions to Find are blue with their
 * range (red when the design is outside it); Not sure ones are grey with the value now.
 */
import { useMemo } from 'react';
import { lerp } from '../../core/math/vec3';
import { isAngleMeasure } from '../../core/suspension/dimensions';
import { useApp, rootOf } from '../store';
import { anchorPosition } from '../anchors';
import { MEASURE_LABELS, dimensionNow, outsideRange } from '../heldDimensions';
import type { Current } from '../useModel';
import { useDisplay } from '../units';
import { SafeHtml as Html } from './SafeHtml';
import { Seg } from './primitives';

export function DimensionsOverlay({ cur }: { cur: Current }) {
  const root = useApp((s) => rootOf(s.activeCorner, s.links));
  const dims = useApp((s) => s.dimensions);
  const violations = useApp((s) => s.dimViolations);
  const startMeasure = useApp((s) => s.startMeasure);
  const geom = useApp((s) => s.geom);
  const disp = useDisplay();
  const mine = useMemo(() => dims.filter((d) => d.root === root), [dims, root]);
  // (Design values of the Find / Not sure ones; held ones show their held value.)
  const nowOf = useMemo(() => new Map(mine.filter((d) => d.role).map((d) => [d.id, dimensionNow(geom, d)])), [mine, geom]);
  if (!mine.length) return null;
  const fmtV = (d: { measure: (typeof dims)[number]['measure'] }, v: number) => (isAngleMeasure(d.measure) ? `${v.toFixed(2)}°` : disp.format(v, 'mm', 1));
  return (
    <group>
      {mine.map((d) => {
        const a = anchorPosition(d.a, cur);
        const b = anchorPosition(d.b, cur);
        if (!a || !b) return null;
        const now = d.role ? nowOf.get(d.id) ?? null : null;
        const bad = d.role ? outsideRange(d, now) : violations.includes(d.id);
        const color = bad ? '#ff5c5c' : d.role === 'find' ? '#4ea8ff' : d.role === 'watch' ? '#9aa0a6' : '#ffd60a';
        const mid = lerp(a, b, 0.5);
        const value = d.role ? (now === null ? '—' : fmtV(d, now)) : fmtV(d, d.value);
        const range = d.role === 'find' && d.lo !== undefined && d.hi !== undefined
          ? ` (${fmtV(d, Math.min(d.lo, d.hi))} – ${fmtV(d, Math.max(d.lo, d.hi))})` : d.role === 'watch' ? ' ?' : '';
        const where = d.travel === null ? '' : d.travel === 0 ? ' @ride' : ` @${d.travel}`;
        const what = d.role === 'find' ? `Key dimension to find: ${MEASURE_LABELS[d.measure]} kept within${range}${bad ? ' — NOW OUTSIDE' : ''}`
          : d.role === 'watch' ? `Key dimension (not sure): ${MEASURE_LABELS[d.measure]}`
            : `Held ${MEASURE_LABELS[d.measure]}${d.travel === null ? ' (permanent)' : d.travel === 0 ? ' at ride height' : ` at ${disp.local(`${d.travel} mm`)} travel`}${bad ? ' — NOT MET' : ''}`;
        return (
          <group key={d.id}>
            <Seg a={a} b={b} color={color} width={1.5} dashed />
            <Html position={[mid.x, mid.y, mid.z]} style={{ pointerEvents: 'auto' }}>
              <button className={`dim-label${bad ? ' bad' : ''}${d.role ? ` kd-${d.role}` : ''}`} onClick={() => startMeasure([d.a, d.b])}
                title={`${what}. Click to edit.`}>
                {d.role ? '★' : '🔒'} {d.measure === 'distance' ? '' : `${MEASURE_LABELS[d.measure]} `}{value}{range}{where}
              </button>
            </Html>
          </group>
        );
      })}
    </group>
  );
}
