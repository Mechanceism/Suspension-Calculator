/**
 * Round 9, K2: the Key dimensions rows under the vehicle optimizer's free values — frame width (lower, upper),
 * track, wheelbase, ground clearance: each Known, Find (a range for the optimizer) or Not sure; the upper frame
 * width may instead follow the lower (same as, or an offset from it). Typing a value moves its points.
 * The pieces (value box, choice, range) are shared with the Key dimensions page (K3, KeyDimensionsPage.tsx).
 */
import { useState } from 'react';
import { Hint } from './info';
import type { CornerId } from '../../core/vehicle/vehicle';
import { GEOMETRY_DIMS, type KeyDim } from '../../core/optimize/keyDims';
import { useApp } from '../store';
import { DIM_HINT, DIM_LABEL, canLink, dimRangeKey, dimState, dimValueNow, dimsOf, isMirrored, linkedUpper } from '../keyDims';
import { chooseDim, findLinkOffset, setDimBound, setDimValue, setLinkOffset, type DimChoice } from '../keyDimActions';
import { Section } from './FieldRows';

export const r1 = (x: number) => (Number.isFinite(x) ? String(Number(x.toFixed(1))) : '');

/** A number box that commits on blur or Enter (re-keyed by its value so it follows outside changes). */
export function NumBox({ value, onSet, width = 72, placeholder, title }: { value: string; onSet: (n: number) => void; width?: number; placeholder?: string; title?: string }) {
  const commit = (t: string) => { if (t.trim() !== '' && t !== value) onSet(Number(t)); };
  return (
    <input key={value} type="number" style={{ width }} defaultValue={value} placeholder={placeholder} title={title}
      onBlur={(e) => commit(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') commit((e.target as HTMLInputElement).value); }} />
  );
}

export const CHOICE_LABEL: Record<DimChoice, string> = { known: 'Known', find: 'Find it for me', unsure: 'Not sure', same: 'Same as lower', offset: 'Offset from lower' };

/** Re-render on anything a key dimension reads (the pieces read the state through getState). */
export function useDimSubscriptions() {
  useApp((s) => s.locks); useApp((s) => s.vehicleOptimizer); useApp((s) => s.frameLinks); useApp((s) => s.links);
  useApp((s) => s.geom); useApp((s) => s.corners); useApp((s) => s.vehicle); useApp((s) => s.rideHeight); useApp((s) => s.keyDims); useApp((s) => s.dimensions);
}

/** A dimension's choice now (the upper frame width's link shown as its kind). */
export function choiceOf(root: CornerId, d: KeyDim): DimChoice {
  const s = useApp.getState();
  const link = d === 'frameUpper' ? s.frameLinks[root] : undefined;
  const st = dimState(s, root, d);
  return link ? link.kind : st === 'linked' ? 'same' : st;
}

/** Known / Find it for me / Not sure (the upper frame width also Same as / Offset from lower). */
export function DimChoiceSelect({ root, d, maxWidth = 110 }: { root: CornerId; d: KeyDim; maxWidth?: number }) {
  const s = useApp.getState();
  const choices: DimChoice[] = ['known', 'find', 'unsure', ...(d === 'frameUpper' && canLink(s, root) ? (['same', 'offset'] as const) : [])];
  return (
    <select value={choiceOf(root, d)} style={{ maxWidth }} onChange={(e) => chooseDim(root, d, e.target.value as DimChoice)}>
      {choices.map((c) => <option key={c} value={c}>{CHOICE_LABEL[c]}</option>)}
    </select>
  );
}

/** The value now: a box to type it (the points move), or read-only when the link sets it. */
export function DimNow({ root, d, width }: { root: CornerId; d: KeyDim; width?: number }) {
  const s = useApp.getState();
  const link = d === 'frameUpper' ? s.frameLinks[root] : undefined;
  const now = link ? linkedUpper(s, root, link) : dimValueNow(s, root, d);
  return (
    <>
      {link
        ? <span className="mono" title="Set by the link to the lower frame width">{r1(now)}</span>
        : <NumBox value={r1(now)} width={width} onSet={(n) => setDimValue(root, d, n)} placeholder={d === 'groundClearance' ? 'design' : ''}
            title={d === 'groundClearance' ? 'Type a ground clearance to set the ride height (both axles, the rake kept)' : 'Type a value: the points move to it'} />}
      {' '}mm
    </>
  );
}

/** The Find range (min – max), or the link's offset (typed or found); null when there's neither. */
export function DimRange({ root, d }: { root: CornerId; d: KeyDim }) {
  const s = useApp.getState();
  const link = d === 'frameUpper' ? s.frameLinks[root] : undefined;
  const key = dimRangeKey(root, d);
  const r = s.vehicleOptimizer.ranges[key];
  const offKey = dimRangeKey(root, 'frameOffset');
  const offR = s.vehicleOptimizer.ranges[offKey];
  if (r) return (
    <>
      <span className="muted">range </span>
      <NumBox value={r.lo.text} width={64} onSet={(n) => setDimBound(key, 'lo', String(n))} />
      {' – '}
      <NumBox value={r.hi.text} width={64} onSet={(n) => setDimBound(key, 'hi', String(n))} /> mm
    </>
  );
  if (link?.kind !== 'offset') return null;
  return (
    <>
      <span className="muted" title="Upper − lower (mm)">offset </span>
      {offR
        ? <><NumBox value={offR.lo.text} width={56} onSet={(n) => setDimBound(offKey, 'lo', String(n))} />{' – '}<NumBox value={offR.hi.text} width={56} onSet={(n) => setDimBound(offKey, 'hi', String(n))} /></>
        : <NumBox value={link.offset.text} width={56} onSet={(n) => setLinkOffset(root, n)} />}
      {' '}mm{' '}
      <label className="check-inline" title="Let the optimizer find the offset within a range">
        <input type="checkbox" checked={!!offR} onChange={(e) => findLinkOffset(root, e.target.checked)} /> find
      </label>
    </>
  );
}

/** Whether a dimension has a range row (Find, or an offset link). */
export const hasRangeRow = (root: CornerId, d: KeyDim) => {
  const s = useApp.getState();
  return !!s.vehicleOptimizer.ranges[dimRangeKey(root, d)] || (d === 'frameUpper' && s.frameLinks[root]?.kind === 'offset');
};

/** `geometryOnly` (R5a, the Corner tab's free values): the design's own dimensions, not the car's (wheelbase, ground clearance). */
export function KeyDimensions({ roots, geometryOnly = false }: { roots: CornerId[]; geometryOnly?: boolean }) {
  useDimSubscriptions();
  const s = useApp.getState();
  const groups = roots.map((root) => ({ root, dims: dimsOf(s, root).filter((d) => !geometryOnly || GEOMETRY_DIMS.includes(d)), mirror: isMirrored(s.links, root) })).filter((g) => g.dims.length);
  // Open at first when something is set; after that the user's open / closed stays (choosing Not sure for the
  // last one mustn't fold it).
  const [startOpen] = useState(() => groups.some((g) => g.dims.some((d) => dimState(s, g.root, d) !== 'unsure')));

  const row = (root: CornerId, d: KeyDim) => [
    <tr key={`${root}.${d}`} data-dim={`${root}.${d}`}>
      <td title={DIM_HINT[d]}>{DIM_LABEL[d]}</td>
      <td className="nowrap"><DimNow root={root} d={d} /></td>
      <td><DimChoiceSelect root={root} d={d} /></td>
    </tr>,
    hasRangeRow(root, d) && <tr key={`${root}.${d}.range`} data-dim-range={`${root}.${d}`}><td colSpan={3} className="nowrap" style={{ paddingLeft: 16 }}><DimRange root={root} d={d} /></td></tr>,
  ];

  if (!groups.length) return null;
  return (
    <Section title="Key dimensions" open={startOpen}>
      <Hint>
        The numbers you design to. <b>Known</b>: the optimizer leaves it (locked). <b>Find it for me</b>: the optimizer picks it within
        the range, moving its points together. <b>Not sure</b>: left as it is (its points free or not as they are). The upper frame
        width can follow the lower instead. Type a value to move the points to it. More on the Key dimensions tab.{geometryOnly && ' The same setting serves the Whole car and Tests optimizers.'}
      </Hint>
      <table className="opt-table key-dims">
        <thead><tr><th>Dimension</th><th>Now</th><th>You</th></tr></thead>
        <tbody>
          {groups.map((g) => [
            groups.length > 1 || g.mirror
              ? <tr key={`${g.root}.head`}><td colSpan={3} className="muted">{g.root}{g.mirror ? ' — widths left to right' : ''}</td></tr>
              : null,
            ...g.dims.flatMap((d) => row(g.root, d)),
          ])}
        </tbody>
      </table>
    </Section>
  );
}
