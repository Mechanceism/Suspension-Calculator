/**
 * Tire grip model editor (Magic Formula): the simple model's coefficients (basic first, the rest under
 * Advanced) or a model imported from a .tir file (with its grip scales), live
 * curves of force ÷ load vs slip angle and slip ratio, and what they mean at the nominal load (peak μ,
 * best lean, sliding share). The contact-patch pressure model below it only feeds the contact-area goal.
 */
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { mfLateral, mfLongitudinal, mfPeaks, mfPeakSlips, nominalLoad, type TireGrip } from '../../core/tire/magicFormula';
import type { TirModel } from '../../core/tire/tir';
import { useApp, MF_KEYS, MF_META, GRIP_META, CORNER_NAMES, type MFKey, type TireAxle } from '../store';
import { tireGripOf } from '../optimizer';
import { CORNER_IDS } from '../../core/vehicle/vehicle';
import { cornersOfTire, tireName, MAIN_TIRE, type TireSpec } from '../tireNodes';
import { importTireFile, tirDimensions } from '../tireActions';
import { TireFit } from './TireFitPanel';
import { FieldRows, fmt } from './FieldRows';
import { Local, Val } from './UnitText';
import { switchWorkspace } from '../viewport/SafeHtml';
import { useDisplay } from '../units';
import { TIRE_COMPOUNDS, COMPOUND_CURVES, COMPOUND_LABEL, gripAtTemperature, type TireCompound } from '../../core/tire/thermal';

/** Round 7 (I2): the tire grip model is the whole car's (per axle) — Whole car → Inputs → *Tire grip model*. */
export const TIRE_GRIP_SECTION = 'tire-grip-model';

