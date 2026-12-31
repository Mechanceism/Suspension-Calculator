/**
 * F29 (round 5): Compare → Character — the setup's character. Each axle's characteristics and adjustments (and the
 * car's) set against the typical ranges per kind of driving; how well the car matches each kind, front, rear and
 * overall. Round 12 (N5): every car ticked, each in its color, on a scale with its units. The reference ranges are
 * editable (kept in this browser).
 */
import { Fragment, useEffect, useMemo, useState } from 'react';
import { Hint } from './info';
import { useApp } from '../store';
import { modelSnapshot } from '../project';
import { characterValues, useCharacterRefs, setReference, resetReferences } from '../character';
import {
  STYLES, STYLE_LABEL, CHAR_META, ROW_KEYS, REFERENCE_SOURCES, styleMatches, characterSummary, outside, isEstimate,
  type RowKey, type Style, type Where, type CharKey, type Range, type StyleMatch, type References,
} from '../../core/vehicle/character';
import type { ComparedCar } from '../snapshots';
import { Section, fmt } from './FieldRows';
import { Swatch, CarName } from './CarName';
import { BY_RANGES, CHARACTER_LIMITS, characterLimits, takeBack } from '../limitList';
import { openOptimizeSettings } from '../optimizeMenuStore';

export const STYLE_COLOR: Record<Style, string> = {
  autocross: '#9bd34a', track: '#e5484d', road: '#3e8ed0', offroad: '#b0793f', drift: '#a26be0', drag: '#e9a23b', towing: '#2fa58f',
};
const WHERE_LABEL: Record<Where, string> = { front: 'Front', rear: 'Rear', car: 'Car' };
const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)} %`);

/** The current design's values, worked out again only when the model changes (not on view / slider changes). */
function useCurrentValues() {
  const key = useApp((s) => modelSnapshot(s));
  const [v, setV] = useState<ReturnType<typeof characterValues> | null>(null);
  useEffect(() => {
    // After the paint: the whole-car solve takes a moment.
    const id = setTimeout(() => setV(characterValues(useApp.getState())), 30);
    return () => clearTimeout(id);
  }, [key]);
  return v;
}

/** Round 11 (M1): an estimated range's mark, and what hovering it says. */
const APPROX_TITLE = 'Estimate: no published value was found for this range (a ballpark, better than no reference).';

const finite = (x: number | null | undefined): x is number => x !== null && x !== undefined && Number.isFinite(x);

/** Round ticks over [lo, hi], about n of them (1, 2 or 5 × a power of ten apart), and the decimals they need. */
export function niceTicks(lo: number, hi: number, n = 4): { ticks: number[]; digits: number } {
  if (!(hi > lo)) return { ticks: [lo], digits: 2 };
  const raw = (hi - lo) / n, p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  const step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
  const ticks: number[] = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + step * 1e-9; k++) ticks.push(k === 0 ? 0 : Number((k * step).toFixed(12)));
  return { ticks, digits: Math.max(0, -Math.floor(Math.log10(step) + 1e-9)) };
}

/**
 * A row's scale (round 12, N5): every kind's range and every car's value in view, 6 % to spare each side; `at` the
 * fraction across (0 left, 1 right) and round ticks.
 */
export function stripScale(ranges: Range[], values: (number | null | undefined)[]) {
  const xs = [...ranges.flat(), ...values.filter(finite)];
  if (!xs.length) return null;
  let lo = Math.min(...xs), hi = Math.max(...xs);
  const pad = 0.06 * Math.max(hi - lo, Math.abs(hi) * 0.1, 1e-6);
  lo -= pad; hi += pad;
  return { lo, hi, at: (x: number) => (x - lo) / (hi - lo), ...niceTicks(lo, hi) };
}

/** A car's values and how it matches each kind. */
interface CarChar { car: ComparedCar; v: Partial<Record<RowKey, number | null>>; m: StyleMatch[] }

/**
 * A row's strip: each kind's range as a band (an estimated one hatched) and each car's value as a mark in its color
 * (the first car's on top), over a scale in the row's unit.
 */
function Strip({ row, cars, unit }: { row: RowKey; cars: CarChar[]; unit: string }) {
  const refs = useCharacterRefs((s) => s.refs);
  const ranges = STYLES.map((st) => [st, refs[st][row]] as const).filter((x): x is readonly [Style, Range] => !!x[1]);
  const sc = stripScale(ranges.map(([, r]) => r), cars.map((c) => c.v[row]));
  if (!sc) return null;
  const at = (x: number) => `${100 * sc.at(x)}%`;
  const H = 4, gap = 1;
  return (
    <div className="char-scale">
      <div className="char-strip" style={{ height: ranges.length * (H + gap) + 2 }} title={ranges.map(([st, r]) => `${isEstimate(st, row, r) ? '≈ ' : ''}${STYLE_LABEL[st]}: ${r[0]} … ${r[1]} ${unit}${isEstimate(st, row, r) ? ' (estimate)' : ''}`).join('\n')}>
        {sc.ticks.map((t) => <div key={`g${t}`} className="char-grid" style={{ left: at(t) }} />)}
        {ranges.map(([st, r], i) => {
          const est = isEstimate(st, row, r);
          return (
            <div key={st} className={`char-band${est ? ' est' : ''}`} style={{
              left: at(Math.min(...r)), width: `calc(${at(Math.max(...r))} - ${at(Math.min(...r))})`, top: 1 + i * (H + gap), height: H,
              background: est ? `repeating-linear-gradient(135deg, ${STYLE_COLOR[st]} 0 3px, transparent 3px 5px)` : STYLE_COLOR[st],
            }} />
          );
        })}
        {[...cars].reverse().map((c) => {
          const x = c.v[row];
          return finite(x) ? <div key={c.car.id} className="char-mark" data-car={c.car.id} title={`${c.car.tag}: ${fmt(x, 3)} ${unit}`} style={{ left: at(x), background: c.car.color, color: c.car.color }} /> : null;
        })}
      </div>
      <div className="char-axis">
        {sc.ticks.map((t, i) => {
          const f = sc.at(t);
          return <span key={t} style={{ left: `${100 * f}%`, transform: `translateX(${f < 0.08 ? 0 : f > 0.92 ? -100 : -50}%)` }}>{fmt(t, sc.digits)}{i === sc.ticks.length - 1 ? ` ${unit}` : ''}</span>;
        })}
      </div>
    </div>
  );
}

const value = (k: CharKey, v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : fmt(v, CHAR_META[k].digits));

/** The kinds a value sits within, as dots (≈ before an estimated range). */
function Within({ k, x, refs }: { k: RowKey; x: number | null | undefined; refs: References }) {
  const fits = STYLES.filter((st) => refs[st][k] && finite(x) && outside(x, refs[st][k]!) === 0);
  return <>{fits.length ? fits.map((st) => {
    const est = isEstimate(st, k, refs[st][k]);
    return <span key={st} className="nowrap" title={`${STYLE_LABEL[st]}${est ? ' (≈ an estimated range)' : ''}`}>{est && <span className="char-approx">≈</span>}<span className="char-dot" style={{ background: STYLE_COLOR[st] }} /></span>;
  }) : 'none'}</>;
}

/** The summary, the match by kind and the characteristics of the cars (the first one's match in detail). */
function CarsCharacter({ list, refs }: { list: CarChar[]; refs: References }) {
  const one = list.length === 1, first = list[0]!;
  const rows = ROW_KEYS.filter((k) => list.some((c) => c.v[k] !== undefined));
  const cols = 1 + list.length;
  const head = (c: CarChar) => <th key={c.car.id} className="num" title={c.car.snap ? `“${c.car.snap.name}”` : 'The design being edited'}><CarName car={c.car} /></th>;
  // Several cars: each one's overall match a column, headed by its color (its name in the tip).
  const dot = (c: CarChar) => <th key={c.car.id} className="num" title={`${c.car.tag}: overall`}><CarName car={c.car} /></th>;
  return (
    <>
      <p className="char-summary">{list.map((c) => <Fragment key={c.car.id}><span className="nowrap"><CarName car={c.car} bold name={`${c.car.snap ? `“${c.car.label}”` : 'Current design'}:`} /></span> {characterSummary(c.m)}<br /></Fragment>)}</p>
      <Section title="Match by kind of driving">
        {!one && <Hint>Each car's overall match (hover a cell for its front, rear and car).</Hint>}
        <table className="opt-table char-match">
          <thead><tr><th>Kind</th>{one ? <><th>Front</th><th>Rear</th><th>Car</th><th>Overall</th></> : list.map(dot)}</tr></thead>
          <tbody>
            {first.m.map((m, i) => (
              <tr key={m.style}>
                <td className="nowrap"><span className="char-dot" style={{ background: STYLE_COLOR[m.style] }} /> {STYLE_LABEL[m.style]}</td>
                {one
                  ? <>
                    <td className="num nowrap">{pct(m.front)}</td>
                    <td className="num nowrap">{pct(m.rear)}</td>
                    <td className="num nowrap">{pct(m.car)}</td>
                    <td className="char-bar-cell"><div className="char-bar" style={{ width: `${Math.round((m.overall ?? 0) * 100)}%`, background: STYLE_COLOR[m.style] }} /><span>{pct(m.overall)}</span></td>
                  </>
                  : list.map((c) => {
                    const x = c.m[i]!;
                    return <td key={c.car.id} className="num nowrap" title={`${c.car.tag}: front ${pct(x.front)}, rear ${pct(x.rear)}, car ${pct(x.car)}, overall ${pct(x.overall)}`}>{pct(x.overall)}</td>;
                  })}
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <Section title="Characteristics">
        <Hint>Under each: the typical range of each kind as a band (colors as above; hover for the numbers) and {one ? 'the car’s value as a line' : 'each car’s value as a line in its color'}, on a scale in the row's unit (hover a line for its value). <span className="char-approx">≈</span> and a hatched band: an estimate — no published value was found, so it's a ballpark (a row marked ≈ has only estimates).</Hint>
        <table className="opt-table char-rows">
          <thead><tr><th>Characteristic</th>{list.map(head)}</tr></thead>
          <tbody>
            {(['front', 'rear', 'car'] as Where[]).map((w) => {
              const rs = rows.filter((k) => k.startsWith(`${w}.`));
              if (!rs.length) return null;
              return (
                <Fragment key={w}>
                  <tr className="char-group"><td colSpan={cols}>{WHERE_LABEL[w]}</td></tr>
                  {rs.map((k) => {
                    const c = k.split('.')[1] as CharKey, m = CHAR_META[c];
                    // Every kind's range here an estimate: ≈ on the row itself.
                    const allEst = STYLES.every((st) => !refs[st][k] || isEstimate(st, k, refs[st][k]));
                    return (
                      <Fragment key={k}>
                        <tr title={`${m.hint}

