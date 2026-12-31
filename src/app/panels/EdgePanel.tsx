/**
 * Round 39, L1 and L2: an edge's settings in the Inspector (the line between two points: an arm's leg, its frame mounts,
 * a link, the steering axis), the angles of a part's edges, and turning what is picked.
 */
import { useState } from 'react';
import { TURN_STEPS, aboutOf, angleBetween, armPlane, axesFor, directionOf, edgeAngles, edgeId, edgesFor, edgesOf, findEdge, heldEnd, middleOf, placed, placeOf, planeAngles, references, turned, turnToAngle, turnLock, turnsWheel, useEdgeTool, useReference, setReference, withEdgeAngle, type Edge, type Placement, type Reference } from '../edges';
import { add, distance, scale, sub, type Vec3 } from '../../core/math/vec3';
import { parseValue } from '../../core/units/units';
import { pointLabel } from '../components';
import { pointAxisLocked } from '../locks';
import { layoutOf, rootOf, useApp, type PointKey, type Selection } from '../store';
import { derivedField, FieldRows, Section } from './FieldRows';
import { Hint } from './info';

const VIEW_SAYS = { front: 'Front view', side: 'Side view', top: 'Top view' } as const;
const nameOf = (k: PointKey) => { const g = useApp.getState().geom; return pointLabel(k, g.kind, layoutOf(g)); };

/** Puts points at new places, unless one of their coordinates is locked (then it says which). */
function put(to: Placement) {
  const s = useApp.getState(), g = s.geom, root = rootOf(s.activeCorner, s.links);
  const shut = to.points.filter((p) => pointAxisLocked(s.locks, root, p.key, p.axis, g.damperArm, g.kind, layoutOf(g), g.steerMechanism, g.steeredAxle, g.second));
  if (shut.length) { s.notify(`${shut.map((p) => `${nameOf(p.key)} ${'XYZ'[p.axis]}`).join(', ')} locked: unlock to move it.`, 'warn'); return; }
  s.place(to);
}

function EdgeRows({ edge }: { edge: Edge }) {
  const geom = useApp((s) => s.geom);
  const a = placeOf(geom, edge.a), b = placeOf(geom, edge.b), hold = heldEnd(edge), L = distance(a, b);
  const stays = hold === 0.5 ? 'Its middle stays.' : `${nameOf(hold ? edge.b : edge.a)} stays.`;
  const to = (p: { a: Vec3; b: Vec3 } | null) => { if (p) put(placed(geom, { [edge.a]: p.a, [edge.b]: p.b })); };
  return (
    <FieldRows rows={[
      ...edgeAngles(a, b).map((x) => ({
        label: `${VIEW_SAYS[x.view]}, from ${x.from}`, field: derivedField(x.value, 2), unit: '°', hint: `+ = ${x.plus}. ${stays} The length and the other angle stay too.`,
        onCommit: (t: string) => { const r = parseValue(t, 'angle'); if (r.ok) to(withEdgeAngle(a, b, x.view, r.value, hold)); },
      })),
      {
        label: 'Length', field: derivedField(L, 2), unit: 'mm', hint: `Along its line. ${stays}`,
        onCommit: (t: string) => {
          const r = parseValue(t, 'length');
          if (!r.ok || r.value <= 0 || L < 1e-9) return;
          const u = scale(sub(b, a), 1 / L), p = add(a, scale(u, L * hold));
          to({ a: sub(p, scale(u, r.value * hold)), b: add(p, scale(u, r.value * (1 - hold))) });
        },
      },
    ]} />
  );
}

/** The angles of what is picked: each edge's (its name picks it), and the plane of an arm or of three points. */
export function AnglesSection({ sel, open = true }: { sel: Selection; open?: boolean }) {
  const geom = useApp((s) => s.geom), select = useApp((s) => s.select);
  const edges = edgesFor(geom, sel), three = armPlane(geom, sel);
  const plane = three && planeAngles(placeOf(geom, three[0]), placeOf(geom, three[1]), placeOf(geom, three[2]));
  if (!edges.length && !plane) return null;
  const alone = sel?.kind === 'edge';
  return (
    <Section title="Angles" open={open}>
      {plane && (
        <>
          {edges.length > 0 && <div className="edge-name"><span>The whole plane</span></div>}
          <FieldRows rows={plane.map((x) => ({ label: `${VIEW_SAYS[x.view]}, from ${x.from}`, value: x.value.toFixed(2), unit: '°', hint: `+ = ${x.plus}. To change it: Turn, below.` }))} />
        </>
      )}
      {edges.map((e) => (
        <div key={edgeId(e)}>
          {!alone && <div className="edge-name"><button className="link-btn" title="Pick this edge: move, turn or measure it by itself" onClick={() => select({ kind: 'edge', a: e.a, b: e.b })}>{e.label}</button></div>}
          <EdgeRows edge={e} />
        </div>
      ))}
      <Hint>At the design height. Point at a row to see which way + is and which end stays.</Hint>
    </Section>
  );
}

