/**
 * Round 23, step 2: the Strength menu (top bar, beside Optimize; the user: "a full seperate dropdown like optimize …
 * I don't really want this to have its own tab"). Every part of each strength group — a linked axle once, else each
 * corner — grouped by its connections (an arm with its legs, pivots and ball joint; a rod with its ends; …), with its
 * length, where its strength comes from (the estimate, your own figures, a tube, a catalog rating), what it holds and
 * the safety factor it needs (its own, or the overall one). The left / right strength links are apart from the
 * dimension links ("symetrical suspension but non-symetrical strength").
 *
 * Picking goes both ways: a row shows its part in the 3D view (hover lights it, a click selects it and makes its corner
 * the active one), and a part or joint picked in the view marks its rows here. It stays open while the car is worked
 * on, as the Optimize menu: it closes with ✕, Esc, its button, or another top-bar menu opened.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { useApp, pickDesign, CORNER_NAMES } from '../store';
import { MATERIALS, sourcesFor, withPartSpec, withStrengthLink, type PartStrengthSpec, type StrengthSource } from '../../core/suspension/strength';
import { parseValue, type Quantity } from '../../core/units/units';
import { useConversion, isPlainNumber, toDisplay, fromDisplay, type Conversion } from '../units';
import { strengthGroups, rowPicked, useStrengthHover, type StrengthGroup, type StrengthTableRow } from '../strengthTable';
import type { CornerId } from '../../core/vehicle/vehicle';

export const useStrengthMenu = create<{ open: boolean }>(() => ({ open: false }));

const SOURCE_LABELS: Record<StrengthSource, string> = { estimate: 'Estimate', entered: 'My figures', tube: 'Tube', catalog: 'Catalog rating' };
const SOURCE_TIPS: Record<StrengthSource, string> = {
  estimate: 'The app\u2019s general rating: the most this part carries in the 1-2-3 design cases (3 g bump, 2 g braking, 1 g cornering) \u00d7 4.5 \u00f7 3, at this corner\u2019s static load \u2014 the same margin for every part.',
  entered: 'Your own figures (a test, a calculation, a supplier): what it holds pulled and pushed (a joint: across and along its axis).',
  tube: 'A round tube: its material, outside diameter and wall, with its length from the geometry. Pulled: at yield; pushed: buckling (ends pinned).',
  catalog: 'A ball joint\u2019s or rod end\u2019s catalog ratings: its static radial load, and its axial (blank: the radial for both).',
};

/** A force is shown in kN where the display unit is N (metric), else in the display unit (lbf, kgf). */
function useForceConv(): Conversion {
  const c = useConversion('N');
  return c.unit === 'N' ? { unit: 'kN', scale: 0.001, offset: 0, identity: false } : c;
}

/** A number in base units, typed in the display unit (or with its own unit: "25 kN", "0.75in"); empty clears it. */
function NumIn({ value, conv, quantity, onCommit, width = 64, placeholder, title }: {
  value: number | undefined; conv: Conversion | null; quantity: Quantity | null; onCommit: (v: number | undefined) => void;
  width?: number; placeholder?: string; title?: string;
}) {
  const shown = value === undefined ? '' : conv ? String(Number(toDisplay(value, conv).toPrecision(4))) : String(value);
  const [text, setText] = useState(shown);
  const [bad, setBad] = useState(false);
  useEffect(() => { setText(shown); setBad(false); }, [shown]);
  const commit = () => {
    const t = text.trim();
    if (t === shown) return;
    if (!t) { onCommit(undefined); return; }
    let v: number | null = null;
    if (isPlainNumber(t)) { const n = Number(t); v = Number.isFinite(n) ? (conv ? fromDisplay(n, conv) : n) : null; }
    else if (quantity) { const r = parseValue(t, quantity); v = r.ok ? r.value : null; }
    if (v === null || !(v > 0)) { setBad(true); return; }
    setBad(false);
    onCommit(v);
  };
  return (
    <input className={`value-input${bad ? ' invalid' : ''}`} style={{ width }} value={text} placeholder={placeholder}
      title={bad ? 'A positive number, in the unit shown (or with its own unit)' : title}
      onClick={(e) => e.stopPropagation()} onChange={(e) => setText(e.target.value)} onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { commit(); (e.target as HTMLInputElement).blur(); }
        if (e.key === 'Escape') { setText(shown); (e.target as HTMLInputElement).blur(); }
      }} spellCheck={false} />
  );
}

