/**
 * Aerodynamics (docs/MATH.md § Aero). Forces on the body, never through the tires:
 *   drag  D = ½ρV²·CdA, rearward at the drag height (the tires must drive against it: a braking force
 *             on the car that also moves load rearward)
 *   lift  L_f = ½ρV²·ClA_f at the front axle, L_r = ½ρV²·ClA_r at the rear axle (+ = lift, − = downforce)
 * Coefficients are areas (m²): constants, or an aero map over front and rear ride height (bilinear,
 * held at the edges), so rake and ride height change downforce and balance as the body moves.
 * Ride height = the body reference plane's height above the ground at the axle (as in the Vehicle view),
 * absolute (mm) or as the change from the design ride height.
 *
 * Exchange format (for a separate aero / CFD tool), JSON:
 *   { "format": "suspension-aero", "version": 1, "name": "…",
 *     "CdA": 0.9, "ClAf": -0.6, "ClAr": -0.9, "dragHeight": 450,        constants (m², mm), or
 *     "rideHeightRef": "absolute" | "change",
 *     "CsA": 0.02, "sideCp": 900, "rollSensF": 0.01, "rollSensR": 0.01, "yawBalance": 0.005,   optional (m²/°, mm, m²/°, /°)
 *     "map": { "rhFront": [mm…], "rhRear": [mm…], "CdA": [[…]], "ClAf": [[…]], "ClAr": [[…]] } }
 *   map tables are [front index][rear index]. "ClA" with "balance" (front share of the downforce, 0–1)
 *   can stand in for ClAf / ClAr.
 * or CSV with a header row: rhF, rhR, CdA, ClAf, ClAr (one row per ride-height pair, forming a grid).
 *
 * Round 30: version 2 (aeroTable.ts) — six components at a reference point, sampled over ride heights, yaw, roll and
 * speed, for the car and its parts: { "format": "suspension-aero", "version": 2, "ref", "samples", "parts", "symmetric",
 * "rideHeightRef" }, or CSV with the components' columns. A version 1 file reads as before.
 */
import { engine } from '../../sim/engine';
import { readAero6, readAero6Csv, describeAero6, type Aero6, type AeroConditionKey, type AeroSample } from './aeroTable';

export interface AeroMap {
  rhFront: number[];
  rhRear: number[];
  /** Tables [front index][rear index], m². */
  CdA: number[][];
  ClAf: number[][];
  ClAr: number[][];
}

export interface AeroModel {
  name: string;
  /** Drag area and lift areas at the front / rear axle, m² (+ lift, − downforce). Used without a map. */
  CdA: number;
  ClAf: number;
  ClAr: number;
  map?: AeroMap;
  /** Map ride heights: absolute (mm above the ground) or the change from the design ride height (mm). */
  rideHeightRef: 'absolute' | 'change';
  /** Height of the drag force above the ground, mm. */
  dragHeight: number;
  /** Side force area per degree of sideslip, m²/° (the body pushed back against its sideways motion; 0 = none). */
  CsA?: number;
  /** Where the side force acts, mm behind the front axle (behind the CG: it steadies the car like a weathervane). */
  sideCp?: number;
  /** Lift area change per degree of body roll, front / rear, m²/° (+ = downforce lost as the body rolls). */
  rollSens?: { front: number; rear: number };
  /** Front share of the downforce moved per degree of sideslip (+ = toward the front: the center of pressure moves forward in yaw). */
  yawBalance?: number;
  /**
   * Round 24, W6: the aero parts added in the node view (a front wing, a rear wing…), their constant areas together,
   * m²: added to the model's (its constants or its map's at the ride heights).
   */
  parts?: { CdA: number; ClAf: number; ClAr: number };
  /**
   * Round 30: version 2 — six components at a reference point over the conditions, for the car and its parts (the
   * constants above unused then, but the drag height: where a v1 reader would put the drag).
   */
  six?: Aero6;
}

