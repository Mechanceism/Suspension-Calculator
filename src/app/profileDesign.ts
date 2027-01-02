/**
 * A whole design built from a car profile (carProfileData.ts): every corner's suspension type and points, the springs
 * (from a ride frequency), dampers (from critical damping), tires, travel and the vehicle inputs (mass, CG, wheelbase,
 * brakes and drive). The points are the sample layouts scaled to the car's tire size (height and length) and track
 * (width), then tuned (round 47); everything stays editable.
 *
 * Imported only by the store (round 47, B10: the default car is built here while the store starts): the store's
 * functions are used only when a design is built, so this module is always ready before the store's own code runs.
 * Take these from the store or carProfiles.ts, not from here.
 */
import { formatValue, type Quantity } from '../core/units/units';
import { vec3, type Vec3 } from '../core/math/vec3';
import { DoubleWishbone, type DoubleWishboneGeometry } from '../core/suspension/doubleWishbone';
import type { CornerId } from '../core/vehicle/vehicle';
import { tuneGeometry } from '../core/suspension/tune';
import type { AxleSpec, CarProfileSpec } from './carProfileData';
import {
  baseDesign, editableFromGeometry, fittedSpring, toGeometry, vehicleStaticLoads, BRAKE_META, FADE_META, BRAKE_MORE_META, MF_META,
  type BrakeSettings, type MFKey,
  type CornerDesign, type DesignState, type CornerSettings, type Field,
} from './store';

const G = 9.80665;
const field = (value: number, quantity: Quantity = 'length'): Field => ({ text: formatValue(value, quantity), value });
const round = (v: number, step = 1) => Math.round(v / step) * step;

/** A geometry scaled: x (across the car) by sx, height and length by s. The wheel's spin axis is unchanged. */
export function scaleGeometry(g: DoubleWishboneGeometry, sx: number, s: number): DoubleWishboneGeometry {
  const v = (p: Vec3): Vec3 => vec3(p.x * sx, p.y * s, p.z * s);
  const walk = (o: unknown, key = ''): unknown => {
    if (Array.isArray(o)) return o.map((x) => walk(x));
    if (!o || typeof o !== 'object') return o;
    const r = o as Record<string, unknown>;
    if (key !== 'spinAxis' && typeof r.x === 'number' && typeof r.y === 'number' && typeof r.z === 'number' && Object.keys(r).length === 3) return v(r as unknown as Vec3);
    return Object.fromEntries(Object.entries(r).map(([k, x]) => [k, walk(x, k)]));
  };
  const out = walk(g) as DoubleWishboneGeometry;
  return { ...out, wheel: { ...out.wheel, spinAxis: g.wheel.spinAxis, radius: g.wheel.radius * s, width: (g.wheel.width ?? 205) * sx } };
}


/** Damper length (mm) at a travel; NaN when the corner can't be solved there. */
function damperLength(g: DoubleWishboneGeometry, travel: number): number {
  try {
    const st = new DoubleWishbone(g).solve({ travel, rack: 0 });
    const a = st.points.damperChassis, b = st.points.damperArm;
    return st.solve.status === 'converged' && a && b ? Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) : NaN;
  } catch {
    return NaN;
  }
}

/** A corner design for one axle of a profile, its spring and dampers sized for this corner's sprung load. */
/** Every point raised by dy (mm): the corner moved up or down on the chassis. */
function shiftGeometry(g: DoubleWishboneGeometry, dy: number): DoubleWishboneGeometry {
  const walk = (o: unknown, key = ''): unknown => {
    if (Array.isArray(o)) return o.map((x) => walk(x));
    if (!o || typeof o !== 'object') return o;
    const r = o as Record<string, unknown>;
    if (key !== 'spinAxis' && typeof r.x === 'number' && typeof r.y === 'number' && typeof r.z === 'number' && Object.keys(r).length === 3) return vec3(r.x as number, (r.y as number) + dy, r.z as number);
    return Object.fromEntries(Object.entries(r).map(([k, x]) => [k, walk(x, k)]));
  };
  return walk(g) as DoubleWishboneGeometry;
}

