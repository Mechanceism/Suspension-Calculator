/**
 * Powertrain inputs (round 4, F5): none (only the tires limit the drive, as before), electric or gas, through one
 * gear. Shows what it gives the car: the torque and power curves (round 10, L1), the push against speed with the
 * drag, the push at a few speeds and the top speed (the redline or the drag).
 */
import { useMemo } from 'react';
import { Hint } from './info';
import { useApp, PT_KEYS, PT_META, PT_GAS_ONLY } from '../store';
import { switchPowertrainKind } from '../nodes/edits';
import { currentCar, powertrainOf } from '../optimizer';
import { drivenRadius } from '../../core/tests/run';
import { aeroForces } from '../../core/vehicle/aero';
import { wheelDrive, topSpeed } from '../../core/vehicle/powertrain';
import { torqueCurve, peakOf, pushCurve, curveStartRpm } from '../../core/vehicle/powertrainCurve';
import { PowertrainCurves, PushChart, type ChartMark } from './PowertrainChart';
import { FieldRows, fmt } from './FieldRows';
import { useShownMemo } from './shown';
import { useDisplay } from '../units';
import { EachDrive } from './CornerSettings';
import { VehicleRows } from './VehicleRows';
import { drivelineOf, driveUnits, MAIN_MOTOR } from '../driveline';
import { motorLayout, axleShafts, type ShaftLay, type MotorSits } from '../torqueReaction';

const G = 9.80665;

export function PowertrainBadge() {
  const kind = useApp((s) => s.powertrain.kind);
  return <span className="muted small-text">{kind === 'none' ? 'off' : kind}</span>;
}

/** (Round 24: in nodes/edits.ts, so the node view switches it the same way.) */
const switchKind = switchPowertrainKind;

/**
 * Round 31, R1: the first motor's torque reaction and how it sits (the node view has every motor's): on by default;
 * the shaft, the spin and where it sits automatic (clockwise) until set.
 */
function TorqueReactionRows() {
  const pt = useApp((s) => s.powertrain);
  const settings = useApp((s) => s.settings), corners = useApp((s) => s.corners), driveline = useApp((s) => s.driveline);
  const setPowertrain = useApp((s) => s.setPowertrain);
  const { lay, what } = useMemo(() => {
    const s = useApp.getState();
    const dl = drivelineOf(s);
    const u = driveUnits(dl, s.settings).find((x) => x.motor === MAIN_MOTOR);
    const shafts = axleShafts(s);
    const what = (['front', 'rear'] as const).filter((a) => shafts[a] && u?.corners.some((c) => (a === 'front') === c.startsWith('F')))
      .map((a) => `${a === 'front' ? 'front' : 'rear'} axle ${shafts[a]!.on === 'axle' ? '(a solid axle: the shaft turns it, moving load between its wheels)' : '(its differential on the frame: nothing on a rigid car)'}`);
    return { lay: motorLayout(pt, u?.corners ?? []), what };
  }, [pt, settings, corners, driveline]);
  const SITS: Record<string, string> = { front: 'in the front half', rear: 'in the rear half', axle: 'on the axle (an e-axle)' };
  return (
    <div className="small-text" title="The driveshaft's torque (the wheels' ÷ the differential's final drive, set on its node) turns a solid axle it drives about the car's length, the motor's mounts taking the opposite into the frame. With no engine, from the drive each test asks for.">
      <label className="check-row"><input type="checkbox" checked={lay.reaction} onChange={(e) => setPowertrain({ reaction: e.target.checked })} /> Torque reaction</label>
      {lay.reaction && (
        <div className="jm-row">
          <label>Shaft <select value={pt.shaft ?? 'auto'} onChange={(e) => setPowertrain({ shaft: e.target.value as ShaftLay })}>
            <option value="auto">Automatic ({lay.shaft})</option><option value="lengthwise">Lengthwise</option><option value="crosswise">Crosswise</option>
          </select></label>{' '}
          <label title="Seen from in front of the car (most engines: clockwise)">Spins <select value={lay.spin} onChange={(e) => setPowertrain({ spin: e.target.value as 'cw' | 'ccw' })}>
            <option value="cw">Clockwise</option><option value="ccw">Counter-clockwise</option>
          </select></label>{' '}
          <label>Sits <select value={pt.sits ?? 'auto'} onChange={(e) => setPowertrain({ sits: e.target.value as MotorSits })}>
            <option value="auto">Automatic ({SITS[lay.sits]})</option><option value="front">In the front half</option><option value="rear">In the rear half</option><option value="axle">On the axle (an e-axle)</option>
          </select></label>
        </div>
      )}
      {lay.reaction && <p className="hint">{what.length ? `A lengthwise shaft drives the ${what.join('; the ')}.` : 'No lengthwise shaft (a crosswise motor beside its axle, on the axle, or hub motors): no torque reaction.'}</p>}
    </div>
  );
}

