/**
 * Round 34, L4: work done only while it can be seen. A closed section keeps its fields in the page (the settings
 * search lands on them), but what it calculates from the car waits until it is opened.
 */
import { createContext, useContext, useMemo, useState, type DependencyList, type SyntheticEvent } from 'react';

/** Whether every section around this is open (true outside any). */
export const ShownContext = createContext(true);

/** For a `<details>`: follows its opening and closing (by a click, the search or a link), with the ones around it. */
export function useDetailsShown(initial: boolean) {
  const outer = useContext(ShownContext);
  const [open, setOpen] = useState(initial);
  return {
    shown: outer && open,
    // (React passes a nested section's toggle up to this one's handler: only its own counts.)
    onToggle: (e: SyntheticEvent<HTMLDetailsElement>) => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open); },
  };
}

/** useMemo that calculates only while its section is open; null while it's closed. */
export function useShownMemo<T>(compute: () => T, deps: DependencyList): T | null {
  const shown = useContext(ShownContext);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (shown ? compute() : null), [shown, ...deps]);
}