export function StrengthMenu() {
  const open = useStrengthMenu((s) => s.open);
  const ref = useRef<HTMLDivElement>(null);
  const close = () => useStrengthMenu.setState({ open: false });
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (!ref.current?.contains(t) && t?.closest?.('.topbar .file-menu')) close();
    };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('mousedown', out);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('mousedown', out); window.removeEventListener('keydown', esc); useStrengthHover.setState({ hover: null }); };
  }, [open]);
  return (
    <div className="file-menu strength-menu" ref={ref}>
      <button className={`menu-btn${open ? ' on' : ''}`} onClick={() => useStrengthMenu.setState({ open: !open })} aria-haspopup="dialog" aria-expanded={open}
        title="Each part's strength: where it comes from (the estimate, your own figures, a tube, a catalog rating), and the safety factor it needs">Strength</button>
      {open && (
        <div className="menu optimize-menu-panel strength-panel" role="dialog" aria-label="Part strengths">
          <div className="optimize-menu-head">
            <strong>Part strengths</strong>
            <button className="icon-btn" onClick={close} title="Close (Esc)">✕</button>
          </div>
          <div className="optimize-menu-body"><StrengthBody /></div>
        </div>
      )}
    </div>
  );
}

function StrengthBody() {
  // The design (its parts, sizes and loads); remade when any of it changes.
  const design = useApp((s) => s.strength);
  const geomKey = useApp((s) => s.geom);
  const corners = useApp((s) => s.corners);
  const links = useApp((s) => s.links);
  const vehicle = useApp((s) => s.vehicle);
  const settings = useApp((s) => s.settings);
  const steer = useApp((s) => s.steer);
  const active = useApp((s) => s.activeCorner);
  const set = useApp((s) => s.set);
  const groups = useMemo(() => strengthGroups(pickDesign(useApp.getState())),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [design, geomKey, corners, links, vehicle, settings, steer, active]);
  const st = design;
  const factorConv = null;
  return (
    <div className="strength-body">
      <p className="hint">
        Each part&apos;s strength, and the safety factor it needs: the tests&apos; worst load × the factor must stay within it (the tests check it from the next step on).
        Hover a row to light its part in the 3D view, click it to select the part; a part picked in the view marks its rows.
      </p>
      <div className="strength-overall">
        <label title="The factor every part needs unless it has its own: the most a test loads it × this must stay within its strength">
          Safety factor, every part:{' '}
          <NumIn value={st.factor} conv={factorConv} quantity={null} width={52} onCommit={(v) => v && set('strength', { ...st, factor: v })} />×
        </label>
        {(['front', 'rear'] as const).map((axle) => (
          <label key={axle} className="check-inline" title={`Left and right of the ${axle} axle share their parts' strengths. Apart from the dimension links: a symmetrical suspension can have different parts each side. Unlinking gives the right a copy of the left's; linking keeps the left's.`}>
            <input type="checkbox" checked={st.links[axle]} onChange={(e) => set('strength', withStrengthLink(st, axle, e.target.checked))} />
            {axle === 'front' ? 'Front' : 'Rear'} left and right the same
          </label>
        ))}
      </div>
      {groups.map((g) => <GroupTable key={g.root} g={g} />)}
    </div>
  );
}

const groupTitle = (g: StrengthGroup) => (g.corners.length > 1
  ? `${g.root.startsWith('F') ? 'Front' : 'Rear'}: ${g.corners.join(' and ')} (the same strengths)`
  : `${g.root}: ${CORNER_NAMES[g.root]}`);