/** The ground under an axle's tire as scaled (wheel center height − radius), mm in the corner frame. */
const groundOf = (a: AxleSpec) => {
  const s = a.tire.diameter / 2 / a.layout.wheel.radius;
  return a.layout.wheel.center.y * s - a.tire.diameter / 2;
};

/**
 * `ground`: where the tires touch at the design position (mm): the corner is moved up or down so its tire
 * touches there, so a car with different front and rear wheels sits level on all four (round 4: the
 * lawnmower's 381 mm front and 508 mm rear wheels left the front tires ≈ 25 mm off the ground, and it
 * couldn't settle).
 */
function axleDesign(base: CornerDesign, a: AxleSpec, cornerLoad: number, droop: number, bump: number, ground = groundOf(a)): CornerDesign {
  const baseG = a.layout;
  const s = a.tire.diameter / 2 / baseG.wheel.radius;
  const sx = a.halfTrack / baseG.wheel.center.x;
  const g = tuneGeometry(shiftGeometry(scaleGeometry(baseG, sx, s), ground - groundOf(a)), a.tune);
  const ed = editableFromGeometry(g);
  const geom = {
    ...ed,
    scalars: {
      ...ed.scalars,
      staticCamber: field(a.camber, 'angle'), ...(a.toe ? { staticToe: field(a.toe, 'angle') } : {}),
      tireDiameter: field(a.tire.diameter), tireWidth: field(a.tire.width), rimDiameter: field(a.tire.rim),
    },
  };
  const geo = toGeometry(geom);
  // Motion ratio (damper / wheel) near ride height and the damper lengths over the travel.
  const l0 = damperLength(geo, 0);
  const mr = Math.abs((damperLength(geo, -5) - damperLength(geo, 5)) / 10) || 1;
  const lMax = damperLength(geo, -droop), lMin = damperLength(geo, bump);
  const sprung = Math.max(0, cornerLoad / G - a.unsprung);
  const wheelRate = (sprung * (2 * Math.PI * a.rideHz) ** 2) / 1000; // N/mm
  const springRate = round(wheelRate / (mr * mr), 0.5) || 1;
  const crit = 2 * Math.sqrt(wheelRate * 1000 * sprung); // N·s/m at the wheel
  const bumpC = round((a.zeta * crit) / (mr * mr), 10);
  const spring = fittedSpring(geom, {
    ...base.spring, cornerLoad: field(round(cornerLoad), 'force'), unsprungMass: field(a.unsprung, 'mass'), springRate: field(springRate, 'rate'),
  });
  const ext = Number.isFinite(lMax) ? lMax + 5 : (Number.isFinite(l0) ? l0 + droop * mr + 5 : base.damper.maxLength.value);
  const comp = Number.isFinite(lMin) ? lMin - 5 : (Number.isFinite(l0) ? l0 - bump * mr - 5 : base.damper.minLength.value);
  const damper = {
    ...base.damper,
    maxLength: field(round(ext)), minLength: field(round(comp)), bumpStopLength: field(round(comp + 0.15 * (ext - comp))),
    bumpStopRate: field(round(Math.max(50, springRate * 6), 10), 'rate'), bumpStopDamping: field(round(3 * bumpC, 10), 'damping'),
    bumpDamping: field(bumpC, 'damping'), reboundDamping: field(round(1.6 * bumpC, 10), 'damping'),
    bumpDampingHigh: field(round(bumpC / 2, 10), 'damping'), reboundDampingHigh: field(round(0.8 * bumpC, 10), 'damping'),
  };
  return {
    ...base, geom, spring, damper,
    tire: { ...base.tire, pressure: field(a.tire.pressure, 'pressure') },
    tireSizeText: a.tire.text,
  };
}

