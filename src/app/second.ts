/**
 * Round 38, step 6: a second spring, damper or both at a corner, beside its coilover, on its own mounts
 * (FL_Dmp2_Chs on the frame, FL_Dmp2_Arm on an arm, the upright or the axle). It is part of the corner's design:
 * linked corners share it. Its values are kept as set (no preload fit): the corner's own spring carries the rest.
 */
import type { EditableGeometry, Field, PointKey } from './store';
import { formatValue, type Quantity } from '../core/units/units';
import { vec3, type Vec3 } from '../core/math/vec3';
import { isBeam, type SuspensionKind } from '../core/suspension/doubleWishbone';
import type { SecondUnit } from '../core/suspension/doubleWishbone';

export const SECOND_POINTS = ['secChassis', 'secArm'] as const;
export const SECOND_KEYS = ['rate', 'freeLength', 'bump', 'rebound'] as const;
export type SecondKey = (typeof SECOND_KEYS)[number];
export const SECOND_META: Record<SecondKey, { label: string; quantity: Quantity; unit: string; of: 'spring' | 'damper' }> = {
  rate: { label: 'Second spring rate', quantity: 'rate', unit: 'N/mm', of: 'spring' },
  freeLength: { label: 'Second spring free length', quantity: 'length', unit: 'mm', of: 'spring' },
  bump: { label: 'Second damping, bump (compression)', quantity: 'damping', unit: 'N·s/m', of: 'damper' },
  rebound: { label: 'Second damping, rebound (extension)', quantity: 'damping', unit: 'N·s/m', of: 'damper' },
};

/** What the second unit is. */
export type SecondWhat = 'spring' | 'damper' | 'coilover';
export const SECOND_WHAT: Record<SecondWhat, string> = { spring: 'Spring', damper: 'Damper', coilover: 'Spring and damper' };

/** `arm`: what its lower end is on (an arm, 'upright', or a custom linkage's body). Values of a part it hasn't are kept. */
export interface EditableSecond extends Record<SecondKey, Field> { what: SecondWhat; arm: string }

export const hasSpring = (u: Pick<EditableSecond, 'what'>) => u.what !== 'damper';
export const hasDamper = (u: Pick<EditableSecond, 'what'>) => u.what !== 'spring';
/** The fields a second unit uses. */
export const secondKeys = (u: Pick<EditableSecond, 'what'>): SecondKey[] => SECOND_KEYS.filter((k) => (SECOND_META[k].of === 'spring' ? hasSpring(u) : hasDamper(u)));

type Of = Pick<EditableGeometry, 'kind' | 'custom' | 'second'>;
/** A corner without suspension has nothing to hold a second spring. */
export const secondAllowed = (kind: SuspensionKind | undefined) => kind !== 'rigid';
/** The corner's second unit (none without suspension; its values are kept for another type). */
export const secondOf = (g: Of): EditableSecond | null => (g.second && secondAllowed(g.kind) ? g.second : null);

/** Where its lower end may go, first the usual one. */
export function secondArms(g: Of): { id: string; label: string }[] {
  const kind = g.kind ?? 'doubleWishbone';
  if (kind === 'rigid') return [];
  if (kind === 'custom') return [{ id: 'upright', label: 'Knuckle' }, ...(g.custom?.bodies ?? []).filter((b) => b.id !== 'upright').map((b) => ({ id: b.id, label: b.name }))];
  if (isBeam(kind)) return [{ id: 'upright', label: 'Axle' }];
  if (kind === 'twistBeam') return [{ id: 'upright', label: 'Trailing arm' }];
  if (kind === 'multilink') return [{ id: 'upright', label: 'Upright' }];
  if (kind === 'singleArm') return [{ id: 'lca', label: 'Arm' }, { id: 'upright', label: 'Knuckle' }];
  if (kind === 'macpherson') return [{ id: 'lca', label: 'Lower arm' }, { id: 'upright', label: 'Upright' }];
  return [{ id: 'lca', label: 'Lower arm' }, { id: 'uca', label: 'Upper arm' }, { id: 'upright', label: 'Upright' }];
}
/** What its lower end is on now (one the type doesn't have: its usual one). */
export function secondArm(g: Of): string {
  const arms = secondArms(g), on = g.second?.arm;
  return arms.some((a) => a.id === on) ? on! : arms[0]?.id ?? 'upright';
}