function GroupTable({ g }: { g: StrengthGroup }) {
  const disp = useForceConv();
  const len = useConversion('mm');
  const sel = useApp((s) => s.selection);
  const active = useApp((s) => s.activeCorner);
  const here = g.corners.includes(active);
  const body = useRef<HTMLTableSectionElement>(null);
  // A part picked in the 3D view: its first row scrolled into view.
  useEffect(() => {
    if (!here || !sel) return;
    body.current?.querySelector('tr.picked')?.scrollIntoView({ block: 'nearest' });
  }, [sel, here]);
  if (!g.rows) return <section className="strength-group"><h4>{groupTitle(g)}</h4><p className="muted">{g.note}</p></section>;
  const fmtF = (v: number) => `${Number(toDisplay(v, disp).toPrecision(3))}`;
  const rows: ReactNode[] = [];
  let last = '';
  for (const r of g.rows) {
    if (r.assembly !== last) { last = r.assembly; rows.push(<tr key={`a:${r.assembly}`} className="assembly"><td colSpan={5}>{r.assembly}</td></tr>); }
    rows.push(<PartLine key={r.part} g={g} r={r} picked={here && rowPicked(r, sel)} fmtF={fmtF} forceUnit={disp.unit} len={len} />);
  }
  return (
    <section className="strength-group">
      <h4>{groupTitle(g)}</h4>
      <table className="opt-table strength-table">
        <thead>
          <tr>
            <th>Part</th>
            <th title="A link's or arm leg's length between its joints (a tube's buckling length)">Length</th>
            <th>Strength from</th>
            <th title={`What it holds pulled / pushed (a joint: across / along its axis), ${disp.unit}`}>Holds ({disp.unit})</th>
            <th title="The safety factor it needs (blank: the overall one)">Factor</th>
          </tr>
        </thead>
        <tbody ref={body}>{rows}</tbody>
      </table>
    </section>
  );
}

