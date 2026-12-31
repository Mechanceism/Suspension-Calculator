/**
 * Round 27, P3: picking up where you left off (the user: when a change was made while the two were disconnected,
 * "offer the user to consider which should be the most recent version"; "Whole side, with a hint").
 *
 * Blender's .blend and Fusion's file keep what the app last sent them (the add-ons write it each time they apply a
 * design). On pairing, the add-on says what it holds and that record. Here: the values that differ between the app and
 * Blender or Fusion and, against the record, which side changed since: the hint. Nothing is sent until the user picks
 * a side (liveLink.ts holds the design meanwhile).
 */
import { REF_AT, REF_HEIGHTS, type Placement, type PlaceRef, type RefAt, type RefHeight, type V3 } from '../placement';

export interface SyncDiff { name: string; kind: 'point' | 'param' | 'place'; app: number[]; cad: number[]; synced: number[] | null }
export interface SyncState {
  diffs: SyncDiff[];
  /** Since the record: the add-on's side changed, the app's, or both; null when there's no record (can't tell). */
  cadChanged: boolean | null;
  appChanged: boolean | null;
  /** The side to recommend (null: both changed, or no record). */
  recommend: 'app' | 'cad' | null;
  /** The record's time and project, when there is one. */
  syncedAt: string | null;
  syncedProject: string | null;
  /** Round 35, T5: another origin for the car there, with which (nearly) all of these points are the same. */
  fit?: OriginFit | null;
}
/** `text`: what is at the origin then, in words; `same`: the points that then agree, of those that differ now. */
export interface OriginFit { placement: Placement; text: string; same: number; /** Round 39, L4: from the file's own record (else worked out from the points). */ kept?: boolean }

export interface StateMessage {
  type: 'state'; units?: 'm' | 'mm'; file?: string | null; note?: string;
  params?: Record<string, number>; points?: Record<string, number[]>;
  synced?: { time?: string; project?: string; params?: Record<string, number>; points?: Record<string, number[]>; place?: Place; /** Round 39, L4: the app's Placement it was sent with. */ placement?: unknown } | null;
  /** Round 27, P7: Fusion's component's position. */
  place?: Place;
}
/** A component's position: rotation row-major, the move in mm. */
export interface Place { m: number[]; t: number[] }
const flat = (p: Place | undefined | null): number[] | null =>
  p && Array.isArray(p.m) && Array.isArray(p.t) && p.m.length === 9 && p.t.length === 3 ? [...p.m, ...p.t].map(Number) : null;
/** (The rotation to 1e-5, the move to 2e-3 mm.) */
const samePlaceFlat = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) <= (i < 9 ? 1e-5 : 2e-3));

/** What the app would send now: its points (in the add-on's frame and units) and, for Fusion, its other parameters. */
export interface AppSide { points: Map<string, V3>; params: Map<string, number>; place?: Place }

const close = (a: number[], b: number[], tol: number) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) <= tol);

/** Compare the app with what the add-on holds. `tol`: points' (mm or m); parameters' is 2e-3 mm, 1e-4° or 1e-6. */
export function compareSides(app: AppSide, msg: StateMessage, pointTol: number): SyncState {
  const rec = msg.synced && typeof msg.synced === 'object' ? msg.synced : null;
  const recPts = rec?.points ?? {};
  const recParams = rec?.params ?? {};
  const params = msg.params ?? {};
  const sketch = msg.points ?? {};
  const diffs: SyncDiff[] = [];
  for (const [name, a] of app.points) {
    // The add-on's: its sketch point (or empty); a point typed in a parameter while apart isn't on the sketch
    // (Fusion doesn't tie them), so the parameters' X, Y, Z when they changed from the record and the sketch didn't.
    const s = Array.isArray(sketch[name]) && sketch[name]!.length === 3 ? sketch[name]! : null;
    const pxyz = ['X', 'Y', 'Z'].map((ax) => params[`${name}_${ax}`]);
    const p = pxyz.every((v) => typeof v === 'number' && Number.isFinite(v)) ? pxyz as number[] : null;
    const y = Array.isArray(recPts[name]) && recPts[name]!.length === 3 ? recPts[name]! : null;
    let cad: number[] | null = s ?? p;
    if (s && p && y && close(s, y, pointTol) && !close(p, y, pointTol)) cad = p;
    if (!cad || close(a, cad, pointTol)) continue;
    diffs.push({ name, kind: 'point', app: [...a], cad, synced: y });
  }
  for (const [name, a] of app.params) {
    const c = params[name];
    if (typeof c !== 'number' || !Number.isFinite(c)) continue;
    const tol = 2e-3 + 1e-9 * Math.abs(a);
    if (Math.abs(a - c) <= tol) continue;
    const y = typeof recParams[name] === 'number' ? [recParams[name]!] : null;
    diffs.push({ name, kind: 'param', app: [a], cad: [c], synced: y });
  }
  // Round 27, P7: Fusion's component moved while apart (or the app's turn and move changed).
  const ap = flat(app.place), cp = flat(msg.place);
  if (ap && cp && !samePlaceFlat(ap, cp)) diffs.push({ name: 'Component position', kind: 'place', app: ap, cad: cp, synced: flat(rec?.place) });
  const same = (d: SyncDiff, a: number[], b: number[]) => (d.kind === 'place' ? samePlaceFlat(a, b) : close(a, b, d.kind === 'point' ? pointTol : 2e-3));
  const cadChanged = rec ? diffs.some((d) => !d.synced || !same(d, d.cad, d.synced)) : null;
  const appChanged = rec ? diffs.some((d) => !d.synced || !same(d, d.app, d.synced)) : null;
  const recommend = cadChanged === null || appChanged === null ? null : cadChanged && !appChanged ? 'cad' : appChanged && !cadChanged ? 'app' : null;
  return {
    diffs, cadChanged, appChanged, recommend,
    syncedAt: typeof rec?.time === 'string' ? rec.time : null,
    syncedProject: typeof rec?.project === 'string' ? rec.project : null,
  };
}

