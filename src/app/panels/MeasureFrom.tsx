/**
 * Round 25, Z2: the *Measured from* controls (measureFrame.ts): the tool's frame, on the car (an axle's references),
 * or my CAD (its axes and origin). Used by the wizard's points page and the hardpoint CSV (Z4).
 */
import { CORNER_IDS, isFront, type CornerId } from '../../core/vehicle/vehicle';
import { parseValue } from '../../core/units/units';
import { useApp, mergedCorners, rootOf, toGeometry, mountedTireWidth, type DesignState } from '../store';
import {
  defaultMeasureFrame, carRefFrom, CAD_PRESETS, DIRS, DIR_LABELS, axesValid, rightHanded,
  type MeasureFrame, type MeasureMode, type CarRef, type Dir,
} from '../measureFrame';
import { ValueInput } from './ValueInput';
import { UnitLabel } from './UnitText';

const fld = (v: number) => ({ text: String(Number(v.toFixed(3))), value: v });

/** An axle's references from its design (the tire's face, the frame bottom's height, the hub's plumb mark). */
export function carRefOf(s: DesignState, axle: 'front' | 'rear'): CarRef {
  const d = mergedCorners(s)[rootOf(axle === 'front' ? 'FL' : 'RL', s.links)];
  const g = toGeometry(d.geom);
  const wc = d.geom.points.wheelCenter;
  return carRefFrom({
    hubX: Math.abs(g.wheel.center.x), tireWidth: mountedTireWidth(d.geom.scalars), tireDiameter: d.geom.scalars.tireDiameter.value,
    hubY: wc[1].value, hubZ: wc[2].value,
    rideHeight: s.rideHeight.on ? (axle === 'front' ? s.rideHeight.front.value : s.rideHeight.rear.value) : null,
  });
}

/** The frame in use, references filled from the design when *On the car* is first chosen. */
export function frameFor(s: DesignState, mode: MeasureMode): MeasureFrame {
  const mf = s.measureFrame ?? defaultMeasureFrame();
  const unset = (r: CarRef) => r.faceX === 0 && r.frameH === 0 && r.plumbZ === 0;
  return {
    ...mf, mode,
    front: mode !== 'tool' && unset(mf.front) ? carRefOf(s, 'front') : mf.front,
    rear: mode !== 'tool' && unset(mf.rear) ? carRefOf(s, 'rear') : mf.rear,
  };
}

function Mm({ value, onChange, title }: { value: number; onChange: (v: number) => void; title?: string }) {
  return (
    <span className="nowrap" title={title}>
      <ValueInput field={fld(value)} unit="mm" width={70} onCommit={(t) => { const r = parseValue(t, 'length'); if (r.ok) onChange(r.value); }} />
      {' '}<span className="unit"><UnitLabel unit="mm" /></span>
    </span>
  );
}

