import { layoutOf, useApp, forCorner, rootOf, activePointKeys, POINT_NAMES, SCALAR_KEYS, SCALAR_META } from '../store';
import { Hint } from './info';
import { SuspensionTypeRow } from './Inspector';
import { pointLabel } from '../components';
import { lockKeys, pointAxisLocked } from '../locks';
import { PRESET_LAYOUTS } from '../../examples/sampleLayouts';
import { ValueInput, LockButton } from './ValueInput';
import { UnitLabel } from './UnitText';
import { switchWorkspace } from '../viewport/SafeHtml';
import { More, FieldRows, fmt, derivedField } from './FieldRows';
import { LinkageEditor } from './LinkageEditor';
import { SUSPENSION_LABELS, isBeam } from '../../core/suspension/doubleWishbone';
import { toGeometry } from '../store';
import { armMetrics } from '../../core/suspension/armGeometry';

/** The X/Y/Z table's More… (the setup wizard opens it). */
export const POINT_TABLE_ID = 'corner-point-table';

/** One corner → Hardpoints with the point table open and in view. */
export function goToPointTable() {
  switchWorkspace('corner');
  useApp.getState().set('leftTab', 'hardpoints');
  setTimeout(() => {
    const d = document.getElementById(POINT_TABLE_ID) as HTMLDetailsElement | null;
    if (d) { d.open = true; d.scrollIntoView({ block: 'start' }); }
  }, 50);
}

/** "Double wishbone · camber −1.5° · toe 0°". */
export function HardpointsNote() {
  const g = useApp((s) => s.geom);
  return <>{SUSPENSION_LABELS[g.kind ?? 'doubleWishbone']} · camber {fmt(g.scalars.staticCamber.value, 2)}° · toe {fmt(g.scalars.staticToe.value, 2)}°</>;
}

export function Hardpoints() {
  const geom = useApp((s) => s.geom);
  const active = useApp((s) => s.activeCorner);
  const presetId = useApp((s) => s.presetId);
  const loadPreset = useApp((s) => s.loadPreset);
  const setPoint = useApp((s) => s.setPoint);
  const setScalar = useApp((s) => s.setScalar);
  const locks = useApp((s) => s.locks);
  const root = useApp((s) => rootOf(s.activeCorner, s.links));
  const kind = geom.kind ?? 'doubleWishbone';
  return (
    <>
      <SuspensionTypeRow />
      <div className="row">
        <span className="muted">Preset</span>
        <select value={presetId} onChange={(e) => loadPreset(e.target.value)}>
          {presetId === 'custom' && <option value="custom">Custom (edited)</option>}
          {PRESET_LAYOUTS.map((l) => <option key={l.id} value={l.id}>{l.id}: {l.label}</option>)}
        </select>
      </div>
      <table className="hp-table scalars">
        <tbody>
          {SCALAR_KEYS.filter((k) => k === 'staticCamber' || k === 'staticToe').map((k) => (
            <tr key={k} title={forCorner(active, SCALAR_META[k].name)}>
              <td>{SCALAR_META[k].label}</td>
              <td>
                <ValueInput
                  field={geom.scalars[k]} unit={SCALAR_META[k].quantity === 'angle' ? 'deg' : 'mm'}
                  onCommit={(t) => setScalar(k, t)} lockKey={lockKeys.field(root, 'scalar', k)}
                />
              </td>
              <td className="muted"><UnitLabel unit={SCALAR_META[k].quantity === 'angle' ? '°' : 'mm'} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <KnownDimensions />
      <More label="All point coordinates (X / Y / Z)…" id={POINT_TABLE_ID}>
      <Hint>In <UnitLabel unit="mm" /> (Units menu) unless a unit is typed (e.g. <code>5in</code>, <code>1ft 2in</code>). Enter to apply.</Hint>
      <table className="hp-table">
        <thead>
          <tr><th>Point</th><th>X</th><th>Y</th><th>Z</th><th /></tr>
        </thead>
        <tbody>
          {activePointKeys(kind, layoutOf(geom), geom.steerMechanism, geom.steeredAxle, geom.second).map((k) => (
            <tr key={k} title={pointLabel(k, kind, layoutOf(geom))}>
              <td className="mono">{forCorner(active, POINT_NAMES[k])}</td>
              {([0, 1, 2] as const).map((axis) => (
                <td key={axis}>
                  <ValueInput field={geom.points[k][axis]} unit="mm" onCommit={(t) => setPoint(k, axis, t)} locked={pointAxisLocked(locks, root, k, axis, geom.damperArm, geom.kind, layoutOf(geom), geom.steerMechanism, geom.steeredAxle, geom.second)} />
                </td>
              ))}
              <td><LockButton keys={([0, 1, 2] as const).map((a) => lockKeys.point(root, k, a))} title="Lock / unlock X, Y and Z of this point" /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <Hint>Axes: X outboard, Y up (0 = frame bottom), Z forward.</Hint>
      </More>
      <LinkageEditor />
    </>
  );
}

/**
 * The dimensions people usually know (arm lengths), shown before the full coordinate table.
 * Editing one moves the frame pivots, as in the arm's inspector.
 */
function KnownDimensions() {
  const geom = useApp((s) => s.geom);
  const setArmDerived = useApp((s) => s.setArmDerived);
  const root = useApp((s) => rootOf(s.activeCorner, s.links));
  const kind = geom.kind ?? 'doubleWishbone';
  if (isBeam(kind)) return null;
  const arms = (kind === 'doubleWishbone' ? ['uca', 'lca'] as const : kind === 'macpherson' || kind === 'singleArm' ? ['lca'] as const : []);
  if (!arms.length) return null;
  const g = toGeometry(geom);
  return (
    <>
      <FieldRows rows={arms.map((arm) => ({
        label: arm === 'uca' ? 'Upper arm length' : 'Lower arm length', field: derivedField(armMetrics(g[arm]).length, 2), unit: 'mm',
        hint: 'Ball joint to the pivot axis. Moves the frame pivots; the ball joint stays put',
        onCommit: (t: string) => setArmDerived(arm, 'length', t), lockKey: lockKeys.derived(root, arm, 'length'),
      }))} />
      <Hint>Click a part in the 3D view for all of its dimensions.</Hint>
    </>
  );
}
