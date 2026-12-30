/**
 * A store's state for a render to static markup: zustand reads the store's first state on the server, so a plain
 * setState wouldn't show. Sets both.
 */
export function shown<T extends object>(store: { setState: (p: Partial<T>) => void; getInitialState: () => T }, patch: Partial<T>) {
  store.setState(patch);
  Object.assign(store.getInitialState(), patch);
}
