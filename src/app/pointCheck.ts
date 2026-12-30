/**
 * Round 25, Z3: the check under the wizard's points (what the points give, and what disagrees with them). The values
 * a person can hold up against the car or a drawing (the arm lengths, KPI, caster, scrub radius, the roll center…),
 * then what looks wrong: a linkage that doesn't solve or locks within the travel, the ball joints the wrong way up, an
 * arm with no axis, a joint inside the wheel's face or outside the rim, and — measured on the car — a hub height that
 * doesn't fit the tire's size from the tires step.
 */
import { DoubleWishbone, isBeam, type SuspensionKind } from '../core/suspension/doubleWishbone';
import { characteristics } from '../core/suspension/characteristics';
import { armMetrics } from '../core/suspension/armGeometry';
import { toGeometry, activePointKeys, layoutOf, type EditableGeometry, type PointKey } from './store';
import { pointLabel } from './components';
import type { CarRef } from './measureFrame';

export interface CheckValue { label: string; value: number; unit: 'mm' | 'deg' }
export interface CheckIssue { level: 'error' | 'warn' | 'note'; text: string; points?: PointKey[] }
export interface PointCheck { values: CheckValue[]; issues: CheckIssue[] }

const deg = (r: number) => (r * 180) / Math.PI;
const r1 = (v: number) => Math.round(v * 10) / 10;

/**
 * `travel`: the droop and bump the corner should reach (mm); `measured`: on the car, the axle's references (the hub
 * height is then held against the tire's size).
 */
