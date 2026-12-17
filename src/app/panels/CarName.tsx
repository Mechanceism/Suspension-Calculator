/**
 * Round 15, Q5: a car compared as the lists and tables show it — its color mark, its number badge (①②③: its column,
 * so the cars are told apart without color) and its name.
 */
import type { ComparedCar } from '../snapshots';

/** A car's color mark (beside its name in the lists and tables, as in the 3D views). */
export const Swatch = ({ color }: { color: string }) => <i className="car-swatch" style={{ background: color }} />;

/** A car's number badge. */
export const CarBadge = ({ car }: { car: Pick<ComparedCar, 'badge' | 'num'> }) => <span className="car-badge" aria-label={`car ${car.num}`}>{car.badge}</span>;

/** A car's color mark, number badge and name (`name` in place of its label, e.g. a snapshot's full name). */
export function CarName({ car, name, bold }: { car: Pick<ComparedCar, 'color' | 'badge' | 'num' | 'label'>; name?: string; bold?: boolean }) {
  const text = name ?? car.label;
  return <><Swatch color={car.color} /><CarBadge car={car} />{bold ? <b>{text}</b> : text}</>;
}
