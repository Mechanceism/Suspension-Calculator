/**
 * Round 25, Z1: the setup wizard's points page (the user: "Enter hardpoints inside the setup wizard"). The points of
 * each design, an axle at a time (left and right mirror images: the left entered, the right following; a corner
 * unlinked its own page), grouped by part, each with where to measure it. The point being typed lights up in the
 * 3D view beside the wizard (the wizard moves to the side on this page, so the view can be turned meanwhile).
 */
import { useEffect, useMemo } from 'react';
import { checkPoints } from '../pointCheck';
import { Val } from './UnitText';
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';
import type { SuspensionKind } from '../../core/suspension/doubleWishbone';
import { SUSPENSION_LABELS } from '../../core/suspension/doubleWishbone';
import { useApp, mergedCorners, layoutOf, rootOf, activePointKeys, forCorner, POINT_NAMES, type PointKey, type CornerLinks } from '../store';
import { pointLabel } from '../components';
import { lockKeys, pointAxisLocked, pointRoots } from '../locks';
import { ValueInput, LockButton } from './ValueInput';
import { UnitLabel } from './UnitText';
import { switchWorkspace } from '../viewport/SafeHtml';
import { goToPointTable } from './Hardpoints';
import { MeasureFromPanel } from './MeasureFrom';
import { openCsvDialog } from './HardpointCsvDialog';
import { columns, fromShown, type Column } from '../measureFrame';
import { parseValue } from '../../core/units/units';

/** Every design the wizard asks the points of, front first (one per linked group). */
export { pointRoots };

/** A design's page name: the corners it sets ("Front", "Front left", "Front and rear"…). */
export function rootTitle(root: CornerId, links: CornerLinks): string {
  const cs = CORNER_IDS.filter((c) => rootOf(c, links) === root);
  const axles = [...new Set(cs.map((c) => c[0]))];
  if (axles.length === 2) return cs.length === 4 ? 'Front and rear' : `${cs.join(', ')}`;
  const axle = axles[0] === 'F' ? 'Front' : 'Rear';
  return cs.length === 2 ? axle : `${axle} ${cs[0]![1] === 'L' ? 'left' : 'right'}`;
}

/** What a design's page says it also sets ("the right mirrors it", "the rear the same"). */
function followers(root: CornerId, links: CornerLinks): string {
  const cs = CORNER_IDS.filter((c) => c !== root && rootOf(c, links) === root);
  return cs.length ? `${cs.join(', ')} follow${cs.length === 1 ? 's' : ''} it${cs.some((c) => c[1] !== root[1]) ? ' (the other side mirrored)' : ''}` : '';
}

interface Group { title: string; keys: PointKey[] }
const ORDER: { id: string; keys: PointKey[] }[] = [
  { id: 'upper', keys: ['ucaFwd', 'ucaAft', 'ucaOut', 'ucaOut2'] },
  { id: 'lower', keys: ['lcaFwd', 'lcaAft', 'lcaOut', 'lcaOut2'] },
  { id: 'steer', keys: ['trInner', 'trOuter', 'strPiv1', 'strPiv2', 'pitEnd', 'idlPiv1', 'idlPiv2', 'idlEnd'] },
  { id: 'spring', keys: ['dmpChassis', 'dmpArm', 'rkrPiv1', 'rkrPiv2', 'prArm', 'prRkr', 'secChassis', 'secArm'] },
  { id: 'locate', keys: ['phChs', 'phAxle'] },
  { id: 'wheel', keys: ['wheelCenter'] },
];
const BEAMS: SuspensionKind[] = ['beam4', 'beam3', 'beamWatts', 'beamLeaf'];
function groupTitle(id: string, kind: SuspensionKind, steeredAxle: boolean): string {
  const beam = BEAMS.includes(kind);
  switch (id) {
    case 'upper': return kind === 'multilink' ? 'Upper links' : beam ? (steeredAxle ? 'Upper link and kingpin' : 'Upper link') : kind === 'rigid' || kind === 'singleArm' ? 'Kingpin' : 'Upper arm';
    case 'lower': return kind === 'multilink' ? 'Lower links' : kind === 'beamLeaf' ? 'Leaf spring' : beam ? 'Lower links' : kind === 'singleArm' ? 'Arm' : kind === 'twistBeam' ? 'Trailing arm and beam' : kind === 'rigid' ? 'Kingpin' : 'Lower arm';
    case 'steer': return 'Steering';
    case 'spring': return kind === 'macpherson' ? 'Strut' : 'Spring and damper';
    case 'locate': return kind === 'beamWatts' ? "Watt's linkage" : 'Panhard rod';
    default: return 'Wheel';
  }
}

