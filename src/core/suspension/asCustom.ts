/**
 * Round 28, C2: a corner type as a custom linkage that moves exactly as it does — the same bodies and joints the
 * solver builds for that type (docs/MATH.md § L1), written as the custom linkage's bodies and joints, so a rewire the
 * type can't do (C4) can start from it without changing the corner.
 *
 *   double wishbone   two arms on hinges, a ball joint each to the knuckle
 *   MacPherson strut  the lower arm on a hinge, a ball joint to the knuckle; the strut rod on a ball joint at the top
 *                     mount, sliding in the knuckle's tube (the strut's axis through the top mount, as the solver's)
 *   multilink         four rods from the frame to the knuckle
 *   single arm        the arm on a hinge, the knuckle on a kingpin hinge on it
 *
 * and the tie rod a rod from the steering. A rocker layout's rocker is a body on a hinge, the pushrod a rod to it, and
 * the coilover's lower end on it. A solid axle, a twist beam (each joins or fixes more than one corner's motion) and no
 * suspension (no travel: a custom linkage needs exactly one free motion) can't be one.
 */
import type { Vec3 } from '../math/vec3';
import { multiLinks, isBeam, type DoubleWishboneGeometry, type SuspensionKind } from './doubleWishbone';
import type { CustomJoint, CustomLinkage } from './customLinkage';

/** Why a type can't be a custom linkage (null: it can). */
export function customRefusal(kind: SuspensionKind): string | null {
  if (kind === 'custom') return null;
  if (isBeam(kind)) return 'A solid axle joins its two wheels, so it can’t be one corner’s custom linkage.';
  if (kind === 'twistBeam') return 'A twist beam joins its two arms, so it can’t be one corner’s custom linkage.';
  if (kind === 'rigid') return 'No suspension has no travel, and a custom linkage needs exactly one free motion.';
  return null;
}

/** The corner's geometry as a custom linkage that moves as it does (or why it can't be one). */
export function customOf(g: DoubleWishboneGeometry): CustomLinkage | { refused: string } {
  const kind = g.kind ?? 'doubleWishbone';
  if (kind === 'custom' && g.custom) return g.custom;
  const no = customRefusal(kind);
  if (no) return { refused: no };
  const bodies: CustomLinkage['bodies'] = [];
  const joints: CustomJoint[] = [];
  let n = 0;
  const join = (kindJ: CustomJoint['kind'], name: string, a: string, b: string, p: Vec3, q?: Vec3) =>
    joints.push({ id: `j${++n}`, kind: kindJ, name, a, b, p, ...(q ? { q } : {}) });
  if (kind === 'doubleWishbone') {
    bodies.push({ id: 'uca', name: 'Upper arm' }, { id: 'lca', name: 'Lower arm' });
    join('hinge', 'Upper arm pivot', 'chassis', 'uca', g.uca.fwd, g.uca.aft);
    join('hinge', 'Lower arm pivot', 'chassis', 'lca', g.lca.fwd, g.lca.aft);
    join('ball', 'Upper ball joint', 'uca', 'upright', g.uca.out);
    join('ball', 'Lower ball joint', 'lca', 'upright', g.lca.out);
  } else if (kind === 'macpherson') {
    if (!g.damper) return { refused: 'This strut has no top mount.' };
    bodies.push({ id: 'lca', name: 'Lower arm' }, { id: 'strut', name: 'Strut rod' });
    join('hinge', 'Lower arm pivot', 'chassis', 'lca', g.lca.fwd, g.lca.aft);
    join('ball', 'Lower ball joint', 'lca', 'upright', g.lca.out);
    join('ball', 'Strut top mount', 'chassis', 'strut', g.damper.chassis);
    join('slider', 'Strut tube', 'strut', 'upright', g.damper.chassis, g.damper.armPoint);
  } else if (kind === 'singleArm') {
    bodies.push({ id: 'lca', name: 'Arm' });
    join('hinge', 'Arm pivot', 'chassis', 'lca', g.lca.fwd, g.lca.aft);
    join('hinge', 'Kingpin', 'lca', 'upright', g.lca.out, g.uca.out);
  } else {
    for (const l of multiLinks(g)) join('rod', `${l.name[0]!.toUpperCase()}${l.name.slice(1)} link`, 'chassis', 'upright', l.chassis, l.upright);
  }
  join('rod', 'Tie rod', 'rack', 'upright', g.tieRod.inner, g.tieRod.outer);
  // The coilover's lower end: on the body it's on (the rocker on a rocker layout).
  let damperBody = 'upright';
  if (g.rocker) {
    const r = g.rocker;
    // (The solver's: the pushrod on a body this type has, else the upright.)
    const has = (b: string) => b === 'upright' || bodies.some((x) => x.id === b);
    const on = r.pushrodBody !== 'rocker' && has(r.pushrodBody) ? r.pushrodBody : 'upright';
    bodies.push({ id: 'rocker', name: 'Rocker' });
    join('hinge', 'Rocker pivot', 'chassis', 'rocker', r.pivot1, r.pivot2);
    join('rod', 'Pushrod', on, 'rocker', r.pushrodLower, r.pushrodUpper);
    damperBody = 'rocker';
  } else if (g.damper && kind !== 'macpherson' && (g.damper.arm === 'uca' || g.damper.arm === 'lca') && bodies.some((b) => b.id === g.damper!.arm)) {
    damperBody = g.damper.arm;
  }
  return { bodies, joints, damperBody };
}
