/**
 * Round 39 (the user: "The user should still have the ability to reorganize the rows themselves and delete rows. By
 * default still show all the rows available once. The user is allowed to delete any or add any as long as they are not
 * conflicting", "essentially, format the limits like how we did the goals"): the table the goals and the limits share.
 * Rows by type, by corner or in the user's own order; dragged by the handle (or its arrow keys); ⧉ duplicates, ✕ deletes
 * any row; *Add remaining* puts back one of each kind not listed; a row that can't be met says why and isn't used.
 */
import { useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';
import { duplicateRow, isScoped, missingKinds, moveRow, rowCorners, rowSections, scopeText, type GoalGroupMode, type ListKind, type ListRow } from '../goalList';

/** How the lists are grouped (the same in every one; by type at first), kept in the browser. */
const GROUP_KEY = 'susp.goalGroup';
const readGroup = (): GoalGroupMode => { try { const g = localStorage.getItem(GROUP_KEY); return g === 'corner' || g === 'own' ? g : 'type'; } catch { return 'type'; } };
export const useGoalGroup = create<{ mode: GoalGroupMode }>(() => ({ mode: readGroup() }));
const setGoalGroup = (mode: GoalGroupMode) => { useGoalGroup.setState({ mode }); try { localStorage.setItem(GROUP_KEY, mode); } catch { /* private mode */ } };
const GROUPS: { id: GoalGroupMode; label: string; title: string }[] = [
  { id: 'type', label: 'Type', title: 'Tires, geometry, body…; your order within each' },
  { id: 'corner', label: 'Corner', title: 'The corners each row is about; your order within each' },
  { id: 'own', label: 'My order', title: 'One list, in the order you drag the rows to. The order is only for reading: how much a goal counts is its level and its weight.' },
];

/** R3: a row's corners: *All*, or the corners ticked (at least one). */
export function ScopeCell({ row, onChange }: { row: ListRow; onChange: (corners: CornerId[] | undefined) => void }) {
  if (!isScoped(row.kind)) return <span className="muted" title="About the whole car (no corners to pick)">car</span>;
  const on = rowCorners(row);
  const all = on.length === 4;
  const toggle = (id: CornerId) => {
    const next = on.includes(id) ? on.filter((c) => c !== id) : CORNER_IDS.filter((c) => c === id || on.includes(c));
    if (!next.length) return;
    onChange(next.length === 4 ? undefined : next);
  };
  return (
    <span className="goal-scope" title={`About: ${scopeText(row)}. Tick the corners this row is about, or All.`}>
      <label className="scope-box"><input type="checkbox" checked={all} onChange={() => onChange(all ? ['FL', 'FR'] : undefined)} />All</label>
      {CORNER_IDS.map((id) => (
        <label key={id} className="scope-box"><input type="checkbox" checked={on.includes(id)} onChange={() => toggle(id)} aria-label={id} />{id}</label>
      ))}
    </span>
  );
}

export function RowTable<T extends ListRow>({ what, rows, show, kinds, nameOf, titleOf, make, onChange, columns, cells, notes, warn, picked, onPick, empty, lead }: {
  /** One and several, in words: *goal*, *goals*. */
  what: [string, string];
  rows: readonly T[];
  /** The rows shown (the rest are kept as they are). */
  show?: (r: T) => boolean;
  /** The kinds that can be added. */
  kinds: readonly ListKind[];
  nameOf: (k: ListKind) => string;
  titleOf: (r: T) => string;
  /** A new row (on, unless said). */
  make: (k: ListKind, on: boolean) => T;
  onChange: (rows: T[]) => void;
  /** The heads and cells between the corners and the buttons. */
  columns: ReactNode;
  cells: (r: T, patch: (p: Partial<T>) => void) => ReactNode;
  /** A line under a row, by id: why it can't be met (`blocked`), or what turned it on. */
  notes: ReadonlyMap<string, { text: ReactNode; blocked?: boolean }>;
  /** Rows marked ⚠ (their title says why). */
  warn?: ReadonlySet<string>;
  /** The group put first when grouped by type. */
  lead?: string;
  /** The row shown in the view (its name clicked). */
  picked?: string | null;
  onPick?: (r: T) => void;
  empty: ReactNode;
}) {
  const mode = useGoalGroup((s) => s.mode);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; after: boolean } | null>(null);
  const shown = rows.filter((r) => kinds.includes(r.kind) && (!show || show(r)));
  const sections = rowSections(shown, mode).sort((a, b) => Number(b.key === lead) - Number(a.key === lead));
  const left = missingKinds(shown, kinds);
  const patch = (id: string, p: Partial<T>) => onChange(rows.map((r) => (r.id === id ? { ...r, ...p } : r)));
  const place = (id: string, to: string, after: boolean) => {
    const at = (x: string) => sections.find((s) => s.rows.some((r) => r.id === x))?.key;
    if (at(id) === at(to)) { onChange(moveRow(rows, id, to, after)); return; }
    // Out of its group: the list becomes the user's own order, as it stood.
    const seen = sections.flatMap((s) => s.rows);
    onChange(moveRow([...seen, ...rows.filter((r) => !seen.includes(r))], id, to, after));
    setGoalGroup('own');
  };
  const step = (id: string, by: number) => {
    const list = sections.find((s) => s.rows.some((r) => r.id === id))!.rows;
    const to = list[list.findIndex((r) => r.id === id) + by];
    if (to) place(id, to.id, by > 0);
  };
  return (
    <>
      <div className="jm-row goal-group-pick" title="How the goals and limits are grouped">
        <span className="muted">Group by</span>
        {GROUPS.map((g) => <button key={g.id} className={`chip${mode === g.id ? ' on' : ''}`} onClick={() => setGoalGroup(g.id)} title={g.title}>{g.label}</button>)}
      </div>
      {shown.length > 0 ? (
        <table className={`opt-table goal-list of-${what[0]}`}>
          <thead><tr><th /><th>{what[0][0]!.toUpperCase() + what[0].slice(1)}</th><th>Corners</th>{columns}<th /></tr></thead>
          <tbody>
            {sections.flatMap((sec) => [
              ...(sec.title ? [<tr key={`sec:${sec.key}`} className="goal-group"><td colSpan={8}>{sec.title}</td></tr>] : []),
              ...sec.rows.flatMap((r) => {
                const note = notes.get(r.id), warned = warn?.has(r.id);
                const line = over?.id === r.id ? (over.after ? ' drop-after' : ' drop-before') : '';
                const name = <>{note?.blocked && <span className="warn-text">⛔ </span>}{warned && <span className="warn-text">⚠ </span>}{nameOf(r.kind)}</>;
                return [
                  <tr key={r.id} className={`${r.on ? '' : 'off'}${warned || note?.blocked ? ' goal-clash' : ''}${drag === r.id ? ' dragging' : ''}${picked === r.id ? ' picked' : ''}${line}`}
                    onDragOver={(e) => {
                      if (!drag) return;
                      e.preventDefault();
                      const b = e.currentTarget.getBoundingClientRect();
                      const after = e.clientY > b.top + b.height / 2;
                      if (over?.id !== r.id || over.after !== after) setOver({ id: r.id, after });
                    }}
                    onDrop={(e) => { e.preventDefault(); if (drag && over) place(drag, over.id, over.after); setDrag(null); setOver(null); }}>
                    <td className="row-grip">
                      <span className="drag-handle" role="button" tabIndex={0} draggable title="Drag to put it elsewhere (or ↑ ↓ with this in focus)" aria-label={`Move ${nameOf(r.kind)}`}
                        onDragStart={(e) => { setDrag(r.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', nameOf(r.kind)); e.dataTransfer.setDragImage(e.currentTarget.closest('tr')!, 8, 8); }}
                        onDragEnd={() => { setDrag(null); setOver(null); }}
                        onKeyDown={(e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); step(r.id, e.key === 'ArrowUp' ? -1 : 1); } }}>⋮⋮</span>
                      <input type="checkbox" checked={r.on} onChange={() => patch(r.id, { on: !r.on } as Partial<T>)} aria-label={nameOf(r.kind)} /></td>
                    <td title={titleOf(r)}>{onPick ? <button className="row-name" aria-pressed={picked === r.id} onClick={() => onPick(r)}>{name}</button> : name}</td>
                    <td className="nowrap"><ScopeCell row={r} onChange={(corners) => patch(r.id, { corners } as Partial<T>)} /></td>
                    {cells(r, (p) => patch(r.id, p))}
                    <td className="row-tools">
                      <button className="icon-btn" onClick={() => onChange(duplicateRow(rows, r.id))} title={`Duplicate this ${what[0]} (then give the copy other corners or other values)`}>⧉</button>
                      <button className="icon-btn" onClick={() => onChange(rows.filter((x) => x.id !== r.id))} title={`Delete this ${what[0]}`}>✕</button>
                    </td>
                  </tr>,
                  ...(note ? [<tr key={`${r.id}:note`} className="row-note"><td /><td colSpan={7} className={note.blocked ? 'warn-text' : 'muted'}>{note.text}</td></tr>] : []),
                ];
              }),
            ])}
          </tbody>
        </table>
      ) : <p className="hint">{empty}</p>}
      <div className="jm-row">
        <select value="" onChange={(e) => { if (e.target.value) onChange([...rows, make(e.target.value as ListKind, true)]); }} title={`Add a ${what[0]} (a kind may be added more than once, for other corners or other values)`}>
          <option value="">+ Add {what[0]}…</option>
          {kinds.map((k) => <option key={k} value={k}>{nameOf(k)}</option>)}
        </select>
        <button className="chip" disabled={!left.length} onClick={() => onChange([...rows, ...left.map((k) => make(k, false))])}
          title={left.length ? `One of each kind not in the list, off: ${left.map(nameOf).join(', ')}` : `Every kind of ${what[0]} is in the list`}>Add remaining {what[1]} to list{left.length ? ` (${left.length})` : ''}</button>
      </div>
    </>
  );
}
