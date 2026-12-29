/**
 * Round 25, Z4: the hardpoint CSV, out and in (the user: "Import a CSV … same format as item 16's hardpoint CSV, so
 * files go both ways"). One row per point of every corner (`FL_UCA_Fwd`, …), in the frame chosen under *Measured
 * from* (measureFrame.ts) and in mm or inches; the file says which in its comment lines, and reading it back uses
 * them. Reading sets each design's points from its own corner's rows (or a linked corner's, mirrored, when the file
 * has only those), says what it couldn't use, and warns when a linked corner's rows disagree with the design's.
 */
import { CORNER_IDS, type CornerId } from '../core/vehicle/vehicle';
import {
  useApp, mergedCorners, rootOf, activePointKeys, layoutOf, forCorner, POINT_NAMES, POINT_KEYS,
  type DesignState, type EditableGeometry, type PointKey,
} from './store';
import { pointLabel } from './components';
import { columns, toShown, fromShown, CAD_PRESETS, DIR_LABELS, defaultMeasureFrame, type MeasureFrame } from './measureFrame';
import { pointRoots, pointAxisLocked, type Locks } from './locks';

export type CsvUnits = 'mm' | 'in';
const PER: Record<CsvUnits, number> = { mm: 1, in: 25.4 };

/** The frame in words (the file's comment, and what the reader is told). */
export function frameText(mf: MeasureFrame | undefined): string {
  const m = mf ?? defaultMeasureFrame();
  if (m.mode === 'tool') return 'the tool’s frame (each corner: X outboard from the centerline, Y up from the frame bottom, Z forward from its axle)';
  if (m.mode === 'car') {
    const ax = (a: 'front' | 'rear') => { const r = m[a]; return `${a}: X ${r.x === 'face' ? `in from the tire face at ${r.faceX} mm` : 'from the centerline'}, Y up from the ground (frame bottom ${r.frameH} mm above), Z forward of the hub's plumb mark at ${r.plumbZ} mm`; };
    return `on the car (each corner's own side; ${ax('front')}; ${ax('rear')})`;
  }
  const preset = CAD_PRESETS.find((p) => p.axes.join() === m.cad.axes.join());
  const axes = preset ? preset.label : m.cad.axes.map((d, i) => `${'XYZ'[i]} ${DIR_LABELS[d]}`).join(', ');
  const [x, y, z] = m.cad.origin;
  return `my CAD, whole car (${axes}; origin ${z} mm forward of the front axle, ${x} mm left of the centerline, ${y} mm above the frame bottom)`;
}

const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const num = (v: number, u: CsvUnits) => String(Number((v / PER[u]).toFixed(u === 'mm' ? 3 : 4)));

/** The CSV of every corner's points. */
export function hardpointCsv(s: DesignState, units: CsvUnits = 'mm'): string {
  const corners = mergedCorners(s);
  const wb = s.vehicle.wheelbase.value;
  const lines = [
    '# Suspension Calculator hardpoints',
    `# Frame: ${frameText(s.measureFrame)}`,
    `# Units: ${units}`,
    'Name,Corner,X,Y,Z,Point',
  ];
  for (const c of CORNER_IDS) {
    const g = corners[rootOf(c, s.links)].geom;
    const kind = g.kind ?? 'doubleWishbone';
    const cols = columns(s.measureFrame, c, wb);
    for (const k of activePointKeys(kind, layoutOf(g), g.steerMechanism, g.steeredAxle, g.second)) {
      const p = g.points[k].map((f) => f.value) as [number, number, number];
      const v = toShown(cols, p);
      lines.push([forCorner(c, POINT_NAMES[k]), c, num(v[0], units), num(v[1], units), num(v[2], units), q(pointLabel(k, kind, layoutOf(g)))].join(','));
    }
  }
  return `${lines.join('\n')}\n`;
}

export interface CsvRow { corner: CornerId; key: PointKey; v: [number, number, number] }
export interface ParsedCsv { rows: CsvRow[]; units?: CsvUnits; warnings: string[] }

function splitLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '', inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQ) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') inQ = false; else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === sep) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

const KEY_OF: Record<string, PointKey> = Object.fromEntries(POINT_KEYS.map((k) => [POINT_NAMES[k].replace(/^FL_/, '').toLowerCase(), k]));

/** A point's corner and key from its name (`FL_UCA_Fwd`; any case), or null. */
export function pointOfName(name: string): { corner: CornerId; key: PointKey } | null {
  const m = /^(FL|FR|RL|RR)_(.+)$/i.exec(name.trim());
  const key = m ? KEY_OF[m[2]!.toLowerCase()] : undefined;
  return m && key ? { corner: m[1]!.toUpperCase() as CornerId, key } : null;
}

