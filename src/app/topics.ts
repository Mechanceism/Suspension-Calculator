/** Round 38, step 3: the topics of the Design tab's inputs (one shown at a time: panels/Topics.tsx), and which holds what. */
export type CornerTopic = 'inspector' | 'corner' | 'hardpoints' | 'spring' | 'damper' | 'steering' | 'tire' | 'strength' | 'locks';
export type VehicleTopic = 'keydims' | 'inspector' | 'vehicle' | 'grip' | 'aero' | 'ride' | 'powertrain' | 'steering' | 'brakes' | 'shared' | 'strength' | 'tow' | 'shimmy' | 'locks';

/** One corner's topics with inputs, by title. */
export const CORNER_TOPIC: Record<string, CornerTopic> = {
  Corner: 'corner', Hardpoints: 'hardpoints', 'Spring & load': 'spring', 'Damper & bump stop': 'damper', Steering: 'steering', Tire: 'tire',
};
/** The whole car's. */
export const VEHICLE_TOPIC: Record<string, VehicleTopic> = {
  Vehicle: 'vehicle', 'Tire grip model': 'grip', Aerodynamics: 'aero', 'Static ride height': 'ride', Powertrain: 'powertrain', Steering: 'steering',
  'Brake system': 'brakes', 'Shared components (per axle)': 'shared', Towing: 'tow', 'Shimmy / death wobble': 'shimmy',
};
/** Where a locked whole-car value is. */
export const topicOfLock = (key: string): VehicleTopic => (key.startsWith('shared.') ? 'shared' : key.startsWith('steer.') ? 'steering' : /\.dim\.|groundClearance/.test(key) ? 'keydims' : 'vehicle');
