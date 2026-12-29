/**
 * Settings search (round 8, J4), at the top of the left panel on the Corner, Vehicle and Tests pages:
 * type a name (camber, ride height, sway bar…), pick a result, and the app goes to its page and tab,
 * opens the blocks around it, scrolls to it and highlights it.
 */
import { useMemo, useRef, useState } from 'react';
import { useApp } from '../store';
import { switchWorkspace } from '../viewport/SafeHtml';
import { useAeroStep } from './aeroStep';
import { normalize, searchSettings, settingsIndex, type SettingEntry } from '../settingsSearch';

/** Labels, titles and names the search can land on, in the left panel. */
const CANDIDATES = 'summary, h2, h3, td:first-child, label, .row > span.muted, .locks-head';

/** The element in `root` whose text starts with `text` (an exact match wins). */
export function findSettingElement(root: ParentNode, text: string): HTMLElement | null {
  const want = normalize(text);
  let starts: HTMLElement | null = null;
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(CANDIDATES))) {
    // A summary's own title (not its badge): its first child when there is one.
    const own = el.tagName === 'SUMMARY' && el.firstElementChild ? (el.firstElementChild as HTMLElement).textContent ?? '' : el.textContent ?? '';
    const t = normalize(own);
    if (t === want) return el;
    if (!starts && t.startsWith(want)) starts = el;
  }
  return starts;
}

/** Opens every closed block around `el` (and `el`'s own block when it's a title), scrolls to it and flashes it. */
export function revealElement(el: HTMLElement) {
  for (let d = el.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true;
  const target = (el.closest('tr') as HTMLElement | null) ?? el;
  document.querySelectorAll('.search-hit').forEach((x) => x.classList.remove('search-hit'));
  target.scrollIntoView({ block: 'center' });
  target.classList.add('search-hit');
  setTimeout(() => target.classList.remove('search-hit'), 2400);
}

/** Go to a setting: its page and tab, then reveal it (or its section, with a note, when it isn't shown now). */
export function goToSetting(e: SettingEntry) {
  switchWorkspace(e.page);
  const set = useApp.getState().set;
  if (e.page === 'corner') set('leftTab', 'table');
  if (e.page === 'vehicle') set('vehicleTab', 'inputs');
  if (e.page === 'aero') useAeroStep.setState({ step: 'use' });
  setTimeout(() => {
    // The inputs window first, then the results one (wherever they are: round 24's windows), then anywhere.
    const roots: ParentNode[] = [];
    for (const sel of ['.win-inputs', '.win-results']) { const r = document.querySelector(sel); if (r) roots.push(r); }
    roots.push(document);
    const first = (text: string) => roots.reduce<HTMLElement | null>((hit, r) => hit ?? findSettingElement(r, text), null);
    const el = first(e.find);
    if (el) { revealElement(el); return; }
    const sec = e.section ? first(e.section) : null;
    if (sec) {
      revealElement(sec);
      useApp.getState().notify(`${e.label}: not shown with the current choices in ${e.section} — opened it.`);
    } else {
      useApp.getState().notify(e.page === 'tests' ? `${e.label}: part of each test — pick or add a test in the list first.` : `${e.label}: not shown with the current choices.`);
    }
  }, 60);
}

export function SettingsSearch() {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const hits = useMemo(() => (q.trim() ? searchSettings(settingsIndex(useApp.getState()), q) : []), [q]);
  const pick = (e: SettingEntry | undefined) => {
    if (!e) return;
    setQ('');
    input.current?.blur();
    goToSetting(e);
  };
  return (
    <div className="settings-search">
      <input
        ref={input} type="search" className="text-input" value={q} placeholder="Search settings… (camber, ride height, sway bar)"
        aria-label="Search settings"
        onChange={(e) => { setQ(e.target.value); setSel(0); }}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setSel((i) => Math.min(i + 1, hits.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => Math.max(i - 1, 0)); }
          else if (e.key === 'Enter') pick(hits[sel]);
          else if (e.key === 'Escape') { setQ(''); input.current?.blur(); }
        }}
      />
      {focused && q.trim() && (
        <ul className="search-hits" role="listbox">
          {hits.map((h, i) => (
            <li key={`${h.where}|${h.label}`} role="option" aria-selected={i === sel} className={i === sel ? 'on' : ''}
              onMouseEnter={() => setSel(i)} onMouseDown={(ev) => { ev.preventDefault(); pick(h); }}>
              <span className="hit-label">{h.label}</span>
              <span className="hit-where">{h.where}</span>
            </li>
          ))}
          {!hits.length && <li className="muted">Nothing found</li>}
        </ul>
      )}
    </div>
  );
}