Ranges — ${REFERENCE_SOURCES[c]}`} className="char-row">
                          <td>{m.label} <span className="unit">{m.unit}</span>{allEst && <span className="char-approx" title={`Every kind's range for this row is an estimate: no published values were found.`}> ≈</span>}</td>
                          {list.map((x) => <td key={x.car.id} className="num nowrap">{value(c, x.v[k])}</td>)}
                        </tr>
                        <tr className="char-strip-row">
                          <td colSpan={cols}>
                            <Strip row={k} cars={list} unit={m.unit} />
                            <span className="small-text muted char-fits">{one
                              ? <>within: <Within k={k} x={first.v[k]} refs={refs} /></>
                              : list.map((x) => <span key={x.car.id} className="char-within"><Swatch color={x.car.color} />within: <Within k={k} x={x.v[k]} refs={refs} /></span>)}</span>
                          </td>
                        </tr>
                      </Fragment>
                    );
                  })}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </Section>
    </>
  );
}

/** Each other car's values, worked out once per car (a snapshot's design doesn't change). */
const snapValues = new WeakMap<object, Partial<Record<RowKey, number | null>>>();
const valuesOf = (car: ComparedCar) => {
  if (!car.snap) return null;
  let v = snapValues.get(car.snap.design);
  if (!v) { v = characterValues(car.snap.design); snapValues.set(car.snap.design, v); }
  return v;
};

