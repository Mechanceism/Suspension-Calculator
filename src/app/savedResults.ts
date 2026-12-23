/**
 * Test results saved with a model-and-tests file (R9, snapshots): the scores — pass / fail, the time
 * and average speed, each segment's severity, grip use, time and findings — and (round 23, the user: "Snapshots and
 * exports should save part loads as it is part of the vehicle") each part's worst load in the run. No paths, planned
 * speeds or playback frames: running the same inputs again gives the same run (and a run that comes out different
 * means the calculator changed, so the results should be refreshed anyway).
 */
import type { TestRun } from '../core/tests/run';
import type { Severity } from '../core/tests/checks';
import type { PartUse, PartWorst } from '../core/tests/partUse';
import type { PartLoad, LegMountAt } from '../core/suspension/strength';
import { CORNER_IDS } from '../core/vehicle/vehicle';

export interface SavedFinding { check: string; severity: Severity; text: string }
export interface SavedSegment {
  severity: Severity;
  passed: boolean;
  maxUtilization: number;
  findings: SavedFinding[];
  /** Speeds as maximums: its time (s), the driver's push (0–1) and the way it was taken. */
  time?: number;
  gripTarget?: number;
  approach?: string;
  /** Round 12, N8: the way and push apply from this far into it (m) to its end. */
  pushFrom?: number;
}
export interface SavedResult {
  /** The test's name when it ran (the results are keyed by test id). */
  name: string;
  severity: Severity;
  passed: boolean;
  /** Speeds as maximums: the time over the test (s) and its distance (m). */
  time?: number;
  distance?: number;
  segments: SavedSegment[];
  /** When it ran (ISO), if known. */
  ranAt?: string;
  /** Round 23: each corner's parts' worst moment in the run (the share of its strength used, when, the load then). */
  partUse?: PartUse;
}

// Rounded as saved (a share to 4 figures, a time to the ms, forces to 0.1 N, moments to 1 N·mm): small files, the
// same margins to the digit shown.
const r4 = (x: number) => Number(x.toPrecision(4)), r1 = (x: number) => Math.round(x * 10) / 10, r0 = Math.round;

function saveLoad(l: PartLoad): PartLoad {
  switch (l.kind) {
    case 'link': return { part: l.part, kind: 'link', axial: r1(l.axial), length: r1(l.length) };
    case 'joint': return { part: l.part, kind: 'joint', radial: r1(l.radial), axial: r1(l.axial) };
    case 'other': return { part: l.part, kind: 'other', force: r1(l.force) };
    case 'leg': return {
      part: l.part, kind: 'leg', axial: r1(l.axial), transverse: r1(l.transverse), length: r1(l.length),
      ...(l.bending !== undefined ? { bending: r0(l.bending) } : {}), ...(l.torsion !== undefined ? { torsion: r0(l.torsion) } : {}),
      ...(l.axialOut !== undefined ? { axialOut: r1(l.axialOut) } : {}),
      ...(l.mount ? { mount: { what: l.mount.what, along: r4(l.mount.along), off: r1(l.mount.off) } } : {}),
    };
  }
}

function savePartUse(u: PartUse): PartUse {
  const out: PartUse = {};
  for (const id of CORNER_IDS) {
    const parts = u[id];
    if (!parts) continue;
    out[id] = Object.fromEntries(Object.entries(parts).map(([part, w]) => [part, { use: r4(w.use), t: Math.round(w.t * 1000) / 1000, segment: w.segment, load: saveLoad(w.load) }]));
  }
  return out;
}

const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);

/** A saved load read back, or null when malformed. */
function readLoad(raw: unknown): PartLoad | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const l = raw as Record<string, unknown>;
  const part = typeof l.part === 'string' ? l.part : null;
  if (!part) return null;
  const n = (k: string) => num(l[k]);
  switch (l.kind) {
    case 'link': return n('axial') !== undefined && n('length') !== undefined ? { part, kind: 'link', axial: n('axial')!, length: n('length')! } : null;
    case 'joint': return n('radial') !== undefined && n('axial') !== undefined ? { part, kind: 'joint', radial: n('radial')!, axial: n('axial')! } : null;
    case 'other': return n('force') !== undefined ? { part, kind: 'other', force: n('force')! } : null;
    case 'leg': {
      if (n('axial') === undefined || n('transverse') === undefined || n('length') === undefined) return null;
      const m = typeof l.mount === 'object' && l.mount !== null ? l.mount as Record<string, unknown> : null;
      const mount: LegMountAt | null = m && typeof m.what === 'string' && num(m.along) !== undefined && num(m.off) !== undefined ? { what: m.what, along: num(m.along)!, off: num(m.off)! } : null;
      return {
        part, kind: 'leg', axial: n('axial')!, transverse: n('transverse')!, length: n('length')!,
        ...(n('bending') !== undefined ? { bending: n('bending')! } : {}), ...(n('torsion') !== undefined ? { torsion: n('torsion')! } : {}),
        ...(n('axialOut') !== undefined ? { axialOut: n('axialOut')! } : {}), ...(mount ? { mount } : {}),
      };
    }
  }
  return null;
}

