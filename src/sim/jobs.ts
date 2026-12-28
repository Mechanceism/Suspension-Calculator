/**
 * Long work in the simulation engine (sim/src/live.rs): tests, optimizers, drops, tire fits. In the desktop app it runs
 * in the app itself, on up to `workers` cores; in a browser in a worker of its own, on one.
 */
import { Channel } from '@tauri-apps/api/core';
import { call as command, isDesktop } from '../app/desktop/desktop';
import { engineModule, fromEngine } from './engine';

/** Work stopped by the user: the wait ends with this, not an error to show. */
export class JobCancelled extends Error {
  constructor() { super('Stopped'); this.name = 'JobCancelled'; }
}
export const isCancelled = (e: unknown) => e instanceof JobCancelled;

export interface Job<R> { done: Promise<R>; cancel(): void }
/** How the work goes: `progress` with info, `frames` of a test, `stage` in words. */
export type News = { type: 'progress'; info: unknown } | { type: 'frames'; from: number; frames: unknown[] } | { type: 'stage'; text: string | null };
type Message = News | { type: 'done'; result: unknown } | { type: 'error'; message: string };

// (Numbers from the clock: a page loaded again never uses one its earlier self may still have going.)
let next = Date.now() % 2 ** 31;
/** Start a piece of work; `on` is told how it goes. */
export function startJob<R>(name: string, args: unknown, on?: (n: News) => void, workers = 1): Job<R> {
  let end = () => {};
  let over = false;
  let fail: (e: unknown) => void = () => {};
  const done = new Promise<R>((res, rej) => {
    fail = rej;
    const hear = (m: Message) => {
      if (over) return;
      if (m.type !== 'done' && m.type !== 'error') { on?.(m); return; }
      over = true;
      if (m.type === 'done') res(m.result as R); else rej(new Error(m.message));
    };
    if (isDesktop()) {
      const id = next++;
      const news = new Channel<ArrayBuffer>((b) => hear(fromEngine<Message>(new TextDecoder().decode(b))));
      command('sim_start', { id, name, args: JSON.stringify(args), workers, news }).catch((e: unknown) => hear({ type: 'error', message: e instanceof Error ? e.message : String(e) }));
      end = () => { void command('sim_stop', { id }).catch(() => undefined); };
    } else {
      const w = new Worker(new URL('./work.worker.ts', import.meta.url), { type: 'module' });
      end = () => w.terminate();
      w.onmessage = (e: MessageEvent<Message>) => { hear(e.data); if (over) w.terminate(); };
      w.onerror = (e) => { hear({ type: 'error', message: e.message || 'The worker failed' }); w.terminate(); };
      w.postMessage({ engine: engineModule(), name, args });
    }
  });
  return { done, cancel: () => { if (over) return; over = true; end(); fail(new JobCancelled()); } };
}
