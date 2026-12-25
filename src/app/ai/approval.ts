/**
 * Round 29, K4: how much the AI asks before it acts (the user: "Let the user decide between these options"), kept in
 * this browser:
 *   files    see everything it runs; it asks before anything that touches files (new, open, save, export) — the default
 *   changes  it asks before anything that changes the design or the files (reading never asks)
 *   none     it never asks (everything still shows in the console)
 */
import { effectOf } from '../console/commands';

export type Approval = 'files' | 'changes' | 'none';
export const APPROVALS: { id: Approval; label: string; hint: string }[] = [
  { id: 'files', label: 'See everything, approve files', hint: 'Its commands run as it sends them, shown in the console (Undo takes a change back); it asks before new, open, save or export.' },
  { id: 'changes', label: 'Approve every change', hint: 'It asks before each request that changes the design, the tests or the files. Reading never asks.' },
  { id: 'none', label: 'No approvals', hint: 'Everything it sends runs, shown in the console.' },
];

const KEY = 'suspension-calculator.ai-approval';
export function savedApproval(): Approval {
  try { const v = globalThis.localStorage?.getItem(KEY); return v === 'changes' || v === 'none' ? v : 'files'; } catch { return 'files'; }
}
export function keepApproval(a: Approval): void { try { globalThis.localStorage?.setItem(KEY, a); } catch { /* not kept */ } }

/** The lines of a request the setting asks about (none: it runs as it is). */
export function linesToAsk(lines: string[], approval: Approval): string[] {
  if (approval === 'none') return [];
  return lines.filter((l) => {
    const e = effectOf(l);
    return e === 'file' || (approval === 'changes' && e === 'change');
  });
}