/** The whole design for a profile, nothing locked (carProfileDesign adds the profile's locks). */
export function profileDesign(p: CarProfileSpec): DesignState {
  const d = baseDesign();
  const cgZ = -(1 - p.frontShare) * p.wheelbase;
  const vehicle = {
    ...d.vehicle,
    mass: field(p.mass, 'mass'), cgX: field(0), cgY: field(p.cgHeight), cgZ: field(round(cgZ, 0.1)), wheelbase: field(p.wheelbase),
    // (Round 47, B11: the class's tires, frame and seat.)
    ...(p.tireParts?.rolling !== undefined ? { rollingResistance: field(p.tireParts.rolling, 'ratio') } : {}),
    ...(p.tireParts?.relaxation !== undefined ? { relaxation: field(p.tireParts.relaxation) } : {}),
    ...(p.tireParts?.damping !== undefined ? { tireDamping: field(p.tireParts.damping, 'damping') } : {}),
    ...(p.frameTwist ? { frameStiffness: field(p.frameTwist, 'ratio') } : {}),
    ...(p.seat ? { seatAhead: field(round(-cgZ - p.seat.behindFront)), seatAbove: field(round(p.seat.height - p.cgHeight)) } : {}),
    brakeBias: field(p.brakeBias * 100, 'percent'), driveSplit: field(p.driveSplit * 100, 'percent'),
    rollInertia: field(p.inertia[0], 'ratio'), pitchInertia: field(p.inertia[1], 'ratio'), yawInertia: field(p.inertia[2], 'ratio'),
  };
  const links = { frontPair: true, rearPair: true, rearFromFront: false };
  // Static loads from a first pass (they depend only on the contact points, which the springs don't move).
  // The default corner design (only the corner's own fields: spreading the whole design state into a corner
  // would carry its vehicle, links and corners along).
  const base = d.corners.FL;
  // Both axles' tires on one ground: the front's.
  const ground = groundOf(p.front);
  const first: CornerDesign = axleDesign(base, p.front, 1000, p.droop, p.bump, ground);
  const firstR: CornerDesign = axleDesign(base, p.rear, 1000, p.droop, p.bump, ground);
  const loads = vehicleStaticLoads(vehicle, { FL: first, FR: first, RL: firstR, RR: firstR }, links);
  const front = axleDesign(base, p.front, loads.FL, p.droop, p.bump, ground);
  const rear = axleDesign(base, p.rear, loads.RL, p.droop, p.bump, ground);
  const powered = (id: CornerId) => p.drive === 'all' || (p.drive === 'front') === id.startsWith('F');
  const settings = Object.fromEntries((['FL', 'FR', 'RL', 'RR'] as CornerId[]).map((id) => [id, {
    ...d.settings[id], steered: id.startsWith('F'), powerSteering: id.startsWith('F') && p.steering.assist > 0, powered: powered(id),
    brake: p.brakes === 'rear' && id.startsWith('F') ? 'none' : p.rearDriveline && id.startsWith('R') ? 'driveline' : 'outboard', abs: p.abs, diff: p.diff,
  } satisfies CornerSettings])) as Record<CornerId, CornerSettings>;
  // The tire grip model's nominal load and pressure at this car's static tire load and set pressure (the
  // generic coefficients are relative to them; left at a light car's 1 kN, a heavy car's tires read as
  // having almost no grip).
  const meanLoad = (loads.FL + loads.FR + loads.RL + loads.RR) / 4;
  // (Round 24, W13: on every Tire model node.)
  // (Round 47, B11: the class's own grip coefficients.)
  const ownGrip = Object.fromEntries(Object.entries(p.tireParts?.grip ?? {}).map(([k, v]) => [k, field(v as number, MF_META[k as MFKey].quantity)]));
  const tires = d.tires.map((t) => ({ ...t, grip: { ...t.grip, ...ownGrip, fz0: field(round(meanLoad, 10), 'force'), p0: field((p.front.tire.pressure + p.rear.tire.pressure) / 2, 'pressure') } }));
  // Round 47, B11: the load cases the car's own tires can reach (the generic 1 g is past a mower's, pickup's or UTV's grip, and
  // a mower's rollover): 90 % of the peak grip, down to 0.05 g; cornering at most 80 % of the static rollover threshold.
  const down = (g: number) => Math.floor(g * 20 + 1e-9) / 20;
  const peak = (k: 'pDy1' | 'pDx1') => tires[0]!.grip[k].value;
  const rollover = (p.front.halfTrack + p.rear.halfTrack) / 2 / p.cgHeight;
  const vehicleOptimizer = { ...d.vehicleOptimizer, lateralG: field(down(Math.min(0.9 * peak('pDy1'), 0.8 * rollover)), 'ratio'), brakingG: field(down(0.9 * peak('pDx1')), 'ratio') };
  // (Round 47, B11: the class's own brakes over the fields' starting values.)
  const brakeQ = (k: string): Quantity => ((BRAKE_META as Record<string, { quantity: Quantity }>)[k] ?? (FADE_META as Record<string, { quantity: Quantity }>)[k] ?? (BRAKE_MORE_META as Record<string, { quantity: Quantity }>)[k])!.quantity;
  const brakes: BrakeSettings = p.brakeParts ? {
    ...d.brakes,
    ...Object.fromEntries(Object.entries(p.brakeParts).filter(([, v]) => typeof v === 'number').map(([k, v]) => [k, field(v as number, brakeQ(k))])),
    ...(p.brakeParts.drumF !== undefined ? { drumF: p.brakeParts.drumF } : {}), ...(p.brakeParts.drumR !== undefined ? { drumR: p.brakeParts.drumR } : {}),
  } : d.brakes;
  const bar = (rate: number) => (rate > 0 ? { antiRollBar: 'wheelRate' as const, arbRate: field(rate, 'rate') } : { antiRollBar: 'none' as const });
  return {
    ...d,
    ...front,
    presetId: 'custom',
    steer: {
      ...d.steer, cFactor: field(p.rack[0]), rackLimit: field(p.rack[1]),
      // (Round 21: the power steering's watts — none: the default's, unused — and the return check's speed and turn.)
      ...(p.steering.assist > 0 ? { assistPower: field(p.steering.assist, 'ratio') } : {}),
      returnSpeed: field(p.steering.returnKmh / 3.6, 'speed'), returnG: field(p.steering.returnG, 'ratio'),
    },
    droop: p.droop, bump: p.bump,
    corners: { FL: front, FR: front, RL: rear, RR: rear },
    links, settings, vehicle, tires, brakes, vehicleOptimizer,
    // (Round 47, B11/B12: the class's steering damper and its free play when worn.)
    shimmy: { ...d.shimmy, ...(p.steering.damper !== undefined ? { shimDamper: field(p.steering.damper, 'ratio') } : {}), ...(p.steering.freePlay !== undefined ? { freePlay: field(p.steering.freePlay, 'angle') } : {}) },
    ...(p.aero ? { aero: { ...d.aero, on: true, file: null, CdA: field(p.aero.CdA, 'ratio'), downF: field(p.aero.downF, 'ratio'), downR: field(p.aero.downR, 'ratio') } } : {}),
    ...(p.hitchRating ? { tow: { ...d.tow, tongueLimit: field(p.hitchRating, 'mass') } } : {}),
    powertrain: {
      ...d.powertrain, kind: p.engine.electric ? 'electric' : 'gas',
      peakTorque: field(p.engine.torque, 'torque'), torqueRpm: field(p.engine.torqueRpm, 'ratio'), peakPower: field(p.engine.power, 'power'), powerRpm: field(p.engine.powerRpm, 'ratio'),
      maxRpm: field(p.engine.redline, 'ratio'), idleRpm: field(p.engine.idle, 'ratio'), clutchRpm: field(p.engine.clutch, 'ratio'),
      ratio: field(round(p.engine.ratio, 0.01), 'ratio'), efficiency: field(p.engine.efficiency, 'percent'),
      ...(p.engine.shaft ? { shaft: p.engine.shaft } : {}), ...(p.engine.sits ? { sits: p.engine.sits } : {}),
    },
    shared: { front: { ...d.shared.front, ...bar(p.bars[0]) }, rear: { ...d.shared.rear, ...bar(p.bars[1]) } },
  };
}