/** Go to Whole car → Inputs → Tire grip model, opened and scrolled into view. */
export function goToTireGripModel(): void {
  switchWorkspace('vehicle');
  useApp.getState().set('vehicleTab', 'inputs');
  setTimeout(() => {
    const el = document.getElementById(TIRE_GRIP_SECTION) as HTMLDetailsElement | null;
    if (!el) return;
    el.open = true;
    el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, 50);
}

/** A link to the tire grip model (from the pages that use it). */
export function TireGripLink({ children = 'Tire grip model' }: { children?: ReactNode }) {
  return <button className="link-btn" onClick={goToTireGripModel} title="Whole car → Inputs → Tire grip model (Magic Formula, per axle, .tir files)">{children}</button>;
}

/** What the grip model is: generic, or the .tir file(s) — the section's badge (W13: each Tire model node's). */
export function TireGripBadge() {
  const tires = useApp((s) => s.tires);
  const used = tires.filter((t) => cornersOfTire(tires, t.id).length);
  const text = used.map((t) => `${t.file ? t.file.name : 'generic'}${used.length > 1 ? ` (${cornersOfTire(tires, t.id).join(', ')})` : ''}`).join(' / ');
  return <span className="muted small-text">{text}</span>;
}

const DEG = Math.PI / 180;
const W = 280, H = 140, PAD = { l: 30, r: 8, t: 8, b: 22 };

interface Series { label: string; color: string; dash?: string; pts: [number, number][] }

function Plot({ series, xMax, xLabel, xFmt }: { series: Series[]; xMax: number; xLabel: string; xFmt: (x: number) => string }) {
  const yMax = Math.max(0.5, ...series.flatMap((s) => s.pts.map((p) => p[1]))) * 1.1;
  const px = (x: number) => PAD.l + (x / xMax) * (W - PAD.l - PAD.r);
  const py = (y: number) => H - PAD.b - (y / yMax) * (H - PAD.t - PAD.b);
  const yTicks = [0, 0.5, 1, 1.5, 2, 2.5, 3].filter((v) => v <= yMax);
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * xMax);
  return (
    <svg className="tire-plot" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Force ÷ load vs ${xLabel}`}>
      {yTicks.map((v) => (
        <g key={v}>
          <line x1={PAD.l} x2={W - PAD.r} y1={py(v)} y2={py(v)} className="grid-line" />
          <text x={PAD.l - 4} y={py(v) + 3} className="axis-text" textAnchor="end">{v}</text>
        </g>
      ))}
      {xTicks.map((v) => <text key={v} x={px(v)} y={H - 8} className="axis-text" textAnchor="middle">{xFmt(v)}</text>)}
      <text x={W - PAD.r} y={H - 1} className="axis-text" textAnchor="end">{xLabel}</text>
      <text x={4} y={PAD.t + 2} className="axis-text">F/Fz</text>
      {series.map((s) => (
        <polyline key={s.label} points={s.pts.map(([x, y]) => `${px(x).toFixed(1)},${py(y).toFixed(1)}`).join(' ')}
          fill="none" stroke={s.color} strokeWidth={1.6} strokeDasharray={s.dash}><title>{s.label}</title></polyline>
      ))}
    </svg>
  );
}

const LOADS = [{ k: 0.5, color: '#7fd1c7' }, { k: 1, color: '#e4e7ec' }, { k: 1.5, color: '#c3a6ff' }];

function curves(m: TireGrip) {
  const fz0 = nominalLoad(m);
  const n = 60;
  const lat: Series[] = LOADS.map(({ k, color }) => ({
    label: `${k} × Fz0, level`, color,
    pts: Array.from({ length: n + 1 }, (_, i) => { const a = (15 * i) / n; return [a, mfLateral(m, a * DEG, { fz: k * fz0 }) / (k * fz0)] as [number, number]; }),
  }));
  for (const [lean, dash, label] of [[2, '4 3', 'Fz0, leaning 2° into the turn'], [-2, '1 3', 'Fz0, leaning 2° out of the turn']] as const) {
    lat.push({
      label, color: '#ffd166', dash,
      pts: Array.from({ length: n + 1 }, (_, i) => { const a = (15 * i) / n; return [a, mfLateral(m, a * DEG, { fz: fz0, gamma: lean * DEG }) / fz0] as [number, number]; }),
    });
  }
  const lon: Series[] = LOADS.map(({ k, color }) => ({
    label: `${k} × Fz0`, color,
    pts: Array.from({ length: n + 1 }, (_, i) => { const s = (0.3 * i) / n; return [s, mfLongitudinal(m, s, { fz: k * fz0 }) / (k * fz0)] as [number, number]; }),
  }));
  return { lat, lon };
}

/** The best lean toward the turn (deg) at the nominal load, and the peak there. */
function bestLean(m: TireGrip) {
  const fz0 = nominalLoad(m);
  let best = 0, peak = -Infinity;
  for (let g = -6; g <= 6; g += 0.1) {
    const y = mfPeaks(m, { fz: fz0, gamma: g * DEG }).y;
    if (y > peak) { peak = y; best = g; }
  }
  return { best, peak };
}

/**
 * Round 18, S8: the tires' grip against their tread temperature (a generic curve per kind of tire). W13: the Tire
 * model node's.
 */
function TireCompoundRow({ tire }: { tire: TireSpec }) {
  const setTireNode = useApp((s) => s.setTireNode);
  const disp = useDisplay();
  const windowOf = (c: TireCompound) => (c === 'none' ? 'any temperature' : `best at ${disp.format(COMPOUND_CURVES[c].best, '°C', 0)}; ${Math.round(100 * gripAtTemperature(c, 20))} % at ${disp.format(20, '°C', 0)}`);
  return (
    <div className="tire-compound" title="Round 18: the grip the model above gives is the tire at its best temperature; over time (the test runs with ride over time) each tire's tread warms with the friction in its patch and its rolling resistance and cools in the air and on the road, and its grip follows a generic curve for its kind of tire (the compound: what physics can't give). None: the grip as given at any temperature. The pressure follows the inflation air's temperature by the ideal gas law whatever the kind (the tire's stiffness).">
      <div className="jm-row">
        <span className="muted">Grip vs temperature</span>
        <select value={tire.compound} onChange={(e) => setTireNode(tire.id, { compound: e.target.value as TireCompound })}>
          {TIRE_COMPOUNDS.map((c) => <option key={c} value={c}>{COMPOUND_LABEL[c]}</option>)}
        </select>
        <span className="small-text muted">{windowOf(tire.compound)}</span>
      </div>
    </div>
  );
}

export function TireGripFields() {
  const tires = useApp((s) => s.tires);
  const names = useApp((s) => s.nodeNames);
  const grip = useApp((s) => s.grip);
  const setField = useApp((s) => s.setTireGripField);
  const setGripField = useApp((s) => s.setGripField);
  const setTireNode = useApp((s) => s.setTireNode);
  const setTireScale = useApp((s) => s.setTireScale);
  const wireTireCorner = useApp((s) => s.wireTireCorner);
  const addTireNode = useApp((s) => s.addTireNode);
  const removeTireNode = useApp((s) => s.removeTireNode);
  const reset = useApp((s) => s.resetTireGrip);
  const fileInput = useRef<HTMLInputElement>(null);
  // Round 24, W13: a tab per Tire model node (each its own model, grip vs temperature and corners).
  const [tab, setTab] = useState<string>(MAIN_TIRE);
  const tire = tires.find((t) => t.id === tab) ?? tires[0]!;
  const on = cornersOfTire(tires, tire.id);
  const whole: TireAxle | null = on.length === 4 ? 'both' : on.join() === 'FL,FR' ? 'front' : on.join() === 'RL,RR' ? 'rear' : null;
  const file = tire.file;
  const [lastFile, setLastFile] = useState<Partial<Record<string, TirModel | null>>>({});
  const view = tire.id;
  const tireGrip = tire.grip;
  const m = useMemo(() => tireGripOf(tire.grip, tire.file), [tire.grip, tire.file]);
  const fz0 = nominalLoad(m);
  const plots = useMemo(() => curves(m), [m]);
  const info = useMemo(() => {
    const pk = mfPeaks(m, { fz: fz0 });
    const half = mfPeaks(m, { fz: 0.5 * fz0 });
    const slips = mfPeakSlips(m, { fz: fz0 });
    return { pk, half, slips, lean: bestLean(m) };
  }, [m, fz0]);
  const row = (k: MFKey) => ({ label: MF_META[k].label, field: tireGrip[k], unit: MF_META[k].unit, hint: MF_META[k].hint, onCommit: (t: string) => setField(tire.id, k, t) });
  const scaleRow = (key: 'LMUY' | 'LMUX', label: string, hint: string) => {
    const v = file?.p[key] ?? 1;
    return { label, field: { text: String(v), value: v }, unit: '×', hint, onCommit: (t: string) => { const n = Number(t); if (n > 0) setTireScale(key, n, tire.id); } };
  };
  const leanGain = (info.lean.peak / info.pk.y - 1) * 100;
  const shown = file ?? lastFile[view] ?? null;
  const setModel = (t: TirModel | null) => setTireNode(tire.id, { file: t });
  const useSimple = () => {
    if (!file) return;
    setLastFile((l) => ({ ...l, [view]: file }));
    setModel(null);
  };
  const name = (id: string) => tireName(tires, id, names);
  return (
    <div className="tire-grip">
      <div className="jm-row" title="Round 24: each kind of tire is a Tire model node (its own model and grip vs temperature), wired to the corners that have it — here or in the node view. A corner wired to none has the first's.">
        <span className="muted">Tires</span>
        {tires.map((t) => (
          <button key={t.id} className={`chip${t.id === tire.id ? ' on' : ''}`} onClick={() => setTab(t.id)} title={`${name(t.id)}: ${cornersOfTire(tires, t.id).join(', ') || 'on no corner'}`}>
            {name(t.id)}{tires.length > 1 ? ` · ${cornersOfTire(tires, t.id).join(' ') || 'none'}` : ''}
          </button>
        ))}
        <button className="chip" onClick={() => setTab(addTireNode(tire.id))} title="Another kind of tire (a copy of this one, on no corner yet): tick the corners that have it">+ Another tire</button>
        {tires.length > 1 && (
          <button className="chip" onClick={() => { if (confirm(`Take ${name(tire.id)} out? Its corners get ${name(tires.find((t) => t.id !== tire.id)!.id)}'s tire.`)) { removeTireNode(tire.id); setTab(MAIN_TIRE); } }}>Remove</button>
        )}
      </div>
      <div className="jm-row" title="The corners with this tire (each corner has one: ticking one here moves it off its other tire)">
        <span className="muted">On</span>
        {CORNER_IDS.map((id) => {
          const here = tire.corners.includes(id);
          const loose = !tires.some((t) => t.corners.includes(id));
          return (
            <label key={id} className="small-text" title={loose ? `${CORNER_NAMES[id]}: wired to no tire, so it has ${name(tires[0]!.id)}'s` : CORNER_NAMES[id]}>
              <input type="checkbox" checked={here} onChange={(e) => wireTireCorner(id, e.target.checked ? tire.id : null)} /> {id}{loose && tire.id === tires[0]!.id ? ' (unwired)' : ''}
            </label>
          );
        })}
      </div>
      <div className="jm-row" title="The simple model has generic, editable coefficients. A .tir file is a fitted Magic Formula model of a real tire (MF 6.1 / 6.2 or 5.2).">
        <span className="muted">Model</span>
        <button className={`chip${!file ? ' on' : ''}`} onClick={useSimple}>Simple (generic)</button>
        {shown && (
          <button className={`chip${file ? ' on' : ''}`} onClick={() => { const l = lastFile[view]; if (!file && l) setModel(l); }}>{shown.name}</button>
        )}
        <button className="chip" onClick={() => fileInput.current?.click()} title="Load a .tir file (Magic Formula tire property file)">Import .tir</button>
        <input ref={fileInput} type="file" accept=".tir,.TIR,.txt" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void importTireFile(f, { tire: tire.id }); e.target.value = ''; }} />
      </div>
      {file ? (
        <p className="hint">
          <b>{file.name}</b>: Magic Formula {file.version} (FITTYP {file.fittyp || '—'}), nominal load {fmt(file.fnomin, 0)} N
          {file.nompres > 0 ? <Local text={`, nominal pressure ${fmt(file.nompres, 0)} kPa`} /> : ''}, {Object.keys(file.p).length} values. Saved in your project.
          Forces use the full model; the car uses each tire&apos;s peak in the direction it pushes (both directions averaged, since left and right tires are mirror images).
          {whole && tirDimensions(file) && <> <button className="link-btn" onClick={() => useApp.getState().applyTireDims(whole, tirDimensions(file)!)}>Use the file&apos;s tire size</button></>}
        </p>
      ) : (
        <p className="hint">
          <b>Magic Formula</b> (Pacejka), simple form. The coefficients are <b>generic</b>: a plausible tire, not fitted to a real one.
          Enter your tire&apos;s values, or <b>Import .tir</b> to use a fitted model of your tire.{tires.length > 1 ? ` (These coefficients are ${name(tire.id)}'s: each tire has its own.)` : ''}
        </p>
      )}
      <div className="tire-plots">
        <div>
          <div className="small-text muted">Side force ÷ load vs slip angle</div>
          <Plot series={plots.lat} xMax={15} xLabel="α °" xFmt={(x) => x.toFixed(0)} />
        </div>
        <div>
          <div className="small-text muted">Braking / drive force ÷ load vs slip ratio</div>
          <Plot series={plots.lon} xMax={0.3} xLabel="κ" xFmt={(x) => x.toFixed(2)} />
        </div>
      </div>
      <p className="small-text tire-legend">
        {LOADS.map((l) => <span key={l.k}><i style={{ background: l.color }} />{l.k} × Fz0</span>)}
        <span><i className="dash" />Fz0 leaning 2° into / out of the turn</span>
      </p>
      <p className="small-text">
        At Fz0 (<Val v={fz0} unit="N" digits={0} />): peak side μ <b>{fmt(info.pk.y / fz0, 2)}</b> (at half load {fmt(info.half.y / (0.5 * fz0), 2)}) at {fmt(info.slips.alpha / DEG, 1)}° slip
        {' '}· sliding keeps {fmt(info.pk.slideY * 100, 0)} % · best lean {fmt(Math.abs(info.lean.best), 1)}° {info.lean.best >= 0 ? 'into' : 'away from'} the turn ({leanGain >= 0 ? '+' : ''}{fmt(leanGain, 1)} %)
        {' '}· peak braking μ {fmt(info.pk.x / fz0, 2)}, locked keeps {fmt(info.pk.slideX * 100, 0)} %
      </p>
      {file ? (
        <>
          <FieldRows rows={[
            scaleRow('LMUY', 'Side grip scale (λμy)', 'Scales the peak side force (a test rig belt grips more than a road: try 0.6–0.8 for real surfaces). 1 = as fitted.'),
            scaleRow('LMUX', 'Braking / drive grip scale (λμx)', 'Scales the peak braking / drive force. 1 = as fitted.'),
          ]} />
          <div className="jm-row">
            <button className="chip" onClick={() => { if (confirm(`Stop using ${file.name} and go back to the simple model?`)) { setLastFile((l) => ({ ...l, [view]: null })); setModel(null); } }}>Remove the file</button>
          </div>
        </>
      ) : (
        <>
          <FieldRows rows={MF_KEYS.filter((k) => MF_META[k].basic).map(row)} />
          <details className="tire-advanced">
            <summary>Advanced coefficients</summary>
            <FieldRows rows={MF_KEYS.filter((k) => !MF_META[k].basic).map(row)} />
          </details>
          <div className="jm-row">
            <button className="chip" onClick={() => { if (confirm(`Reset ${name(tire.id)}'s coefficients to the generic defaults?`)) reset(tire.id); }}>Reset to generic</button>
          </div>
        </>
      )}
      <TireCompoundRow tire={tire} />
      <details className="tire-advanced">
        <summary>Contact patch (contact-area goal)</summary>
        <FieldRows rows={[{ label: GRIP_META.carcassShare.label, field: grip.carcassShare, unit: '', hint: GRIP_META.carcassShare.hint, onCommit: (t: string) => setGripField('carcassShare', t) }]} />
        <p className="hint">
          The patch shape and its pressure spread come from the tire geometry: they feed the <i>contact area</i> goal and the
          pressure readouts. Grip, slip and pass / fail use the tire grip model above.
        </p>
      </details>
      <TireFit />
    </div>
  );
}
