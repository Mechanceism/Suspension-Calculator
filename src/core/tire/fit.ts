/**
 * Fit a Magic Formula 6.1 tire model to measured data (docs/MATH.md § Tire grip: fitting).
 *
 * Data: one row per measurement with slip angle, slip ratio, load, inclination, pressure and the
 * forces (e.g. a TTC run exported as CSV / tab-separated text). Pure-cornering rows (|slip ratio| small)
 * fit the lateral coefficients, pure braking / driving rows (|slip angle| small) the longitudinal ones,
 * each by bounded least squares on (model − measured) ÷ Fz0. The data's own sign convention is kept
 * (the coefficients take whatever signs fit it). Moments, combined slip and turn slip are not fitted.
 */
import { engine } from '../../sim/engine';
import type { TirModel } from './tir';

export interface TireSample {
  /** Slip angle and inclination, rad; slip ratio; load N (positive); pressure kPa; forces N. */
  sa: number;
  sl: number;
  fz: number;
  ia: number;
  p?: number;
  fx?: number;
  fy?: number;
  /** Aligning moment, N·m. */
  mz?: number;
}

export interface TireCsv {
  samples: TireSample[];
  columns: string[];
  warnings: string[];
  errors: string[];
}

const ALIASES: Record<keyof TireSample, RegExp> = {
  sa: /^(sa|alpha|slip_?angle|slipangle)$/i,
  sl: /^(sl|sr|kappa|slip_?ratio|slipratio|long_?slip)$/i,
  fz: /^(fz|load|normal_?load|vertical_?load)$/i,
  ia: /^(ia|gamma|camber|inclination|incl)$/i,
  p: /^(p|pressure|press|inflation)$/i,
  fx: /^(fx|long_?force)$/i,
  fy: /^(fy|lat_?force|side_?force)$/i,
  mz: /^(mz|aligning_?moment|align|sat)$/i,
};

/**
 * Read a table of measurements: comma, semicolon, tab or space separated; the first row whose cells
 * name the columns is the header (an optional units row after it is skipped); angles in degrees unless
 * the units row says rad (or `angles` is given); pressure in kPa (psi / bar / Pa from the units row).
 */
export function parseTireTable(text: string, angles?: 'deg' | 'rad'): TireCsv {
  const warnings: string[] = [];
  const errors: string[] = [];
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const split = (l: string) => l.trim().split(/[,;\t]|\s+/).map((c) => c.trim().replace(/^"|"$/g, '')).filter((c) => c !== '');
  let header = -1;
  let cols: string[] = [];
  for (let i = 0; i < Math.min(lines.length, 50); i++) {
    const cells = split(lines[i]!);
    if (cells.filter((c) => Object.values(ALIASES).some((re) => re.test(c))).length >= 3) { header = i; cols = cells; break; }
  }
  if (header < 0) return { samples: [], columns: [], warnings, errors: ['No header row naming the columns (e.g. SA, SL, FZ, IA, P, FX, FY).'] };
  const idx = {} as Record<keyof TireSample, number>;
  for (const k of Object.keys(ALIASES) as (keyof TireSample)[]) idx[k] = cols.findIndex((c) => ALIASES[k].test(c));
  if (idx.fz < 0) errors.push('No load column (FZ).');
  if (idx.fy < 0 && idx.fx < 0) errors.push('No force column (FY or FX).');
  if (idx.sa < 0 && idx.fy >= 0) errors.push('No slip angle column (SA).');
  if (errors.length) return { samples: [], columns: cols, warnings, errors };
  // Optional units row right after the header.
  let first = header + 1;
  const unitsRow = lines[first] ? split(lines[first]!) : [];
  const numeric = (c: string) => c !== '' && Number.isFinite(Number(c));
  let angleUnit = angles ?? 'deg';
  let pFactor = 1;
  if (unitsRow.length && !unitsRow.every(numeric)) {
    first++;
    const u = (k: keyof TireSample) => (idx[k] >= 0 ? (unitsRow[idx[k]] ?? '').toLowerCase() : '');
    if (!angles && /rad/.test(u('sa'))) angleUnit = 'rad';
    const pu = u('p');
    pFactor = /psi/.test(pu) ? 6.89476 : /bar/.test(pu) ? 100 : /^pa$/.test(pu) ? 0.001 : /mpa/.test(pu) ? 1000 : 1;
  }
  const a = angleUnit === 'deg' ? Math.PI / 180 : 1;
  const samples: TireSample[] = [];
  for (let i = first; i < lines.length; i++) {
    const c = split(lines[i]!).map(Number);
    const v = (k: keyof TireSample) => (idx[k] >= 0 ? c[idx[k]] : undefined);
    const fz = v('fz');
    if (fz === undefined || !Number.isFinite(fz)) continue;
    const s: TireSample = { sa: (v('sa') ?? 0) * a, sl: v('sl') ?? 0, fz: Math.abs(fz), ia: (v('ia') ?? 0) * a };
    const p = v('p'), fx = v('fx'), fy = v('fy');
    if (p !== undefined && Number.isFinite(p)) s.p = p * pFactor;
    if (fx !== undefined && Number.isFinite(fx)) s.fx = fx;
    if (fy !== undefined && Number.isFinite(fy)) s.fy = fy;
    if ([s.sa, s.sl, s.ia].every(Number.isFinite) && s.fz > 10) samples.push(s);
  }
  if (!samples.length) errors.push('No usable rows (numbers with a load above 10 N).');
  if (idx.ia < 0) warnings.push('No inclination column: camber effects are not fitted.');
  if (idx.p < 0) warnings.push('No pressure column: pressure effects are not fitted.');
  if (angleUnit === 'deg') warnings.push('Slip and inclination angles read as degrees.');
  return { samples, columns: cols, warnings, errors };
}

