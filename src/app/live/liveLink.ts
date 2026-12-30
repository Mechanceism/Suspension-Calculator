/**
 * Round 26, L2: the live link (the user: "do both ways"; "Locks hold"; "Points only"; a point moved while posed: "Both
 * options seem fair to have, but add some kind of notification that a point was moved not while in the base pose so
 * the user can undo if not intended").
 *
 * The app connects to the add-on's server in Blender or Fusion (liveServerPy.ts) on this computer, pairs with the code
 * the add-on shows, then:
 *   - app → CAD: the design at each change (a little after, at most a few times a second): Blender gets the rig
 *     (liveBlender.ts), Fusion the parameters and sketch (fusionExport.ts' data); Blender also gets the pose (the
 *     Corner sliders' travel and steering, or a Tests playback's travels) as it changes;
 *   - CAD → app: points moved there (round 27, P2: and Fusion's other parameters, liveParams.ts), set in the design as
 *     the CSV import does (each design from its own corner, linked corners mirrored), one Undo per burst. A locked
 *     point keeps its value and goes back (the design is sent again); a point moved in Blender while posed is taken
 *     back to the design (the add-on's choice) with a notice and Undo.
 */
import { create } from 'zustand';
import { useApp, pickDesign, mergedCorners, POINT_KEYS, type AppState, type DesignState, type EditableGeometry } from '../store';
import { LIVE_PORT, LIVE_PROTOCOL } from './liveServerPy';
import { liveBlender, poserOf, isDesignPose, type LiveBlender, type Poser } from './liveBlender';
import type { BlenderDetail } from '../blenderExport';
import { fusionData, DEFAULT_FUSION } from '../fusionExport';
import { applyHardpointCsv, writeHardpoints, pointOfName, type CsvRow } from '../hardpointCsv';
import { cadFrameOf, fusionModel, placementOf } from '../cadExport';
import { postOf, applyPost, unapplyPost, blenderForward, splitPost, samePlace, placementFromPlace, IDENTITY_POST, readPlacement, type Placement, type Post } from '../placement';
import { blenderFrame, rigSolver, type FrameInput } from '../blenderExport';
import { defaultMeasureFrame, type CadFrame, type MeasureFrame } from '../measureFrame';
import { undo } from '../history';
import { applyFusionParams, type ParamsMessage } from './liveParams';
import { isDesktop } from '../desktop/desktop';
import { compareSides, keptFit, originFit, pointsToTake, type SyncState, type StateMessage } from './liveSync';
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';

export type LiveTarget = 'blender' | 'fusion';
/** waiting (round 27, P4): linked before, the add-on not there now; the app tries again every few seconds. */
export type LiveStatus = 'off' | 'connecting' | 'paired' | 'error' | 'waiting';
export interface LiveState {
  target: LiveTarget;
  port: number;
  status: LiveStatus;
  /** What the add-on said it runs in ("Blender 4.2.23"), and its file. */
  host: string | null;
  file: string | null;
  error: string | null;
  blender: { detail: BlenderDetail };
  /** Round 27: which way up Fusion's designs are (the add-in says; null: not heard yet). */
  seenUp: 'Z' | 'Y' | null;
  /** Round 27, P3: on pairing, the two sides differ: what, and the hint (nothing is sent until the user picks one). */
  sync: SyncState | null;
  /** Messages sent and points received (for the dialog). */
  sent: number;
  received: number;
  /** Round 27, P10: the poses going out held (the badge's pause): the add-on stays in the pose it was in. */
  paused: boolean;
}
export const LIVE_TARGET_NAME: Record<LiveTarget, string> = { blender: 'Blender', fusion: 'Fusion' };

/** Round 27, P4: the link kept for next time (in this browser): the add-on, its code and port, and whether to link again by itself. */
export interface SavedLink { target: LiveTarget; code: string; port: number; auto: boolean; up?: 'Z' | 'Y' }
const LINK_KEY = 'suspension-calculator.live-link';
export function savedLink(): SavedLink | null {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(LINK_KEY) ?? 'null') as Partial<SavedLink> | null;
    if (!raw || (raw.target !== 'blender' && raw.target !== 'fusion')) return null;
    return {
      target: raw.target, code: typeof raw.code === 'string' ? raw.code : '', port: Number.isInteger(raw.port) ? raw.port! : LIVE_PORT,
      auto: raw.auto === true, ...(raw.up === 'Z' || raw.up === 'Y' ? { up: raw.up } : {}),
    };
  } catch { return null; }
}
function saveLink(p: Partial<SavedLink>): void {
  try {
    const next = { ...(savedLink() ?? { target: 'blender', code: '', port: LIVE_PORT, auto: false }), ...p };
    globalThis.localStorage?.setItem(LINK_KEY, JSON.stringify(next));
  } catch { /* (a private window: not kept) */ }
}
/** How often the app tries again while the add-on isn't there. */
export const RETRY_MS = 5000;