export interface AeroInput {
  model: AeroModel;
  /** Air speed, m/s, and air density, kg/m³. */
  speed: number;
  rho: number;
}

/** Air density from altitude (m) and temperature (°C), kg/m³ (standard atmosphere pressure, dry air). */
export const airDensity: (altitude: number, temperature: number) => number = engine('airDensity');

/** Coefficients at ride heights (mm, in the model's convention). */
export const aeroCoefficients: (m: AeroModel, rhF: number, rhR: number) => { CdA: number; ClAf: number; ClAr: number } = engine('aeroCoefficients');

/**
 * Round 30, A3: a version 2 model as its file (what parseAero reads back as the same model), for saving it in a
 * project: its tables, its ride-height reference and drag height.
 */
export function aeroV2Json(m: AeroModel): Record<string, unknown> | null {
  const six = m.six;
  if (!six) return null;
  return {
    format: 'suspension-aero', version: 2, name: m.name, rideHeightRef: m.rideHeightRef, dragHeight: m.dragHeight, symmetric: six.symmetric,
    ...(six.body ? { ref: { ...six.body.ref }, samples: six.body.samples.map(flatSample) } : {}),
    ...(six.parts.length ? { parts: six.parts.map((p) => ({ name: p.name, ref: { ...p.table.ref }, samples: p.table.samples.map(flatSample) })) } : {}),
  };
}

/** A sample as the file writes it: its conditions beside its components. */
const flatSample = ({ at, ...six }: AeroSample): Record<string, number> => ({ ...at, ...six });

/** The model with the file's parts by these names (any case) left out: their Aero nodes are Off. */
export function withoutParts(m: AeroModel, off: string[]): AeroModel {
  if (!m.six || !off.length) return m;
  const no = new Set(off.map((n) => n.toLowerCase()));
  return { ...m, six: { ...m.six, parts: m.six.parts.filter((p) => !no.has(p.name.toLowerCase())) } };
}

/** Round 30, A2: one force and moment on the body (version 2): the car's, a part's, or the constant-area parts'. */
export interface AeroLoad {
  name: string;
  /** In the car's axes (x left, y up, z forward), N, and the moment about `at`, N·m. */
  force: [number, number, number];
  moment: [number, number, number];
  /** Where: the body's frame, mm (y from the body's origin, as the car's points). */
  at: [number, number, number];
  /** The conditions past its samples (held at their edge). */
  outside: AeroConditionKey[];
}

/** The car's state the air meets: ride heights now and at the design (absolute, mm), yaw = sideslip and roll (rad), the wheelbase (mm). */
export interface AeroState {
  rh: { front: number; rear: number };
  rh0: { front: number; rear: number };
  yaw: number;
  roll: number;
  wheelbase: number;
  /** Where the constant-area parts' drag acts along the car (mm, z; default the wheelbase's middle). */
  dragZ?: number;
}

/**
 * Round 30, A2: version 2's loads — each table's six components at the car's conditions, as a force and a moment at
 * its reference point; the constant-area parts (round 24, W6) as before (drag at the drag height, lift at the axles).
 * Empty for a version 1 model (aeroForces has it) or no air speed.
 */
export const aeroLoads: (a: AeroInput, s: AeroState) => AeroLoad[] = engine('aeroLoads');

/**
 * The loads as the simpler readouts take them: the drag (rearward), the side force (+ left), and the lift at the front
 * and rear axles that give the same up force and the same pitch (of the up forces and the pitch moments; the drag's
 * own pitch, from its height, apart). N.
 */
export const loadsSummary: (loads: AeroLoad[], wheelbase: number) => { drag: number; liftF: number; liftR: number; side: number } = engine('loadsSummary');

/**
 * Aero forces, N: drag (rearward), lift at the front and rear axles (+ up). `rh` = absolute ride heights
 * (mm), `rh0` = the design ride heights (for maps in "change").
 */