const TURNS = [
  { sign: -1, name: 'Side view', plus: 'the front end goes up', minus: 'the front end goes down' },
  { sign: 1, name: 'Top view', plus: 'the front end goes outboard', minus: 'the front end goes inboard' },
  { sign: 1, name: 'Front view', plus: 'the outer end goes up', minus: 'the outer end goes down' },
] as const;

/** T7: what the arrows and rings line up with: the car's axes, the picked thing's own, or another edge, arm or the hub. */
export function ReferencePick({ sel }: { sel: Selection }) {
  const geom = useApp((s) => s.geom), ref = useReference(geom, sel);
  const own = directionOf(geom, sel), list = references(geom), other = list.some((r) => r.id === ref);
  const set = (r: Reference) => setReference(geom, sel, r);
  const carOn = ref === 'car' || (ref === 'own' && !own) || (ref !== 'own' && !other);
  return (
    <div className="ref-pick" role="group" aria-label="Line up with">
      <span className="muted">Line up with</span>
      <button className={`chip${carOn ? ' on' : ''}`} aria-pressed={carOn} onClick={() => set('car')} title="The arrows and rings along the car’s own axes: across, up, along">Car</button>
      <button className={`chip${ref === 'own' && own ? ' on' : ''}`} aria-pressed={ref === 'own' && !!own} disabled={!own} onClick={() => set('own')}
        title={own ? (own.kind === 'line' ? 'One axis along the line itself, the others square to it' : 'One axis square to its plane, the others in it') : 'A single point has no direction of its own: pick another edge or plane'}>{own?.kind === 'line' ? 'Its line' : own ? 'Its plane' : 'Its own'}</button>
      <select value={other ? ref : ''} className={other ? 'on' : ''} onChange={(e) => set((e.target.value || 'car') as Reference)} aria-label="Line up with another edge or plane"
        title="The arrows and rings along another edge or plane, and the angle to it">
        <option value="">Another…</option>
        {list.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
      </select>
    </div>
  );
}

/** The line a part turns on by itself: an arm's frame mounts, the knuckle's steering axis. */
function ownAxis(edges: readonly Edge[], sel: Selection): Edge | undefined {
  if (sel?.kind !== 'component') return undefined;
  if (sel.id === 'uca' || sel.id === 'lca') return edges.find((e) => e.part === sel.id && e.mounts);
  return sel.id === 'upright' || sel.id === 'wheel' ? edges.find((e) => e.axis) : undefined;
}

/** Turn what is picked, by steps or a typed angle, about its middle or one of its points. */
export function TurnSection({ sel, ids, open = true }: { sel: Selection; ids: PointKey[]; open?: boolean }) {
  const geom = useApp((s) => s.geom), locks = useApp((s) => s.locks), root = useApp((s) => rootOf(s.activeCorner, s.links));
  const { about: picked, step } = useEdgeTool(), ref = useReference(geom, sel);
  const wheel = turnsWheel(sel), about = aboutOf(picked, ids);
  if (!ids.length || (ids.length < 2 && !wheel)) return null;
  const at = about ? placeOf(geom, about) : middleOf(ids.map((k) => placeOf(geom, k)));
  const own = ownAxis(edgesOf(geom), sel);
  const { axes, along, of } = axesFor(geom, sel, ref), mine = directionOf(geom, sel);
  const rows: { name: string; at: Vec3; axis: Vec3; plus: string; minus: string }[] = TURNS.map((t, i) => ({
    ...t, name: of ? `Around ${'XYZ'[i]}′${i === along ? (of.kind === 'line' ? ', the line' : ', square to the plane') : ''}` : t.name, at, axis: scale(axes[i]!, t.sign),
  }));
  // (An edge turns about the end that stays when its angles are typed, unless a center is picked.)
  const line = sel?.kind === 'edge' ? edgesFor(geom, sel)[0] : undefined;
  const pivot = line && !about ? add(scale(placeOf(geom, line.a), 1 - heldEnd(line)), scale(placeOf(geom, line.b), heldEnd(line))) : at;
  if (own) {
    const a = placeOf(geom, own.a), b = placeOf(geom, own.b), d = sub(a, b), L = distance(a, b);
    // (Upright axes from the bottom up, frame mounts from the rear to the front: + lifts the ball joint, or steers it.)
    if (L > 1e-6) rows.push(own.mounts
      ? { name: 'On its frame mounts', at: a, axis: scale(d, 1 / L), plus: 'the ball joint goes up', minus: 'the ball joint goes down' }
      : { name: 'On the steering axis', at: a, axis: scale(d, -1 / L), plus: 'the front goes outboard', minus: 'the front goes inboard' });
  }
  return (
    <Section title="Turn" open={open}>
      <ReferencePick sel={sel} />
      {of && mine && ref !== 'own' && (
        <FieldRows rows={[{
          label: `Angle to: ${of.label}`, field: derivedField(angleBetween(mine, of), 2), unit: '°', hint: '0: along it (two planes: level with each other), 90: square to it. Type one to turn to it.',
          onCommit: (t: string) => {
            const r = parseValue(t, 'angle'), to = r.ok ? turnToAngle(mine, of, r.value) : null;
            if (to) put(turned(geom, ids, pivot, to.axis, to.by, wheel));
          },
        }]} />
      )}
      <div className="jm-row">
        <span className="muted">About</span>
        <select value={about ?? ''} onChange={(e) => useEdgeTool.setState({ about: (e.target.value || null) as PointKey | null })}>
          <option value="">{ids.length > 1 ? 'the middle' : 'its center'}</option>
          {ids.length > 1 && ids.map((k) => <option key={k} value={k}>{nameOf(k)}</option>)}
        </select>
      </div>
      <table className="jm-table turn-table">
        <tbody>{rows.map((r) => <TurnRow key={r.name} {...r} step={step} why={turnLock(geom, locks, root, ids, r.at, r.axis, wheel)}
          turn={(by) => { const g = useApp.getState().geom; useApp.getState().place(turned(g, ids, r.at, r.axis, by, wheel)); }} />)}</tbody>
      </table>
      <div className="jm-row">
        <span className="muted">Step</span>
        {TURN_STEPS.map((k) => <button key={k} className={`chip${k === step ? ' on' : ''}`} onClick={() => useEdgeTool.setState({ step: k })}>{k}</button>)}
        <span className="muted">°</span>
      </div>
      <Hint>Or drag one of the colored rings in the Corner view (Ctrl: in 5° steps).{wheel && ' The wheel turns with it: the static camber and toe change too.'}</Hint>
    </Section>
  );
}

function TurnRow({ name, plus, minus, step, why, turn }: { name: string; plus: string; minus: string; step: number; why: string | null; turn: (by: number) => void }) {
  const [by, setBy] = useState('');
  const apply = () => { const r = parseValue(by, 'angle'); if (r.ok && r.value) turn(r.value); setBy(''); };
  return (
    <tr title={why ? `Can’t turn it this way: ${why}` : `+ = ${plus}`}>
      <td className="muted">{name}</td>
      <td className="nowrap">
        <button className="nudge" disabled={!!why} title={why ?? `−${step}°: ${minus}`} onClick={() => turn(-step)}>−</button>
        <button className="nudge" disabled={!!why} title={why ?? `+${step}°: ${plus}`} onClick={() => turn(step)}>+</button>
      </td>
      <td className="nowrap">
        <input className="value-input small" disabled={!!why} value={by} placeholder="by °" aria-label={`${name}: turn by, °`} onChange={(e) => setBy(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') apply(); }} />
        <button className="chip" disabled={!!why || !by.trim()} onClick={apply}>Turn</button>
      </td>
    </tr>
  );
}

/** L2: each set of frame mounts by itself (the frame's inspector, and an arm's). */
export function MountsRow({ sel }: { sel: Selection }) {
  const geom = useApp((s) => s.geom), select = useApp((s) => s.select);
  if (sel?.kind !== 'component') return null;
  const sets = edgesOf(geom).filter((e) => e.mounts && (sel.id === 'chassis' ? e.part === 'uca' || e.part === 'lca' : e.part === sel.id));
  if (!sets.length) return null;
  return (
    <div className="jm-row mounts-row">
      <span className="muted">{sel.id === 'chassis' ? 'Only one arm’s mounts:' : 'Only where it mounts:'}</span>
      {sets.map((e) => <button key={edgeId(e)} className="chip" title="Pick these two points: move them with the arrows, turn them with the rings, or type here" onClick={() => select({ kind: 'edge', a: e.a, b: e.b })}>{e.label.replace(/ \(.*/, '')}</button>)}
    </div>
  );
}

export const edgeOf = (sel: { a: PointKey; b: PointKey }): Edge => { const g = useApp.getState().geom; return findEdge(g, sel.a, sel.b) ?? edgesFor(g, { kind: 'edge', a: sel.a, b: sel.b })[0]!; };