/** Read a hardpoint CSV (ours, or any with a name column like `FL_UCA_Fwd` and X, Y, Z columns). */
export function parseHardpointCsv(text: string): ParsedCsv {
  const warnings: string[] = [];
  const all = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  let units: CsvUnits | undefined;
  for (const l of all) {
    const m = /^\s*#\s*units?\s*:\s*(mm|in|inch|inches)\b/i.exec(l);
    if (m) units = m[1]!.toLowerCase().startsWith('in') ? 'in' : 'mm';
  }
  const lines = all.filter((l) => l.trim() && !l.trim().startsWith('#'));
  if (!lines.length) return { rows: [], ...(units ? { units } : {}), warnings: ['The file has no rows.'] };
  const sep = [',', ';', '\t'].sort((a, b) => lines[0]!.split(b).length - lines[0]!.split(a).length)[0]!;
  const head = splitLine(lines[0]!, sep).map((h) => h.toLowerCase());
  const find = (re: RegExp) => head.findIndex((h) => re.test(h));
  let iName = find(/^(name|id|point id|parameter|hardpoint)/), iX = find(/^x\b/), iY = find(/^y\b/), iZ = find(/^z\b/);
  let body = lines.slice(1);
  if (iName < 0 || iX < 0 || iY < 0 || iZ < 0) {
    // No header: name, x, y, z.
    iName = 0; iX = 1; iY = 2; iZ = 3; body = lines;
  }
  const rows: CsvRow[] = [];
  const unknown: string[] = [];
  for (const l of body) {
    const f = splitLine(l, sep);
    const name = f[iName] ?? '';
    const m = /^(FL|FR|RL|RR)_(.+)$/i.exec(name);
    const key = m ? KEY_OF[m[2]!.toLowerCase()] : undefined;
    const v = [f[iX], f[iY], f[iZ]].map((x) => Number(x)) as [number, number, number];
    if (!m || !key) { if (name) unknown.push(name); continue; }
    if (!v.every(Number.isFinite)) { warnings.push(`${name}: not three numbers, skipped.`); continue; }
    rows.push({ corner: m[1]!.toUpperCase() as CornerId, key, v });
  }
  if (unknown.length) warnings.push(`Names not known, skipped: ${unknown.slice(0, 6).join(', ')}${unknown.length > 6 ? ` and ${unknown.length - 6} more` : ''}.`);
  return { rows, ...(units ? { units } : {}), warnings };
}

export interface CsvApply { geoms: Partial<Record<CornerId, EditableGeometry>>; set: number; warnings: string[]; locked?: string[] }

/** Write what a CSV changes into the design (one step: one Undo). */
export function writeHardpoints(a: CsvApply): void {
  const s = useApp.getState();
  const activeRoot = rootOf(s.activeCorner, s.links);
  const corners = { ...s.corners };
  let geom = s.geom;
  for (const [root, g] of Object.entries(a.geoms) as [CornerId, EditableGeometry][]) {
    if (root === activeRoot) geom = g; else corners[root] = { ...corners[root], geom: g };
  }
  useApp.setState({ geom, corners, presetId: 'custom' });
}

/** What a parsed CSV changes: each design's new points (in the tool's frame), with what it couldn't use. */
/**
 * (Round 26: the live link's points come in its own frame, `frame`; with `locks`, a locked coordinate keeps its value and
 * the point is listed in `locked`.)
 */
export function applyHardpointCsv(s: DesignState, parsed: ParsedCsv, units: CsvUnits, opts: { frame?: MeasureFrame; locks?: Locks } = {}): CsvApply {
  const corners = mergedCorners(s);
  const wb = s.vehicle.wheelbase.value;
  const per = PER[parsed.units ?? units];
  const warnings = [...parsed.warnings];
  const geoms: Partial<Record<CornerId, EditableGeometry>> = {};
  let set = 0;
  const locked: string[] = [];
  const toTool = (r: CsvRow): [number, number, number] => {
    const cols = columns(opts.frame ?? s.measureFrame, r.corner, wb);
    const out: [number, number, number] = [0, 0, 0];
    cols.forEach((c, i) => { const b = fromShown(c, r.v[i]! * per); out[b.axis] = b.value; });
    return out;
  };
  for (const root of pointRoots(s.links)) {
    const g = corners[root].geom;
    const kind = g.kind ?? 'doubleWishbone';
    const keys = activePointKeys(kind, layoutOf(g), g.steerMechanism, g.steeredAxle, g.second);
    const group = CORNER_IDS.filter((c) => rootOf(c, s.links) === root);
    // The design's own corner's rows, else the first linked corner's that has some.
    const from = [root, ...group.filter((c) => c !== root)].find((c) => parsed.rows.some((r) => r.corner === c));
    if (!from) continue;
    const points = { ...g.points };
    const ignored: string[] = [];
    for (const r of parsed.rows.filter((x) => x.corner === from)) {
      if (!keys.includes(r.key)) { ignored.push(forCorner(from, POINT_NAMES[r.key])); continue; }
      const t = toTool(r);
      const old = points[r.key];
      let held = false;
      if (opts.locks) {
        for (const i of [0, 1, 2] as const) {
          if (pointAxisLocked(opts.locks, root, r.key, i, g.damperArm, kind, layoutOf(g), g.steerMechanism, g.steeredAxle, g.second) && Math.abs(t[i] - old[i]!.value) > 1e-6) { t[i] = old[i]!.value; held = true; }
        }
        if (held) locked.push(forCorner(from, POINT_NAMES[r.key]));
      }
      points[r.key] = t.map((v, i) => (Math.abs(v - old[i]!.value) < 1e-9 ? old[i]! : { text: String(Number(v.toFixed(4))), value: v })) as EditableGeometry['points'][PointKey];
      set++;
    }
    if (ignored.length) warnings.push(`${ignored.join(', ')}: not used by ${from}'s suspension type, skipped.`);
    // Linked corners: their rows should be the same design (mirrored where on the other side).
    const differ = group.filter((c) => c !== from && parsed.rows.some((r) => r.corner === c && keys.includes(r.key)
      && toTool(r).some((v, i) => Math.abs(v - points[r.key][i]!.value) > 0.5)));
    if (differ.length) warnings.push(`${differ.join(', ')} differ${differ.length === 1 ? 's' : ''} from ${from} by more than 0.5 mm, but ${differ.length === 1 ? 'it is' : 'they are'} linked to it: ${from}'s points are used. Unlink (Hardpoints → Type) to give ${differ.length === 1 ? 'it its' : 'them their'} own.`);
    geoms[root] = { ...g, points };
  }
  if (!set) warnings.push('No points were set.');
  return { geoms, set, warnings, ...(opts.locks ? { locked } : {}) };
}