export const aeroForces: (a: AeroInput, rh: { front: number; rear: number }, rh0: { front: number; rear: number }, att?: { roll?: number; sideslip?: number }, wheelbase?: number) => { drag: number; liftF: number; liftR: number; side: number } = engine('aeroForces');

export interface AeroParse { model: AeroModel | null; warnings: string[]; errors: string[] }

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const pick = (o: Record<string, unknown>, ...keys: string[]) => {
  for (const k of keys) for (const key of Object.keys(o)) if (key.toLowerCase() === k.toLowerCase()) return o[key];
  return undefined;
};

/** Read aero characteristics (JSON constants / map, or a CSV grid). */
export function parseAero(text: string, name = 'aero'): AeroParse {
  const warnings: string[] = [];
  const errors: string[] = [];
  const t = text.trim();
  if (t.startsWith('{')) {
    let o: Record<string, unknown>;
    try { o = JSON.parse(t) as Record<string, unknown>; } catch (e) { return { model: null, warnings, errors: [`Not valid JSON: ${e instanceof Error ? e.message : String(e)}`] }; }
    const version = num(pick(o, 'version'));
    if (version !== undefined && version > 2) return { model: null, warnings, errors: [`This is aero format version ${version}; the app reads versions 1 and 2.`] };
    if (version === 2 || pick(o, 'samples') !== undefined || pick(o, 'parts') !== undefined) {
      const six = readAero6(o, errors, warnings);
      if (errors.length) return { model: null, warnings, errors };
      warnings.unshift(`Version 2: ${describeAero6(six)}.`);
      return {
        model: {
          name: typeof o.name === 'string' ? o.name : name, CdA: 0, ClAf: 0, ClAr: 0,
          rideHeightRef: pick(o, 'rideHeightRef') === 'change' ? 'change' : 'absolute', dragHeight: num(pick(o, 'dragHeight')) ?? 400, six,
        },
        warnings, errors,
      };
    }
    const split = (cla: number | undefined, bal: number | undefined): [number, number] | null => (cla !== undefined ? [cla * (bal ?? 0.45), cla * (1 - (bal ?? 0.45))] : null);
    const cla = num(pick(o, 'ClA')), bal = num(pick(o, 'balance'));
    const sp = split(cla, bal);
    const model: AeroModel = {
      name: typeof o.name === 'string' ? o.name : name,
      CdA: num(pick(o, 'CdA')) ?? 0,
      ClAf: num(pick(o, 'ClAf', 'ClA_front', 'ClAfront')) ?? sp?.[0] ?? 0,
      ClAr: num(pick(o, 'ClAr', 'ClA_rear', 'ClArear')) ?? sp?.[1] ?? 0,
      rideHeightRef: pick(o, 'rideHeightRef') === 'change' ? 'change' : 'absolute',
      dragHeight: num(pick(o, 'dragHeight')) ?? 400,
      ...(num(pick(o, 'CsA')) !== undefined ? { CsA: num(pick(o, 'CsA'))! } : {}),
      ...(num(pick(o, 'sideCp')) !== undefined ? { sideCp: num(pick(o, 'sideCp'))! } : {}),
      ...(num(pick(o, 'rollSensF')) !== undefined || num(pick(o, 'rollSensR')) !== undefined ? { rollSens: { front: num(pick(o, 'rollSensF')) ?? 0, rear: num(pick(o, 'rollSensR')) ?? 0 } } : {}),
      ...(num(pick(o, 'yawBalance')) !== undefined ? { yawBalance: num(pick(o, 'yawBalance'))! } : {}),
    };
    if (cla !== undefined && bal === undefined && num(pick(o, 'ClAf')) === undefined) warnings.push('ClA without a balance: 45 % of the downforce put on the front axle.');
    const mapRaw = pick(o, 'map');
    if (mapRaw && typeof mapRaw === 'object') {
      const mo = mapRaw as Record<string, unknown>;
      const arr = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === 'number') ? (v as number[]) : null);
      const tab = (v: unknown) => (Array.isArray(v) && v.every((r) => Array.isArray(r) && r.every((x) => typeof x === 'number')) ? (v as number[][]) : null);
      const rf = arr(pick(mo, 'rhFront')), rr = arr(pick(mo, 'rhRear'));
      const cd = tab(pick(mo, 'CdA')), cf = tab(pick(mo, 'ClAf')), cr = tab(pick(mo, 'ClAr'));
      if (!rf || !rr || !cd || !cf || !cr) errors.push('The map needs rhFront, rhRear (mm) and the CdA, ClAf, ClAr tables.');
      else if ([cd, cf, cr].some((tb) => tb.length !== rf.length || tb.some((row) => row.length !== rr.length))) errors.push(`Map tables must be ${rf.length} rows (front ride heights) × ${rr.length} columns (rear ride heights).`);
      else model.map = { rhFront: rf, rhRear: rr, CdA: cd, ClAf: cf, ClAr: cr };
    }
    if (!model.map && model.CdA === 0 && model.ClAf === 0 && model.ClAr === 0) errors.push('No aero values found (CdA, ClAf, ClAr or a map).');
    return { model: errors.length ? null : model, warnings, errors };
  }
  // CSV: version 2's columns (the six components), or version 1's grid.
  const six = readAero6Csv(t, errors, warnings);
  if (errors.length) return { model: null, warnings, errors };
  if (six) {
    warnings.unshift(`Version 2: ${describeAero6(six)}. Ride heights read as absolute (mm above the ground at the axle).`);
    return { model: { name, CdA: 0, ClAf: 0, ClAr: 0, rideHeightRef: 'absolute', dragHeight: 400, six }, warnings, errors };
  }
  const lines = t.split(/\r?\n/).filter((l) => l.trim());
  const cells = (l: string) => l.split(/[,;\t]/).map((c) => c.trim());
  const head = cells(lines[0] ?? '').map((h) => h.toLowerCase());
  const col = (...names: string[]) => head.findIndex((h) => names.includes(h));
  const iF = col('rhf', 'rh_front', 'rhfront'), iR = col('rhr', 'rh_rear', 'rhrear'), iD = col('cda'), iLf = col('claf', 'cla_front'), iLr = col('clar', 'cla_rear');
  if ([iF, iR, iD, iLf, iLr].some((i) => i < 0)) return { model: null, warnings, errors: ['CSV needs the columns rhF, rhR, CdA, ClAf, ClAr.'] };
  const rows = lines.slice(1).map((l) => cells(l).map(Number)).filter((r) => [iF, iR, iD, iLf, iLr].every((i) => Number.isFinite(r[i])));
  const rf = [...new Set(rows.map((r) => r[iF]!))].sort((a, b) => a - b), rr = [...new Set(rows.map((r) => r[iR]!))].sort((a, b) => a - b);
  const grid = (i: number) => rf.map((f) => rr.map((r) => rows.find((x) => x[iF] === f && x[iR] === r)?.[i] ?? NaN));
  const map: AeroMap = { rhFront: rf, rhRear: rr, CdA: grid(iD), ClAf: grid(iLf), ClAr: grid(iLr) };
  if ([map.CdA, map.ClAf, map.ClAr].some((tb) => tb.some((row) => row.some((v) => !Number.isFinite(v))))) return { model: null, warnings, errors: [`The rows don't fill a ${rf.length} × ${rr.length} grid of front × rear ride heights.`] };
  warnings.push('CSV ride heights read as absolute (mm above the ground at the axle); drag height 400 mm.');
  return { model: { name, CdA: map.CdA[0]![0]!, ClAf: map.ClAf[0]![0]!, ClAr: map.ClAr[0]![0]!, map, rideHeightRef: 'absolute', dragHeight: 400 }, warnings, errors };
}