const saved0 = savedLink();
export const useLive = create<LiveState>(() => ({
  target: saved0?.target ?? 'blender', port: saved0?.port ?? LIVE_PORT, status: 'off', host: null, file: null, error: null,
  blender: { detail: 'points' }, seenUp: saved0?.up ?? null, sync: null, sent: 0, received: 0, paused: false,
}));

/** How often the design and the pose may be sent (ms after the change that starts a burst). */
export const DESIGN_MS = 150;
export const POSE_MS = 40;

type Sock = Pick<WebSocket, 'send' | 'close' | 'readyState'> & {
  onopen: ((e: Event) => void) | null; onmessage: ((e: MessageEvent) => void) | null;
  onclose: ((e: CloseEvent) => void) | null; onerror: ((e: Event) => void) | null;
};
/** (Tests swap the socket for a stand-in.) */
export let makeSocket = (url: string): Sock => new WebSocket(url) as Sock;
export function setSocketMaker(f: (url: string) => Sock): void { makeSocket = f; }

let ws: Sock | null = null;
let unwatch: (() => void) | null = null;
let rev = 0;
let designTimer: ReturnType<typeof setTimeout> | null = null;
let poseTimer: ReturnType<typeof setTimeout> | null = null;
let rig: LiveBlender | null = null;
/** Round 27, P9: Fusion's pose, kept here (the app is the controller; the add-in only shows it): the solver, and
 * whether the last pose sent was off the design position (a sketch point dragged then is taken back to the design). */
let fusionPoser: Poser | null = null;
let fusionPosed = false;
/** Round 27, P10: the pose last sent (held, and sent again with a new design, while poses are held). */
let lastPose: FrameInput | null = null;
/** A test playing, or a run followed as it computes (Playback says so): Fusion's poses held until it stops. */
let runShowing = false;
const posesHeld = () => useLive.getState().paused || (runShowing && useLive.getState().target === 'fusion');

/** Round 27, P10: the add-on's six-digit code in pasted text (the add-on's Copy code, or a line holding it). */
export function codeFromText(text: string): string | null {
  const m = /(?:^|\D)(\d{6})(?!\d)/.exec(text.trim());
  return m ? m[1]! : null;
}

/** Round 27, P10: pause the poses going out, or carry on (then the pose the app shows is sent). */
export function setLivePaused(on: boolean): void {
  if (useLive.getState().paused === on) return;
  useLive.setState({ paused: on });
  if (!on) sendPose();
}

/** Round 27, P10 (Playback): a test playing or followed as it runs holds Fusion's poses; stopped or paused, the frame shown goes. */
export function setRunShowing(on: boolean): void {
  if (runShowing === on) return;
  runShowing = on;
  if (!on) sendPose();
}
/** The frame the last design was sent in (incoming points are in it). */
let sentFrame: CadFrame | null = null;
/** And the placement's turn, mirror and move on top of it (Fusion's points; Blender's rig hangs on an empty). */
let sentPost: Post = IDENTITY_POST;
/** The points as last sent (Fusion: mm, as its parameters round them; Blender: metres): one sent back as it was is no change. */
let sentPts = new Map<string, [number, number, number]>();
/** Round 27, P3: waiting for the add-on's state after pairing (then the design, or the choice), or taking a side. */
let awaitingState = false;
let holding = false;
let stateTimer: ReturnType<typeof setTimeout> | null = null;
/** How long to wait for the add-on's state before sending the design anyway. */
export const STATE_MS = 3000;
/** Moves from the add-on that changed nothing are answered with the design (to show the app's points there), at most
 * ECHO_LIMIT times in ECHO_MS: past that the add-on and the app would only keep answering each other. */