export function PowertrainPanel() {
  const pt = useApp((s) => s.powertrain);
  const setField = useApp((s) => s.setPowertrainField);
  const disp = useDisplay();
  // What it gives this car: the driven wheels' radius, the mass, drag and rolling resistance.
  const vehicle = useApp((s) => s.vehicle), corners = useApp((s) => s.corners), settings = useApp((s) => s.settings), aero = useApp((s) => s.aero);
  const info = useShownMemo(() => {
    const p = powertrainOf({ powertrain: pt });
    if (!p) return null;
    const { problem: prob, asm } = currentCar(useApp.getState());
    if (!asm) return null;
    const r = drivenRadius(prob, asm);
    const dragArea = prob.aero ? aeroForces({ model: prob.aero.model, rho: prob.aero.rho, speed: 10 }, { front: -asm.groundY, rear: -asm.groundY }, { front: -asm.groundY, rear: -asm.groundY }).drag / 100 : 0;
    const rolling = (prob.rollingResistance ?? 0) * prob.mass * G;
    const top = topSpeed(p, r, dragArea, rolling);
    const speeds = [0, 0.25, 0.5, 0.75, 1].map((k) => k * top.v);
    return {
      r, top, mass: prob.mass, dragArea, rows: speeds.map((v) => ({ v, ...wheelDrive(p, v, r), drag: dragArea * v * v + rolling })), powered: prob.settings && Object.values(prob.settings).some((c) => c.drive !== 'none'),
      push: pushCurve(p, r, dragArea, rolling, Math.max(top.v * 1.15, 1)),
    };
  }, [pt, vehicle, corners, settings, aero]);
  // The curves need only the powertrain itself.
  const curves = useMemo(() => {
    const p = powertrainOf({ powertrain: pt });
    if (!p) return null;
    const points = torqueCurve(p);
    const marks: ChartMark[] = [];
    if (p.kind === 'gas') {
      const idle = curveStartRpm(p);
      if (idle > 0) marks.push({ x: idle, label: 'idle' });
      if (p.clutchRpm && p.clutchRpm > idle) marks.push({ x: p.clutchRpm, label: 'clutch' });
    }
    marks.push({ x: p.maxRpm, label: p.kind === 'gas' ? 'redline' : 'max' });
    return { points, peakT: peakOf(points, 'torque'), peakP: peakOf(points, 'power'), marks };
  }, [pt]);
  const keys = PT_KEYS.filter((k) => pt.kind === 'gas' || !PT_GAS_ONLY.includes(k));
  const bothAxles = (['FL', 'RL'] as const).every((l) => settings[l].powered || settings[l === 'FL' ? 'FR' : 'RR'].powered);
  return (
    <>
      <EachDrive />
      {bothAxles && <VehicleRows keys={['driveSplit']} />}
      <div className="jm-row" title="None: only the tires limit how hard the car accelerates (as before). Electric or gas: the motor / engine through one gear limits it too, and with speeds set to Grip only it sets the top speed.">
        <button className={`chip${pt.kind === 'none' ? ' on' : ''}`} onClick={() => switchKind('none')}>None</button>
        <button className={`chip${pt.kind === 'electric' ? ' on' : ''}`} onClick={() => switchKind('electric')}>Electric</button>
        <button className={`chip${pt.kind === 'gas' ? ' on' : ''}`} onClick={() => switchKind('gas')}>Gas</button>
      </div>
      {pt.kind !== 'none' && (
        <FieldRows rows={keys.map((k) => ({ label: PT_META[k].label, field: pt[k], unit: PT_META[k].unit, hint: PT_META[k].hint, onCommit: (t: string) => setField(k, t) }))} />
      )}
      <TorqueReactionRows />
      {curves && <PowertrainCurves {...curves} />}
      {info && info.powered && <PushChart points={info.push} weight={info.mass * G} top={info.top.v} />}
      {info && !info.powered && <p className="hint">No corner is powered: the powertrain has nothing to drive (tick Powered above).</p>}
      {info && info.powered && (
        <>
          <table className="compare-table small-text">
            <thead><tr><th>Speed</th><th>rpm</th><th>Torque</th><th>Power</th><th title="The powertrain's push at the wheels ÷ the car's weight">Push</th><th title="Aero drag + rolling resistance ÷ the car's weight">Drag</th></tr></thead>
            <tbody>
              {info.rows.map((x, i) => (
                <tr key={i}>
                  <td className="num">{disp.format(x.v, 'm/s', 0)}</td>
                  <td className="num" title={x.clutchSlip ? 'The clutch is slipping (the engine held at its rpm)' : undefined}>{fmt(x.rpm, 0)}{x.clutchSlip ? '*' : ''}</td>
                  <td className="num">{disp.format(x.torque, 'N·m', 0)}</td>
                  <td className="num">{disp.format(x.power, 'kW', 1)}</td>
                  <td className="num" title={disp.format(x.force, 'N', 0)}>{fmt(x.force / (info.mass * G), 2)} g</td>
                  <td className="num" title={disp.format(x.drag, 'N', 0)}>{fmt(x.drag / (info.mass * G), 2)} g</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small-text">
            {info.rows.some((x) => x.clutchSlip) && <>* the clutch slips (the engine held at its rpm). </>}
            Top speed on the level <b>{disp.format(info.top.v, 'm/s', 0)}</b> ({info.top.by === 'rpm' ? 'at the most rpm: a taller gear would go faster' : 'where the drag and rolling resistance use all the power'})
            {' '}· driven wheels {disp.format(info.r * 1000, 'mm', 0)} loaded radius.
          </p>
        </>
      )}
      <Hint>
        The push is what the powertrain can give at that speed; the tires may allow less (traction). Tests with speeds set to
        Grip only have no top-speed cap with a powertrain: the power, the gear&apos;s most rpm, aero drag and rolling resistance limit the straights.
        One gear for now (gears and shift points later).
      </Hint>
    </>
  );
}