/** A design's points grouped by part, in the order a person works round the corner (the kingpin points of a single arm with the arm). */
export function pointGroups(kind: SuspensionKind, keys: PointKey[], steeredAxle = false): Group[] {
  const groups: Group[] = [];
  const used = new Set<PointKey>();
  for (const g of ORDER) {
    let ks = g.keys.filter((k) => keys.includes(k));
    if (kind === 'singleArm' && g.id === 'upper') ks = [];
    if (kind === 'singleArm' && g.id === 'lower') ks = [...ks, ...(keys.includes('ucaOut') ? ['ucaOut' as PointKey] : [])];
    if (kind === 'rigid' && g.id === 'lower') ks = [];
    if (kind === 'rigid' && g.id === 'upper') ks = keys.filter((k) => k === 'ucaOut' || k === 'lcaOut');
    ks = ks.filter((k) => !used.has(k));
    if (!ks.length) continue;
    ks.forEach((k) => used.add(k));
    groups.push({ title: groupTitle(g.id, kind, steeredAxle), keys: ks });
  }
  const rest = keys.filter((k) => !used.has(k));
  if (rest.length) groups.push({ title: 'Other', keys: rest });
  return groups;
}

const PIVOTS: PointKey[] = ['ucaFwd', 'ucaAft', 'lcaFwd', 'lcaAft', 'rkrPiv1', 'rkrPiv2', 'strPiv1', 'strPiv2', 'idlPiv1', 'idlPiv2', 'phChs'];
/** Where on the part to put the tape (the point the tool means). */
export function measureHint(k: PointKey, kind: SuspensionKind): string {
  if (k === 'wheelCenter') return 'The center of the hub’s mounting face, where the back of the wheel sits';
  if (kind === 'twistBeam' && k === 'lcaAft') return 'Where the beam twists (its shear center), on the car’s centerline';
  if (kind === 'beamLeaf' && k === 'lcaOut') return 'The center of the spring pad on the axle';
  if (kind === 'beamLeaf' && (k === 'lcaFwd' || k === 'lcaAft')) return 'The center of the eye’s bolt';
  if (k === 'secChassis' || k === 'secArm') return 'The center of the mount’s bolt or bushing eye';
  if (k === 'dmpChassis' || k === 'dmpArm') return kind === 'macpherson' && k === 'dmpChassis'
    ? 'The center of the top mount’s bearing (where the strut pivots)'
    : 'The center of the mount’s bolt or bushing eye';
  if (k === 'phAxle') return 'The center of the bushing on the axle';
  if (PIVOTS.includes(k)) return 'The center of the bushing or bearing, on its bolt’s axis';
  return 'The center of the ball (the joint’s pivot point)';
}

