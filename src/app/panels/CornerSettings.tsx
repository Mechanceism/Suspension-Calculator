/**
 * What each corner does — steers, is driven, brakes — as small pieces shown wherever their subject is (2026-12-30; the
 * user: "corner steering menu doesn't have a steering enable and power steering enable"): one corner's in its Corner
 * and Steering topics, all four in the whole car's Steering, Powertrain and Brake system. One value behind them all.
 */
import type { ReactNode } from 'react';
import { useApp, resolvedCorner, canSteer, CORNER_NAMES, SPRING_META, mergedCorners, rootOf, vehicleStaticLoads, type DiffType } from '../store';
import { CORNER_IDS, type BrakeMount, type CornerId } from '../../core/vehicle/vehicle';
import { absFor } from '../brakeLines';
import { lockKeys } from '../locks';
import { useDisplay } from '../units';
import { FieldRows, derivedField } from './FieldRows';

const NO_STEER = "A twist beam doesn't steer: its hub is fixed to the trailing arm (no knuckle or tie rod)";
const POWER_TIP = 'Power steering on this axle: the assist (Steering → Power steering: its watts) takes part of the driver’s effort. Ticked with Steers; both sides of the axle take it.';
const POWERED_TIP = 'The drive reaches this wheel';
const DRIVE_TIP = 'Chassis diff: drive torque through a halfshaft, so the force acts at the wheel center. Hub motor: torque into the upright, so it acts at the contact patch.';
const DIFF_TIP = 'Open: equal torque to both wheels (the weaker tire limits the axle). Locked: both wheels turn together (force follows grip). Limited-slip: in between (up to 2.5× torque bias). One differential per axle: set here, both sides of the axle take it.';
const BRAKE_TIP = "Outboard: brake torque goes into the upright (force acts at the contact patch). Inboard: into the chassis (force acts at the wheel center). Both are a brake at each corner: without ABS both wheels of an axle get the same force, and the differential ties the sides — open: separate (the lighter wheel locks first, a wheel in the air locks harmlessly); locked: the two sides' braking added together; limited-slip: together up to its bias, then separate. Before the differential (a transaxle brake, e.g. a riding mower's): one brake for the axle, shared as the differential shares the drive — open: the easier wheel limits it (a wheel in the air spins backwards and the other gets almost nothing); locked: both sides combined.";
const ABS_TIP = 'Anti-lock brakes on this corner. Without ABS a tire braked past its grip locks and slides (less braking force, no cornering grip).';

function SteersTick({ id, name }: { id: CornerId; name?: string }) {
  const on = useApp((s) => s.settings[id].steered);
  const can = useApp((s) => canSteer(resolvedCorner(s, id).geom.kind));
  return <input type="checkbox" aria-label={name} title={can ? undefined : NO_STEER} checked={on} disabled={!can && !on} onChange={(e) => useApp.getState().setCornerSetting(id, 'steered', e.target.checked)} />;
}
/** (A corner that doesn't steer has none.) */
function PowerSteeringTick({ id, name }: { id: CornerId; name?: string }) {
  const steers = useApp((s) => s.settings[id].steered);
  const on = useApp((s) => s.settings[id].powerSteering !== false);
  return <input type="checkbox" aria-label={name} checked={steers && on} disabled={!steers} onChange={(e) => useApp.getState().setCornerSetting(id, 'powerSteering', e.target.checked)} />;
}
function PoweredTick({ id, name }: { id: CornerId; name?: string }) {
  const on = useApp((s) => s.settings[id].powered);
  return <input type="checkbox" aria-label={name} checked={on} onChange={(e) => useApp.getState().setCornerSetting(id, 'powered', e.target.checked)} />;
}
function DriveSelect({ id, name, disabled }: { id: CornerId; name?: string; disabled?: boolean }) {
  const v = useApp((s) => s.settings[id].drive);
  return (
    <select aria-label={name} value={v} disabled={disabled} title={DRIVE_TIP} onChange={(e) => useApp.getState().setCornerSetting(id, 'drive', e.target.value as 'chassis' | 'hub')}>
      <option value="chassis">Chassis diff + halfshaft</option>
      <option value="hub">Hub motor</option>
    </select>
  );
}
function DiffSelect({ id, name }: { id: CornerId; name?: string }) {
  const v = useApp((s) => s.settings[id].diff);
  return (
    <select aria-label={name} value={v} title={DIFF_TIP} onChange={(e) => useApp.getState().setCornerSetting(id, 'diff', e.target.value as DiffType)}>
      <option value="open">Open</option>
      <option value="lsd">Limited-slip</option>
      <option value="locked">Locked / spool</option>
    </select>
  );
}
function BrakeSelect({ id, name }: { id: CornerId; name?: string }) {
  const v = useApp((s) => s.settings[id].brake);
  return (
    // (A brake before the differential is the axle's: the store sets both of its corners — N2.)
    <select aria-label={name} value={v} title={BRAKE_TIP} onChange={(e) => useApp.getState().setCornerSetting(id, 'brake', e.target.value as BrakeMount)}>
      <option value="outboard">Outboard (at the wheel)</option>
      <option value="inboard">Inboard (on the chassis)</option>
      <option value="driveline">Before the differential (transaxle brake)</option>
      <option value="none">None</option>
    </select>
  );
}
/** (Round 24, W9: whether the corner has ABS — wired to an ABS module that's On, the first or one added.) */
function AbsTick({ id, name }: { id: CornerId; name?: string }) {
  const on = useApp((s) => absFor(s, id));
  const has = useApp((s) => s.settings[id].brake !== 'none');
  return <input type="checkbox" aria-label={name} checked={has && on} disabled={!has} onChange={(e) => useApp.getState().setCornerSetting(id, 'abs', e.target.checked)} />;
}

