/**
 * The colors the user gives their nodes and groups (2026-12-30; the user: "The nodes and groups have different colors,
 * allow the user to change the nodes' color"): saved with the project by the node's key, as its own name is
 * (`level/node id`). A node without one has its kind's.
 */
export type NodeColors = Record<string, string>;
/** What the color menu offers. */
export const NODE_PALETTE: [string, string][] = [
  ['Red', '#d9534f'], ['Orange', '#e08a3c'], ['Yellow', '#e3c044'], ['Lime', '#9bbf45'], ['Green', '#3f9b63'], ['Teal', '#2f9c95'],
  ['Light blue', '#5cb3e0'], ['Blue', '#3f6fd1'], ['Purple', '#8259c2'], ['Pink', '#d774ac'], ['Brown', '#8a5f3c'], ['Gray', '#77808e'],
];
export const isColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);

/** Dark or white, whichever reads better on a color (WCAG contrast). */
export function inkOn(color: string): '#0d1117' | '#ffffff' {
  const lin = (i: number) => { const v = parseInt(color.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5);
  return (L + 0.05) / 0.056 >= 1.05 / (L + 0.05) ? '#0d1117' : '#ffffff';
}

/** These nodes in this color (null: their kind's again). */
export function recolored(now: NodeColors | undefined, keys: string[], color: string | null): NodeColors | undefined {
  const next = { ...(now ?? {}) };
  for (const k of keys) if (color && isColor(color)) next[k] = color.toLowerCase(); else delete next[k];
  return Object.keys(next).length ? next : undefined;
}

/** Read from a file. */
export function readNodeColors(raw: unknown): NodeColors | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out = Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => isColor(e[1]) && e[0].length < 80).map(([k, v]) => [k, v.toLowerCase()]));
  return Object.keys(out).length ? out : undefined;
}
