/**
 * Round 48, C2: several starts at once. Improve runs its other starts each in a copy of the app of its own (a hidden
 * frame of this page, `?start=<n>`): the same project, the same design, its own search seed; each its own store, its
 * own workers, so they run side by side on the computer's idle cores (after round 47, six at once took about 68 s a
 * round each against 64 s for one alone). Each sends back the best design it found, its tree of tries and its log.
 */
import type { TryNode } from './testOptimize';

/** What a start sends back. */
export interface StartOut {
  index: number;
  seed: number;
  /** The project with the best design it found (absent: it failed or was stopped). */
  project?: unknown;
  tree: TryNode[];
  log: string[];
  outcome: string | null;
  error?: string;
  seconds: number;
}

/** What the page tells a start. */
export interface StartGo {
  type: 'go';
  index: number;
  seed: number;
  project: unknown;
  name: string;
  scope: 'test' | 'all' | readonly string[];
  activeId: string | null;
  picked: readonly string[] | null;
  roadSeed: number;
  /** The most rounds (the page's). */
  rounds: number;
  /** The page's plans (the tests' last runs), which its first round works from. */
  plans: unknown;
}

/** A start's news: how far it has got. */
export interface StartProgress { index: number; seed: number; round: number; score: number | null; done: boolean; error?: string }

export interface StartsHandle {
  /** Every start's result, once all have ended (each ends on its own rules, as one Improve does). */
  done: Promise<StartOut[]>;
  stop(): void;
}

/** Whether this page is a start (a frame another page runs). */
export const isStartFrame = (): boolean => {
  try { return new URLSearchParams(globalThis.location?.search ?? '').has('start'); } catch { return false; }
};

/** Start `n` starts (indices 1…n), seeds `seed0 + 1000 × index`. */
export function launchStarts(o: {
  n: number; project: unknown; name: string; scope: StartGo['scope']; activeId: string | null; picked: readonly string[] | null;
  seed0: number; roadSeed: number; rounds: number; plans: unknown; onProgress: (p: StartProgress) => void;
}): StartsHandle {
  const frames: HTMLIFrameElement[] = [];
  const listeners: ((e: MessageEvent) => void)[] = [];
  let stopped = false;
  const one = (index: number): Promise<StartOut> => new Promise((resolve) => {
    const seed = o.seed0 + 1000 * index;
    const t0 = performance.now();
    const f = document.createElement('iframe');
    f.setAttribute('aria-hidden', 'true');
    f.tabIndex = -1;
    f.title = `Start ${index + 1}`;
    f.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;border:0;visibility:hidden;pointer-events:none';
    f.src = `${location.pathname}?start=${index}`;
    let ended = false;
    const end = (out: Omit<StartOut, 'index' | 'seed' | 'seconds'>) => {
      if (ended) return;
      ended = true;
      window.removeEventListener('message', on);
      o.onProgress({ index, seed, round: 0, score: null, done: true, ...(out.error ? { error: out.error } : {}) });
      resolve({ index, seed, seconds: (performance.now() - t0) / 1000, ...out });
      // (The frame's workers go with it.)
      setTimeout(() => f.remove(), 500);
    };
    const on = (e: MessageEvent) => {
      if (e.source !== f.contentWindow || e.origin !== location.origin) return;
      const m = e.data as { type: string; round?: number; score?: number | null; error?: string } & Partial<StartOut>;
      if (m.type === 'ready') {
        const go: StartGo = { type: 'go', index, seed, project: o.project, name: o.name, scope: o.scope, activeId: o.activeId, picked: o.picked, roadSeed: o.roadSeed, rounds: o.rounds, plans: o.plans };
        f.contentWindow?.postMessage(go, location.origin);
      } else if (m.type === 'progress') {
        o.onProgress({ index, seed, round: m.round ?? 0, score: m.score ?? null, done: false });
      } else if (m.type === 'done') {
        end({ project: m.project, tree: m.tree ?? [], log: m.log ?? [], outcome: m.outcome ?? null, ...(m.error ? { error: m.error } : {}) });
      }
    };
    window.addEventListener('message', on);
    listeners.push(on);
    f.addEventListener('error', () => end({ tree: [], log: [], outcome: 'error', error: 'its page could not load' }));
    frames.push(f);
    document.body.appendChild(f);
    // (Stopped before it began: nothing to wait for.)
    if (stopped) end({ tree: [], log: [], outcome: 'stopped', error: 'stopped' });
    stops.push(() => {
      try { f.contentWindow?.postMessage({ type: 'stop' }, location.origin); } catch { /* (gone) */ }
      // (A start stopped sends its best so far; one that doesn't answer is ended here.)
      setTimeout(() => end({ tree: [], log: [], outcome: 'stopped', error: 'stopped' }), 8000);
    });
  });
  const stops: (() => void)[] = [];
  const done = Promise.all(Array.from({ length: o.n }, (_, i) => one(i + 1)));
  return {
    done,
    stop() {
      if (stopped) return;
      stopped = true;
      for (const s of stops) s();
    },
  };
}

/**
 * The starts' trees joined to this page's: each start's own first node (the same design at the start) left out, its
 * tries hung from this page's start, their ids moved past this page's and marked with the start.
 */
export function joinTrees(mine: readonly TryNode[], others: readonly { index: number; tree: readonly TryNode[] }[]): TryNode[] {
  const out = [...mine];
  const root = mine.find((n) => n.parent === null)?.id ?? null;
  let next = mine.reduce((a, n) => Math.max(a, n.id), -1) + 1;
  for (const { index, tree } of others) {
    const ids = new Map<number, number | null>();
    for (const n of tree) {
      if (n.parent === null && n.kind === 'start') { ids.set(n.id, root); continue; }
      const id = next++;
      ids.set(n.id, id);
      out.push({ ...n, id, start: index, parent: n.parent === null ? root : ids.get(n.parent) ?? root });
    }
  }
  return out;
}
