/**
 * Round 35, T2: the projects and settings the browser version keeps, brought into the desktop app. The app answers at the
 * browser version's address for a few minutes and opens it in the browser, whose page there sends what it keeps
 * (src-tauri/src/carry.rs). Projects become files; settings and preferences go where this page keeps its own.
 */
import { call } from './desktop';

const LIBRARY = 'suspension-calculator:library:v1';
type Entry = { name?: unknown; usedAt?: unknown; data?: unknown };

/** What came, sorted: the projects (oldest used first, so the newest is the first in Recents) and the rest as kept. */
export function carried(text: string): { projects: { name: string; text: string }[]; rest: [string, string][] } {
  const kept = JSON.parse(text) as Record<string, string>;
  let list: Entry[] = [];
  try { const l = JSON.parse(kept[LIBRARY] ?? '[]') as unknown; if (Array.isArray(l)) list = l as Entry[]; } catch { /* (an unreadable library: none) */ }
  const projects = list.filter((e) => typeof e?.name === 'string' && e.data && typeof e.data === 'object')
    .sort((a, b) => String(a.usedAt ?? '').localeCompare(String(b.usedAt ?? '')))
    .map((e) => ({ name: e.name as string, text: JSON.stringify(e.data, null, 2) }));
  const rest = Object.entries(kept).filter(([k, v]) => k !== LIBRARY && /^susp/.test(k) && typeof v === 'string');
  return { projects, rest };
}

/** Waits for the browser and keeps what it sends: what came, or null when stopped or nothing came in time. */
export async function carryFromBrowser(): Promise<{ projects: number; settings: number } | null> {
  const text = await call<string | null>('carry_browser');
  if (text === null) return null;
  const { projects, rest } = carried(text);
  for (const p of projects) await call('project_save_named', { name: p.name, text: p.text, replace: false });
  for (const [k, v] of rest) localStorage.setItem(k, v);
  return { projects: projects.length, settings: rest.length };
}

export const stopCarry = () => call('carry_stop').catch(() => undefined);