/**
 * Which of the add-on's points to take with *Use Fusion's (Blender's)*, once its parameters are in: those that differ
 * from the app's now and that either side changed since the record (a point neither changed but that a new wheelbase
 * or track moved goes with the app, as it would have while linked). Without a record: every one that differs.
 */
export function pointsToTake(diffs: SyncDiff[], appNow: Map<string, V3>, tol: number): [string, number, number, number][] {
  const out: [string, number, number, number][] = [];
  for (const d of diffs) {
    if (d.kind !== 'point') continue;
    const now = appNow.get(d.name);
    if (now && close(now, d.cad, tol)) continue;
    const cadEdited = !d.synced || !close(d.cad, d.synced, tol);
    const appEdited = !d.synced || !close(d.app, d.synced, tol);
    if (cadEdited || appEdited) out.push([d.name, d.cad[0]!, d.cad[1]!, d.cad[2]!]);
  }
  return out;
}

const AT_TEXT: Record<Exclude<RefAt, 'point'>, string> = { middle: 'the middle of the wheelbase', front: 'the front axle', rear: 'the rear axle', cg: 'the center of gravity' };
const HEIGHT_TEXT: Record<RefHeight, (at: RefAt) => string> = {
  ground: () => 'on the ground', frame: () => 'at the frame bottom', own: (at) => (at === 'cg' ? 'at its own height' : 'at the wheel centers'),
};
const isPlaced = (d: SyncDiff) => d.kind !== 'param';
/**
 * Round 39, L4: the origin (the whole Placement) the file was last linked with, which the add-on keeps in it: whichever it was,
 * a hardpoint or My CAD's frame too. Offered when at least 90 % of the points (and the component's position) that differ
 * are the same with it. `diffsWith`: the two compared with another placement.
 */
export function keptFit(sync: SyncState, now: Placement, kept: Placement | undefined, diffsWith: (p: Placement) => SyncDiff[]): OriginFit | null {
  const before = sync.diffs.filter(isPlaced).length;
  if (!kept || !before || JSON.stringify(kept) === JSON.stringify(now)) return null;
  let after: number;
  try { after = diffsWith(kept).filter(isPlaced).length; } catch { return null; }
  if (after > 0.1 * before) return null;
  const moved = [kept.move.some(Boolean) && 'moved', kept.rotate.some(Boolean) && 'turned', kept.mirror.some(Boolean) && 'mirrored'].filter(Boolean);
  return { placement: kept, text: [kept.frame === 'cad' ? 'as in My CAD’s frame' : refText(kept.ref), ...moved].join(', '), same: before - after, kept: true };
}
export const refText = (r: PlaceRef) => `${AT_TEXT[r.at as Exclude<RefAt, 'point'>] ?? r.point}, ${HEIGHT_TEXT[r.height](r.at)}`;

/**
 * Round 35, T5 (the user: "We need a way to identify offsets or origin changes perhaps"): every point differs, but only
 * because the car sits at another origin there — the project was opened without the origin it was linked with. Tries the
 * other origins (what sits there, how high) and gives the one with which at least 90 % of the points that differ (4 or
 * more) are the same. (A plain move isn't on the points: both programs keep it on what holds them.) `at`: the app's
 * points with a placement.
 */
export function originFit(sync: SyncState, now: Placement, pointTol: number, at: (p: Placement) => Map<string, V3>): OriginFit | null {
  const pts = sync.diffs.filter((d) => d.kind === 'point');
  if (pts.length < 4) return null;
  const same = (p: Placement) => {
    let there: Map<string, V3>;
    try { there = at(p); } catch { return 0; }
    // (Rounded once more on the way: twice the comparison's own tolerance.)
    return pts.filter((d) => { const a = there.get(d.name); return !!a && close(a, d.cad, 2 * pointTol); }).length;
  };
  let best: OriginFit | null = null;
  const look = (placement: Placement, text: string) => {
    const n = same(placement);
    if (n >= 0.9 * pts.length && n > (best?.same ?? 0)) best = { placement, text, same: n };
  };
  if (now.frame === 'cad') return null; // (it has an origin of its own)
  for (const a of REF_AT) for (const height of REF_HEIGHTS) {
    if (a === 'point' || (a === now.ref.at && height === now.ref.height && now.ref.center)) continue;
    const ref: PlaceRef = { at: a, point: '', height, center: true };
    look({ ...now, ref }, refText(ref));
  }
  return best;
}
