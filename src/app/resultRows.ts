/**
 * The results the panels show, as data (R9: the Compare tab shows the same rows for both designs side by
 * side): the Corner results (Readout) and the whole car's (Vehicle results). Values are numbers in base
 * units (formatted with `digits` when shown); `text` stands in where a row isn't a number.
 */
import { deg } from '../core/suspension/characteristics';
import type { RolloverStats } from '../core/vehicle/rollover';
import type { DropResult, DropOutcome } from '../core/tests/drop';
import { injuryDirection } from '../core/tests/injury';
import { energyText } from '../core/tests/rideWorld';
import { directionWords } from '../core/suspension/partForces';
import { dampingRatio } from '../core/suspension/spring';
import { CORNER_IDS, type VehicleResult } from '../core/vehicle/vehicle';
import type { Model } from './useModel';
import type { VehicleModel } from './useVehicle';

export interface ResultRow {
  group: string;
  label: string;
  value?: number;
  digits: number;
  unit: string;
  hint?: string;
  /** Shown instead of the value (not a number: "parallel", "one steered wheel"…). */
  text?: string;
  /** Shown as "value of `of`" (e.g. the pedal force needed of the most). */
  of?: number;
}
const G = 9.80665;
/** A tire under this load (N) is off the ground (as the tests' wheel-lift check). */
const LIFTED = 25;
const r = (group: string, label: string, value: number | undefined | null, digits: number, unit: string, hint?: string): ResultRow =>
  ({ group, label, value: value ?? undefined, digits, unit, ...(hint ? { hint } : {}) });

