/**
 * The browser's worker (src/sim/work.worker.ts), stood in for: the same engine, here and now, its messages a moment
 * later; stopped, it says nothing more.
 */
import { work } from '../src/sim/engine';

export class FakeWorker {
  static made: string[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  private over = false;
  postMessage({ name, args }: { name: string; args: unknown }) {
    FakeWorker.made.push(name);
    const say = (m: unknown) => { if (!this.over) this.onmessage?.({ data: m }); };
    setTimeout(() => {
      if (this.over) return;
      try { say({ type: 'done', result: work(name, args, say) }); } catch (e) { say({ type: 'error', message: (e as Error).message }); }
    }, 0);
  }
  terminate() { this.over = true; }
}
/** Use it as the page's Worker; the returned function puts back what was there. */
export function useFakeWorker(): () => void {
  const g = globalThis as { Worker?: unknown }, was = g.Worker;
  g.Worker = FakeWorker;
  return () => { g.Worker = was; };
}