export const ECHO_LIMIT = 4;
export const ECHO_MS = 10000;
let echoes: number[] = [];
let echoWarned = false;
function answerEcho(host: string): void {
  const now = Date.now();
  echoes = echoes.filter((t) => now - t < ECHO_MS);
  if (!echoes.length) echoWarned = false;
  if (echoes.length >= ECHO_LIMIT) {
    if (!echoWarned) {
      echoWarned = true;
      useApp.getState().notify(`${host} keeps sending back changes that change nothing here: the app stopped answering them for now, to spare ${host} the work. Your design in the app is unchanged.`, 'warn');
    }
    return;
  }
  echoes.push(now);
  sendDesign();
}

const fileBase = (fileName: string | null) => (fileName || 'Untitled').replace(/\.susp\.json$/i, '');
const send = (msg: object) => {
  if (!ws || ws.readyState !== 1) return;
  ws.send(JSON.stringify(msg));
  useLive.setState((x) => ({ sent: x.sent + 1 }));
};

let retryTimer: ReturnType<typeof setTimeout> | null = null;
/** What this link was made with (kept once it pairs). */
let current: { target: LiveTarget; code: string; port: number } | null = null;

/** Connect to the add-on and pair with its code (`retry`: linking again by itself, quietly, until it's there). */
export function connectLive(target: LiveTarget, code: string, port = useLive.getState().port, opts: { retry?: boolean } = {}): void {
  echoes = [];
  echoWarned = false;
  closeLink();
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  const name = LIVE_TARGET_NAME[target];
  current = { target, code: code.trim(), port };
  const again = () => { retryTimer = setTimeout(() => { retryTimer = null; connectLive(target, code, port, { retry: true }); }, RETRY_MS); };
  useLive.setState({ target, port, status: opts.retry ? 'waiting' : 'connecting', error: null, host: null, file: null, sync: null, sent: 0, received: 0 });
  let sock: Sock;
  try { sock = makeSocket(`ws://127.0.0.1:${port}/`); } catch (e) {
    useLive.setState({ status: 'error', error: `Couldn't open the link: ${(e as Error).message}` });
    return;
  }
  ws = sock;
  sock.onopen = () => sock.send(JSON.stringify({ type: 'hello', code: code.trim(), app: 'Suspension Calculator', protocol: LIVE_PROTOCOL }));
  sock.onmessage = (e) => { if (ws === sock) onMessage(String(e.data)); };
  sock.onerror = () => { /* (the close that follows says what happened) */ };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null;
    stopWatching();
    const st = useLive.getState();
    const auto = savedLink()?.auto === true;
    if (st.status === 'paired' && auto) {
      useLive.setState({ status: 'waiting', error: null });
      useApp.getState().notify(`The live link to ${st.host ?? name} closed. The app links again by itself when it's back (Linking menu to stop).`, 'warn');
      again();
    } else if (st.status === 'paired') {
      useLive.setState({ status: 'off', error: `${st.host ?? name} closed the link.` });
      useApp.getState().notify(`The live link to ${st.host ?? name} closed.`, 'warn');
    } else if ((st.status === 'waiting' || st.status === 'connecting') && opts.retry && auto) {
      useLive.setState({ status: 'waiting' });
      again();
    } else if (st.status === 'connecting' || st.status === 'waiting') {
      useLive.setState({ status: 'error', error: st.error ?? `Couldn't reach ${name} on port ${port}. Is the add-on installed and its server started (${target === 'blender' ? 'the 3D view\'s sidebar → Suspension → Start' : 'Utilities → Suspension Calculator live'})? Only one app can be linked at a time.${isDesktop() ? ' An add-on downloaded before the desktop app refuses it: download it again here.' : ''}` });
    }
  };
}

/** Disconnect (the user): the app doesn't link again by itself until Connect is pressed again (the code is kept). */
export function disconnectLive(): void {
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  if (savedLink()?.auto) saveLink({ auto: false });
  closeLink();
  if (useLive.getState().status !== 'error') useLive.setState({ status: 'off' });
}

function closeLink(): void {
  const sock = ws;
  ws = null;
  stopWatching();
  fusionPoser = null;
  fusionPosed = false;
  lastPose = null;
  useLive.setState({ sync: null });
  if (sock) { try { sock.close(); } catch { /* */ } }
}

/** At the app's start: linked last time (and not disconnected): link again, quietly, until the add-on is there. */
export function startAutoLink(): void {
  const s = savedLink();
  if (s?.auto && s.code && useLive.getState().status === 'off') connectLive(s.target, s.code, s.port, { retry: true });
}

