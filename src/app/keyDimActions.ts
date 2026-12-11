/**
 * Round 9, K2: what the Key dimensions rows do to the design — choose Known / Find / Not sure (or link the upper
 * frame width to the lower), type a dimension's value (its points move), set a link's offset.
 */
import type { CornerId } from '../core/vehicle/vehicle';
import { designRideHeight } from '../core/optimize/vehicle';
import type { KeyDim } from '../core/optimize/keyDims';
import { useApp, type Field } from './store';
import { buildVehicleProblem } from './optimizer';
import {
  USE_CASE_DIMS, allDims, dimState,
  dimDefaultRange, dimRangeKey, dimSetMoves, dimStatePatch, dimValueNow, linkOffset, linkedUpper, rideNow, type FrameLink,
} from './keyDims';

export type DimChoice = 'known' | 'find' | 'unsure' | 'same' | 'offset';

const fieldOf = (x: number, digits = 1): Field => { const v = Number(x.toFixed(digits)); return { text: String(v), value: v }; };

/** The ride heights now: the set ones, or the design position's (the car built as it is). */
export function rideHeightsNow(): { front: number; rear: number } | null {
  const s = useApp.getState();
  const r = rideNow(s, null);
  if (r) return r;
  const d = designRideHeight(buildVehicleProblem(s).problem);
  return Number.isFinite(d.front) && Number.isFinite(d.rear) ? d : null;
}

/** Move the upper frame points to where the link puts them (the lower + the offset). */
function applyLink(root: CornerId) {
  const s = useApp.getState();
  const link = s.frameLinks[root];
  if (!link) return;
  s.setDesignPoints(root, dimSetMoves(s, root, 'frameUpper', linkedUpper(s, root, link)));
}

/** Choose a dimension's state; for the upper frame width also same as / offset from the lower. */
export function chooseDim(root: CornerId, d: KeyDim, choice: DimChoice) {
  if (choice !== 'unsure') addDim(root, d); // (set: it stays listed on the Key dimensions page)
  let s = useApp.getState();
  if (d === 'frameUpper') {
    const offsetKey = dimRangeKey(root, 'frameOffset');
    const value = dimValueNow(s, root, 'frameUpper');
    if (choice === 'same' || choice === 'offset') {
      const prev = s.frameLinks[root];
      const offset = choice === 'offset' ? (prev?.kind === 'offset' ? prev.offset : fieldOf(value - dimValueNow(s, root, 'frameLower'))) : fieldOf(0);
      const patch = dimStatePatch(s, root, 'frameUpper', 'unsure', value);
      const { [offsetKey]: _o, ...ranges } = patch.vehicleOptimizer.ranges; void _o;
      useApp.setState({
        ...patch, vehicleOptimizer: { ...patch.vehicleOptimizer, ranges: choice === 'same' ? ranges : patch.vehicleOptimizer.ranges },
        frameLinks: { ...s.frameLinks, [root]: { kind: choice, offset } },
      });
      applyLink(root);
      return;
    }
    if (s.frameLinks[root]) {
      const { [root]: _l, ...frameLinks } = s.frameLinks; void _l;
      const { [offsetKey]: _o, ...ranges } = s.vehicleOptimizer.ranges; void _o;
      useApp.setState({ frameLinks, vehicleOptimizer: { ...s.vehicleOptimizer, ranges } });
      s = useApp.getState();
    }
  }
  if (choice === 'same' || choice === 'offset') return;
  let value: number;
  if (d === 'groundClearance') {
    // Known or Find holds the car at a set ride height (the design position's, to start).
    const r = rideHeightsNow();
    if (!r) return;
    if (choice !== 'unsure' && !s.rideHeight.on) useApp.setState({ rideHeight: { ...s.rideHeight, on: true, front: fieldOf(r.front), rear: fieldOf(r.rear) } });
    value = Math.min(r.front, r.rear);
  } else value = dimValueNow(s, root, d);
  useApp.setState(dimStatePatch(useApp.getState(), root, d, choice, value));
}