/** The Corner results (the active corner at the current travel / steer). `damper`: its bump and rebound damping rates. */
export function cornerResultRows(model: Model, damper: { bump: number; rebound: number }): ResultRow[] {
  const cur = model.current;
  if (!cur) return [];
  const c = cur.chars;
  const Gm = 'Geometry';
  const rows: ResultRow[] = [
    r(Gm, 'Camber', deg(c.camber), 3, '°', '+ = top outboard'),
    r(Gm, 'Camber gain', cur.camberGain, 4, '°/mm'),
    r(Gm, 'Toe', deg(c.toe), 3, '°', '+ = toe-in'),
    r(Gm, 'Bump steer', cur.bumpSteer, 4, '°/mm'),
    r(Gm, 'Caster', deg(c.caster), 2, '°', '+ = top rearward'),
    r(Gm, 'Caster gain', cur.casterGain, 4, '°/mm', 'caster change per mm of bump'),
    r(Gm, 'KPI', deg(c.kpi), 2, '°', '+ = top inboard'),
    r(Gm, 'KPI gain', cur.kpiGain, 4, '°/mm'),
    r(Gm, 'Roll camber', cur.rollCamber, 2, '°/°', "Outside wheel's camber change to the ground per degree of body roll: 1 = leans fully with the body, 0 = stays upright (like a solid axle), < 0 = leans into the turn. 1 + camber gain · half track"),
    r(Gm, 'KPI in roll', cur.rollKpi, 2, '°/°', "Outside wheel's KPI change to the ground per degree of body roll: −1 + KPI gain · half track (the body tips the axis outward by the roll)"),
    r(Gm, 'Caster in roll', cur.rollCaster, 3, '°/°', "Outside wheel's caster change per degree of body roll: caster gain · half track"),
    r(Gm, 'Compliance steer, side force', cur.compliance?.lateral.toe, 3, '°/kN', 'Toe change (+ = in) per kN of side force pushing the tire inboard (an outside wheel in a turn), from the frame bushings flexing — arm pivots, link ends (a multilink, a solid axle: its yaw on its links), a custom linkage’s frame joints (Inspector → Chassis → Arm bushings)'),
    r(Gm, 'Compliance camber, side force', cur.compliance?.lateral.camber, 3, '°/kN', 'Camber change (+ = top outboard) per kN of side force pushing the tire inboard'),
    r(Gm, 'Compliance steer, braking', cur.compliance?.braking.toe, 3, '°/kN', 'Toe change (+ = in) per kN of braking force at the contact patch'),
    r(Gm, 'Track change (scrub)', cur.trackChange, 3, 'mm/mm', 'half-track change per mm of bump (+ = contact moves outboard): tire scrub over bumps'),
    r(Gm, 'Scrub radius', c.scrubRadius, 1, 'mm', '+ = axis inboard at ground'),
    r(Gm, 'Mechanical trail', c.mechanicalTrail, 1, 'mm', '+ = axis ahead at ground'),
    r(Gm, 'Kingpin offset @ WC', c.kingpinOffsetAtWheelCenter, 1, 'mm'),
    r(Gm, 'Caster offset @ WC', c.casterOffsetAtWheelCenter, 1, 'mm'),
    r(Gm, 'FVSA', c.fvsa, 0, 'mm', '+ = IC inboard'),
    r(Gm, 'Roll center height', c.rollCenterHeight, 1, 'mm', 'mirrored corner'),
    r(Gm, 'Roll center migration', cur.rcMigration, 2, 'mm/mm', 'roll-center height change per mm of heave (bump)'),
    r(Gm, 'SVSA', c.svsa, 0, 'mm', '+ = IC behind'),
    r(Gm, 'Anti angle (contact)', deg(c.antiAngleContact), 2, '°'),
    r(Gm, 'Half track', c.halfTrack, 1, 'mm'),
    r(Gm, 'Wheel center Y', c.wheelCenter.y, 1, 'mm'),
    r(Gm, 'Ground Y', cur.loaded ? cur.loaded.groundY : c.groundY, 1, 'mm', 'ride height = −ground Y'),
  ];
  const sp = cur.spring;
  if (sp) {
    const S = 'Spring & ride';
    rows.push(
      r(S, 'Wheel travel', cur.travel, 1, 'mm', 'wheel center, + = bump'),
      r(S, 'Sprung load on spring', sp.sprungLoad, 0, 'N', '(corner load − unsprung weight) × load factor'),
      r(S, 'Spring force', sp.force, 0, 'N'),
      r(S, 'Spring length', sp.length, 1, 'mm'),
      r(S, 'Spring compression', sp.compression, 1, 'mm', 'from free length'),
      r(S, 'Motion ratio', sp.motionRatio, 3, '', 'spring mm per wheel mm'),
      r(S, 'Wheel rate', sp.wheelRate, 1, 'N/mm'),
      r(S, 'Tire rate', sp.tireRate, 0, 'N/mm'),
      r(S, 'Ride rate', sp.rideRate, 1, 'N/mm', 'wheel rate in series with tire'),
      r(S, 'Ride frequency', sp.frequency, 2, 'Hz', 'sprung corner'),
      r(S, 'Damping ratio, bump', dampingRatio(damper.bump, sp.motionRatio, sp.rideRate, sp.sprungLoad / G), 2, '', 'ζ = damper rate · MR² / (2·√(ride rate · sprung mass)). 0.25–0.4 ride, 0.6–0.7 handling'),
      r(S, 'Damping ratio, rebound', dampingRatio(damper.rebound, sp.motionRatio, sp.rideRate, sp.sprungLoad / G), 2, ''),
    );
  }
  const l = cur.loaded;
  if (l) {
    const T = 'Tire & contact patch';
    rows.push(
      r(T, 'Tire load', l.force.force, 0, 'N'),
      r(T, 'Deflection', l.deflection, 2, 'mm', 'ground rise vs. rigid tire'),
      r(T, 'Patch area', l.patch.area / 100, 1, 'cm²'),
      r(T, 'Patch length', l.patch.length, 1, 'mm'),
      r(T, 'Patch width', l.patch.sMax - l.patch.sMin, 1, 'mm', 'along the axle'),
      r(T, 'Inclination', deg(l.patch.inclination), 3, '°', 'wheel vs. ground normal'),
      r(T, 'Pressure (gauge)', l.force.pressureGauge, 2, 'kPa', 'operating'),
      r(T, 'Air volume change', l.force.volumeChangeRatio !== undefined ? l.force.volumeChangeRatio * 100 : undefined, 3, '%'),
      r(T, 'Effective scrub', l.effectiveScrubRadius, 1, 'mm', 'to patch centroid'),
      r(T, 'Effective trail', l.effectiveTrail, 1, 'mm', 'to patch centroid'),
    );
  }
  // Round 17, R10: each part's strength, weakest first.
  const st = model.strength;
  if (st) for (const p of st.parts) rows.push(r('Part strength', p.part, p.multiple, 2, '×',
    `The least tire force that breaks it: ${p.multiple.toFixed(2)}× this corner’s static load: ${((p.multiple * st.staticLoad) / 1000).toFixed(1)} kN (the static load ${(st.staticLoad / 1000).toFixed(2)} kN), pushing the tire ${directionWords(p.dir)} (its worst way within a grip of 2, at the design height). `
    + `Rated as the tests’ part check: its largest force over the 1-2-3 cases × ${fmtLimit(st.limit)} ÷ 3. View → Part strength draws it on the corner`));
  return rows;
}
const fmtLimit = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