/** The characteristics whose ranges can be limits, in words. */
const LIMITED = [...new Set((Object.keys(CHARACTER_LIMITS) as RowKey[]).map((k) => CHAR_META[k.split('.')[1] as CharKey].label))].join(', ');
/** Round 39, O5: a kind of driving's ranges as the optimizers' limits. */
function asLimits(st: Style) {
  const s = useApp.getState();
  s.updateVehicleOptimizer((v) => ({ ...v, limits: characterLimits(v.limits, useCharacterRefs.getState().refs[st], STYLE_LABEL[st]) }));
  s.notify(`The ${STYLE_LABEL[st]} ranges are on as limits (Optimize → Limits).`);
}

/** Results → Character: every car ticked (`cars`, in Results' order), each in its color. */
export function CharacterPanel({ cars }: { cars: ComparedCar[] }) {
  const refs = useCharacterRefs((s) => s.refs);
  const [edit, setEdit] = useState<Style>('track');
  const inUse = useApp((s) => s.vehicleOptimizer.limits.find((l) => l.on && l.by?.startsWith(BY_RANGES))?.by?.slice(BY_RANGES.length + 1));
  const current = useCurrentValues();
  const list = useMemo<CarChar[] | null>(() => {
    const out: CarChar[] = [];
    for (const car of cars) {
      const v = car.snap ? valuesOf(car) : current;
      if (!v) return null; // (the current design's still being worked out)
      out.push({ car, v, m: styleMatches(v, refs) });
    }
    return out;
  }, [cars, current, refs]);
  const one = list?.length === 1;
  const body = !cars.length
    ? <p className="muted small-text">Nothing ticked: tick the current design or another car (left) to see its character.</p>
    : !list ? <p className="muted">Working it out…</p>
    : <CarsCharacter list={list} refs={refs} />;
  return (
    <section className="panel compare-panel">
      <h2>Setup character</h2>
      <Hint>Each axle's characteristics and adjustments against the ranges typical for each kind of driving, and how well {one || !list ? 'the car matches' : 'each car matches'} each: 100 % at the middle of a range, 50 % at its ends, 0 a whole range-width from the middle. A car tuned for two kinds should sit between them. The ranges are typical values, rounded and wide — a guide, not rules (edit them below); hover a characteristic for where its ranges come from. The optimizers don't aim for them, but a kind's ranges can be their limits: Reference ranges → <b>Use as limits</b>.</Hint>
      {body}
      <Section title="Reference ranges" open={false}>
        <Hint>Typical values per kind of driving, rounded and wide: from published sources where there are any (ride frequency, KPI, roll-center height), from setup guides and judgment otherwise — hover a row for its sources (all of them: docs/CHARACTER_SOURCES.md). ≈: an estimate (a range you edit is yours: no ≈). Pick a kind and edit its ranges; your edits are kept on this computer for every design.</Hint>
        <div className="jm-row">
          {STYLES.map((st) => (
            <button key={st} className={`chip${st === edit ? ' on' : ''}`} onClick={() => setEdit(st)}><span className="char-dot" style={{ background: STYLE_COLOR[st] }} />{STYLE_LABEL[st]}</button>
          ))}
        </div>
        <table className="opt-table char-refs">
          <thead><tr><th>{STYLE_LABEL[edit]}</th><th>Min</th><th>Max</th><th title={APPROX_TITLE}>≈</th></tr></thead>
          <tbody>
            {ROW_KEYS.map((k) => {
              const [w, c] = k.split('.') as [Where, CharKey];
              const r = refs[edit][k];
              const set = (i: 0 | 1, text: string) => {
                const n = Number(text.replace(/−/g, '-'));
                if (!r || !Number.isFinite(n)) return;
                const next: Range = i === 0 ? [n, r[1]] : [r[0], n];
                setReference(edit, k, [Math.min(...next), Math.max(...next)] as Range);
              };
              return (
                <tr key={`${edit}.${k}`}>
                  <td>{WHERE_LABEL[w]} {/^[A-Z]{2,}/.test(CHAR_META[c].label) ? CHAR_META[c].label : CHAR_META[c].label.toLowerCase()} <span className="unit">{CHAR_META[c].unit}</span></td>
                  <td><input key={`${r?.[0]}`} type="number" style={{ width: 62 }} defaultValue={r?.[0]} onBlur={(e) => set(0, e.target.value)} /></td>
                  <td><input key={`${r?.[1]}`} type="number" style={{ width: 62 }} defaultValue={r?.[1]} onBlur={(e) => set(1, e.target.value)} /></td>
                  <td className="char-approx">{isEstimate(edit, k, r) && <span title={APPROX_TITLE}>≈</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="jm-row">
          <button className="chip" onClick={resetReferences}>Default ranges</button>
          <button className="chip" onClick={() => asLimits(edit)} title={`Turns on a limit for each of these ranges the optimizers can keep: ${LIMITED}. They replace the ones another kind of driving turned on.`}>Use as limits</button>
        </div>
        {inUse && <p className="hint">In use as limits: {inUse}. <button className="link-btn" onClick={() => openOptimizeSettings('vehicle', 'limits')}>See the limits</button> · <button className="link-btn" onClick={() => useApp.getState().updateVehicleOptimizer((v) => ({ ...v, limits: takeBack(v.limits, BY_RANGES) }))}>Turn them off</button></p>}
      </Section>
    </section>
  );
}