function onMessage(text: string): void {
  let msg: { type?: string; [k: string]: unknown };
  try { msg = JSON.parse(text); } catch { return; }
  const st = useLive.getState();
  if (msg.type === 'welcome') {
    if (msg.target !== st.target) {
      useLive.setState({ status: 'error', error: `That's the ${msg.target === 'fusion' ? 'Fusion' : msg.target === 'blender' ? 'Blender' : String(msg.target)} add-on, not ${LIVE_TARGET_NAME[st.target]}'s: choose it above.` });
      saveLink({ auto: false });
      ws?.close();
      return;
    }
    if (msg.protocol !== LIVE_PROTOCOL) {
      useLive.setState({ status: 'error', error: `The add-on is from a different version of the app (link version ${String(msg.protocol)}, this app ${LIVE_PROTOCOL}): download it again here and reinstall it.` });
      saveLink({ auto: false });
      ws?.close();
      return;
    }
    useLive.setState({ status: 'paired', host: typeof msg.host === 'string' ? msg.host : LIVE_TARGET_NAME[st.target], file: typeof msg.file === 'string' ? msg.file : null, error: null, ...(msg.up === 'Z' || msg.up === 'Y' ? { seenUp: msg.up } : {}) });
    if (current) saveLink({ ...current, auto: true, ...(msg.up === 'Z' || msg.up === 'Y' ? { up: msg.up } : {}) });
    startWatching();
    // (Round 27, P3: the add-on's state first; the design once it's seen, or a choice.)
    awaitingState = true;
    stateTimer = setTimeout(() => { if (awaitingState) { awaitingState = false; sendDesign(); } }, STATE_MS);
  } else if (msg.type === 'state' && st.status === 'paired') {
    onState(msg as unknown as StateMessage);
  } else if (msg.type === 'error') {
    useLive.setState({ status: 'error', error: String(msg.text ?? 'The add-on refused the link.') });
    saveLink({ auto: false });
  } else if (msg.type === 'points' && st.status === 'paired') {
    applyIncoming(msg as unknown as PointsMessage);
  } else if (msg.type === 'params' && st.status === 'paired') {
    applyParams(msg as unknown as ParamsMessage);
  } else if (msg.type === 'placed' && st.status === 'paired' && st.target === 'fusion') {
    applyPlaced(msg as unknown as PlacedMessage);
  } else if (msg.type === 'mesh' && st.status === 'paired') {
    // (Round 32, C3: the car's model, for the CFD.)
    if (meshHandler) meshHandler(msg as unknown as MeshMessage, st.target, st.host ?? LIVE_TARGET_NAME[st.target]);
  } else if (msg.type === 'note' && st.status === 'paired') {
    useApp.getState().notify(`${st.host ?? LIVE_TARGET_NAME[st.target]}: ${String(msg.text ?? '')}`, msg.kind === 'warn' ? 'warn' : 'info');
  }
}

/** Round 32, C3: the car's model from Fusion or Blender (each part's vertices, flat, and its triangles' corners). */
export interface MeshMessage { type: 'mesh'; units: 'mm' | 'm'; parts: { name: string; v: number[]; f: number[] }[]; selected?: boolean; /** Things picked there with no body (a sketch, a plane). */ other?: number; file?: string | null }
let meshHandler: ((m: MeshMessage, target: LiveTarget, host: string) => void) | null = null;
/** (The CFD takes the models that come.) */
export function onLiveMesh(f: typeof meshHandler) { meshHandler = f; }
/** Ask Fusion or Blender for the car's model (the bodies picked there, or every visible one); false: not linked. */
export function requestLiveMesh(): boolean {
  if (useLive.getState().status !== 'paired' || !ws || ws.readyState !== 1) return false;
  send({ type: 'meshRequest' });
  return true;
}

// ---- App → CAD ----

const designOf = (s: AppState): DesignState & { droop: number; bump: number } => ({ ...pickDesign(s), droop: s.droop, bump: s.bump });