const DROP_HINT = 'The highest flat drop with nothing broken and the driver unhurt: the car held level in its rest pose, raised this much over level ground and let go from a standstill (its wheels drop toward their droop as it falls). Judged as a test run judges it, by the Default pass rules: Part overloaded (past 4.5× a corner’s static load at its tire, its parts each against their own rating), Frame gave way (past 6× at a wheel on its bump travel stop) and Driver injury (about 5 % risk). Found by dropping it from heights in turn, to 1 cm, up to 3 m';
/** What fails in a drop: the first part that broke, or the driver. */
export function dropFailText(d: DropOutcome): string {
  if (d.broke) return `${d.broke.id} ${d.broke.part ?? 'corner'} breaks (${d.broke.ratio.toFixed(2)}× its rating; ${d.broke.r.toFixed(2)}× the static load at its tire)`;
  if (d.bent) return `${d.bent.id} frame gives way at its bump travel stop (${energyText(d.bent.J)} taken, bent about ${d.bent.mm.toFixed(0)} mm)`;
  if (d.hurt) return `driver injury: thrown ${injuryDirection(d.hurt.axis, d.hurt.dr)} (a dynamic response of ${Math.abs(d.hurt.dr).toFixed(1)}, past ${Math.abs(d.hurt.limit).toFixed(1)})`;
  return d.unstable ? 'the simulation became unstable' : 'nothing';
}
/** Round 11, M4d: the drop height rows. */
export function dropRows(B: string, drop: DropResult | null | 'pending'): ResultRow[] {
  if (drop === 'pending') return [{ ...r(B, 'Drop height', undefined, 0, 'mm', 'Working out…'), text: '…' }];
  if (!drop) return [];
  if ('why' in drop) return [{ ...r(B, 'Drop height', undefined, 0, 'mm', DROP_HINT), text: `not found: ${drop.why}` }];
  return [
    r(B, drop.above ? 'Drop height (nothing fails up to the most tried)' : 'Drop height', drop.height * 1000, 0, 'mm', DROP_HINT),
    r(B, 'Drop height: lands at', drop.at.landing * 3.6, 1, 'km/h', 'The body’s speed down as its first tire touches, dropped from the drop height'),
    ...(drop.past ? [{ ...r(B, 'Drop height: what fails above it', undefined, 0, '', `Dropped from ${Math.round(drop.past.height * 1000)} mm (landing at ${(drop.past.landing * 3.6).toFixed(1)} km/h), the first thing to fail`), text: dropFailText(drop.past) }] : []),
  ];
}

/** Vehicle results' grip rows: the most grip use of the tires on the ground, and which (if any) are off it. */
export function gripRows(res: VehicleResult): ResultRow[] {
  const g = res.grip;
  if (!g) return [];
  // A tire off the ground (a jump, a kerb in playback) has no grip to share out: its share would mean nothing.
  const off = CORNER_IDS.filter((id) => res.corners[id].tireLoad < LIFTED);
  const on = CORNER_IDS.filter((id) => !off.includes(id));
  const label = 'Most grip use (any tire)';
  return [
    on.length ? r('Grip', label, 100 * Math.max(...on.map((id) => g.corners[id].utilization)), 0, '%', 'The worst share of its grip of a tire on the ground, in this state')
      : { ...r('Grip', label, null, 0, '%'), text: 'all off the ground' },
    ...(off.length ? [{ ...r('Grip', 'Off the ground', null, 0, '', `Under ${LIFTED} N of load`), text: off.join(', ') }] : []),
  ];
}

/** The whole car's results (Vehicle results), the corners' loads, travels, inclinations and toes included. */
/** The FL + RR tires' share of the four tire loads, %. */
export function crossWeight(res: { corners: Record<'FL' | 'FR' | 'RL' | 'RR', { tireLoad: number }> }): number | undefined {
  const c = res.corners, tot = c.FL.tireLoad + c.FR.tireLoad + c.RL.tireLoad + c.RR.tireLoad;
  return tot > 0 ? ((c.FL.tireLoad + c.RR.tireLoad) / tot) * 100 : undefined;
}

