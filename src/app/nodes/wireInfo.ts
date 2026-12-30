/**
 * What a wire is, and why it can't be taken away when it can't (2026-12-30; the user: "With an expanded group, I am unable
 * to click on any wires associated with the group" — most of those are joints of the suspension's type, which couldn't be
 * picked at all).
 */
import { customRefusal } from '../../core/suspension/asCustom';
import type { CornerId } from '../../core/vehicle/vehicle';
import { resolvedCorner, type DesignState } from '../store';
import { splitNode } from './cornerExpand';
import type { GraphEdge, NodeGraph, NodeLevel } from './graph';

export interface WireInfo {
  /** What it joins. */
  what: string;
  /** Why it's always there, and how to change what it does (none: it can be taken away). */
  why?: string;
  /** A joint of a type that can be made a custom linkage, whose joints can all be changed: the corner. */
  custom?: CornerId;
}

export function wireInfo(e: GraphEdge, g: NodeGraph, d: DesignState, level: NodeLevel): WireInfo {
  const end = (id: string, row: string) => { const n = g.nodes.find((x) => x.id === id); return { n, r: n?.rows.find((x) => x.id === row) }; };
  const a = end(e.from, e.fromRow), b = end(e.to, e.toRow);
  const name = (x: typeof a) => `${x.n?.tag ? `${x.n.tag} ` : ''}${x.n?.title ?? '?'}`;
  const row = a.r?.label ?? '', to = b.r?.label ?? '';
  const what = `${name(a)} → ${name(b)}: ${row === to || !to ? row : `${row} → ${to}`}`;
  if (e.cut) return { what };
  const corner = splitNode(e.from).corner ?? splitNode(e.to).corner ?? (level === 'car' ? null : level);
  const joint = ['pivot', 'ball', 'mount', 'hub'].includes(e.kind);
  if (joint && corner) {
    const kind = resolvedCorner(d, corner).geom.kind ?? 'doubleWishbone';
    const moved = !!a.r?.wire || !!b.r?.wire;
    return {
      what,
      why: moved ? 'It’s always on a part: drag from another part’s socket to this one to move it.' : 'A joint this type of suspension always has.',
      ...(!moved && kind !== 'custom' && !customRefusal(kind) ? { custom: corner } : {}),
    };
  }
  const why = e.toRow === 'version' ? 'Its versions: ✕ on the Versions node takes them out.'
    : e.kind === 'air' ? 'Aero always acts on the body: to leave it out, set it Off on its node.'
      : e.kind === 'hitch' ? 'The hitch is always on the body: to leave the trailer out, set it Off on its node.'
        : e.kind === 'body' ? 'The corners are always on the body.'
          : e.kind === 'contact' ? 'The tire on the road.'
            : e.kind === 'link' ? 'These two corners are linked: they stay on one design until they’re unlinked.'
              : (e.from.startsWith('corner-') || e.from === 'in') && b.r?.in ? (a.r?.wire || a.r?.outWire ? 'From the car to the part it works on: drag from its left end to another part to move it.' : 'From the car to the part it works on.')
                : e.kind === 'bar' ? 'The axle’s bar and heave spring reach both its corners: set them to None on the axle’s node to leave them out.'
                  : b.r?.wire ? 'It always has one: drag from another node to this socket to change it.' : 'It’s always there.';
  return { what, why };
}
