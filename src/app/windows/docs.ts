/** The app's own documents: the page, and each window popped out into one of its own (Windows.tsx). */
const docs = new Set<Document>();
const watchers = new Set<(doc: Document) => (() => void) | void>();
const undo = new Map<Document, (() => void)[]>();

const start = (doc: Document, w: (doc: Document) => (() => void) | void) => { const off = w(doc); if (off) undo.set(doc, [...(undo.get(doc) ?? []), off]); };

/** A window of the app opened: what every document has (tooltips…) starts there. Returns: it closed. */
export function addDoc(doc: Document): () => void {
  if (!docs.has(doc)) { docs.add(doc); for (const w of watchers) start(doc, w); }
  return () => { docs.delete(doc); for (const off of undo.get(doc) ?? []) off(); undo.delete(doc); };
}
/** Runs `w` in every document of the app, now and in the ones opened later. */
export function eachDoc(w: (doc: Document) => (() => void) | void): void {
  watchers.add(w);
  for (const d of docs) start(d, w);
}
/** The window being worked in (a question shows there). */
export const activeDoc = (): Document => [...docs].find((d) => d.hasFocus()) ?? document;
