/**
 * The search box in the top bar (round 8, J4, over the left panel; round 38, step 3: one for everything, Ctrl+K): type a
 * name (camber, ride height, sway bar, save, upper arm…) and pick from the settings, results, parts and commands found.
 * A setting or a result: the app goes to its page and topic, scrolls to it and highlights it.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../store';
import { switchWorkspace } from '../viewport/SafeHtml';
import { openWindow } from '../windows/windowStore';
import { CORNER_TOPIC, VEHICLE_TOPIC } from '../topics';
import { setTestTopic } from '../testTopic';
import { useResultsTopic } from '../resultsTopic';
import { commands, type Command } from '../commands';
import { Icon } from '../icons';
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

/** Go to a setting: its page and topic, then reveal it (or say so, when it isn't shown with the current choices). */
export function goToSetting(e: SettingEntry) {
  switchWorkspace(e.page);
  const { set } = useApp.getState();
  openWindow(e.result ? 'results' : 'inputs');
  if (e.result) { useResultsTopic.setState(e.page === 'corner' ? { corner: 'all' } : { vehicle: 'all' }); }
  else if (e.page === 'corner') set('leftTab', CORNER_TOPIC[e.section ?? ''] ?? 'hardpoints');
  else if (e.page === 'vehicle') set('vehicleTab', VEHICLE_TOPIC[e.section ?? ''] ?? 'vehicle');
  else if (e.page === 'aero') useAeroStep.setState({ step: 'use' });
  else if (e.topic) setTestTopic(e.topic);
  const isTopic = e.find === e.section;
  setTimeout(() => {
    if (e.result) {
      const row = document.querySelector<HTMLElement>(`.topics [data-result="${CSS.escape(e.result)}"]`);
      if (row) revealElement(row); else useApp.getState().notify(`${e.label}: not one of this car\u2019s results now.`);
      return;
    }
    // The inputs window first (wherever it is: round 24's windows), then anywhere.
    const roots: ParentNode[] = [];
    for (const sel of ['.win-inputs .topic-body', '.win-inputs']) { const r = document.querySelector(sel); if (r) roots.push(r); }
    roots.push(document);
    const el = roots.reduce<HTMLElement | null>((hit, r) => hit ?? findSettingElement(r, e.find), null);
    if (el) { revealElement(el); return; }
    if (isTopic) return;
    useApp.getState().notify(e.page === 'tests' ? `${e.label}: part of each test. Pick or add a test in the list first.`
      : `${e.label}: not shown with the current choices${e.section ? ` in ${e.section}` : ''}.`);
  }, 60);
}

type Hit = (Command & { kind: 'command' }) | (SettingEntry & { kind: 'setting' | 'result' });
/** What a query finds: settings, results, parts and commands together, best first. */
export function searchAll(query: string, max = 14): Hit[] {
  if (!query.trim()) return [];
  const index: Hit[] = [
    ...settingsIndex(useApp.getState()).map((e): Hit => ({ ...e, kind: e.result ? 'result' : 'setting' })),
    ...commands().map((c): Hit => ({ ...c, kind: 'command' })),
  ];
  return searchSettings(index, query, max);
}
const KIND = { setting: 'Setting', result: 'Result', command: 'Do' } as const;

export function SearchBox() {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const hits = useMemo(() => searchAll(q), [q]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); input.current?.focus(); input.current?.select(); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  useEffect(() => { list.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }, [sel]);
  const pick = (h: Hit | undefined) => {
    if (!h) return;
    setQ('');
    input.current?.blur();
    if (h.kind === 'command') h.run(); else goToSetting(h);
  };
  return (
    <div className="search-box">
      <Icon name="search" size={15} />
      <input
        ref={input} type="search" value={q} placeholder="Search" title="Find a setting, a result, a part or a command (Ctrl+K)"
        aria-label="Search settings, results, parts and commands"
        onChange={(e) => { setQ(e.target.value); setSel(0); }}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setSel((i) => Math.min(i + 1, hits.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => Math.max(i - 1, 0)); }
          else if (e.key === 'Enter') pick(hits[sel]);
          else if (e.key === 'Escape') { e.stopPropagation(); setQ(''); input.current?.blur(); }
        }}
      />
      {!focused && !q && <kbd>Ctrl K</kbd>}
      {focused && q.trim() && (
        <ul className="search-hits" role="listbox" ref={list}>
          {hits.map((h, i) => (
            <li key={`${h.kind}|${h.where}|${h.label}`} role="option" aria-selected={i === sel} className={i === sel ? 'on' : ''}
              onMouseEnter={() => setSel(i)} onMouseDown={(ev) => { ev.preventDefault(); pick(h); }}>
              <span className="hit-label">{h.label}</span>
              <span className={`hit-kind ${h.kind}`}>{KIND[h.kind]}</span>
              <span className="hit-where">{h.where}</span>
              {h.kind === 'command' && h.keys && <kbd>{h.keys}</kbd>}
            </li>
          ))}
          {!hits.length && <li className="muted">Nothing found</li>}
        </ul>
      )}
    </div>
  );
}