const field = (value: number, quantity: Quantity = 'length'): Field => ({ text: formatValue(value, quantity), value });
const at = (g: Pick<EditableGeometry, 'points'>, k: PointKey) => vec3(g.points[k][0].value, g.points[k][1].value, g.points[k][2].value);

/** Where a new one goes: beside the coilover, 85 mm behind it; where there is no coilover on an arm, upright above the arm or axle. */
export function secondDefaults(g: Pick<EditableGeometry, 'points' | 'kind' | 'custom' | 'springLayout' | 'damperArm'>): { chassis: Vec3; armPoint: Vec3; arm: string } {
  const kind = g.kind ?? 'doubleWishbone';
  const above = (p: Vec3, arm: string) => ({ armPoint: p, chassis: vec3(p.x - 40, p.y + 300, p.z), arm });
  const lower = () => {
    const f = at(g, 'lcaFwd'), a = at(g, 'lcaAft'), o = at(g, 'lcaOut'), t = 0.6;
    return above(vec3((f.x + a.x) / 2 + t * (o.x - (f.x + a.x) / 2), (f.y + a.y) / 2 + t * (o.y - (f.y + a.y) / 2) + 20, (f.z + a.z) / 2 + t * (o.z - (f.z + a.z) / 2)), 'lca');
  };
  if (kind === 'beamLeaf') { const o = at(g, 'lcaOut'); return above(vec3(o.x, o.y + 40, o.z), 'upright'); }
  if (kind === 'macpherson') return lower();
  const rocker = g.springLayout === 'rocker' && (kind === 'doubleWishbone' || kind === 'singleArm' || kind === 'multilink');
  if (rocker) {
    if (kind !== 'multilink') return lower();
    const p = at(g, 'prArm');
    return above(vec3(p.x, p.y, p.z - 85), 'upright');
  }
  const c = at(g, 'dmpChassis'), a = at(g, 'dmpArm');
  const on = kind === 'custom' ? g.custom?.damperBody ?? 'upright' : kind === 'doubleWishbone' || kind === 'singleArm' ? (kind === 'singleArm' && g.damperArm === 'uca' ? 'lca' : g.damperArm) : 'upright';
  return { chassis: vec3(c.x, c.y, c.z - 85), armPoint: vec3(a.x, a.y, a.z - 85), arm: on };
}

/**
 * A second unit added: at `secondDefaults`, 30 % of the corner's own rate and damping, its spring just touching at ride
 * height (so the car stands as it did, and it helps from there up).
 */
export function newSecond(g: EditableGeometry, what: SecondWhat, main: { rate: number; bump: number; rebound: number }): EditableGeometry {
  const d = secondDefaults(g);
  const length = Math.hypot(d.chassis.x - d.armPoint.x, d.chassis.y - d.armPoint.y, d.chassis.z - d.armPoint.z);
  const round = (v: number, step: number) => Math.max(step, Math.round(v / step) * step);
  const f3 = (v: Vec3): [Field, Field, Field] => [field(v.x), field(v.y), field(v.z)];
  return {
    ...g,
    points: { ...g.points, secChassis: f3(d.chassis), secArm: f3(d.armPoint) },
    second: {
      what, arm: d.arm,
      rate: field(round(0.3 * main.rate, 1), 'rate'), freeLength: field(Math.round(length * 10) / 10),
      bump: field(round(0.3 * main.bump, 10), 'damping'), rebound: field(round(0.3 * main.rebound, 10), 'damping'),
    },
  };
}

/** As the engine reads it. `mainRate`: the corner's own spring's rate (how a load is shared, for the parts' strength). */
export function secondGeometry(g: EditableGeometry, mainRate?: number): SecondUnit | undefined {
  const u = secondOf(g);
  if (!u) return undefined;
  return {
    chassis: at(g, 'secChassis'), armPoint: at(g, 'secArm'), arm: secondArm(g),
    ...(hasSpring(u) ? { springRate: u.rate.value, freeLength: u.freeLength.value } : {}),
    ...(hasDamper(u) ? { damping: { bump: u.bump.value, rebound: u.rebound.value } } : {}),
    ...(mainRate !== undefined ? { mainRate } : {}),
  };
}
