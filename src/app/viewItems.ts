/** What the 3D views can draw or hide (the View menu's lists; the search's too). */
import type { VisKey, ComponentId } from './store';
import { COLORS } from './viewport/Scene';

/** The parts of a corner. */
export const SHOWN_PARTS: { key: VisKey; label: string; color: string; select: ComponentId }[] = [
  { key: 'chassis', label: 'Chassis pivots, frame & rack', color: COLORS.chassis, select: 'chassis' },
  { key: 'uca', label: 'Upper control arm (UCA)', color: COLORS.uca, select: 'uca' },
  { key: 'lca', label: 'Lower control arm (LCA)', color: COLORS.lca, select: 'lca' },
  { key: 'upright', label: 'Upright / knuckle', color: COLORS.upright, select: 'upright' },
  { key: 'tieRod', label: 'Tie rod', color: COLORS.tieRod, select: 'tieRod' },
  { key: 'spring', label: 'Coilover (spring/damper)', color: COLORS.spring, select: 'spring' },
  { key: 'wheel', label: 'Wheel & tire', color: COLORS.wheel, select: 'wheel' },
];

/** Marks and helpers drawn with them. */
export const SHOWN_MARKS: { key: VisKey; label: string; color: string }[] = [
  { key: 'patch', label: 'Contact patch (loaded)', color: COLORS.patch },
  { key: 'steeringAxis', label: 'Steering axis', color: COLORS.steering },
  { key: 'icConstruction', label: 'Front-view IC lines', color: COLORS.ic },
  { key: 'rollCenter', label: 'Roll center', color: COLORS.rc },
  { key: 'ackermann', label: 'Ackermann lines (Vehicle view; drag to move the tie-rod joints)', color: COLORS.steering },
  { key: 'cg', label: 'CG, sprung (Vehicle view)', color: '#ffffff' },
  { key: 'arb', label: 'Anti-roll bar links (Vehicle view)', color: '#c77dff' },
  { key: 'strength', label: 'Part strength (Corner view: each part’s weakest way, as the tire force that breaks it; red under 3×)', color: '#ff4d4d' },
  { key: 'ground', label: 'Ground plane', color: COLORS.ground },
  { key: 'datum', label: 'Origin axes', color: '#ffffff' },
  { key: 'labels', label: 'Labels (point and marker names; each shows only with its item)', color: '#ffffff' },
  { key: 'dimensions', label: 'Held dimensions', color: '#ffd60a' },
];