/** Saved part loads read back (anything malformed left out); undefined when there are none. */
function readPartUse(raw: unknown): PartUse | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const out: PartUse = {};
  for (const id of CORNER_IDS) {
    const parts = (raw as Record<string, unknown>)[id];
    if (typeof parts !== 'object' || parts === null) continue;
    const got: Record<string, PartWorst> = {};
    for (const [part, v] of Object.entries(parts as Record<string, unknown>)) {
      const w = typeof v === 'object' && v !== null ? v as Record<string, unknown> : null;
      const load = w ? readLoad(w.load) : null;
      if (!w || !load || num(w.use) === undefined || num(w.t) === undefined) continue;
      got[part] = { use: num(w.use)!, t: num(w.t)!, segment: num(w.segment) ?? 0, load };
    }
    if (Object.keys(got).length) out[id] = got;
  }
  return Object.keys(out).length ? out : undefined;
}

const SEVERITIES: Severity[] = ['pass', 'warn', 'fail'];
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const sev = (x: unknown): Severity => (SEVERITIES.includes(x as Severity) ? (x as Severity) : 'pass');

/** A run's scores, as saved. */
export function saveResult(name: string, r: TestRun, ranAt?: string): SavedResult {
  return {
    name, severity: r.severity, passed: r.passed,
    ...(finite(r.time) ? { time: r.time } : {}), ...(finite(r.distance) ? { distance: r.distance } : {}),
    segments: r.segments.map((s) => ({
      severity: s.severity, passed: s.passed, maxUtilization: finite(s.maxUtilization) ? s.maxUtilization : 0,
      findings: s.findings.map((f) => ({ check: f.check, severity: f.severity, text: f.text })),
      ...(finite(s.time) ? { time: s.time } : {}), ...(finite(s.gripTarget) ? { gripTarget: s.gripTarget } : {}),
      ...(s.approach ? { approach: s.approach } : {}), ...(finite(s.pushFrom) ? { pushFrom: s.pushFrom } : {}),
    })),
    ...(ranAt ? { ranAt } : {}),
    ...(r.ride?.metrics?.partUse ? { partUse: savePartUse(r.ride.metrics.partUse) } : {}),
  };
}

/** Saved results read back (anything malformed left out). */
export function readResults(raw: unknown): Record<string, SavedResult> {
  const out: Record<string, SavedResult> = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'object' || v === null) continue;
    const r = v as Record<string, unknown>;
    if (!Array.isArray(r.segments)) continue;
    out[id] = {
      name: typeof r.name === 'string' ? r.name : id, severity: sev(r.severity), passed: r.passed === true,
      ...(finite(r.time) ? { time: r.time } : {}), ...(finite(r.distance) ? { distance: r.distance } : {}),
      segments: (r.segments as unknown[]).map((x) => {
        const s = (typeof x === 'object' && x !== null ? x : {}) as Record<string, unknown>;
        return {
          severity: sev(s.severity), passed: s.passed === true, maxUtilization: finite(s.maxUtilization) ? s.maxUtilization : 0,
          findings: Array.isArray(s.findings) ? (s.findings as unknown[]).filter((f): f is Record<string, unknown> => typeof f === 'object' && f !== null)
            .map((f) => ({ check: String(f.check ?? ''), severity: sev(f.severity), text: String(f.text ?? '') })) : [],
          ...(finite(s.time) ? { time: s.time } : {}), ...(finite(s.gripTarget) ? { gripTarget: s.gripTarget } : {}),
          ...(typeof s.approach === 'string' ? { approach: s.approach } : {}), ...(finite(s.pushFrom) ? { pushFrom: s.pushFrom } : {}),
        };
      }),
      ...(typeof r.ranAt === 'string' ? { ranAt: r.ranAt } : {}),
    };
    const parts = readPartUse(r.partUse);
    if (parts) out[id]!.partUse = parts;
  }
  return out;
}
