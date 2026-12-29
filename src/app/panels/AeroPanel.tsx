/**
 * Aerodynamics inputs: off (negligible, the default), generic values (drag area, downforce areas front /
 * rear, drag height, air), or characteristics imported from a file (constants or a ride-height map, e.g.
 * exported from a CFD tool; format in docs/MATH.md § Aero). Shows what they mean at a reference speed.
 */
import { useRef } from 'react';
import { Hint } from './info';
import { parseAero } from '../../core/vehicle/aero';
import { aeroForces } from '../../core/vehicle/aero';
import { describeAero6 } from '../../core/vehicle/aeroTable';
import { useApp, AERO_KEYS, AERO_META } from '../store';
import { aeroOf, currentCar } from '../optimizer';
import { exportAeroSweep } from '../aeroSweepExport';
import { FieldRows, fmt } from './FieldRows';
import { useDisplay } from '../units';
import { Local, Val } from './UnitText';
import { useShownMemo } from './shown';
import { switchWorkspace } from '../viewport/SafeHtml';
import { useAeroStep } from './aeroStep';

/** Load aero characteristics (File → Import → Aero data, or the Aero panel). */
export async function importAeroFile(file: File) {
  return importAeroText(await file.text(), file.name);
}

/** The same from its text (round 32: a CFD run's results come this way); true when it was taken. */
export function importAeroText(text: string, fileName: string, extra: string[] = []): boolean {
  const s = useApp.getState();
  const file = { name: fileName };
  const r = parseAero(text, fileName.replace(/\.[^.]+$/, ''));
  if (!r.model) { s.notify(`Couldn't use ${file.name}:\n${r.errors.join('\n')}`, 'error'); return false; }
  s.setAero({ on: true, file: r.model });
  // (Round 30, A3: a version 2 file's parts are Aero nodes now.)
  const parts = r.model.six?.parts.map((p) => p.name) ?? [];
  const what = r.model.six ? ` (version 2: ${describeAero6(r.model.six)})${parts.length ? `. Its parts are Aero nodes in the node view (each On or Off): ${parts.join(', ')}` : ''}` : r.model.map ? ` (map: ${r.model.map.rhFront.length} × ${r.model.map.rhRear.length} ride heights)` : '';
  // (The reader's own "Version 2: …" line says what `what` says.)
  const said = r.model.six ? `Version 2: ${describeAero6(r.model.six)}.` : null;
  const warnings = r.warnings.map((w) => (said && w.startsWith(said) ? w.slice(said.length).trim() : w)).filter(Boolean);
  const more = [...extra, ...warnings];
  s.notify(`Aero from ${file.name}${what}.${more.length ? `\n${more.join('\n')}` : ''}`, more.length ? 'warn' : 'info');
  return true;
}

/** Off, generic or from a file: the choice (and the file's import), with the fields it has. */
export function AeroInUse() {
  const aero = useApp((s) => s.aero);
  const setAero = useApp((s) => s.setAero);
  const setField = useApp((s) => s.setAeroField);
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <div className="jm-row" title="Off = aerodynamic forces are negligible (slow cars). On: drag on the body and downforce / lift at each axle, at the car's speed.">
        <button className={`chip${!aero.on ? ' on' : ''}`} onClick={() => setAero({ on: false })}>Off (negligible)</button>
        <button className={`chip${aero.on && !aero.file ? ' on' : ''}`} onClick={() => setAero({ on: true, file: null })}>Generic values</button>
        {aero.file && <button className={`chip${aero.on ? ' on' : ''}`} onClick={() => setAero({ on: true })}>{aero.file.name}</button>}
        <button className="chip" onClick={() => input.current?.click()} title="Aero characteristics from a file: constants or a ride-height map (JSON or CSV; e.g. from a CFD tool)">Import aero data</button>
        <button className="chip" onClick={() => exportAeroSweep()} title="Round 30: the conditions to run in a CFD project (or a wind tunnel) so a version 2 file covers this car: its ride heights through its travel, yaw and roll, and the tests' speeds. A CSV with the importer's columns: fill in the six components and import it.">Export sweep plan</button>
        <input ref={input} type="file" accept=".json,.csv,.txt" hidden onChange={(e) => { const file = e.target.files?.[0]; if (file) void importAeroFile(file); e.target.value = ''; }} />
      </div>
      {aero.on && !aero.file && (
        <FieldRows rows={AERO_KEYS.map((k) => ({ label: AERO_META[k].label, field: aero[k], unit: AERO_META[k].unit, hint: AERO_META[k].hint, onCommit: (t: string) => setField(k, t) }))} />
      )}
      {aero.on && aero.file && (
        <>
          <p className="hint">
            <b>{aero.file.name}</b>: {aero.file.six ? `version 2 (${describeAero6(aero.file.six)}; ride heights ${aero.file.rideHeightRef === 'change' ? 'as the change from design' : 'absolute'}, mm${aero.file.six.symmetric ? '; one side mirrored to the other' : ''})` : aero.file.map ? `map over ${aero.file.map.rhFront.length} front × ${aero.file.map.rhRear.length} rear ride heights (${aero.file.rideHeightRef === 'change' ? 'change from design' : 'absolute'}, mm)` : 'constant coefficients'}
            {' '}· drag at <Val v={aero.file.dragHeight} unit="mm" digits={0} />. Saved in your project.
          </p>
          <FieldRows rows={(['altitude', 'temperature'] as const).map((k) => ({ label: AERO_META[k].label, field: aero[k], unit: AERO_META[k].unit, hint: AERO_META[k].hint, onCommit: (t: string) => setField(k, t) }))} />
          <div className="jm-row"><button className="chip" onClick={() => setAero({ file: null })}>Remove the file (generic values)</button></div>
        </>
      )}
      <Hint>
        Drag acts on the body (the tires must drive against it; up high it moves load rearward); downforce / lift acts on the body
        at each axle, so it loads the tires and pitches the car. Tests use each moment&apos;s speed; the Vehicle view has a speed slider.
      </Hint>
    </>
  );
}