/** Type a dimension's value: its points move (an upper linked to the lower goes along), or the wheelbase / ride heights change. */
export function setDimValue(root: CornerId, d: KeyDim, value: number) {
  if (!Number.isFinite(value)) return;
  const s = useApp.getState();
  if (d === 'wheelbase') {
    if (!(value > 0)) return;
    const v = s.vehicle;
    const share = v.wheelbase.value > 0 ? value / v.wheelbase.value : 1;
    useApp.setState({ vehicle: { ...v, wheelbase: fieldOf(value), cgZ: fieldOf(v.cgZ.value * share) }, presetId: 'custom' });
    return;
  }
  if (d === 'groundClearance') {
    const r = rideHeightsNow();
    if (!r) return;
    const m = Math.min(r.front, r.rear);
    useApp.setState({ rideHeight: { ...s.rideHeight, on: true, front: fieldOf(value + r.front - m), rear: fieldOf(value + r.rear - m) } });
    return;
  }
  const link = s.frameLinks[root];
  if (d === 'frameUpper' && link) return; // set by the link
  s.setDesignPoints(root, dimSetMoves(s, root, d, value, d === 'frameLower' && link ? linkOffset(link) : undefined));
  if (d === 'frameLower' && link) applyLink(root); // (exactly, after rounding)
}

/** Set a link's offset (mm, upper − lower): the upper points move to it. */
export function setLinkOffset(root: CornerId, value: number) {
  const s = useApp.getState();
  const link = s.frameLinks[root];
  if (!link || link.kind !== 'offset' || !Number.isFinite(value)) return;
  useApp.setState({ frameLinks: { ...s.frameLinks, [root]: { ...link, offset: fieldOf(value) } } });
  applyLink(root);
}

/** Free the link's offset for the optimizer (Find) with a range about its value, or fix it. */
export function findLinkOffset(root: CornerId, on: boolean) {
  const s = useApp.getState();
  const link: FrameLink | undefined = s.frameLinks[root];
  if (!link || link.kind !== 'offset') return;
  const key = dimRangeKey(root, 'frameOffset');
  const { [key]: _o, ...rest } = s.vehicleOptimizer.ranges; void _o;
  const ranges = on ? { ...rest, [key]: s.vehicleOptimizer.ranges[key] ?? dimDefaultRange(link.offset.value, 'frameOffset') } : rest;
  useApp.setState({ vehicleOptimizer: { ...s.vehicleOptimizer, ranges } });
}

/** Set one end of a dimension's Find range. */
export function setDimBound(key: string, which: 'lo' | 'hi', text: string) {
  const n = Number(text);
  const s = useApp.getState();
  const r = s.vehicleOptimizer.ranges[key];
  if (!r || !Number.isFinite(n)) return;
  useApp.setState({ vehicleOptimizer: { ...s.vehicleOptimizer, ranges: { ...s.vehicleOptimizer.ranges, [key]: { ...r, [which]: { text, value: n } } } } });
}

/** Round 9, K3: add a dimension to the Key dimensions page (Not sure until chosen). */
export function addDim(root: CornerId, d: KeyDim) {
  const s = useApp.getState();
  const key = dimRangeKey(root, d);
  if (!s.keyDims.includes(key)) useApp.setState({ keyDims: [...s.keyDims, key] });
}

/** Take a dimension off the page: it goes back to Not sure (unlocked, its range and any link dropped). */
export function removeDim(root: CornerId, d: KeyDim) {
  chooseDim(root, d, 'unsure');
  const s = useApp.getState();
  const key = dimRangeKey(root, d);
  useApp.setState({ keyDims: s.keyDims.filter((k) => k !== key), ...(s.keyDimShown === key ? { keyDimShown: null } : {}) });
}

/** Draw a key dimension in the Vehicle view (again: hide it). */
export function showDim(key: string | null) {
  const s = useApp.getState();
  useApp.setState({ keyDimShown: key && s.keyDimShown !== key ? key : null });
}

/**
 * Apply a use case's suggestions to every design that offers them: each suggested dimension added and set Known
 * or Find (Find with its default range). Returns how many changed.
 */
export function applySuggestions(id: keyof typeof USE_CASE_DIMS): number {
  let n = 0;
  for (const sg of USE_CASE_DIMS[id]) {
    for (const it of allDims(useApp.getState()).filter((x) => x.d === sg.d)) {
      const st = dimState(useApp.getState(), it.root, it.d);
      if (st === sg.state || st === 'linked') continue;
      chooseDim(it.root, it.d, sg.state);
      n++;
    }
  }
  return n;
}
