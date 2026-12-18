import { useEffect, useState } from 'react';
import { useApp } from './store';
import { buildVehicleProblem, isCancelled } from './optimizer';

/**
 * A whole-car value worked out in a worker, kept per key (the design): the rollover stats (round 5: a dozen whole-car
 * solves) and the drop height (round 11, M4d: the car dropped from heights in turn; R4: the Survives-a-drop goal's Now).
 * undefined: pending (or no key); null: it failed.
 */
export function useWorkerValue<T>(key: object | undefined, cache: WeakMap<object, T | null>, run: (p: ReturnType<typeof buildVehicleProblem>['problem']) => { done: Promise<T | null>; cancel(): void }, wait: number): T | null | undefined {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!key || cache.has(key)) return;
    let live = true;
    // A little after the design stops changing (a drag changes it every frame).
    const timer = setTimeout(() => {
      const job = run(buildVehicleProblem(useApp.getState()).problem);
      cancel = job.cancel;
      job.done.then((r) => { cache.set(key, r); if (live) bump((x) => x + 1); }, (e: unknown) => { if (!isCancelled(e)) { cache.set(key, null); if (live) bump((x) => x + 1); } });
    }, wait);
    let cancel = () => {};
    return () => { live = false; clearTimeout(timer); cancel(); };
  }, [key, cache, run, wait]);
  return key ? cache.get(key) : undefined;
}