/** Send the design now (and, to Blender, the pose). */
export function sendDesign(): void {
  if (designTimer) { clearTimeout(designTimer); designTimer = null; }
  const st = useLive.getState();
  if (st.status !== 'paired' || awaitingState || holding || st.sync) return;
  const s = useApp.getState();
  const name = fileBase(s.fileName);
  rev++;
  try {
    if (st.target === 'blender') {
      const pl = placementOf(s, 'blender');
      rig = liveBlender(designOf(s), { detail: st.blender.detail, forward: blenderForward(pl), post: postOf(pl) }, name);
      sentFrame = blenderFrame(s, blenderForward(pl));
      sentPost = IDENTITY_POST;
      sentPts = new Map(rig.rig.points.map((p) => [p.name, p.rest]));
      send({ type: 'design', rev, rig: rig.rig, placement: pl });
      sendPose(true);
    } else {
      // (Round 27, P7: the points inside the component; its position the placement's turn and move.)
      const model = fusionModel(s, st.seenUp);
      sentFrame = model.frame;
      sentPost = model.post;
      sentPts = new Map(model.points.map((p) => [p.name, p.p.map((v) => Number(v.toFixed(3))) as [number, number, number]]));
      send({ type: 'design', rev, ...fusionData(s, DEFAULT_FUSION, name, model, st.seenUp), placement: placementOf(s, 'fusion') });
      // (Round 27, P9: the design puts the sketch at the design position; a pose shown in the app follows it.)
      fusionPoser = poserOf(rigSolver(s, model.frame));
      fusionPosed = false;
      // (Poses held: the pose it was in, for the new design.)
      const f = posesHeld() ? lastPose : poseInput(s);
      if (f && !isDesignPose(f)) sendFusionPose(f);
      else lastPose = f ?? null; // (at the design position: the design alone shows it)
    }
  } catch (e) {
    useApp.getState().notify(`Live link: the design couldn't be sent (${(e as Error).message}).`, 'warn');
  }
}

/** The pose the app shows: a Tests playback's travels, else the Corner sliders' travel (all four corners) and steering. */
export function poseInput(s: AppState): FrameInput {
  if (s.rideView) return { travel: { ...s.rideView.travel }, rack: s.rack };
  return { travel: Object.fromEntries(CORNER_IDS.map((c) => [c, s.travel])) as FrameInput['travel'], rack: s.rack };
}

/** The pose the app shows, to the add-on. Held (paused, or Fusion while a test plays): nothing, unless `again` (a new
 * design or rig), then the pose last sent. */
export function sendPose(again = false): void {
  if (poseTimer) { clearTimeout(poseTimer); poseTimer = null; }
  const held = posesHeld();
  if (held && !again) return;
  const f = held ? lastPose ?? STILL : poseInput(useApp.getState());
  const target = useLive.getState().target;
  if (target === 'fusion') { sendFusionPose(f); return; }
  if (!rig || target !== 'blender') return;
  try { send({ type: 'pose', rev, ...rig.pose(f) }); lastPose = f; } catch { /* (a pose that doesn't solve: not sent) */ }
}
const STILL: FrameInput = { travel: { FL: 0, FR: 0, RL: 0, RR: 0 }, rack: 0 };

/** Round 27, P9: the pose to Fusion: every point where the pose puts it (mm, in the component, as the design's points
 * are), for the add-in to move its sketch's points there; `design` back at the design position. */
function sendFusionPose(f: FrameInput): void {
  if (!fusionPoser) return;
  try {
    const shown = fusionPoser.solve(f);
    const points: Record<string, [number, number, number]> = {};
    for (const c of CORNER_IDS) {
      for (const [n, v] of shown[c]?.pts ?? []) points[n] = applyPost(sentPost, [v[0] * 1000, v[1] * 1000, v[2] * 1000]).map((x) => Number(x.toFixed(4))) as [number, number, number];
    }
    const design = isDesignPose(f);
    send({ type: 'pose', rev, units: 'mm', points, design });
    fusionPosed = !design;
    lastPose = f;
  } catch { /* (a pose that doesn't solve: not sent) */ }
}

function startWatching(): void {
  stopWatching();
  const keys = Object.keys(pickDesign(useApp.getState())) as (keyof DesignState)[];
  unwatch = useApp.subscribe((s, prev) => {
    const design = keys.some((k) => s[k] !== prev[k]) || s.droop !== prev.droop || s.bump !== prev.bump;
    if (design) { if (!designTimer) designTimer = setTimeout(sendDesign, DESIGN_MS); return; }
    if (s.travel !== prev.travel || s.rack !== prev.rack || s.rideView !== prev.rideView) {
      if (!poseTimer && !designTimer) poseTimer = setTimeout(sendPose, POSE_MS);
    }
  });
  // (A change of the Blender options: the rig again.)
  const unOpts = useLive.subscribe((x, p) => { if (x.blender !== p.blender && x.status === 'paired') sendDesign(); });
  const un = unwatch;
  unwatch = () => { un(); unOpts(); };
}

