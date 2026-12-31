/**
 * View menu (top bar) and the same as a window (round 39, V4): what the 3D views draw, in groups, with those pinned at
 * the top and a box to find one. The menu stays open while you toggle; it closes on a click outside or Esc.
 */
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../store';
import { VIEW_GROUPS, VIEW_ITEMS, findViewItems, itemOn, showItems, showUsual, toggleItem, togglePin, useViewPins, viewItem, type ViewItem } from '../viewItems';
import { useCarFlags } from '../viewport/CarTags';
import { openWindow } from '../windows/windowStore';
import { Icon } from '../icons';

const WHERE = { corner: ['corner', 'Drawn in One corner only'], car: ['car', 'Drawn with the whole car only'] } as const;

function Row({ item, onEdit, top }: { item: ViewItem; onEdit?: () => void; /** Among the pinned: the name's room before where it is drawn. */ top?: boolean }) {
  const flags = useCarFlags((s) => s.on), on = useApp((s) => itemOn(s, flags, item.id));
  const pinned = useViewPins((s) => s.pins.includes(item.id));
  const workspace = useApp((s) => s.workspace), by = useApp((s) => s.tireColorBy), set = useApp((s) => s.set);
  const away = (workspace === 'corner' && item.where === 'car') || (workspace === 'vehicle' && item.where === 'corner');
  return (
    <div className={`view-row${away ? ' away' : ''}`}>
      <label title={item.tip}>
        <input type="checkbox" checked={on} onChange={() => toggleItem(item.id)} {...(item.color && on ? { style: { backgroundColor: item.color, borderColor: item.color } } : {})} />
        <span className="view-name">{item.label}</span>
      </label>
      {item.id === 'gripColors' && on && (
        <span className="view-by" role="group" aria-label="Tire colors by">
          {(['grip', 'load'] as const).map((b) => <button key={b} className={`chip${by === b ? ' on' : ''}`} aria-pressed={by === b} onClick={() => set('tireColorBy', b)}>{b === 'grip' ? 'Grip' : 'Load'}</button>)}
        </span>
      )}
      {item.where && !top && !(item.id === 'gripColors' && on) && <span className="view-where" title={WHERE[item.where][1]}>{WHERE[item.where][0]}</span>}
      {onEdit && <button className="icon-btn" title={`Pick and edit: ${item.label}`} aria-label={`Edit ${item.label}`} onClick={onEdit}>✎</button>}
      <button className={`icon-btn view-pin${pinned ? ' on' : ''}`} aria-pressed={pinned} aria-label={`${pinned ? 'Unpin' : 'Pin'} ${item.label}`} title={pinned ? 'Take it off the top' : 'Keep it at the top'} onClick={() => togglePin(item.id)}><Icon name="pin" size={14} /></button>
    </div>
  );
}

function AllOf({ items }: { items: ViewItem[] }) {
  const flags = useCarFlags((s) => s.on), all = useApp((s) => items.every((x) => itemOn(s, flags, x.id)));
  return <button className="link-btn" onClick={() => showItems(items.map((x) => x.id), !all)}>{all ? 'Hide all' : 'Show all'}</button>;
}

/** The items: in the menu, and in the window. `onDone`: the menu closes. */
export function ViewOptions({ onDone }: { onDone?: () => void }) {
  const [text, setText] = useState('');
  const pins = useViewPins((s) => s.pins), corner = useApp((s) => s.workspace === 'corner');
  const edit = (x: ViewItem) => (x.part && corner ? () => { useApp.getState().select({ kind: 'component', id: x.part! }); onDone?.(); } : undefined);
  const row = (x: ViewItem) => <Row key={x.id} item={x} onEdit={edit(x)} />;
  const found = text.trim() ? findViewItems(text) : null;
  return (
    <div className="view-options">
      <div className="view-tools">
        <input type="search" aria-label="Find what to show" placeholder="Find…" value={text} onChange={(e) => setText(e.target.value)} autoFocus={!!onDone} />
        <button onClick={() => { useApp.getState().focusOn('corner'); onDone?.(); }} title="Fit everything in view (double middle-click)">Fit view</button>
        <button onClick={showUsual} title="Show and hide everything as in a new project">Reset</button>
        {onDone && <button onClick={() => { openWindow('show'); onDone(); }} title="Keep this list open beside the 3D view, as a window">As a window</button>}
      </div>
      {found ? (
        <div className="view-groups"><section>{found.length ? found.map(row) : <p className="muted">Nothing by that name.</p>}</section></div>
      ) : (
        <>
          <section className="view-pinned" aria-label="Pinned">
            <h4><Icon name="pin" size={13} /> Pinned</h4>
            {pins.length ? <div className="view-pins">{pins.map((id) => viewItem(id)!).map((x) => <Row key={x.id} item={x} top />)}</div> : <p className="muted">Press the pin beside an item to keep it here.</p>}
          </section>
          <div className="view-groups">
            {VIEW_GROUPS.map((g) => {
              const items = VIEW_ITEMS.filter((x) => x.group === g.id);
              return (
                <section key={g.id} aria-label={g.label}>
                  <h4>{g.label}{(g.id === 'parts' || g.id === 'geometry') && <AllOf items={items} />}</h4>
                  {items.map(row)}
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

export function ViewMenu() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className="file-menu view-menu" ref={root}>
      <button className={`menu-btn${open ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-haspopup="dialog" aria-expanded={open} title="What the 3D views show">View</button>
      {open && <div className="menu view-menu-panel" role="dialog" aria-label="What the 3D views show"><ViewOptions onDone={() => setOpen(false)} /></div>}
    </div>
  );
}
