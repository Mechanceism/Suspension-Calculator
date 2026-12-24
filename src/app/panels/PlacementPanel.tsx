/**
 * Round 27, P1: *Placement in Fusion / Blender* (placement.ts): the up axis and which way the car faces (or My CAD's
 * frame), then an optional turn, mirror and move. Shown in the Live link dialog and the Fusion and Blender exports;
 * saved with the project, so the script and the link agree.
 */
import { parseValue } from '../../core/units/units';
import { useApp } from '../store';
import { placementOf } from '../cadExport';
import { useLive } from '../live/liveLink';
import { forwardsFor, upOf, defaultPlacementFor, isDefaultPlacement, type Placement, type PlaceTarget, type SignedAxis } from '../placement';
import { ValueInput } from './ValueInput';
import { UnitLabel } from './UnitText';
import { MeasureFromPanel } from './MeasureFrom';

const fld = (v: number) => ({ text: String(Number(v.toFixed(3))), value: v });
const AXIS_WORD: Record<SignedAxis, string> = { '+X': '+X', '-X': '−X', '+Y': '+Y', '-Y': '−Y', '+Z': '+Z', '-Z': '−Z' };

export function PlacementPanel({ target }: { target: PlaceTarget }) {
  useApp((s) => s.placement);
  const mode = useApp((s) => s.measureFrame?.mode);
  const seenUp = useLive((s) => s.seenUp);
  const p = placementOf(useApp.getState(), target);
  const set = (next: Placement) => useApp.getState().setPlacement(target, next);
  const up = upOf(p.frame, seenUp);
  const fwds = up ? forwardsFor(up) : [];
  const forward = up && fwds.includes(p.forward) ? p.forward : up === 'Y' ? '+Z' : '-Y';
  const front = up === 'Z' ? '−Y' : '+Z';
  const v3 = (key: 'move' | 'rotate', i: number, v: number) => { const a = [...p[key]] as [number, number, number]; a[i] = v; set({ ...p, [key]: a }); };
  return (
    <div className="measure-from">
      <table className="opt-table"><tbody>
        {target === 'fusion' && (
          <tr><td>Frame</td><td>
            <select value={p.frame} onChange={(e) => {
              const frame = e.target.value as Placement['frame'];
              const u = upOf(frame, seenUp);
              set({ ...p, frame, forward: u && !forwardsFor(u).includes(p.forward) ? (u === 'Y' ? '+Z' : '-Y') : p.forward });
            }}>
              <option value="auto">Fusion&apos;s own ({seenUp ? `${seenUp} up, as the add-in says` : 'Z up unless the add-in says Y'})</option>
              <option value="zUp">Z up</option>
              <option value="yUp">Y up</option>
              <option value="cad">My CAD&apos;s frame (Measured from)</option>
            </select>
          </td></tr>
        )}
        {up && (
          <tr><td>Facing</td><td>
            <select value={forward} onChange={(e) => set({ ...p, forward: e.target.value as SignedAxis })} title={`Which way the car's front points (the ${target === 'fusion' ? 'Fusion' : 'Blender'} front view looks at a car facing ${front})`}>
              {fwds.map((a) => <option key={a} value={a}>{AXIS_WORD[a]}{AXIS_WORD[a] === front ? ' (the front view)' : ''}</option>)}
            </select>
            <span className="hint small-text"> {up} up; the car on the ground under its middle</span>
          </td></tr>
        )}
        <tr><td>Turn</td><td>
          {[0, 1, 2].map((i) => (
            <span key={i} className="nowrap" title={`Degrees about ${target === 'fusion' ? 'Fusion' : 'Blender'}'s ${'XYZ'[i]} axis (turned about X, then Y, then Z)`}>
              {' '}{'XYZ'[i]} <ValueInput field={fld(p.rotate[i]!)} unit="°" width={52} onCommit={(t) => { const r = parseValue(t, 'angle'); if (r.ok) v3('rotate', i, r.value); }} /> °
            </span>
          ))}
        </td></tr>
        <tr><td>Mirror</td><td>
          {[0, 1, 2].map((i) => (
            <label key={i} className="check-row" style={{ display: 'inline-flex', margin: '0 10px 0 0' }} title={`Flip ${'XYZ'[i]} (after the turn): a mirror image, the left corners on the right`}>
              <input type="checkbox" checked={p.mirror[i]} onChange={(e) => { const m = [...p.mirror] as [boolean, boolean, boolean]; m[i] = e.target.checked; set({ ...p, mirror: m }); }} /> {'XYZ'[i]}
            </label>
          ))}
        </td></tr>
        <tr><td>Move</td><td>
          {[0, 1, 2].map((i) => (
            <span key={i} className="nowrap" title={`Along ${target === 'fusion' ? 'Fusion' : 'Blender'}'s ${'XYZ'[i]} (after the turn and mirror)`}>
              {' '}{'XYZ'[i]} <ValueInput field={fld(p.move[i]!)} unit="mm" width={64} onCommit={(t) => { const r = parseValue(t, 'length'); if (r.ok) v3('move', i, r.value); }} /> <span className="unit"><UnitLabel unit="mm" /></span>
            </span>
          ))}
        </td></tr>
      </tbody></table>
      {p.frame === 'cad' && <MeasureFromPanel corner="FL" cadOnly />}
      {!isDefaultPlacement(p, target, mode) && <div className="jm-row"><button className="chip" onClick={() => set(defaultPlacementFor(target, mode))}>Reset the placement</button></div>}
    </div>
  );
}