function stopWatching(): void {
  unwatch?.();
  unwatch = null;
  if (designTimer) clearTimeout(designTimer);
  if (poseTimer) clearTimeout(poseTimer);
  designTimer = poseTimer = null;
  rig = null;
  awaitingState = holding = false;
  if (stateTimer) clearTimeout(stateTimer);
  stateTimer = null;
}

// ---- Picking up (round 27, P3) ----

/** What the app would send now, in the add-on's frame and units; and sets what the next incoming points are read in. */
function appSide(adopt: boolean, s: AppState = useApp.getState()) {
  const st = useLive.getState();
  if (st.target === 'blender') {
    const pl = placementOf(s, 'blender');
    const r = liveBlender(designOf(s), { detail: st.blender.detail, forward: blenderForward(pl), post: postOf(pl) }, fileBase(s.fileName));
    const points = new Map(r.rig.points.map((p) => [p.name, p.rest]));
    if (adopt) { rig = r; sentFrame = blenderFrame(s, blenderForward(pl)); sentPost = IDENTITY_POST; sentPts = points; }
    return { points, params: new Map<string, number>(), tol: 2e-6 };
  }
  const model = fusionModel(s, st.seenUp);
  const data = fusionData(s, DEFAULT_FUSION, fileBase(s.fileName), model, st.seenUp);
  const points = new Map(model.points.map((p) => [p.name, p.p.map((v) => Number(v.toFixed(3))) as [number, number, number]]));
  const pointParams = new Set(data.points.flatMap((n) => ['X', 'Y', 'Z'].map((a) => `${n}_${a}`)));
  const params = new Map(data.parameters.filter((p) => !pointParams.has(p.name)).map((p) => [p.name, Number(p.expr.split(' ')[0])]));
  if (adopt) { sentFrame = model.frame; sentPost = model.post; sentPts = points; }
  return { points, params, place: data.place, tol: 2e-3 };
}

/** What the add-on last said it holds (to compare again with another origin). */
let lastState: StateMessage | null = null;

function onState(msg: StateMessage): void {
  lastState = msg;
  awaitingState = false;
  if (stateTimer) { clearTimeout(stateTimer); stateTimer = null; }
  if (typeof msg.file === 'string') useLive.setState({ file: msg.file });
  if (msg.note) useApp.getState().notify(`${useLive.getState().host ?? 'The add-on'}: ${msg.note}`, 'warn');
  let sync: SyncState;
  try {
    const side = appSide(false);
    sync = compareSides(side, msg, side.tol);
    const s = useApp.getState(), target = useLive.getState().target;
    const now = placementOf(s, target), sideWith = (p: Placement) => appSide(false, { ...s, placement: { ...s.placement, [target]: p } });
    sync.fit = keptFit(sync, now, readPlacement(msg.synced?.placement, target), (p) => compareSides(sideWith(p), msg, side.tol).diffs)
      ?? originFit(sync, now, side.tol, (p) => sideWith(p).points);
    // Round 39, L4: this project never had an origin chosen (new, or never saved): it takes the file's by itself, and says so.
    if (sync.fit && !s.placement?.[target]) {
      const { placement, text } = sync.fit;
      holding = true;
      try { s.setPlacement(target, placement); } finally { holding = false; }
      s.notify(`${LIVE_TARGET_NAME[target]}: ${useLive.getState().file ?? 'that file'} has the car’s origin at ${text}, so Placement here is set to it.`, 'info', { label: 'Undo', run: undo });
      onState({ ...msg, note: undefined });
      return;
    }
  } catch { sendDesign(); return; }
  if (!sync.diffs.length) { sendDesign(); return; }
  useLive.setState({ sync });
}

/** Round 35, T5: the car's origin there is another one: take it (the project's Placement; one Undo) and compare again. */
export function takeOriginFit(): void {
  const { sync, target } = useLive.getState();
  if (!sync?.fit || !lastState) return;
  holding = true;
  try { useApp.getState().setPlacement(target, sync.fit.placement); } finally { holding = false; }
  useLive.setState({ sync: null });
  onState({ ...lastState, note: undefined });
}

