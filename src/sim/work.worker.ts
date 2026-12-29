/// <reference lib="webworker" />
/** One piece of long work off the page's thread (the browser version; the desktop app does it natively). */
import { useEngine, work } from './engine';

self.onmessage = (e: MessageEvent<{ engine: WebAssembly.Module; name: string; args: unknown }>) => {
  try {
    useEngine(e.data.engine);
    const result = work(e.data.name, e.data.args, (m) => self.postMessage(m));
    self.postMessage({ type: 'done', result });
  } catch (err) {
    self.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