/** The controls. `corner`: whose axle's references show (on the car); `cadOnly`: just My CAD's frame (the CAD exports). */
export function MeasureFromPanel({ corner, cadOnly = false }: { corner: CornerId; cadOnly?: boolean }) {
  const mf = useApp((s) => s.measureFrame) ?? defaultMeasureFrame();
  const links = useApp((s) => s.links);
  const wb = useApp((s) => s.vehicle.wheelbase.value);
  const set = (next: MeasureFrame) => useApp.getState().setMeasureFrame(next);
  const axle: 'front' | 'rear' = isFront(corner) ? 'front' : 'rear';
  const both = CORNER_IDS.some((c) => rootOf(c, links) === rootOf(corner, links) && isFront(c) !== isFront(corner));
  const ref = mf[axle];
  const setRef = (patch: Partial<CarRef>) => set({ ...mf, [axle]: { ...ref, ...patch } });
  const preset = CAD_PRESETS.find((p) => p.axes.join() === mf.cad.axes.join())?.id ?? 'custom';
  const setAxes = (axes: [Dir, Dir, Dir]) => set({ ...mf, cad: { ...mf.cad, axes } });
  const originPreset = (() => {
    const [x, y, z] = mf.cad.origin;
    if (x !== 0) return 'custom';
    if (z === 0 && y === 0) return 'frontFrame';
    if (z === 0 && Math.abs(y + mf.front.frameH) < 0.05) return 'frontGround';
    if (Math.abs(z + wb) < 0.05 && Math.abs(y + mf.rear.frameH) < 0.05) return 'rearGround';
    return 'custom';
  })();
  const setOrigin = (o: [number, number, number]) => set({ ...mf, cad: { ...mf.cad, origin: o } });
  return (
    <div className="measure-from">
      {!cadOnly && (
        <div className="row">
          <span className="muted">Measured from</span>
          <select value={mf.mode} onChange={(e) => set(frameFor(useApp.getState(), e.target.value as MeasureMode))}>
            <option value="tool">The tool&apos;s frame</option>
            <option value="car">On the car (tape measure)</option>
            <option value="cad">My CAD (its origin and axes)</option>
          </select>
        </div>
      )}
      {!cadOnly && mf.mode === 'tool' && <p className="hint">Each corner&apos;s own frame: X outboard from the car&apos;s centerline, Y up from the frame bottom, Z forward from its axle.</p>}
      {!cadOnly && mf.mode === 'car' && (
        <>
          <p className="hint">The {axle} axle&apos;s references{both ? ' (the rear uses its own when you enter its points from a file)' : ''}. Taken from your design; change them to how the car stood when you measured it.</p>
          <table className="opt-table"><tbody>
            <tr><td>X</td><td>
              <select value={ref.x} onChange={(e) => setRef({ x: e.target.value as CarRef['x'] })}>
                <option value="centerline">out from the car&apos;s centerline</option>
                <option value="face">in from the tire&apos;s outer face</option>
              </select>
              {ref.x === 'face' && <> face at <Mm value={ref.faceX} onChange={(v) => setRef({ faceX: v })} title="The tire's outer face (a straightedge against the sidewall at hub height), from the car's centerline" /></>}
            </td></tr>
            <tr><td>Y</td><td>up from the ground; the frame bottom was <Mm value={ref.frameH} onChange={(v) => setRef({ frameH: v })} title="The frame bottom's height above the floor where you measured (the ride height then)" /> above it</td></tr>
            <tr><td>Z</td><td>forward of the hub&apos;s plumb mark, at <Mm value={ref.plumbZ} onChange={(v) => setRef({ plumbZ: v })} title="Hang a plumb line from the hub's center and mark the floor; this is that mark's Z (forward of the axle)" /></td></tr>
          </tbody></table>
          <div className="jm-row"><button className="chip" onClick={() => setRef(carRefOf(useApp.getState(), axle))}>Take from the design again</button></div>
        </>
      )}
      {(cadOnly || mf.mode === 'cad') && (
        <>
          <table className="opt-table"><tbody>
            <tr><td>Axes</td><td>
              <select value={preset} onChange={(e) => { const p = CAD_PRESETS.find((x) => x.id === e.target.value); if (p) setAxes(p.axes); }}>
                {CAD_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                {preset === 'custom' && <option value="custom">Custom</option>}
              </select>
              {' '}
              {([0, 1, 2] as const).map((i) => (
                <span key={i} className="nowrap"> {'XYZ'[i]}
                  <select value={mf.cad.axes[i]} onChange={(e) => { const a = [...mf.cad.axes] as [Dir, Dir, Dir]; a[i] = e.target.value as Dir; setAxes(a); }}>
                    {DIRS.map((d) => <option key={d} value={d}>{DIR_LABELS[d]}</option>)}
                  </select>
                </span>
              ))}
            </td></tr>
            <tr><td>Origin</td><td>
              <select value={originPreset} onChange={(e) => {
                const v = e.target.value;
                if (v === 'frontFrame') setOrigin([0, 0, 0]);
                else if (v === 'frontGround') setOrigin([0, -mf.front.frameH || -carRefOf(useApp.getState(), 'front').frameH, 0]);
                else if (v === 'rearGround') setOrigin([0, -mf.rear.frameH || -carRefOf(useApp.getState(), 'rear').frameH, -wb]);
              }}>
                <option value="frontFrame">Front axle, centerline, frame bottom</option>
                <option value="frontGround">Front axle, centerline, ground</option>
                <option value="rearGround">Rear axle, centerline, ground</option>
                {originPreset === 'custom' && <option value="custom">Custom</option>}
              </select>
            </td></tr>
            <tr><td /><td>
              <Mm value={mf.cad.origin[2]} onChange={(v) => setOrigin([mf.cad.origin[0], mf.cad.origin[1], v])} title="The CAD origin, forward of the front axle" /> forward,{' '}
              <Mm value={mf.cad.origin[0]} onChange={(v) => setOrigin([v, mf.cad.origin[1], mf.cad.origin[2]])} title="The CAD origin, left of the car's centerline" /> left,{' '}
              <Mm value={mf.cad.origin[1]} onChange={(v) => setOrigin([mf.cad.origin[0], v, mf.cad.origin[2]])} title="The CAD origin, above the frame bottom (negative: below it, e.g. the ground)" /> up
            </td></tr>
          </tbody></table>
          {!axesValid(mf.cad.axes) && <p className="hint warn-text">Two axes point along the same line: pick three different ones.</p>}
          {axesValid(mf.cad.axes) && !rightHanded(mf.cad.axes) && <p className="hint warn-text">These axes are left-handed (a mirror image); most CAD, Fusion and Blender are right-handed.</p>}
          <p className="hint">Whole-car coordinates: the right side and the rear are placed as they sit on the car (the rear {'\u2212'}wheelbase back).</p>
        </>
      )}
    </div>
  );
}
