/** The car's values (mass, bias, split…) as rows, wherever their subject is. */
import { useApp, VEHICLE_META, type VehicleKey } from '../store';
import { FieldRows } from './FieldRows';

export function VehicleRows({ keys }: { keys: readonly VehicleKey[] }) {
  const vehicle = useApp((s) => s.vehicle);
  const setVehicleField = useApp((s) => s.setVehicleField);
  return (
    <FieldRows rows={keys.map((k) => ({
      label: VEHICLE_META[k].label, field: vehicle[k], unit: VEHICLE_META[k].unit, hint: VEHICLE_META[k].hint,
      onCommit: (t: string) => setVehicleField(k, t), lockKey: `vehicle.${k}`,
    }))} />
  );
}
