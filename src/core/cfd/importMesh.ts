/**
 * Round 32, C3: a model of the car from a file, for the CFD: STL (text or binary; a text file's solids are its parts)
 * or OBJ (its objects or groups are its parts), in the file's own units and axes. Faces with more than three corners
 * are split into triangles (a fan); a face that has no area is dropped.
 */
import type { P3, Surface, Tri } from './mesh';

export interface MeshFile { parts: Surface[]; notes: string[] }

const isBinaryStl = (b: Uint8Array) => {
  if (b.length < 84) return false;
  const n = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(80, true);
  if (84 + n * 50 === b.length) return true;
  // (Text starts "solid" and has "facet"; a binary file whose header happens to start "solid" is still binary by size.)
  const head = new TextDecoder().decode(b.subarray(0, Math.min(b.length, 512)));
  return !/^\s*solid[\s\S]*facet/i.test(head);
};

const area2 = (t: Tri) => {
  const [a, b, c] = t;
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!);
};

/** An STL file's parts: a text file's solids by their names, a binary file one part (named for the file). */
export function parseStl(bytes: Uint8Array, name = 'model'): MeshFile {
  const notes: string[] = [];
  if (isBinaryStl(bytes)) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const n = Math.min(v.getUint32(80, true), Math.floor((bytes.length - 84) / 50));
    const tris: Tri[] = [];
    let flat = 0;
    for (let k = 0; k < n; k++) {
      const o = 84 + k * 50 + 12;
      const p = (j: number): P3 => [v.getFloat32(o + j * 12, true), v.getFloat32(o + j * 12 + 4, true), v.getFloat32(o + j * 12 + 8, true)];
      const t: Tri = [p(0), p(1), p(2)];
      if (!t.every((q) => q.every(Number.isFinite)) || area2(t) === 0) { flat++; continue; }
      tris.push(t);
    }
    if (flat) notes.push(`${flat} triangles with no area (or not numbers) left out.`);
    return { parts: tris.length ? [{ name, tris }] : [], notes };
  }
  const text = new TextDecoder().decode(bytes);
  const parts: Surface[] = [];
  let cur: Surface | null = null, pts: P3[] = [], flat = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^solid\b/i.test(line)) { cur = { name: line.slice(5).trim() || `${name}${parts.length ? `_${parts.length + 1}` : ''}`, tris: [] }; parts.push(cur); }
    else if (/^vertex\s/i.test(line)) { const n = line.split(/\s+/).slice(1, 4).map(Number); pts.push(n as P3); }
    else if (/^endloop\b/i.test(line)) {
      if (!cur) { cur = { name, tris: [] }; parts.push(cur); }
      for (let k = 1; k + 1 < pts.length; k++) {
        const t: Tri = [pts[0]!, pts[k]!, pts[k + 1]!];
        if (t.every((q) => q.length === 3 && q.every(Number.isFinite)) && area2(t) > 0) cur.tris.push(t); else flat++;
      }
      pts = [];
    }
  }
  if (flat) notes.push(`${flat} triangles with no area (or not numbers) left out.`);
  return { parts: parts.filter((p) => p.tris.length), notes };
}

/** An OBJ file's parts: its objects (o) or groups (g), the faces before either one part named for the file. */
export function parseObj(text: string, name = 'model'): MeshFile {
  const notes: string[] = [];
  const v: P3[] = [];
  const byName = new Map<string, Surface>();
  let cur: Surface | null = null, flat = 0, bad = 0;
  const partOf = (n: string) => { let s = byName.get(n); if (!s) { s = { name: n, tris: [] }; byName.set(n, s); } return s; };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const [k, ...rest] = line.split(/\s+/);
    if (k === 'v') v.push(rest.slice(0, 3).map(Number) as P3);
    else if (k === 'o' || k === 'g') cur = partOf(rest.join(' ') || name);
    else if (k === 'f') {
      const idx = rest.map((r) => { const i = parseInt(r.split('/')[0]!, 10); return i < 0 ? v.length + i : i - 1; });
      if (idx.some((i) => !Number.isInteger(i) || i < 0 || i >= v.length)) { bad++; continue; }
      const part = cur ?? partOf(name);
      for (let j = 1; j + 1 < idx.length; j++) {
        const t: Tri = [v[idx[0]!]!, v[idx[j]!]!, v[idx[j + 1]!]!];
        if (t.every((q) => q.every(Number.isFinite)) && area2(t) > 0) part.tris.push(t); else flat++;
      }
    }
  }
  if (bad) notes.push(`${bad} faces with corners that aren't in the file left out.`);
  if (flat) notes.push(`${flat} triangles with no area left out.`);
  return { parts: [...byName.values()].filter((p) => p.tris.length), notes };
}

/** STL or OBJ by the file's name (else by its look). */
export function parseMeshFile(bytes: Uint8Array, fileName: string): MeshFile {
  const base = fileName.replace(/\.[^.]+$/, '') || 'model';
  if (/\.obj$/i.test(fileName)) return parseObj(new TextDecoder().decode(bytes), base);
  if (/\.stl$/i.test(fileName)) return parseStl(bytes, base);
  const head = new TextDecoder().decode(bytes.subarray(0, 2048));
  return /^\s*(v|o|g|#|mtllib)\s/m.test(head) && !/^\s*solid/i.test(head) ? parseObj(new TextDecoder().decode(bytes), base) : parseStl(bytes, base);
}
