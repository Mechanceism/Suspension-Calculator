/**
 * Round 28, C1: mounts by wiring. Inside a corner's node view each part is a node and each joint two parts share a
 * wire; a mount the solver lets go on more than one part has a socket on each of them (shown whether it's wired there
 * or not), and a wire drawn from another part's socket moves the mount there — its point kept where it is (the user:
 * "Stays where it is"), carried by the new part from then on.
 *
 * The mounts: the coilover's lower end (the lower arm, upper arm or upright, as the type allows), the pushrod's lower
 * end (a rocker layout), the anti-roll bar's drop link (its axle's: an arm, the upright or the rocker) and the brake
 * (at the wheel on the upright, or inboard on the chassis).
 */
import { componentDefs } from '../components';
import { resolvedCorner, rootOf, rockerAllowed, toGeometry, type ArmChoice, type ComponentId, type DesignState, type PointKey } from '../store';
import { customOf, customRefusal } from '../../core/suspension/asCustom';
import { SUSPENSION_LABELS } from '../../core/suspension/doubleWishbone';
import type { LinkageOp } from './linkageNodes';
import { secondArm, secondArms, secondOf } from '../second';
import { CORNER_IDS, isFront, type CornerId } from '../../core/vehicle/vehicle';

export type MountKind = 'damper' | 'pushrod' | 'second' | 'bar' | 'brake';

/** The hardpoint a mount is (the drop link and the brake have none in the corner's points). */
export const MOUNT_POINT: Partial<Record<MountKind, PointKey>> = { damper: 'dmpArm', pushrod: 'prArm', second: 'secArm' };

export const MOUNT_NAME: Record<MountKind, string> = {
  damper: 'The coilover’s lower end', pushrod: 'The pushrod’s lower end', second: 'The second spring / damper’s lower end', bar: 'The drop link', brake: 'The brake',
};

const PART_NAME: Partial<Record<ComponentId, string>> = {
  lca: 'the lower arm', uca: 'the upper arm', upright: 'the upright', spring: 'the rocker', chassis: 'the chassis',
};

/** The corners sharing a design (its root's). */
const cornersOf = (d: DesignState, root: CornerId) => CORNER_IDS.filter((id) => rootOf(id, d.links) === root);

/** The parts a design has (as the node view shows them). */
function presentParts(d: DesignState, root: CornerId): ComponentId[] {
  const g = resolvedCorner(d, root).geom;
  const defs = componentDefs(g.damperArm, g.kind ?? 'doubleWishbone', g.springLayout ?? 'coilover', g.pushrodOn ?? 'lca', g.steerMechanism ?? 'rack', !!g.steeredAxle, g.second);
  return (Object.keys(defs) as ComponentId[]).filter((id) => !defs[id].absent && (defs[id].points.length > 0 || id === 'wheel' || id === 'upright'));
}

/** Where each mount may go in this design (none: it can't be moved by wiring). */
export function mountChoices(d: DesignState, root: CornerId): Record<MountKind, ComponentId[]> {
  const g = resolvedCorner(d, root).geom;
  const kind = g.kind ?? 'doubleWishbone';
  const rocker = (g.springLayout ?? 'coilover') === 'rocker' && rockerAllowed(kind);
  const present = presentParts(d, root);
  // (The arm choices the Spring panel offers: all three on a double wishbone; a single arm has no upper arm.)
  const arms: ComponentId[] = kind === 'doubleWishbone' ? ['lca', 'uca', 'upright'] : kind === 'singleArm' ? ['lca', 'upright'] : [];
  return {
    damper: rocker ? [] : arms,
    // (A multilink's pushrod is always on its upright.)
    pushrod: rocker ? arms : [],
    second: secondOf(g) && kind !== 'custom' ? secondArms(g).map((a) => a.id as ComponentId) : [],
    bar: [...(['lca', 'uca', 'upright'] as ComponentId[]).filter((p) => present.includes(p)), ...(rocker ? ['spring' as ComponentId] : [])],
    brake: ['upright', 'chassis'],
  };
}

/** The part a mount is on now. */
export function mountOn(d: DesignState, root: CornerId, mount: MountKind): ComponentId {
  const g = resolvedCorner(d, root).geom;
  const kind = g.kind ?? 'doubleWishbone';
  if (mount === 'damper') return kind === 'singleArm' && g.damperArm === 'uca' ? 'lca' : g.damperArm;
  if (mount === 'second') return secondArm(g) as ComponentId;
  if (mount === 'pushrod') return kind === 'multilink' ? 'upright' : kind === 'singleArm' && g.pushrodOn === 'uca' ? 'lca' : g.pushrodOn ?? 'lca';
  if (mount === 'bar') {
    const on = d.shared[isFront(root) ? 'front' : 'rear'].dropLinkOn ?? 'lca';
    const part: ComponentId = on === 'rocker' ? 'spring' : on;
    return mountChoices(d, root).bar.includes(part) ? part : 'upright';
  }
  return cornersOf(d, root).some((id) => d.settings[id].brake === 'outboard') ? 'upright' : 'chassis';
}

/** The corners of a design that have a brake to move (none, or one on the driveline, stays as it is). */
export const brakeCornersOf = (d: DesignState, root: CornerId) =>
  cornersOf(d, root).filter((id) => d.settings[id].brake === 'outboard' || d.settings[id].brake === 'inboard');

/** The mount a socket is (`pt-dmpArm` on a part; `in-bar` / `in-brake` on a part, `bar` / `brake` on the From the car node). */
const mountOfRow = (row: string): MountKind | null =>
  row === 'pt-dmpArm' ? 'damper' : row === 'pt-prArm' ? 'pushrod' : row === 'pt-secArm' ? 'second' : row === 'in-bar' || row === 'bar' ? 'bar' : row === 'in-brake' || row === 'brake' ? 'brake' : null;