/** The user's choice: the app's design to Blender or Fusion, or theirs into the app (one Undo). */
export function resolveSync(side: 'app' | 'cad'): void {
  const sync = useLive.getState().sync;
  if (!sync) return;
  useLive.setState({ sync: null });
  if (side === 'cad') {
    holding = true;
    try {
      const params = sync.diffs.filter((d) => d.kind === 'param').map((d) => [d.name, d.cad[0]!] as [string, number]);
      if (params.length) applyParams({ type: 'params', params });
      const place = sync.diffs.find((d) => d.kind === 'place');
      if (place) applyPlaced({ type: 'placed', m: place.cad.slice(0, 9), t: place.cad.slice(9) }, false);
      const now = appSide(true);
      const pts = pointsToTake(sync.diffs, now.points, now.tol);
      if (pts.length) applyIncoming({ type: 'points', units: useLive.getState().target === 'blender' ? 'm' : 'mm', points: pts });
    } finally { holding = false; }
  }
  sendDesign();
}

// ---- CAD → app ----

/** Round 27, P7: Fusion's component moved, turned or jointed there: its position (rotation row-major; the move, mm). */
export interface PlacedMessage { type: 'placed'; m: number[]; t: number[] }

/** The component's position as Placement in Fusion's turn and move (one Undo). Returns whether it changed. */
export function applyPlaced(msg: PlacedMessage, say = true): boolean {
  const s = useApp.getState();
  const p = placementOf(s, 'fusion');
  const m = Array.isArray(msg.m) ? msg.m.map(Number) : [], t = Array.isArray(msg.t) ? msg.t.map(Number) : [];
  const now = splitPost(postOf(p), p.mirror).place;
  if (m.length === 9 && t.length === 3 && samePlace(now, { m, t: t as [number, number, number] })) return false;
  const next = placementFromPlace(p, m, t);
  if (!next) {
    s.notify('Fusion: the Suspension Calculator component is scaled or skewed there, not only turned and moved: its position wasn\u2019t taken (put back).', 'warn');
    sendDesign();
    return false;
  }
  s.setPlacement('fusion', next);
  if (say) s.notify(`Fusion: the component was moved there: Placement in Fusion's turn and move set to it (turn ${next.rotate.map((v) => `${Number(v.toFixed(2))}°`).join(', ')}; move ${next.move.map((v) => Number(v.toFixed(2))).join(', ')} mm). Undo puts it back.`, 'info');
  return true;
}

/** Points moved in Blender (metres, its frame) or Fusion (mm, the CAD frame); `posed`: moved while posed, to take back
 * (Blender says so). Fusion says only how (round 27, P9): `via` 'sketch' (a point dragged: taken back if the app has
 * it posed) or 'params' (a parameter typed: a design value, posed or not). */
export interface PointsMessage { type: 'points'; units: 'm' | 'mm'; points: [string, number, number, number][]; posed?: boolean; via?: 'sketch' | 'params' }

export interface IncomingResult { set: number; locked: string[]; takenBack: string[]; lost: string[]; unknown: string[] }

