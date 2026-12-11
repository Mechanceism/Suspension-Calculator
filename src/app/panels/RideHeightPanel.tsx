/**
 * Static ride height (round 4, F21; round 9, K1: of the frame bottom): the frame bottom's height above the ground
 * at the front and rear axle at rest (the axle's lowest frame mount, less the frame offset). Set, the springs' preload is fitted so the car rests there — the suspension sits at some travel (the
 * dampers at another length); not set, it rests at the design position. An input, not something the optimizers
 * change. In Vehicle → Inputs and the setup wizard.
 */
import { useMemo } from 'react';
import { useApp, type Field } from '../store';
import { buildVehicleProblem } from '../optimizer';
import { designRideHeight, staticTravelFor } from '../../core/optimize/vehicle';
import { designFrameRail } from '../frame';
import { parseValue } from '../../core/units/units';
import { FieldRows, fmt } from './FieldRows';
import { useDisplay } from '../units';

const fieldOf = (v: number): Field => ({ text: String(Math.round(v * 10) / 10), value: v });

/** The design ride height per axle (mm: the frame bottom above the ground) — where the car rests with no ride height set. */
export function useDesignRideHeight(): { front: number; rear: number } | null {
  const corners = useApp((s) => s.corners), vehicle = useApp((s) => s.vehicle), links = useApp((s) => s.links), settings = useApp((s) => s.settings), geom = useApp((s) => s.geom);
  const offset = useApp((s) => s.rideHeight.offset.value);
  return useMemo(() => {
    try {
      const d = designRideHeight(buildVehicleProblem(useApp.getState()).problem);
      return Number.isFinite(d.front) && Number.isFinite(d.rear) ? d : null;
    } catch { return null; }
  }, [corners, vehicle, links, settings, geom, offset]);
}

export function setRideHeight(patch: Partial<{ on: boolean; front: string; rear: string; offset: string }>) {
  const s = useApp.getState();
  const r = s.rideHeight;
  const num = (text: string | undefined, prev: Field) => {
    if (text === undefined) return prev;
    const v = parseValue(text, 'length');
    return v.ok ? { text, value: v.value } : prev;
  };
  useApp.setState({ rideHeight: { on: patch.on ?? r.on, front: num(patch.front, r.front), rear: num(patch.rear, r.rear), offset: num(patch.offset, r.offset) } });
}

export function RideHeightPanel() {
  const r = useApp((s) => s.rideHeight);
  const droop = useApp((s) => s.droop), bump = useApp((s) => s.bump);
  const design = useDesignRideHeight();
  const corners = useApp((s) => s.corners), geom = useApp((s) => s.geom), links = useApp((s) => s.links), wheelbase = useApp((s) => s.vehicle.wheelbase.value);
  const rail = useMemo(() => designFrameRail(useApp.getState()), [corners, geom, links, wheelbase, r.offset.value]);
  const disp = useDisplay();
  const travelOf = (axle: 'front' | 'rear', target: number) => (design === null ? null : staticTravelFor(-design[axle], target, droop, bump));
  const f = r.on ? travelOf('front', r.front.value) : null, b = r.on ? travelOf('rear', r.rear.value) : null;
  const turnOn = () => {
    // The first time: start from where it rests now.
    if (design !== null && r.front.value === 100 && r.rear.value === 100) useApp.setState({ rideHeight: { ...r, on: true, front: fieldOf(design.front), rear: fieldOf(design.rear) } });
    else setRideHeight({ on: true });
  };
  const at = (t: { travel: number } | null) => (t === null ? '—' : Math.abs(t.travel) < 0.05 ? 'at the design position' : `${disp.format(Math.abs(t.travel), 'mm', 1)} into ${t.travel > 0 ? 'bump' : 'droop'}`);
  const bottom = rail ? (rail.front.name === rail.rear.name ? `the ${rail.front.name}s` : `the ${rail.front.name} (front) and ${rail.rear.name} (rear)`) : null;
  return (
    <>
      <label className="check" title="Set: the springs' preload is fitted so the frame bottom rests at these heights (the suspension at some travel). Not set: it rests at the design position.">
        <input type="checkbox" checked={r.on} onChange={() => (r.on ? setRideHeight({ on: false }) : turnOn())} /> Set the static ride height
      </label>
      {r.on && (
        <FieldRows rows={[
          { label: 'Ride height, front axle', field: r.front, unit: 'mm', hint: 'The frame bottom above the ground at the front axle, at rest.', onCommit: (t: string) => setRideHeight({ front: t }) },
          { label: 'Ride height, rear axle', field: r.rear, unit: 'mm', hint: 'The frame bottom above the ground at the rear axle, at rest.', onCommit: (t: string) => setRideHeight({ rear: t }) },
        ]} />
      )}
      <FieldRows rows={[
        { label: 'Frame below its lowest mount', field: r.offset, unit: 'mm', hint: 'How far the frame (a rail, a skid plate) reaches below its lowest suspension mount. 0: the mounts are its bottom.', onCommit: (t: string) => setRideHeight({ offset: t }) },
      ]} />
      <p className="small-text">
        {bottom && <>Frame bottom: {bottom}{r.offset.value ? `, ${disp.format(Math.abs(r.offset.value), 'mm', 0)} ${r.offset.value > 0 ? 'lower' : 'higher'}` : ''}. </>}
        {!bottom && 'No frame mount found: the ride height is the chassis reference’s. '}
        {design !== null && <>Design position: {disp.format(design.front, 'mm', 1)} front, {disp.format(design.rear, 'mm', 1)} rear. </>}
        {r.on && <>At rest the front sits {at(f)}, the rear {at(b)}.</>}
        {!r.on && 'Not set: the car rests at the design position.'}
      </p>
      {(f?.clamped || b?.clamped) && <p className="hint warn-text">Out of reach: {f?.clamped ? 'the front' : ''}{f?.clamped && b?.clamped ? ' and ' : ''}{b?.clamped ? 'the rear' : ''} can&apos;t sit that far {((f?.clamped ? f : b)!.travel > 0) ? 'into bump' : 'into droop'} (travel ±{fmt(Math.max(droop, bump), 0)} mm): it rests at the travel limit. More travel or a different ride height.</p>}
      <p className="hint">Ride height is the frame bottom above the ground; ground clearance (Vehicle results) is the lowest of it and the suspension&apos;s parts. The suspension sits at some travel at rest (the dampers at another length, the travel left to the bump stops changes). An input: the optimizers don&apos;t change it unless you free it (Locks → Free for the optimizer → Adjustments).</p>
    </>
  );
}