/** `rollover`: the rollover stats (Vehicle results, worked out in a worker: 'pending' meanwhile); absent: no rollover rows. `drop`: the drop height (round 11, M4d), the same way. */
export function vehicleResultRows(model: VehicleModel | null, rollover?: RolloverStats | null | 'pending', drop?: DropResult | null | 'pending'): ResultRow[] {
  const res = model?.result;
  if (!model || !res) return [];
  const t = model.transfer;
  const rows: ResultRow[] = [];
  rows.push(...gripRows(res));
  if (res.aero) {
    const A = 'Aero', lift = res.aero.liftF + res.aero.liftR, has = Math.abs(lift) > 1e-6;
    rows.push(
      r(A, 'Drag', res.aero.drag, 0, 'N', 'On the body, rearward; the driven tires push against it'),
      r(A, 'Downforce, front axle', -res.aero.liftF, 0, 'N', '− = lift'),
      r(A, 'Downforce, rear axle', -res.aero.liftR, 0, 'N'),
      { ...r(A, 'Aero balance (front share)', has ? (res.aero.liftF / lift) * 100 : undefined, 1, '%', 'Moves with ride height (maps), roll (roll sensitivity) and, over time, sideslip'), ...(has ? {} : { text: '—' }) },
      { ...r(A, 'Center of pressure, behind the front axle', has ? (res.aero.liftR / lift) * model.wheelbase : undefined, 0, 'mm', 'Where the downforce acts along the car'), ...(has ? {} : { text: '—' }) },
    );
  }
  const B = 'Body';
  rows.push(
    r(B, 'Roll', deg(res.pose.roll), 3, '°', '+ = top leans toward −X (right)'),
    r(B, 'Pitch', deg(res.pose.pitch), 3, '°', '+ = nose down'),
    r(B, 'Heave', res.pose.heave, 2, 'mm', 'chassis rise from design'),
    // Round 31, R2: a frame that twists.
    ...(res.pose.twist !== undefined ? [r(B, 'Frame twist (rear half to front)', deg(res.pose.twist), 3, '°', '+ = the rear half’s left side up against the front half (Vehicle inputs → Frame twist stiffness)')] : []),
    r(B, 'Ride height, front axle', model.rideHeight.front, 1, 'mm', 'frame bottom to ground (the lowest frame mount, less the frame offset)'),
    r(B, 'Ride height, rear axle', model.rideHeight.rear, 1, 'mm'),
    // Round 16, R6b: the diagonal's share of the tire loads (50 % = balanced); a corner's own ride height moves it.
    r(B, 'Cross weight (FL + RR)', crossWeight(res), 1, '%', 'The front-left and rear-right tires’ share of the load, in this state (at rest with no g set): 50 % is balanced; above, the car turns right more readily than left. A corner’s own ride height (Whole car → Static ride height) moves it'),
    r(B, `Ground clearance${model.groundClearance ? ` (${model.groundClearance.what})` : ''}`, model.groundClearance?.value, 1, 'mm', 'the lowest of the frame bottom and the suspension parts'),
    r(B, 'Roll center height, front', model.rollCenters.front?.h, 1, 'mm', 'from the actual left/right corners'),
    r(B, 'Roll center height, rear', model.rollCenters.rear?.h, 1, 'mm'),
    r(B, 'Roll center lateral, front', model.rollCenters.front?.x, 1, 'mm', '+ = left of centerline'),
    r(B, 'Rollover threshold (rigid)', model.rolloverG, 2, 'g', 'half track ÷ CG height'),
    ...(rollover === 'pending' ? [{ ...r(B, 'Inside wheels lift at', undefined, 2, 'g', 'Working out…'), text: '…' }] : rollover ? [
      { ...r(B, 'Inside wheels lift at', rollover.liftOffG ?? undefined, 2, 'g', 'Lateral g at which an inside wheel unloads (its tire carries no more than the wheel itself: the spring is spent and the wheel hangs from the body), the whole car solved (body roll, tire squash, the CG moving out): below the rigid threshold. The Rollover goal (Optimize menu) keeps it above a value'), ...(rollover.liftOffG === null ? { text: 'not found (no lift before the solve gives up)' } : {}) },
      r(B, 'Tipping angle', rollover.tippingAngle, 1, '°', 'Roll of the whole car (about the outside contact patches) at which its CG is over them: atan(half track ÷ CG height)'),
      r(B, 'Trip speed', rollover.tripSpeed * 3.6, 1, 'km/h', 'Least sideways speed that tips it over when its tires are stopped at once (a curb, soft ground): the energy to lift the CG over the outside contact patches, with the roll inertia about them'),
    ] : []),
    ...(drop === undefined ? [] : dropRows(B, drop)),
    ...model.ackermannLines.map((a) => {
      const row = r(B, `Ackermann lines cross, ${a.axle}`, a.cross && a.lines.length >= 2 ? (a.axle === 'front' ? a.cross.z - a.target.z : a.target.z - a.cross.z) : undefined, 0, 'mm',
        `Top view: lines from each steered wheel's steering axis through its steering arm's outer joint (View → Ackermann lines). Distance of their crossing past (+) or short of (−) the ${a.target.label.toLowerCase()}, where classic 100 % Ackermann puts it. Parallel = parallel steer. Drag the crossing or a line's handle in the Vehicle view to move the outer tie-rod joints. A rule for near straight ahead: Ackermann % in the Corner view shows what the linkage really does.`);
      return a.lines.length < 2 ? { ...row, text: 'one steered wheel' } : !a.cross ? { ...row, text: 'parallel' } : row;
    }),
  );
  const L = 'Lateral load transfer', tot = t.front.total + t.rear.total;
  rows.push(
    r(L, 'Front total', t.front.total, 0, 'N', '+ = outside tire gains load'),
    r(L, 'Front, through links (roll center)', t.front.geometric, 0, 'N'),
    r(L, 'Front, through springs (body roll)', t.front.elastic, 0, 'N'),
    r(L, 'Rear total', t.rear.total, 0, 'N'),
    r(L, 'Rear, through links (roll center)', t.rear.geometric, 0, 'N'),
    r(L, 'Rear, through springs (body roll)', t.rear.elastic, 0, 'N'),
    { ...r(L, 'Front share (LLTD)', Math.abs(tot) < 1 ? undefined : 100 * t.lltdFront, 1, '%', 'Front axle share of the total lateral load transfer'), ...(Math.abs(tot) < 1 ? { text: '—' } : {}) },
    r(L, 'Roll stiffness, front', model.rollStiffness.front, 0, 'N·m/°', 'Load moved through the springs (springs, anti-roll bar, heave spring) × track ÷ body roll, at this cornering. — without cornering'),
    r(L, 'Roll stiffness, rear', model.rollStiffness.rear, 0, 'N·m/°'),
    r(L, 'Roll stiffness, front share', (100 * model.rollStiffness.front) / (model.rollStiffness.front + model.rollStiffness.rear), 1, '%'),
    r(L, 'Roll gradient', model.rollGradient, 2, '°/g', 'Body roll per g of cornering (this state)'),
  );
  const K = 'Braking & acceleration';
  rows.push(r(K, 'Load moved onto the front axle', model.frontLoadGain, 0, 'N', 'Front axle load minus its static load (negative = moved to the rear)'));
  if (res.hitch) rows.push(
    r(K, 'Hitch: tongue load (down on the car)', -res.hitch.force.y, 0, 'N', 'Static tongue weight plus the load shift from braking / accelerating'),
    r(K, 'Hitch: trailer push (+) / pull (−)', res.hitch.force.z, 0, 'N', 'Along the car: + pushes it forward (braking without trailer brakes)'),
    r(K, 'Hitch: side force on the car', res.hitch.force.x, 0, 'N', '+ = toward the left; cornering, the trailer pulls the hitch outward'),
  );
  // Round 31, R1: the driveshafts' torque reaction, and the load it moves (the same car without it).
  for (const axle of ['front', 'rear'] as const) {
    const x = res.torqueReaction?.[axle];
    if (x && Math.abs(x.torque) > 0.5) rows.push(r(K, `Torque reaction: ${axle} driveshaft`, x.torque, 0, 'N·m', 'The axle’s wheel torque ÷ its final drive. A solid axle it drives is turned about the car’s length (the motor’s mounts take the opposite into the frame).'));
  }
  if (model.torqueShift && CORNER_IDS.some((id) => Math.abs(model.torqueShift![id]) > 0.5)) {
    const sh = model.torqueShift;
    rows.push({ ...r(K, 'Torque reaction: load it moves', undefined, 0, 'N', 'Each tire’s load less what it would be without the torque reaction: the axle the shaft turns, and the other axle through the body'), text: CORNER_IDS.map((id) => `${id} ${sh[id] >= 0 ? '+' : '−'}${Math.abs(sh[id]).toFixed(0)}`).join(', ') });
  }
  if (res.brakePedal) rows.push({ ...r(K, 'Pedal force this braking needs', res.brakePedal.needed, 0, 'N', 'Brake hydraulics: more than the most = the brakes are too weak for this braking'), of: res.brakePedal.max });
  rows.push(
    r(K, 'Anti-dive, braking (front)', model.antiDive, 1, '%', 'tan θ · (wheelbase / CG height) · front brake share; θ from the side-view IC (contact patch for outboard brakes, wheel center for inboard)'),
    r(K, 'Anti-lift, braking (rear)', model.antiLift, 1, '%'),
    r(K, 'Anti-squat, accelerating (rear)', model.antiSquat, 1, '%', 'Powered rear corners: θ from the wheel center (chassis diff) or contact patch (hub motor), × rear drive share'),
    r(K, 'Anti-lift, accelerating (front)', model.antiLiftAccel, 1, '%', 'Powered front corners'),
  );
  for (const id of CORNER_IDS) {
    const c = res.corners[id], v = model.corners[id], C = 'Corners';
    rows.push(
      r(C, `${id} load`, c.tireLoad, 0, 'N'),
      r(C, `${id} load change from static`, c.tireLoad - model.staticLoads[id], 0, 'N'),
      r(C, `${id} longitudinal force`, c.longitudinalForce, 0, 'N', '− braking, + drive'),
      r(C, `${id} travel`, c.travel, 1, 'mm'),
      r(C, `${id} inclination`, deg(c.inclination), 2, '°', 'wheel vs. ground, + = top toward that corner’s outboard side'),
      r(C, `${id} toe`, v ? deg(v.chars.toe) : undefined, 2, '°', '+ = toe-in'),
    );
  }
  return rows;
}

