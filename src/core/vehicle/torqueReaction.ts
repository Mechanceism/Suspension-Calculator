/**
 * Engine torque reaction (round 31, R1): what turning a driveshaft does to the car.
 *
 * A lengthwise driveshaft carries the axle's wheel torque ÷ its final-drive ratio about the car's length. At its far
 * end the differential takes that torque: on a solid (live) axle the differential is in the housing, so the shaft
 * turns the whole axle about the car's length, and at its near end the motor's mounts take the opposite torque into
 * the frame. The pair is internal to the car (the tires as a whole carry no more moment), but between the axle and the
 * body it goes through the springs, and so it moves load from one wheel of the axle to the other: with the engine
 * turning clockwise seen from the front (most engines), the right rear gets lighter and the left rear heavier, and
 * the body leans the other way. A differential on the frame (independent suspension, a transaxle), a hub motor and a
 * crosswise motor beside the axle it drives turn nothing about the car's length on a rigid body.
 *
 * Signs: the moment is about the car's forward axis (+Z), positive lifting its left side (+X toward +Y). A clockwise
 * shaft seen from the front spins about −Z, so it gives what it drives −(shaft torque) about Z.
 */

/** Which way the shaft spins, seen from in front of the car looking back at it. */
export type ShaftSpin = 'cw' | 'ccw';

/** An axle's driveshaft (absent: no lengthwise shaft reaches it). */
export interface AxleShaft {
  /** The axle's final-drive (ring and pinion) ratio, > 0. */
  finalDrive: number;
  spin: ShaftSpin;
  /** The half of the frame the motor sits in (the shaft's near end): round 31, R2 (frame twist). */
  from: 'front' | 'rear';
  /** The differential in a solid axle's housing (`axle`: the shaft turns the housing) or on the frame (`frame`). */
  on: 'axle' | 'frame';
}

export interface TorqueReaction { front?: AxleShaft; rear?: AxleShaft }

/** +1 when the shaft spins about +Z (counter-clockwise seen from the front), −1 clockwise. */
export const spinSign = (s: ShaftSpin): 1 | -1 => (s === 'ccw' ? 1 : -1);

/** The shaft's torque (N·m) for the axle's wheel torque (N·m: the sum of its wheels' drive force × radius). */
export const shaftTorque = (shaft: AxleShaft, wheelTorque: number) => wheelTorque / Math.max(shaft.finalDrive, 1e-3);

/** The moment the shaft puts on what it drives, about the car's forward axis (N·m, + lifts the left side). */
export const shaftMoment = (shaft: AxleShaft, wheelTorque: number) => spinSign(shaft.spin) * shaftTorque(shaft, wheelTorque);

/**
 * The force couple on a solid axle's wheel centers (N, along the body's up; + on the left wheel, − on the right) that
 * gives the moment `moment` (N·m) with the wheel centers `track` (m) apart.
 */
export const coupleForce = (moment: number, track: number) => (track > 1e-6 ? moment / track : 0);
