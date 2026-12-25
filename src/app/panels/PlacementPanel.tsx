/**
 * Round 27, P1: *Placement in Fusion / Blender* (placement.ts): the up axis and which way the car faces (or My CAD's
 * frame), then an optional turn, mirror and move. Shown in the Live link dialog and the Fusion and Blender exports;
 * saved with the project, so the script and the link agree.
 */
import { parseValue } from '../../core/units/units';
import { useApp, forCorner, POINT_NAMES } from '../store';
import { placementOf, carPoints, refText } from '../cadExport';
import { CORNER_IDS } from '../../core/vehicle/vehicle';
import { useLive } from '../live/liveLink';
import { forwardsFor, upOf, defaultPlacementFor, isDefaultPlacement, type Placement, type PlaceTarget, type SignedAxis, type PlaceRef, type RefAt, type RefHeight } from '../placement';
import { ValueInput } from './ValueInput';
import { UnitLabel } from './UnitText';
import { MeasureFromPanel } from './MeasureFrom';

const fld = (v: number) => ({ text: String(Number(v.toFixed(3))), value: v });
const AT_WORD: Record<RefAt, string> = { middle: 'The middle of the wheelbase', front: 'The front axle', rear: 'The rear axle', cg: 'The CG', point: 'A hardpoint' };

/** Round 27, P6: what sits at the origin (what stays still there when the design changes). */
function RefRows({ p, target, set }: { p: Placement; target: PlaceTarget; set: (p: Placement) => void }) {
  useApp((s) => s.corners);
  useApp((s) => s.vehicle);
  const selection = useApp((s) => s.selection);
  const corner = useApp((s) => s.activeCorner);
  const r = p.ref;
  const setRef = (patch: Partial<PlaceRef>) => set({ ...p, ref: { ...r, ...patch } });
  const pts = carPoints(useApp.getState());
  const has = r.at !== 'point' || pts.some((q) => q.name === r.point);
  const picked = selection?.kind === 'point' ? forCorner(corner, POINT_NAMES[selection.id]) : null;
  const app = target === 'fusion' ? 'Fusion' : 'Blender';
  const own = r.at === 'point' ? 'At the point' : r.at === 'cg' ? 'At the CG' : r.at === 'middle' ? 'At the wheel centers (both axles\u2019 average)' : 'At the wheel centers';
  return (
    <>
      <tr><td>Origin</td><td>
        <select value={r.at} title={`What sits at ${app}'s origin: it stays still there when the design changes (the front axle: a new wheelbase moves only the rear)`}
          onChange={(e) => {
            const at = e.target.value as RefAt;
            setRef({ at, point: at === 'point' && !r.point ? picked ?? pts[0]?.name ?? '' : r.point });
          }}>
          {(Object.keys(AT_WORD) as RefAt[]).map((a) => <option key={a} value={a}>{AT_WORD[a]}</option>)}
        </select>
        {r.at === 'point' && (
          <>
            {' '}<select value={has ? r.point : ''} onChange={(e) => setRef({ point: e.target.value })} title="The hardpoint at the origin">
              {!has && <option value="">{r.point ? `${r.point} (not in the design)` : 'Choose a point'}</option>}
              {CORNER_IDS.map((c) => (
                <optgroup key={c} label={c}>
                  {pts.filter((q) => q.corner === c).map((q) => <option key={q.name} value={q.name}>{q.name} · {q.label}</option>)}
                </optgroup>
              ))}
            </select>
            {' '}<button className="chip" disabled={!picked || picked === r.point} onClick={() => picked && setRef({ point: picked })}
              title={picked ? `Use ${picked}, the point selected in the 3D view` : 'Select a hardpoint in the 3D view (Corners) first'}>Use the selected point</button>
          </>
        )}
      </td></tr>
      <tr><td>Height</td><td>
        <select value={r.height} onChange={(e) => setRef({ height: e.target.value as RefHeight })}>
          <option value="ground">On the ground</option>
          <option value="frame">At the frame bottom</option>
          <option value="own">{own}</option>
        </select>
        {(r.at === 'point' || r.at === 'cg') && (
          <label className="check-row" style={{ display: 'inline-flex', margin: '0 0 0 10px' }} title="On the car's centerline (the point's own side otherwise)">
            <input type="checkbox" checked={r.center} onChange={(e) => setRef({ center: e.target.checked })} /> On the centerline
          </label>
        )}
      </td></tr>
      <tr><td /><td><span className="hint small-text">The origin: {refText(r, has)}.{r.at === 'point' && has ? ` Moving this point moves the whole car in ${app}.` : ''}</span></td></tr>
    </>
  );
}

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
            <span className="hint small-text"> {up} up</span>
          </td></tr>
        )}
        {up && <RefRows p={p} target={target} set={set} />}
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