export interface FitQuality { rows: number; rmsN: number; r2: number }
export interface TireFitResult {
  model: TirModel; lateral: FitQuality | null; longitudinal: FitQuality | null;
  /** Combined slip (forces with both slips) and the aligning moment, when the data has them. */
  combinedLateral?: FitQuality | null; combinedLongitudinal?: FitQuality | null; moment?: FitQuality | null;
  warnings: string[];
}

/** Fit the pure-slip force coefficients of an MF 6.1 model to the samples. */
export const fitTire: (samples: TireSample[], opts?: { name?: string; fnomin?: number; nompres?: number; maxRows?: number; unloadedRadius?: number }) => TireFitResult = engine('fitTire');

/** Write a model as a .tir file (the force coefficients and what they need). */
export function writeTir(m: TirModel): string {
  const L: string[] = [];
  const line = (k: string, v: string | number) => L.push(`${k.padEnd(28)} = ${typeof v === 'number' ? Number(v.toPrecision(8)) : `'${v}'`}`);
  L.push('[MDI_HEADER]'); line('FILE_TYPE', 'tir'); line('FILE_VERSION', 3); line('FILE_FORMAT', 'ASCII');
  L.push(`$ ${m.name}: written by Suspension Calculator (Magic Formula ${m.version} force coefficients)`);
  L.push('[UNITS]'); line('LENGTH', 'meter'); line('FORCE', 'newton'); line('ANGLE', 'radians'); line('MASS', 'kg'); line('TIME', 'second');
  L.push('[MODEL]'); line('FITTYP', m.version === '6.1' ? 61 : 52);
  L.push('[OPERATING_CONDITIONS]'); if (m.nompres > 0) line('NOMPRES', m.nompres * 1000);
  L.push('[VERTICAL]'); line('FNOMIN', m.fnomin);
  const groups: [string, RegExp][] = [
    ['DIMENSION', /^(UNLOADED_RADIUS|WIDTH|RIM_RADIUS|RIM_WIDTH|ASPECT_RATIO)$/],
    ['SCALING_COEFFICIENTS', /^L[A-Z0-9]+$/],
    ['LONGITUDINAL_COEFFICIENTS', /^P[A-Z]X\d$|^PPX\d$/],
    ['LATERAL_COEFFICIENTS', /^P[A-Z]Y\d$|^PPY\d$/],
    ['COMBINED_SLIP', /^R[A-Z]{2}\d$/],
    ['ALIGNING_COEFFICIENTS', /^Q[A-Z]Z\d+$/],
  ];
  for (const [section, re] of groups) {
    const keys = Object.keys(m.p).filter((k) => re.test(k)).sort();
    if (!keys.length) continue;
    L.push(`[${section}]`);
    for (const k of keys) line(k, m.p[k]!);
  }
  return L.join('\n') + '\n';
}