/** What the aero in use gives this car: at a reference speed, and as it yaws and rolls. */
export function AeroNumbers() {
  const aero = useApp((s) => s.aero);
  const disp = useDisplay();
  const aeroParts = useApp((s) => s.aeroParts);
  const vehicle = useApp((s) => s.vehicle), corners = useApp((s) => s.corners);
  // The car's design ride height (where an absolute map or table is read) and its wheelbase.
  const car = useShownMemo(() => {
    const { problem: prob, asm } = currentCar(useApp.getState());
    return asm ? { rh: -asm.groundY, wheelbase: prob.wheelbase } : null;
  }, [vehicle, corners]);
  const a = aeroOf({ aero, aeroParts });
  const rh = { front: car?.rh ?? 0, rear: car?.rh ?? 0 };
  const at = (v: number, att: { roll?: number; sideslip?: number } = {}) => (a ? aeroForces({ ...a, speed: v }, rh, rh, att, car?.wheelbase) : null);
  const ref = 100 / 3.6;
  const f = at(ref);
  const down = f ? -(f.liftF + f.liftR) : 0;
  // Round 30, A4: through yaw (the sideslip) and roll, at the reference speed.
  const D = Math.PI / 180;
  const sweep = a ? [
    ...[0, 2, 5, 10].map((y) => ({ key: `y${y}`, label: `yaw ${y}°`, f: at(ref, { sideslip: y * D })! })),
    ...[1, 2].map((r) => ({ key: `r${r}`, label: `roll ${r}°`, f: at(ref, { roll: r * D })! })),
  ] : [];
  if (!a || !f) return <p className="muted small-text">Aerodynamics are off: no drag, no downforce. Turn them on under <i>In use</i> on the left.</p>;
  return (
    <>
      {a && f && (
        <p className="small-text">
          At {disp.format(ref, 'm/s', 0)}: drag <b>{disp.format(f.drag, 'N', 0)}</b> · downforce <b>{disp.format(down, 'N', 0)}</b>
          {Math.abs(down) > 1e-6 ? ` (${fmt((-f.liftF / down) * 100, 0)} % front)` : ''} · air {fmt(a.rho, 3)} kg/m³
          {a.model.map || a.model.six ? ' · at the design ride height' : ''}. Forces grow with speed².
        </p>
      )}
      {a && f && (
        <table className="small-table" title="What the aero gives at the reference speed as the car yaws (its sideslip: the air meets it from the side) and rolls. With a version 2 file: its samples, held at their edges; with generic values: the side force, roll sensitivity and balance shift.">
          <thead><tr><th /><th>Drag</th><th>Side</th><th>Downforce</th><th>Front</th><th title="The centre of pressure: how far behind the front axle the downforce (or lift) acts, from its split between the axles">Centre</th></tr></thead>
          <tbody>
            {sweep.map((r) => {
              const dn = -(r.f.liftF + r.f.liftR);
              return (
                <tr key={r.key}>
                  <td>{r.label}</td><td>{disp.format(r.f.drag, 'N', 0)}</td><td>{disp.format(r.f.side, 'N', 0)}</td><td>{disp.format(dn, 'N', 0)}</td>
                  <td>{Math.abs(dn) > 1e-6 ? `${fmt((-r.f.liftF / dn) * 100, 0)} %` : '—'}</td>
                  <td>{Math.abs(dn) > 1e-6 && car ? disp.format((-r.f.liftR / dn) * car.wheelbase, 'mm', 0) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );
}

/** In Design → Whole car: the choice in short, and the way to the Aero tab. */
export function AeroBrief() {
  const aero = useApp((s) => s.aero);
  const setAero = useApp((s) => s.setAero);
  return (
    <>
      <div className="jm-row">
        <button className={`chip${!aero.on ? ' on' : ''}`} onClick={() => setAero({ on: false })} title="Aerodynamic forces are negligible (slow cars)">Off (negligible)</button>
        <button className={`chip${aero.on ? ' on' : ''}`} onClick={() => setAero({ on: true })} title="Drag on the body, downforce or lift at each axle, at the car's speed">On: {aero.file ? aero.file.name : 'generic values'}</button>
      </div>
      <div className="jm-row"><button className="wide-btn" onClick={() => { useAeroStep.setState({ step: 'use' }); switchWorkspace('aero'); }} title="Its values, a file, and the wind tunnel (OpenFOAM)">Open in the Aero tab</button></div>
    </>
  );
}