export function checkPoints(geom: EditableGeometry, travel: { droop: number; bump: number }, measured?: CarRef): PointCheck {
  const kind: SuspensionKind = geom.kind ?? 'doubleWishbone';
  const keys = activePointKeys(kind, layoutOf(geom), geom.steerMechanism, geom.steeredAxle, geom.second);
  const name = (k: PointKey) => pointLabel(k, kind, layoutOf(geom));
  const P = (k: PointKey) => ({ x: geom.points[k][0].value, y: geom.points[k][1].value, z: geom.points[k][2].value });
  const issues: CheckIssue[] = [];
  const values: CheckValue[] = [];
  let corner: DoubleWishbone;
  let g: ReturnType<typeof toGeometry>;
  try {
    g = toGeometry(geom);
    corner = new DoubleWishbone(g);
    const state = corner.solve({ travel: 0, rack: 0 });
    const c = characteristics(state);
    values.push(
      { label: 'Camber', value: deg(c.camber), unit: 'deg' }, { label: 'Toe', value: deg(c.toe), unit: 'deg' },
      { label: 'KPI', value: deg(c.kpi), unit: 'deg' }, { label: 'Caster', value: deg(c.caster), unit: 'deg' },
      { label: 'Scrub radius', value: c.scrubRadius, unit: 'mm' }, { label: 'Mechanical trail', value: c.mechanicalTrail, unit: 'mm' },
      { label: 'Half track (contact)', value: c.halfTrack, unit: 'mm' },
      ...(c.rollCenterHeight !== null ? [{ label: 'Roll center height', value: c.rollCenterHeight, unit: 'mm' as const }] : []),
    );
    if (Math.abs(deg(c.kpi)) > 20) issues.push({ level: 'note', text: `KPI ${r1(deg(c.kpi))}° is unusual (most cars 5–16°): check the ball joints' X.` });
    if (deg(c.caster) < -3 || deg(c.caster) > 12) issues.push({ level: 'note', text: `Caster ${r1(deg(c.caster))}° is unusual (most cars 0–8°): check the ball joints' Z.` });
    if (Number.isFinite(c.scrubRadius) && Math.abs(c.scrubRadius) > 80) issues.push({ level: 'note', text: `A scrub radius of ${r1(c.scrubRadius)} mm is unusual: check the ball joints' X and the wheel offset.` });
  } catch (e) {
    issues.push({ level: 'error', text: `These points don't solve at the design position: ${e instanceof Error ? e.message : String(e)}` });
    return { values, issues };
  }
  // The arms a person can measure (as Hardpoints' known dimensions).
  if (!isBeam(kind)) {
    const arms = kind === 'doubleWishbone' ? (['uca', 'lca'] as const) : kind === 'macpherson' || kind === 'singleArm' ? (['lca'] as const) : [];
    values.unshift(...arms.map((arm): CheckValue => ({ label: arm === 'uca' ? 'Upper arm length' : 'Lower arm length', value: armMetrics(g[arm]).length, unit: 'mm' })));
  }
  // Through the travel.
  for (const [t, what] of [[travel.bump, 'bump'], [-travel.droop, 'droop']] as const) {
    if (!t) continue;
    try { corner.solve({ travel: t, rack: 0 }); } catch { issues.push({ level: 'warn', text: `The linkage doesn't reach ${Math.abs(t)} mm of ${what}: it locks (or a link turns over) before that.` }); }
  }
  const has = (k: PointKey) => keys.includes(k);
  // The ball joints the right way up.
  if ((kind === 'doubleWishbone' || kind === 'multilink') && has('ucaOut') && has('lcaOut') && P('ucaOut').y <= P('lcaOut').y) {
    issues.push({ level: 'warn', text: `The ${name('ucaOut').toLowerCase()} is not above the ${name('lcaOut').toLowerCase()} (Y ${r1(P('ucaOut').y)} vs ${r1(P('lcaOut').y)}): check their Y.`, points: ['ucaOut', 'lcaOut'] });
  }
  if (kind === 'macpherson' && P('dmpChassis').y <= P('lcaOut').y) {
    issues.push({ level: 'warn', text: 'The strut top mount is not above the lower ball joint: check their Y.', points: ['dmpChassis', 'lcaOut'] });
  }
  // An arm's two frame pivots at one point has no axis to turn about.
  if (kind === 'doubleWishbone' || kind === 'macpherson' || kind === 'singleArm') {
    for (const [a, b] of [['ucaFwd', 'ucaAft'], ['lcaFwd', 'lcaAft']] as const) {
      if (!has(a) || !has(b)) continue;
      const pa = P(a), pb = P(b);
      if (Math.hypot(pa.x - pb.x, pa.y - pb.y, pa.z - pb.z) < 1) issues.push({ level: 'warn', text: `${name(a)} and ${name(b)} are at the same point: the arm has no axis to pivot on.`, points: [a, b] });
    }
  }
  // Joints at the wheel: not outboard of the hub's face, not outside the rim.
  if (!isBeam(kind) && kind !== 'custom' && kind !== 'twistBeam') {
    const hub = P('wheelCenter');
    const s = geom.scalars;
    const tireCenterX = Math.abs(g.wheel.center.x);
    const rimIn = s.rimDiameter.value / 2 - 15;
    const inner = tireCenterX - s.rimWidth.value / 2;
    for (const k of ['ucaOut', 'lcaOut', 'ucaOut2', 'lcaOut2', 'trOuter'] as PointKey[]) {
      if (!has(k)) continue;
      const p = P(k);
      if (p.x > hub.x + 5) issues.push({ level: 'warn', text: `The ${name(k).toLowerCase()} is outboard of the hub's mounting face (X ${r1(p.x)} vs the hub's ${r1(hub.x)}): it would be in the wheel's face.`, points: [k] });
      else if (p.x > inner && s.rimDiameter.value > 0) {
        const r = Math.hypot(p.y - hub.y, p.z - hub.z);
        if (r > rimIn) issues.push({ level: 'warn', text: `The ${name(k).toLowerCase()} is ${r1(r)} mm from the hub's axis, inside the wheel's width: outside the rim's barrel (about ${r1(rimIn)} mm inside).`, points: [k] });
      }
    }
  }
  // Measured on the car: the hub's height above the ground against the tire's size (tires step).
  if (measured) {
    const D = geom.scalars.tireDiameter.value;
    const above = P('wheelCenter').y + measured.frameH;
    if (D > 0 && (above > D / 2 + 10 || above < D / 2 - 40)) {
      issues.push({ level: 'warn', text: `Measured this way the hub is ${r1(above)} mm above the ground, but the tire's radius is ${r1(D / 2)} mm (a loaded tire a little less): check the hub's Y, the frame bottom's height or the tire size.`, points: ['wheelCenter'] });
    }
  }
  return { values, issues };
}