/** The rows' names, for the search (the ones a car usually has; a test checks them against the rows). */
export const RESULT_LABELS: Record<'corner' | 'vehicle', Record<string, string[]>> = {
  corner: {
    Geometry: ['Camber', 'Camber gain', 'Toe', 'Bump steer', 'Caster', 'Caster gain', 'KPI', 'KPI gain', 'Roll camber', 'KPI in roll', 'Caster in roll', 'Compliance steer, side force', 'Compliance camber, side force',
      'Compliance steer, braking', 'Track change (scrub)', 'Scrub radius', 'Mechanical trail', 'Kingpin offset @ WC', 'Caster offset @ WC', 'FVSA', 'Roll center height', 'Roll center migration', 'SVSA', 'Anti angle (contact)',
      'Half track', 'Wheel center Y', 'Ground Y'],
    'Spring & ride': ['Wheel travel', 'Sprung load on spring', 'Spring force', 'Spring length', 'Spring compression', 'Motion ratio', 'Wheel rate', 'Tire rate', 'Ride rate', 'Ride frequency', 'Damping ratio, bump', 'Damping ratio, rebound'],
    'Tire & contact patch': ['Tire load', 'Deflection', 'Patch area', 'Patch length', 'Patch width', 'Inclination', 'Pressure (gauge)', 'Air volume change', 'Effective scrub', 'Effective trail'],
  },
  vehicle: {
    Grip: ['Most grip use (any tire)'],
    Body: ['Roll', 'Pitch', 'Heave', 'Ride height, front axle', 'Ride height, rear axle', 'Cross weight (FL + RR)', 'Roll center height, front', 'Roll center height, rear', 'Roll center lateral, front', 'Rollover threshold (rigid)',
      'Inside wheels lift at', 'Tipping angle', 'Trip speed', 'Drop height'],
    'Lateral load transfer': ['Front total', 'Front, through links (roll center)', 'Front, through springs (body roll)', 'Rear total', 'Rear, through links (roll center)', 'Rear, through springs (body roll)', 'Front share (LLTD)',
      'Roll stiffness, front', 'Roll stiffness, rear', 'Roll stiffness, front share', 'Roll gradient'],
    'Braking & acceleration': ['Load moved onto the front axle', 'Anti-dive, braking (front)', 'Anti-lift, braking (rear)', 'Anti-squat, accelerating (rear)', 'Anti-lift, accelerating (front)'],
  },
};
