/**
 * Round 18, S8: tire temperature from physics (docs/MATH.md § Tire temperature). Two temperatures per tire, °C:
 *
 *  - the **tread** (its surface layer, 3 mm of rubber over the tread's width and circumference), heated by the share of
 *    the friction power that goes into the tire, F_x·v_sx + F_y·v_sy (the sliding speeds in the patch: the slip ratio's
 *    and the slip angle's, κ·v and tan α·v — a spinning or locked wheel slides at its tread's speed against the ground),
 *    and half the rolling resistance's; cooled by the air (convection growing with speed), by the road it touches (over
 *    its contact patch, to the track's temperature) and into the carcass;
 *  - the **inflation air** (with the carcass it sits in: its heat capacity), heated by the other half of the rolling
 *    resistance and from the tread; cooled through the sidewalls.
 *
 * The pressure follows the air by the ideal gas law (absolute pressures) from the pressure set at its set temperature,
 * the volume as set (a tire's volume barely changes as it warms). Grip against tread temperature is the one part physics
 * can't give (the compound): a generic curve per kind of tire, 1 at its best temperature.
 */
import { call, engine } from '../../sim/engine';
import type { TireProfile } from './geometry';
import type { TireForceModel } from './model';

export type TireCompound = 'none' | 'street' | 'performance' | 'rCompound' | 'slick';
export const TIRE_COMPOUNDS: readonly TireCompound[] = ['none', 'street', 'performance', 'rCompound', 'slick'];

/**
 * A compound's grip against its tread temperature: 1 at `best` (°C), falling as a bell over `cold` below it and `hot`
 * above it (°C), never below `floor` (a share of its best grip). Generic: real compounds vary; these follow the usual
 * working windows (a street tire's broad one near 40–60 °C, a slick's narrow one near 90–100 °C).
 */
export const COMPOUND_CURVES: Record<Exclude<TireCompound, 'none'>, { label: string; best: number; cold: number; hot: number; floor: number }> = {
  street: { label: 'Street (all-season / touring)', best: 50, cold: 60, hot: 70, floor: 0.8 },
  performance: { label: 'Performance (summer / 200 treadwear)', best: 65, cold: 50, hot: 50, floor: 0.75 },
  rCompound: { label: 'R-compound (DOT race)', best: 80, cold: 45, hot: 40, floor: 0.7 },
  slick: { label: 'Race slick', best: 95, cold: 40, hot: 35, floor: 0.6 },
};
export const COMPOUND_LABEL: Record<TireCompound, string> = {
  none: 'None (grip as given)', ...Object.fromEntries(Object.entries(COMPOUND_CURVES).map(([k, v]) => [k, v.label])) as Record<Exclude<TireCompound, 'none'>, string>,
};

/** The share of a compound's best grip at a tread temperature (°C); 'none': 1 (the grip as given, at any temperature). */
export const gripAtTemperature: (c: TireCompound | undefined, T: number) => number = engine('gripAtTemperature');

/** The share of the friction power that goes into the tire (the rest into the road). */
export const FRICTION_SHARE = 0.6;
/** Convection over a rolling tire, W/(m²·K) at v m/s: 6 + 3.7 v (a common estimate for a tire's outer surface). */
export const convection = (v: number) => 6 + 3.7 * Math.abs(v);
/** Each tire's tread and air temperatures (°C) and its pressure (kPa gauge; none: a stiffness tire), at a moment. */
export type TireTemps = Record<'FL' | 'FR' | 'RL' | 'RR', { tread: number; air: number; pressure?: number }>;

export interface TireHeat {
  /** Tread surface and inflation-air temperatures, °C. */
  tread: number;
  air: number;
}

export interface ThermalSpec {
  /** Heat capacities of the tread's surface layer and of the air with its carcass, J/K. */
  treadC: number;
  airC: number;
  /** The tread's outer area and the two sidewalls', m². */
  treadArea: number;
  sideArea: number;
  /** Conduction from the tread layer to the air, W/K. */
  toAir: number;
}

/** A tire's heat capacities and areas from its size. */
export const thermalSpec: (profile: TireProfile) => ThermalSpec = engine('thermalSpec');

/** What heats and cools a tire over a step. */
export interface HeatInput {
  /** Friction power in the patch, W (|F_x·v_sx| + |F_y·v_sy|, all of it: the tire takes FRICTION_SHARE). */
  friction: number;
  /** Rolling resistance's power, W (|F_rr·v|). */
  rolling: number;
  /** The wheel's speed through the air, m/s. */
  speed: number;
  /** Tire load, N (0: off the road) and its pressure, kPa gauge (none: a stiffness tire). */
  load: number;
  pressure?: number;
}

/** Advance a tire's temperatures by dt (s): air and track temperatures, °C. (Explicit: its time constants are many seconds.) */
export function heatStep(s: TireHeat, spec: ThermalSpec, inp: HeatInput, air: number, track: number, dt: number): void {
  Object.assign(s, call<TireHeat>('heatStep', [s, spec, inp, air, track, dt]));
}

/**
 * The gauge pressure (kPa) of a gas tire with its air at T (°C): the ideal gas law from the pressure set at its set
 * temperature and altitude (absolute pressures), read against the air where it's driven; none for a stiffness tire.
 */
export const hotPressure = (model: TireForceModel, T: number): number | undefined => call<number | null>('hotPressure', [model, T]) ?? undefined;

/**
 * How much stiffer a gas tire is with its air at T than at its operating temperature (the world model's tire table): its
 * air spring ∝ gauge pressure. 1 for a stiffness tire.
 */
export const stiffnessAt: (model: TireForceModel, T: number) => number = engine('stiffnessAt');