/** The points page: the design picked (an axle, or a corner of its own), its points by part. */
export function WizardPointsPage({ onTable }: { onTable: () => void }) {
  const links = useApp((s) => s.links);
  const active = useApp((s) => s.activeCorner);
  const geom = useApp((s) => s.geom);
  const locks = useApp((s) => s.locks);
  const setPoint = useApp((s) => s.setPoint);
  const mf = useApp((s) => s.measureFrame);
  const wheelbase = useApp((s) => s.vehicle.wheelbase.value);
  const roots = pointRoots(links);
  const root = rootOf(active, links);
  // The page shows the corner's view (the points light up there).
  useEffect(() => { switchWorkspace('corner'); }, []);
  // Leaving the page: nothing kept lit.
  useEffect(() => () => {
    const sel = useApp.getState().selection;
    if (sel?.kind === 'point') useApp.getState().set('selection', null);
  }, []);
  const kind = geom.kind ?? 'doubleWishbone';
  const keys = activePointKeys(kind, layoutOf(geom), geom.steerMechanism, geom.steeredAxle, geom.second);
  const light = (k: PointKey) => {
    const sel = useApp.getState().selection;
    if (sel?.kind !== 'point' || sel.id !== k) useApp.getState().set('selection', { kind: 'point', id: k });
  };
  const follow = followers(root, links);
  // Z2: the columns as measured (the tool's own frame: as stored, the typed text kept).
  const cols = columns(mf, root, wheelbase);
  const own = !mf || mf.mode === 'tool';
  const shownField = (k: PointKey, c: Column) => (own ? geom.points[k][c.tool] : (() => { const v = c.sign * geom.points[k][c.tool].value + c.offset; return { text: String(Number(v.toFixed(3))), value: v }; })());
  const commit = (k: PointKey, c: Column, t: string) => {
    if (own) { setPoint(k, c.tool, t); return; }
    const r = parseValue(t, 'length');
    if (!r.ok) return;
    const back = fromShown(c, r.value);
    setPoint(k, back.axis, String(Number(back.value.toFixed(4))));
  };
  return (
    <>
      <p>
        The suspension points of each design. Measure from the car or take them from CAD; the point you&apos;re typing lights up in the
        3D view. Coordinates in <UnitLabel unit="mm" /> unless a unit is typed (<code>5in</code>), measured from what you choose below.
      </p>
      {roots.length > 1 && (
        <div className="corner-picker wizard-roots" role="group" aria-label="Design">
          {roots.map((r) => (
            <button key={r} aria-pressed={r === root} className={r === root ? 'on' : ''} onClick={() => useApp.getState().setActiveCorner(r)}
              title={`The points of ${rootTitle(r, links).toLowerCase()}`}>
              {rootTitle(r, links)}
            </button>
          ))}
        </div>
      )}
      <p className="hint">
        <b>{rootTitle(root, links)}</b>: {SUSPENSION_LABELS[kind]}{follow ? `; ${follow}` : ''}.
        {' '}Unlinked corners (Hardpoints → Type, or the type step) get a page each.
      </p>
      <MeasureFromPanel corner={root} />
      {pointGroups(kind, keys, !!geom.steeredAxle).map((g) => (
        <div key={g.title} className="wizard-point-group">
          <h4>{g.title}</h4>
          <table className="hp-table">
            <thead><tr><th>Point</th>{cols.map((c) => <th key={c.label} title={c.label}>{c.label}</th>)}<th /></tr></thead>
            <tbody>
              {g.keys.map((k) => (
                <tr key={k} onFocusCapture={() => light(k)} onMouseEnter={() => light(k)} title={`${forCorner(root, POINT_NAMES[k])}: ${measureHint(k, kind)}`}>
                  <td>
                    {pointLabel(k, kind, layoutOf(geom))}
                    <div className="small-text muted">{measureHint(k, kind)}</div>
                  </td>
                  {cols.map((c, i) => (
                    <td key={i}>
                      <ValueInput field={shownField(k, c)} unit="mm" width={64} onCommit={(t) => commit(k, c, t)}
                        locked={pointAxisLocked(locks, root, k, c.tool, geom.damperArm, geom.kind, layoutOf(geom), geom.steerMechanism, geom.steeredAxle, geom.second)} />
                    </td>
                  ))}
                  <td><LockButton keys={([0, 1, 2] as const).map((a) => lockKeys.point(root, k, a))} title="Lock / unlock X, Y and Z of this point" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      <PointCheckView />
      <p className="hint">Tip: <b>Measure</b> (M) in the view checks a length or an angle against the car. Until you enter them, the sample layout fitted to your sizes is used (<i>Use an estimate</i>).</p>
      <div className="jm-row">
        <button className="chip" onClick={openCsvDialog} title="Every corner's points from a CSV (CAD, a spreadsheet), or out to one, in the frame chosen above">Import / export a CSV…</button>
        <button className="chip" onClick={() => { onTable(); goToPointTable(); }}>Open the full point table (One corner → Hardpoints)</button>
      </div>
    </>
  );
}

/** Z3: what the points give and what disagrees, for the design on the page (worked out as the points change). */
function PointCheckView() {
  const geom = useApp((s) => s.geom);
  const droop = useApp((s) => s.droop);
  const bump = useApp((s) => s.bump);
  const mf = useApp((s) => s.measureFrame);
  const active = useApp((s) => s.activeCorner);
  const measured = mf?.mode === 'car' ? (active.startsWith('F') ? mf.front : mf.rear) : undefined;
  const check = useMemo(() => checkPoints(geom, { droop, bump }, measured), [geom, droop, bump, measured]);
  const light = (ks?: PointKey[]) => { if (ks?.[0]) useApp.getState().set('selection', ks.length === 1 ? { kind: 'point', id: ks[0] } : { kind: 'points', ids: ks }); };
  return (
    <div className="wizard-check">
      <h4>What these points give</h4>
      {check.values.length > 0 && (
        <div className="wizard-check-values">
          {check.values.map((v) => (
            <span key={v.label} className="nowrap"><span className="muted">{v.label}</span> <b>{Number.isFinite(v.value) ? <Val v={v.value} unit={v.unit === 'deg' ? '°' : 'mm'} digits={v.unit === 'deg' ? 2 : 1} /> : '—'}</b></span>
          ))}
        </div>
      )}
      {check.issues.length === 0
        ? <p className="hint ok-text">Nothing looks wrong.</p>
        : (
          <ul className="wizard-check-issues">
            {check.issues.map((i) => (
              <li key={i.text} className={i.level === 'note' ? 'muted' : i.level === 'error' ? 'bad-text' : 'warn-text'}
                onMouseEnter={() => light(i.points)} title={i.points ? 'Lights the points in the view' : undefined}>
                {i.text}
              </li>
            ))}
          </ul>
        )}
      <p className="hint">Hold these up against the car or the drawing: a length or an angle that doesn&apos;t match points to the point that&apos;s off. The Results show the rest.</p>
    </div>
  );
}

/** The lock keys of every design's points (what *My points are entered* locks as the user's values). */
export function pointLockKeys(): string[] {
  const s = useApp.getState();
  const corners = mergedCorners(s);
  return pointRoots(s.links).flatMap((r) => {
    const g = corners[r].geom;
    const ks = activePointKeys(g.kind ?? 'doubleWishbone', layoutOf(g), g.steerMechanism, g.steeredAxle, g.second);
    return ks.flatMap((k) => ([0, 1, 2] as const).map((a) => lockKeys.point(r, k, a)));
  });
}