export type MountOp = { op: 'mount'; corner: CornerId; mount: MountKind; on: ComponentId };
/** C4: the corner made a custom linkage that moves as it does now, then `then` done in it. */
export type ToCustomOp = { op: 'toCustom'; corner: CornerId; then: LinkageOp };
/** A wire that can't be drawn, and (C4) what's offered instead. */
export type Refusal = { refused: string; offer?: ToCustomOp };

/**
 * C4: the body of the corner's custom twin (C2) a part is (null: none — the tie rod and a multilink's links are rods,
 * the wheel is on the knuckle).
 */
export function twinBody(d: DesignState, root: CornerId, part: ComponentId): string | null {
  const g = resolvedCorner(d, root).geom;
  const c = customOf(toGeometry(g));
  if ('refused' in c) return null;
  const ids = ['chassis', 'rack', 'upright', ...c.bodies.map((b) => b.id)];
  const body = part === 'spring' ? (g.kind === 'macpherson' ? 'strut' : 'rocker') : part;
  return ids.includes(body) ? body : null;
}

const typeName = (d: DesignState, root: CornerId) => SUSPENSION_LABELS[resolvedCorner(d, root).geom.kind ?? 'doubleWishbone'].replace(/\s*\(.*$/, '');

/** C4: two parts wired together beyond the type: offered as a rod joining them in a custom linkage. */
export function joinBeyond(d: DesignState, root: CornerId, a: ComponentId, b: ComponentId): Refusal {
  const kind = resolvedCorner(d, root).geom.kind ?? 'doubleWishbone';
  const no = customRefusal(kind);
  if (no) return { refused: no };
  const ba = twinBody(d, root, a), bb = twinBody(d, root, b);
  const name = (p: ComponentId) => PART_NAME[p] ?? (p === 'tieRod' ? 'the tie rod' : p === 'wheel' ? 'the wheel' : p === 'rack' ? 'the steering' : `the ${p}`);
  if (!ba || !bb) return { refused: `${(!ba ? name(a) : name(b)).replace(/^t/, 'T')} is a rod or rides on another part here, so it can’t take a joint of its own.` };
  if (ba === bb) return { refused: 'A joint joins two different parts.' };
  if ((ba === 'chassis' || ba === 'rack') && (bb === 'chassis' || bb === 'rack')) return { refused: 'The frame and the steering don’t move against each other.' };
  return {
    refused: `A joint between ${name(a)} and ${name(b)} is beyond a ${typeName(d, root).toLowerCase()}.`,
    offer: { op: 'toCustom', corner: root, then: { op: 'linkJoin', corner: root, a: ba, b: bb } },
  };
}

/**
 * What a wire drawn inside a corner design does, or why it can't be drawn: a part's spare coilover or pushrod socket
 * to the spring's, or the From the car node's Axle bar or Brake to a part's. Anything else inside a corner is refused.
 */
export function mountWire(from: { node: string; row: string }, to: { node: string; row: string }, d: DesignState | undefined, root: CornerId): MountOp | Refusal {
  const part = (node: string) => (node.startsWith('part-') ? node.slice(5) as ComponentId : null);
  const fromPart = part(from.node), toPart = part(to.node);
  const mount = mountOfRow(to.row);
  let on: ComponentId | null = null;
  if (mount && fromPart && toPart === 'spring' && from.row === to.row && (mount === 'damper' || mount === 'pushrod')) on = fromPart;
  else if (mount === 'second' && fromPart && toPart === 'second' && from.row === to.row) on = fromPart;
  else if (mount && from.node === 'in' && toPart && to.row === `in-${from.row}` && (mount === 'bar' || mount === 'brake')) on = toPart;
  // (C4: two parts' New joint sockets: beyond the type.)
  if (from.row === 'join' && to.row === 'join' && fromPart && toPart && d) return joinBeyond(d, root, fromPart, toPart);
  if (!mount || !on) {
    return { refused: 'Inside a corner, a wire moves a mount: from another part’s socket to the coilover’s or pushrod’s lower end, or From the car’s Axle bar or Brake to the part it goes on.' };
  }
  if (d) {
    const choices = mountChoices(d, root)[mount];
    if (!choices.includes(on)) return { refused: `${MOUNT_NAME[mount]} can’t go on ${PART_NAME[on] ?? on} in a ${typeName(d, root).toLowerCase()}.` };
    if (mount === 'brake' && !brakeCornersOf(d, root).length) {
      return { refused: cornersOf(d, root).some((id) => d.settings[id].brake === 'driveline')
        ? 'This brake is on the driveline (before the differential): choose at the wheel or inboard in the Vehicle panel first.'
        : 'This corner has no brake: wire one to it on the car’s level first.' };
    }
  }
  return { op: 'mount', corner: root, mount, on };
}

/** How a mount on a part is stored. */
export const armOf = (on: ComponentId): ArmChoice => (on === 'uca' ? 'uca' : on === 'upright' ? 'upright' : 'lca');

/** The notice after a mount moved (the point where it was: it may sit off the new part). */
export function movedNotice(mount: MountKind, on: ComponentId, corners: CornerId[]): string {
  const where = PART_NAME[on] ?? on;
  if (mount === 'brake') return on === 'upright' ? `The brake is now at the wheel, on the upright (${corners.join(', ')}).` : `The brake is now inboard, on the chassis (${corners.join(', ')}).`;
  return `${MOUNT_NAME[mount]} is now on ${where}, its point where it was: it may sit off ${where}, so check it there.`;
}
