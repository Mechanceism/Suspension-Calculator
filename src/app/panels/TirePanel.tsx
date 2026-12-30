import { useEffect, useState } from 'react';
import { Hint } from './info';
import { useApp, mountedTireWidth, SCALAR_META, TIRE_KEYS, TIRE_META, rootOf, type ScalarKey, type TireModelKind } from '../store';
import { lockKeys } from '../locks';
import { ValueInput } from './ValueInput';
import { UnitLabel } from './UnitText';
import { TireGripLink, TireGripBadge } from './TireGripPanel';
import { useDisplay } from '../units';

const DIM_KEYS: ScalarKey[] = ['tireDiameter', 'tireWidth', 'rimDiameter', 'rimWidth', 'wheelOffset', 'shoulderRadius'];

const MODEL_TEXT: Record<TireModelKind, string> = {
  rigid: 'Rigid (no load; kinematics only)',
  stiffness: 'Vertical stiffness (N/mm)',
  gas: 'Air spring (gas law + patch area)',
};

/** Tire size, dimensions and force model (used in the inspector and the Table tab). */
export function TireFields() {
  const geom = useApp((s) => s.geom);
  const setScalar = useApp((s) => s.setScalar);
  const tireModel = useApp((s) => s.tireModel);
  const tire = useApp((s) => s.tire);
  const volumeChange = useApp((s) => s.volumeChange);
  const sizeText = useApp((s) => s.tireSizeText);
  const sizeError = useApp((s) => s.tireSizeError);
  const applyTireSize = useApp((s) => s.applyTireSize);
  const setTireField = useApp((s) => s.setTireField);
  const setDual = useApp((s) => s.setDual), setDualSpacing = useApp((s) => s.setDualSpacing), display = useDisplay();
  const set = useApp((s) => s.set);
  const root = useApp((s) => rootOf(s.activeCorner, s.links));
  const [size, setSize] = useState(sizeText);
  useEffect(() => setSize(sizeText), [sizeText]);

  return (
    <>
      <div className="row">
        <span className="muted">Size</span>
        <input
          className={`text-input${sizeError ? ' invalid' : ''}`} value={size} placeholder="225/45R17 · 31x10.50R15 · 20.5x7.0-13"
          title={sizeError ?? 'Press Enter to fill the dimensions below'}
          onChange={(e) => setSize(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') applyTireSize(size); }}
          onBlur={() => { if (size && size !== sizeText) applyTireSize(size); }}
          spellCheck={false}
        />
      </div>
      {sizeError && <p className="hint error">{sizeError}</p>}
      <table className="hp-table scalars">
        <tbody>
          {DIM_KEYS.filter((k) => !(geom.dual && k === 'wheelOffset')).map((k) => (
            <tr key={k} data-lock-key={lockKeys.field(root, 'scalar', k)}>
              <td>{SCALAR_META[k].label}</td>
              <td><ValueInput field={geom.scalars[k]} unit="mm" onCommit={(t) => setScalar(k, t)} lockKey={lockKeys.field(root, 'scalar', k)} /></td>
              <td className="muted"><UnitLabel unit="mm" /></td>
            </tr>
          ))}
          {geom.dual && (
            <tr title="Between the middles of the two tires: twice the wheels’ offset. They sit either side of the hub’s face.">
              <td>Between the two tires (middle to middle)</td>
              <td><ValueInput field={geom.dual.spacing} unit="mm" onCommit={setDualSpacing} /></td>
              <td className="muted"><UnitLabel unit="mm" /></td>
            </tr>
          )}
        </tbody>
      </table>
      <label className="check-row" title="A truck’s dual rear wheels: each tire carries its share of the load on its own patch.">
        <input type="checkbox" checked={!!geom.dual} onChange={(e) => setDual(e.target.checked)} />
        Dually: two tires side by side
      </label>
      {geom.dual && geom.dual.spacing.value < mountedTireWidth(geom.scalars) && <p className="hint error">The two tires are wider than the space between them: at least {display.format(mountedTireWidth(geom.scalars), 'mm', 0)}.</p>}
      {geom.dual && <Hint>Type the size, pressure, stiffness and load rating of <b>one</b> tire (the rating for dual use, where the sidewall gives two). The loads, grip and patch shown are both tires together.</Hint>}
      <div className="row" style={{ marginTop: 8 }}>
        <span className="muted">Model</span>
        <select value={tireModel} onChange={(e) => set('tireModel', e.target.value as TireModelKind)}>
          {(Object.keys(MODEL_TEXT) as TireModelKind[]).map((k) => <option key={k} value={k}>{MODEL_TEXT[k]}</option>)}
        </select>
      </div>
      {tireModel !== 'rigid' && (
        <table className="hp-table scalars">
          <tbody>
            {TIRE_KEYS.filter((k) => TIRE_META[k].models.includes(tireModel)).map((k) => (
              <tr key={k} data-lock-key={lockKeys.field(root, 'tire', k)}>
                <td>{TIRE_META[k].label}</td>
                <td><ValueInput field={tire[k]} unit={TIRE_META[k].unit} onCommit={(t) => setTireField(k, t)} lockKey={lockKeys.field(root, 'tire', k)} /></td>
                <td className="muted"><UnitLabel unit={TIRE_META[k].unit} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {tireModel === 'gas' && (
        <label className="check-row">
          <input type="checkbox" checked={volumeChange} onChange={() => set('volumeChange', !volumeChange)} />
          Apply air-volume change from displaced volume
        </label>
      )}
      <Hint>
        Units can be typed: <code>12psi</code>, <code>2.2bar</code>, <code>200lbf</code>, <code>5000ft</code>, <code>68F</code>.
        The patch is a rigid-cylinder approximation; compare designs with it, calibrate later.
      </Hint>
    </>
  );
}

export function TireNote() {
  const size = useApp((s) => s.tireSizeText);
  const g = useApp((s) => s.geom.scalars);
  const disp = useDisplay();
  return <>{size || `${disp.format(g.tireDiameter.value, 'mm', 0)} × ${disp.format(g.tireWidth.value, 'mm', 0)}`}</>;
}
export function TirePanel() {
  return (
    <>
      <TireFields />
      <p className="hint">Grip (<TireGripBadge />): the Magic Formula, per axle, for the whole car: <TireGripLink>Whole car → Tire grip model</TireGripLink>.</p>
    </>
  );
}