/** One corner: whether it steers, and with power steering. */
export function CornerSteers({ id }: { id: CornerId }) {
  const steers = useApp((s) => s.settings[id].steered);
  return (
    <>
      <div className="setting-row"><label className="check-inline"><SteersTick id={id} /> Steers</label></div>
      {/* Round 23: under Steers, and only while the corner steers (as Powered's drive and differential). */}
      {steers && <div className="setting-row sub-setting"><label className="check-inline" title={POWER_TIP}><PowerSteeringTick id={id} /> Power steering</label></div>}
    </>
  );
}

/** One corner: whether it's driven, how, and its axle's differential. */
export function CornerDrive({ id }: { id: CornerId }) {
  const c = useApp((s) => s.settings[id]);
  return (
    <>
      <div className="setting-row"><label className="check-inline" title={POWERED_TIP}><PoweredTick id={id} /> Powered</label></div>
      {c.powered && <div className="row"><span className="muted">Drive</span><DriveSelect id={id} /></div>}
      {c.powered && c.drive === 'chassis' && <div className="row"><span className="muted">Differential</span><DiffSelect id={id} /></div>}
    </>
  );
}

/** One corner's brake and ABS. */
export function CornerBrake({ id }: { id: CornerId }) {
  const has = useApp((s) => s.settings[id].brake !== 'none');
  return (
    <div className="row">
      <span className="muted">Brake</span>
      <BrakeSelect id={id} />
      {has && <label className="check-inline" title={ABS_TIP}><AbsTick id={id} /> ABS</label>}
    </div>
  );
}

const Each = ({ heads, row }: { heads: [string, string?][]; row: (id: CornerId) => ReactNode }) => (
  <table className="corner-settings">
    <thead><tr><th />{heads.map(([h, tip]) => <th key={h} title={tip}>{h}</th>)}</tr></thead>
    <tbody>{CORNER_IDS.map((id) => <tr key={id}><th title={CORNER_NAMES[id]}>{id}</th>{row(id)}</tr>)}</tbody>
  </table>
);

/** All four: which steer, and which with power steering. */
export const EachSteers = () => (
  <Each heads={[['Steers'], ['Power steering', POWER_TIP]]} row={(id) => <><td><SteersTick id={id} name={`${CORNER_NAMES[id]} steers`} /></td><td><PowerSteeringTick id={id} name={`${CORNER_NAMES[id]} power steering`} /></td></>} />
);

/** All four: which are driven and how; each driven axle's differential. */
export function EachDrive() {
  const settings = useApp((s) => s.settings);
  const axles = ([['Front', 'FL', 'FR'], ['Rear', 'RL', 'RR']] as const).filter(([, l, r]) => [l, r].some((c) => settings[c].powered && settings[c].drive === 'chassis'));
  return (
    <>
      <Each heads={[['Powered', POWERED_TIP], ['Drive', DRIVE_TIP]]} row={(id) => <><td><PoweredTick id={id} name={`${CORNER_NAMES[id]} powered`} /></td><td><DriveSelect id={id} name={`${CORNER_NAMES[id]} drive`} disabled={!settings[id].powered} /></td></>} />
      {axles.map(([name, l]) => <div key={l} className="row"><span className="muted">Differential, {name.toLowerCase()}</span><DiffSelect id={l} name={`${name} differential`} /></div>)}
    </>
  );
}

/** All four: the brake and ABS. */
export const EachBrake = () => (
  <Each heads={[['Brake', BRAKE_TIP], ['ABS', ABS_TIP]]} row={(id) => <><td><BrakeSelect id={id} name={`${CORNER_NAMES[id]} brake`} /></td><td><AbsTick id={id} name={`${CORNER_NAMES[id]} ABS`} /></td></>} />
);