export function applyIncoming(msg: PointsMessage): IncomingResult {
  const st = useLive.getState();
  const host = st.host ?? LIVE_TARGET_NAME[st.target];
  const s = useApp.getState();
  const per = msg.units === 'm' ? 1000 : 1;
  const frame: MeasureFrame = { ...defaultMeasureFrame(), mode: 'cad', cad: sentFrame ?? (st.target === 'blender' ? blenderFrame(s, blenderForward(placementOf(s, 'blender'))) : cadFrameOf(s)) };
  const rows: CsvRow[] = [];
  const unknown: string[] = [], takenBack: string[] = [], lost: string[] = [];
  for (const p of Array.isArray(msg.points) ? msg.points : []) {
    const [name, ...xyz] = p;
    const pk = typeof name === 'string' ? pointOfName(name) : null;
    if (!pk || xyz.length !== 3 || !xyz.every((v) => Number.isFinite(v))) { unknown.push(String(name)); continue; }
    let v = xyz as [number, number, number];
    const was = sentPts.get(name as string);
    // (Round 27, P9: a sketch point dragged in Fusion while the app has the car posed: taken back to the design here.)
    const fusionPosedMove = st.target === 'fusion' && msg.via === 'sketch' && fusionPosed && !!fusionPoser;
    // (Sent back as it was, to its rounding: no change. A turned placement's rounding would otherwise creep in.)
    if (!msg.posed && !fusionPosedMove && was && Math.max(...v.map((x, i) => Math.abs(x - was[i]!))) < (msg.units === 'm' ? 2e-6 : 2e-3)) continue;
    if (fusionPosedMove) {
      const inBase = unapplyPost(sentPost, v);
      const back = fusionPoser!.takeBack(name as string, [inBase[0] / 1000, inBase[1] / 1000, inBase[2] / 1000]);
      if (!back) { lost.push(name as string); continue; }
      const b: [number, number, number] = [back[0] * 1000, back[1] * 1000, back[2] * 1000];
      if (was && Math.max(...unapplyPost(sentPost, was).map((x, i) => Math.abs(x - b[i]!))) < 2e-3) continue;
      takenBack.push(name as string);
      rows.push({ corner: pk.corner, key: pk.key, v: b });
      continue;
    }
    if (msg.posed && st.target === 'blender') {
      const back = rig?.takeBack(name as string, v) ?? null;
      if (!back) { lost.push(name as string); continue; }
      v = back;
      takenBack.push(name as string);
    }
    rows.push({ corner: pk.corner, key: pk.key, v: unapplyPost(sentPost, [v[0] * per, v[1] * per, v[2] * per]) });
  }
  useLive.setState((x) => ({ received: x.received + rows.length }));
  const a = applyHardpointCsv(s, { rows, units: 'mm', warnings: [] }, 'mm', { frame, locks: s.locks });
  const locked = a.locked ?? [];
  const corners = mergedCorners(s);
  const changed = (Object.entries(a.geoms) as [CornerId, EditableGeometry][]).some(([r, g]) => POINT_KEYS.some((k) =>
    g.points[k]?.some((f, i) => Math.abs(f.value - (corners[r].geom.points[k]?.[i]?.value ?? NaN)) > 1e-9)));
  if (changed) writeHardpoints(a);
  const notify = useApp.getState().notify;
  if (locked.length) {
    notify(`${list(locked)} ${locked.length === 1 ? 'is' : 'are'} locked (the points you measured): ${host}'s move was put back. Unlock ${locked.length === 1 ? 'it' : 'them'} in the app to move ${locked.length === 1 ? 'it' : 'them'} from ${host}.`, 'warn');
    send({ type: 'rejected', names: locked, why: 'locked' });
  }
  if (takenBack.length && !locked.length) {
    notify(`${list(takenBack)} moved in ${host} while the car was posed (not at the design position): taken back to where ${takenBack.length === 1 ? 'it' : 'they'} would be on the design.`, 'warn', { label: 'Undo', run: undo });
  }
  if (lost.length) notify(`${list(lost)}: moved in ${host} while posed, but no part carries ${lost.length === 1 ? 'it' : 'them'} in that pose, so ${lost.length === 1 ? 'it was' : 'they were'} not used. Move ${lost.length === 1 ? 'it' : 'them'} at the design position.`, 'warn');
  if (unknown.length) notify(`${host} sent points the app doesn't know: ${list(unknown)}.`, 'warn');
  // (A move put back, or not used: the add-on gets the design again so it shows the app's points.)
  if (locked.length || lost.length || unknown.length) sendDesign();
  else if (!changed) answerEcho(host);
  return { set: a.set, locked, takenBack, lost, unknown };
}

/** Round 27, P2: Fusion's other parameters (the wheelbase, tracks, ride heights, sizes, springs), set as the app's fields set them. */
export function applyParams(msg: ParamsMessage) {
  const st = useLive.getState();
  const host = st.host ?? LIVE_TARGET_NAME[st.target];
  const r = applyFusionParams(msg);
  useLive.setState((x) => ({ received: x.received + r.set.length }));
  const notify = useApp.getState().notify;
  if (r.locked.length) {
    notify(`${list(r.locked)} ${r.locked.length === 1 ? 'is' : 'are'} locked here: ${host}'s change was put back. Unlock ${r.locked.length === 1 ? 'it' : 'them'} in the app to change ${r.locked.length === 1 ? 'it' : 'them'} from ${host}.`, 'warn');
    send({ type: 'rejected', names: r.locked, why: 'locked' });
  }
  for (const x of r.refused) notify(`${x.name} from ${host} wasn't used: it needs ${x.why}. The app's value was put back.`, 'warn');
  if (r.unknown.length) notify(`${host} sent parameters the app doesn't know: ${list(r.unknown)}.`, 'warn');
  // (Nothing set, or something put back: the add-in gets the design again so it shows the app's values.)
  if (r.locked.length || r.refused.length || r.unknown.length) sendDesign();
  else if (!r.set.length) answerEcho(host);
  return r;
}

const list = (names: string[]) => (names.length > 4 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', '));