function PartLine({ g, r, picked, fmtF, forceUnit, len }: { g: StrengthGroup; r: StrengthTableRow; picked: boolean; fmtF: (v: number) => string; forceUnit: string; len: Conversion }) {
  const st = useApp((s) => s.strength);
  const set = useApp((s) => s.set);
  const fconv = useForceConv();
  const spec = r.spec;
  const source = spec?.source ?? 'estimate';
  const put = (next: PartStrengthSpec | undefined) => set('strength', withPartSpec(useApp.getState().strength, g.root, r.part, next));
  const patch = (p: Partial<PartStrengthSpec>) => {
    const next = { ...(spec ?? { source: 'estimate' as const }), ...p };
    for (const k of Object.keys(p) as (keyof PartStrengthSpec)[]) if (p[k] === undefined) delete next[k];
    put(next);
  };
  const pick = () => {
    const app = useApp.getState();
    if (!g.corners.includes(app.activeCorner)) app.setActiveCorner(g.root as CornerId);
    if (r.point) app.select({ kind: 'point', id: r.point });
    else if (r.component) app.select({ kind: 'component', id: r.component });
  };
  const setSource = (s: StrengthSource) => {
    const keep = spec?.factor! > 0 ? { factor: spec!.factor } : {};
    // My figures start from what it holds now, to edit from there.
    const from = r.holds;
    const start: PartStrengthSpec = s === 'entered' && from
      ? { source: s, ...('radial' in from ? { tension: from.radial, compression: from.axial } : { tension: from.tension, compression: from.compression }) }
      : s === 'tube' ? { source: s, material: '4130' } : { source: s };
    put({ ...start, ...keep });
  };
  const joint = r.kind === 'joint';
  const holdsText = r.holds ? ('radial' in r.holds ? `${fmtF(r.holds.radial)} / ${fmtF(r.holds.axial)}` : `${fmtF(r.holds.tension)} / ${fmtF(r.holds.compression)}`) : '—';
  const holdsTip = r.holds
    ? `${joint ? 'Across its axis / along it' : 'Pulled / pushed'}${r.mode ? ` (pushed: ${r.mode === 'euler' ? 'buckles (Euler: a slender tube)' : r.mode === 'johnson' ? 'buckles (Johnson: a short tube, near its yield)' : 'at yield'})` : ''}`
    : source === 'estimate' ? 'The design cases barely load it, so it has no estimate and isn\u2019t judged unless you give it its own strength.' : 'Not enough set yet.';
  const bendTip = r.kind === 'leg'
    ? source === 'tube' ? `The tube's bending is checked too (the force across the leg × its length).${r.midLoad ? ' Something else is mounted on this arm: the bending between its ends from that isn\u2019t worked out.' : ''}`
      : 'Only its force along it is judged: a tube also checks its bending.'
    : '';
  const m = spec?.source === 'tube' ? spec.material ?? '4130' : null;
  return (
    <>
      <tr className={`strength-row${picked ? ' picked' : ''}`} onClick={pick}
        onMouseEnter={() => useStrengthHover.setState({ hover: { corners: g.corners, component: r.component, point: r.point } })}
        onMouseLeave={() => useStrengthHover.setState({ hover: null })}
        title={bendTip || undefined}>
        <td>{r.part}{r.midLoad && <span className="warn-mark" title="Something else is mounted on this arm (a coilover, pushrod or drop link): its bending between the leg's ends isn't worked out"> ⚠</span>}</td>
        <td className="mono">{r.length !== null ? `${Number(toDisplay(r.length, len).toPrecision(4))} ${len.unit}` : ''}</td>
        <td>
          <select value={source} onClick={(e) => e.stopPropagation()} onChange={(e) => setSource(e.target.value as StrengthSource)} title={SOURCE_TIPS[source]}>
            {sourcesFor(r.kind).map((s) => <option key={s} value={s} title={SOURCE_TIPS[s]}>{SOURCE_LABELS[s]}</option>)}
          </select>
        </td>
        <td className="mono" title={holdsTip}>{holdsText}</td>
        <td>
          <NumIn value={spec?.factor} conv={null} quantity={null} width={44} placeholder={String(st.factor)}
            title="This part's own safety factor (blank: the overall one)" onCommit={(v) => patch({ factor: v })} />
        </td>
      </tr>
      {source !== 'estimate' && (
        <tr className={`strength-edit${picked ? ' picked' : ''}`}>
          <td colSpan={5}>
            {source === 'entered' && <>
              {joint ? 'Across' : 'Pulled'} <NumIn value={spec?.tension} conv={fconv} quantity="force" onCommit={(v) => patch({ tension: v })} /> {forceUnit}
              {' · '}{joint ? 'Along' : 'Pushed'} <NumIn value={spec?.compression} conv={fconv} quantity="force" placeholder="same" onCommit={(v) => patch({ compression: v })} /> {forceUnit}
            </>}
            {source === 'catalog' && <>
              Radial <NumIn value={spec?.radial} conv={fconv} quantity="force" onCommit={(v) => patch({ radial: v })} /> {forceUnit}
              {' · '}Axial <NumIn value={spec?.axial} conv={fconv} quantity="force" placeholder="radial" onCommit={(v) => patch({ axial: v })} /> {forceUnit}
            </>}
            {source === 'tube' && <>
              <select value={m ?? '4130'} onChange={(e) => patch({ material: e.target.value })} title={MATERIALS.find((x) => x.id === m)?.note ?? 'Typical handbook values; welding weakens 4130 and 6061-T6 beside the weld'}>
                {MATERIALS.map((x) => <option key={x.id} value={x.id}>{x.label} ({x.yieldMPa} MPa)</option>)}
                <option value="custom">Custom</option>
              </select>
              {m === 'custom' && <>
                {' '}yield <NumIn value={spec?.yieldMPa} conv={null} quantity={null} width={52} onCommit={(v) => patch({ yieldMPa: v })} /> MPa
                {' '}E <NumIn value={spec?.modulusGPa} conv={null} quantity={null} width={52} onCommit={(v) => patch({ modulusGPa: v })} /> GPa
              </>}
              {' · '}OD <NumIn value={spec?.od} conv={len} quantity="length" width={52} onCommit={(v) => patch({ od: v })} /> {len.unit}
              {' '}wall <NumIn value={spec?.wall} conv={len} quantity="length" width={52} onCommit={(v) => patch({ wall: v })} /> {len.unit}
              {MATERIALS.find((x) => x.id === m)?.note && <span className="muted"> · {MATERIALS.find((x) => x.id === m)!.note}</span>}
            </>}
          </td>
        </tr>
      )}
    </>
  );
}