/** The corner's static load (from the car's CG, or its own to study it alone) and unsprung mass. */
export function CornerLoadFields() {
  const spring = useApp((s) => s.spring);
  const setSpringField = useApp((s) => s.setSpringField);
  const mode = useApp((s) => s.cornerLoadMode);
  const vehicleLoad = useApp((s) => vehicleStaticLoads(s.vehicle, mergedCorners(s), s.links)[s.activeCorner]);
  const disp = useDisplay();
  const root = useApp((s) => rootOf(s.activeCorner, s.links));
  return (
    <>
      <div className="row">
        <span className="muted">Corner load</span>
        <select value={mode} onChange={(e) => useApp.getState().set('cornerLoadMode', e.target.value as 'vehicle' | 'manual')}>
          <option value="vehicle">From vehicle CG ({disp.format(vehicleLoad, 'N', 0)})</option>
          <option value="manual">Manual (study this corner alone)</option>
        </select>
      </div>
      <FieldRows rows={[
        ...(mode === 'manual'
          ? [{ label: SPRING_META.cornerLoad.label, field: spring.cornerLoad, unit: 'N', onCommit: (t: string) => setSpringField('cornerLoad', t), lockKey: lockKeys.field(root, 'spring', 'cornerLoad') }]
          : [{ label: SPRING_META.cornerLoad.label, value: vehicleLoad.toFixed(0), unit: 'N', hint: 'Static weight on this corner from the vehicle mass and CG' }]),
        { label: SPRING_META.unsprungMass.label, field: spring.unsprungMass, unit: SPRING_META.unsprungMass.unit, onCommit: (t: string) => setSpringField('unsprungMass', t), lockKey: lockKeys.field(root, 'spring', 'unsprungMass') },
      ]} />
    </>
  );
}

/** How far the wheel travels in the corner view's sliders and curves. */
export function TravelFields() {
  const droop = useApp((s) => s.droop);
  const bump = useApp((s) => s.bump);
  const set = useApp((s) => s.set);
  return (
    <FieldRows rows={[
      { label: 'Droop travel', field: derivedField(droop, 1), unit: 'mm', onCommit: (t) => set('droop', Math.max(1, Math.abs(Number(t) || droop))) },
      { label: 'Bump travel', field: derivedField(bump, 1), unit: 'mm', onCommit: (t) => set('bump', Math.max(1, Math.abs(Number(t) || bump))) },
    ]} />
  );
}

/** Each corner's spring preload fitted to the design ride height (the car's: every corner). */
export function PreloadTick() {
  const on = useApp((s) => s.autoPreload);
  return (
    <label className="check-row" title="Like adjusting each coilover's collar: each corner's free length is fitted to its static weight. Off: each corner's own free length. All four corners.">
      <input type="checkbox" checked={on} onChange={() => useApp.getState().set('autoPreload', !on)} />
      Set spring preload per corner for design ride height
    </label>
  );
}

/** Solid axles: steered (knuckles on kingpins at the axle ends) or not. */
export function SteeredAxleCheck() {
  const on = useApp((s) => !!s.geom.steeredAxle);
  const set = useApp((s) => s.setSteeredAxle);
  return (
    <label className="check-row" title="Each wheel turns on a kingpin at the axle end; a cross tie rod joins the knuckle arms and a drag link runs from the steering to the left arm">
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} /> Steered axle (kingpins on the axle ends)
    </label>
  );
}

/** Arm pivot bushings: their stiffness sets the compliance steer and camber (Results). */
export function BushingFields() {
  const b = useApp((s) => s.geom.bushing);
  const setBushing = useApp((s) => s.setBushing);
  const radial = b?.radial ?? { text: '5000', value: 5000 }, axial = b?.axial ?? { text: '1500', value: 1500 };
  return (
    <FieldRows rows={[
      { label: 'Arm bushings, radial', field: radial, unit: 'N/mm', hint: 'Stiffness of each arm pivot bushing across its axis (typical rubber ≈ 2000–10000 N/mm; spherical bearings: very high). Also a link’s or rod’s end bushings (multilink, solid axle links, a custom linkage’s rods: the two ends in series along it) and a custom linkage’s ball mounts to the frame. Used for the compliance steer / camber results.', onCommit: (t: string) => setBushing('radial', t) },
      { label: 'Arm bushings, axial', field: axial, unit: 'N/mm', hint: 'Along the pivot axis (usually softer than radial).', onCommit: (t: string) => setBushing('axial', t) },
    ]} />
  );
}
