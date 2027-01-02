/**
 * The car profiles' numbers (File → New from car profile; round 47, B10: the default car is the FSAE one, unlocked).
 * Data only: the design is built from a profile in profileDesign.ts, the store's (carProfiles.ts adds the locks).
 */
import {
  SAMPLE_LAYOUTS, SAMPLE_MACPHERSON, SAMPLE_MULTILINK, SAMPLE_BEAM4, SAMPLE_TWIST_BEAM, SAMPLE_LEAF, SAMPLE_TRAILING_ARM,
} from '../examples/sampleLayouts';
import type { AxleTune } from '../core/suspension/tune';
import type { DoubleWishboneGeometry } from '../core/suspension/doubleWishbone';
import type { CornerSettings, BrakeKey, FadeKey, BrakeMoreKey, MFKey } from './store';

/** One axle of a profile. */
export interface AxleSpec {
  /** Base layout and the half track to put its wheel center at (mm). */
  layout: DoubleWishboneGeometry;
  halfTrack: number;
  /** Tire: outer diameter, section width, rim diameter (mm), tire size text, set pressure (kPa). */
  tire: { diameter: number; width: number; rim: number; text: string; pressure: number };
  unsprung: number;
  /** Ride frequency (Hz) for the spring, damping ratio (bump; rebound = 1.6 ×). */
  rideHz: number;
  zeta: number;
  camber: number;
  /** Round 47, B11: static toe (°, + in; absent 0): a road car's rear toe-in for stability. */
  toe?: number;
  /** Round 47: the axle's geometry tuned after scaling (caster, trail, anti-dive / anti-squat, pivot heights). */
  tune?: AxleTune;
}

export interface CarProfileSpec {
  id: string;
  label: string;
  hint: string;
  front: AxleSpec;
  rear: AxleSpec;
  mass: number;
  /** CG height above the ground and front weight share (0–1). */
  cgHeight: number;
  frontShare: number;
  wheelbase: number;
  brakeBias: number;
  driveSplit: number;
  /** Driven / braked axles. */
  drive: 'front' | 'rear' | 'all';
  brakes: 'all' | 'rear';
  /** The rear brake is before the differential: one transaxle brake for the axle (a riding mower's). */
  rearDriveline?: boolean;
  abs: boolean;
  diff: CornerSettings['diff'];
  /** Body inertias, kg·m²: roll, pitch, yaw. */
  inertia: [number, number, number];
  droop: number;
  bump: number;
  /**
   * Rack travel per steering-wheel turn (mm/rev) and its limit (mm). Round 47, B11: the travel per turn set for the class's
   * overall ratio (a compact car about 15:1, a kart about 3:1; MATH § The preset cars' parts).
   */
  rack: [number, number];
  /** Anti-roll bars at the wheel, N/mm (0 = none). */
  bars: [number, number];
  /**
   * Powertrain (F5), one gear — peak torque (N·m) @ rpm, peak power (kW) @ rpm, redline (electric: most rpm), idle,
   * clutch (rpm; gas only), overall ratio, efficiency (%). Gas unless `electric`.
   */
  engine: { torque: number; torqueRpm: number; power: number; powerRpm: number; redline: number; idle: number; clutch: number; ratio: number; efficiency: number; electric?: boolean;
    /** Round 31: how its shaft lies (absent: automatic). A kart's chain drive: crosswise, beside the axle (no driveshaft to push back). */
    shaft?: 'lengthwise' | 'crosswise';
    /** Round 47, B11: which half of the car the engine sits in (absent: automatic, the front for a lengthwise shaft). Mid-engined cars sit in the rear half. */
    sits?: 'front' | 'rear' };
  /** Aerodynamics on, generic values: drag area and downforce areas front / rear (m²). */
  aero?: { CdA: number; downF: number; downR: number };
  /** Towing: the hitch's rated tongue load (kg; the trailer itself stays off). */
  hitchRating?: number;
  /**
   * Round 21: the steering system — power steering (W; 0: none, the front corners' *Power steering* unticked) and the
   * return-to-center check's speed (km/h) and turn (g), within what the car does. Estimates for the class: ATV / UTV
   * electric kits are sold at 220–600 W; a small car's column assist is about 400 W; a big car's rack motor or
   * hydraulic pump about a kilowatt. Race cars without it: none.
   *
   * Round 47, B11/B12, `damper` and `freePlay`: the steering's damper at the wheels (N·m·s/rad: a power-steered rack's fluid or motor about 80, an
   * unassisted rack 20, a truck's steering damper more) and its free play when worn (° at the wheels: the roadworthy
   * limit at the steering wheel's rim, 13 mm on a 380 mm wheel for a rack, 75 mm for a steering box, over the ratio).
   */
  steering: { assist: number; returnKmh: number; returnG: number; damper?: number; freePlay?: number };
  /**
   * Round 47, B11: the class's own brakes — pedal, booster, master cylinder, calipers, pads, rotors (effective radius:
   * half the rotor less half the pad), their mass and cooling, the pads' fade — (absent: each field's starting value).
   * Used when the brake hydraulics are on (Vehicle → Brakes) and by the brake ladder; MATH § *The preset cars' parts*.
   */
  brakeParts?: Partial<Record<BrakeKey | FadeKey | BrakeMoreKey, number>> & { drumF?: boolean; drumR?: boolean };
  /**
   * Round 47, B11: the class's tires — the grip model's coefficients (peak μ, cornering stiffness, load sensitivity…),
   * the rolling resistance, the relaxation length (mm) and the vertical damping (N·s/m) — (absent: the fields' starting values).
   */
  tireParts?: { grip?: Partial<Record<MFKey, number>>; rolling?: number; relaxation?: number; damping?: number };
  /** Round 47, B11: the frame's twist stiffness between the axles (N·m/°; absent or 0: rigid). */
  frameTwist?: number;
  /** Round 47, B11: the driver's hip point, behind the front axle and above the ground (mm; absent: at the CG). */
  seat?: { behindFront: number; height: number };
}

const FSAE_TIRE = { diameter: 457, width: 190, rim: 254, text: '18x7.5-10', pressure: 83 };

/**
 * Round 47: each axle's `tune` brings the class's usual characteristics (measured with the app's own, MATH § *The preset
 * cars' characteristics*): caster and trail on every steered front, anti-dive and anti-squat where the class has them,
 * the roll centres of the struts and the multilink off the ground, and the bump steer the caster brought taken out.
 */
export const CAR_PROFILES: CarProfileSpec[] = [
  {
    id: 'road', label: 'Road car (front-drive hatchback)',
    hint: 'MacPherson struts in front, a multilink rear, 205/55 R16 tires, 1300 kg with 61 % on the front, front-wheel drive with ABS.',
    front: { layout: SAMPLE_MACPHERSON, halfTrack: 760, tire: { diameter: 632, width: 205, rim: 406.4, text: '205/55R16', pressure: 230 }, unsprung: 40, rideHz: 1.3, zeta: 0.3, camber: -0.5 , tune: { caster: 2.19, trail: -2.6, lcaIn: 22, tieIn: -5.5 } },
    rear: { layout: SAMPLE_MULTILINK, halfTrack: 750, tire: { diameter: 632, width: 205, rim: 406.4, text: '205/55R16', pressure: 220 }, unsprung: 35, rideHz: 1.5, zeta: 0.3, camber: -1.2, toe: 0.1, tune: { lcaIn: 19.6, tieIn: 16.8 } },
    mass: 1300, cgHeight: 540, frontShare: 0.61, wheelbase: 2600, brakeBias: 0.7, driveSplit: 1, drive: 'front', brakes: 'all', abs: true, diff: 'open',
    steering: { assist: 400, returnKmh: 80, returnG: 0.4, damper: 80, freePlay: 0.26 },
    // A 1.3 t hatchback: vacuum booster, 7/8" tandem, 1 × 54 mm floating calipers on 280 mm vented rotors, 1 × 38 mm on 253 mm solid ones.
    brakeParts: { pedalRatio: 3.6, boost: 4, mcBoreF: 22.2, mcBoreR: 22.2, pistonDiaF: 54, pistonsF: 1, pistonDiaR: 38, pistonsR: 1, padMuF: 0.4, padMuR: 0.4, rotorRF: 117, rotorRR: 108, padHeight: 46, brakeRoom: 55, rotorMassF: 6.5, rotorMassR: 4.5, cooling: 30, fadeStart: 350, fadeEnd: 600, complianceF: 220, complianceR: 160 },
    // Touring tires (μ ≈ 1.0), a welded steel body; the driver's hip 1.45 m behind the front axle.
    tireParts: { grip: { pDy1: 1.0, pDx1: 1.05, pKy1: 18 }, rolling: 0.01, relaxation: 220, damping: 200 }, frameTwist: 20000, seat: { behindFront: 1450, height: 500 },
    inertia: [450, 1800, 2000], droop: 80, bump: 80, rack: [69, 75], bars: [30, 12],
    // A 1.6 l four; one gear at about second's overall ratio (≈ 100 km/h at the redline).
    engine: { torque: 160, torqueRpm: 4000, power: 90, powerRpm: 6000, redline: 6500, idle: 800, clutch: 2000, ratio: 7.5, efficiency: 90 },
  },
  {
    id: 'fsae', label: 'FSAE car',
    hint: 'Double wishbones all round, 10 in wheels (18 × 7.5-10), 300 kg with the driver, 1550 mm wheelbase, rear-wheel drive through a limited-slip differential.',
    front: { layout: SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry, halfTrack: 610, tire: FSAE_TIRE, unsprung: 12, rideHz: 3.0, zeta: 0.6, camber: -1.5 , tune: { caster: 5, tilt: -2.51, tieIn: -12.7 } },
    rear: { layout: SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry, halfTrack: 590, tire: FSAE_TIRE, unsprung: 13, rideHz: 3.2, zeta: 0.6, camber: -1 , tune: { tilt: 1.55 } },
    mass: 300, cgHeight: 280, frontShare: 0.47, wheelbase: 1550, brakeBias: 0.62, driveSplit: 0, drive: 'rear', brakes: 'all', abs: false, diff: 'lsd',
    steering: { assist: 0, returnKmh: 50, returnG: 0.6, damper: 20, freePlay: 0.65 },
    // Race pedals, no booster, 5/8" master cylinder, 2-piston opposed calipers (1" pistons) on 190 / 180 mm steel rotors, race pads.
    brakeParts: { maxPedalForce: 700, pedalRatio: 5, boost: 1, mcBoreF: 15.9, mcBoreR: 15.9, pistonDiaF: 25.4, pistonsF: 1, pistonDiaR: 25.4, pistonsR: 1, padMuF: 0.5, padMuR: 0.5, rotorRF: 80, rotorRR: 75, padHeight: 30, brakeRoom: 30, rotorMassF: 0.8, rotorMassR: 0.7, cooling: 12, fadeStart: 500, fadeEnd: 700, fadeLoss: 35, complianceF: 80, complianceR: 80, maxPedalTravel: 60 },
    // Race slicks (μ ≈ 1.5 at their light loads, losing more per load), a steel spaceframe.
    tireParts: { grip: { pDy1: 1.5, pDx1: 1.5, pKy1: 30, pCy1: 1.4, pDy2: -0.15, pDx2: -0.15 }, rolling: 0.015, relaxation: 150, damping: 100 }, frameTwist: 2000, seat: { behindFront: 1000, height: 120 },
    inertia: [35, 100, 140], droop: 30, bump: 30, rack: [110, 30], bars: [15, 10],
    // A 600 cc motorcycle engine in one gear (≈ second: ≈ 100 km/h at the redline).
    engine: { torque: 55, torqueRpm: 9500, power: 60, powerRpm: 11500, redline: 13000, idle: 1500, clutch: 5000, ratio: 11, efficiency: 88, shaft: 'crosswise', sits: 'rear' },
  },
  {
    id: 'kart', label: 'Kart',
    hint: 'No real suspension: very stiff springs stand in for the frame flex. A solid rear axle with no differential, rear brake only, 5 in wheels, 165 kg with the driver.',
    front: { layout: SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry, halfTrack: 540, tire: { diameter: 254, width: 114, rim: 127, text: '10x4.50-5', pressure: 75 }, unsprung: 3, rideHz: 9, zeta: 0.2, camber: -1 , tune: { caster: 14, tieIn: -14.8 } },
    rear: { layout: SAMPLE_BEAM4, halfTrack: 600, tire: { diameter: 279, width: 180, rim: 127, text: '11x7.10-5', pressure: 75 }, unsprung: 6, rideHz: 9, zeta: 0.2, camber: 0 },
    mass: 165, cgHeight: 260, frontShare: 0.42, wheelbase: 1040, brakeBias: 0, driveSplit: 0, drive: 'rear', brakes: 'rear', rearDriveline: true, abs: false, diff: 'locked',
    steering: { assist: 0, returnKmh: 50, returnG: 0.6, damper: 20, freePlay: 1.3 },
    // One rear disc on the axle (≈ 200 mm), a small master cylinder, a 2-piston opposed caliper.
    brakeParts: { maxPedalForce: 600, pedalRatio: 2, boost: 1, mcBoreR: 14, pistonDiaR: 22, pistonsR: 1, padMuR: 0.45, rotorRR: 85, padHeight: 28, rotorMassR: 1.2, cooling: 10, fadeStart: 400, fadeEnd: 650, complianceR: 60, maxPedalTravel: 50 },
    // Kart slicks (μ ≈ 1.3); the frame's flex is what the stiff springs stand for, so the frame stays rigid.
    tireParts: { grip: { pDy1: 1.3, pDx1: 1.3, pKy1: 20, pCy1: 1.35, pDy2: -0.15 }, rolling: 0.02, relaxation: 90, damping: 60 }, seat: { behindFront: 650, height: 150 },
    inertia: [8, 14, 18], droop: 10, bump: 10, rack: [120, 25], bars: [0, 0],
    // A 206 cc four-stroke kart engine (≈ 9 hp), a centrifugal clutch, 18 : 60 chain drive.
    engine: { torque: 12.5, torqueRpm: 3800, power: 6.7, powerRpm: 5600, redline: 6100, idle: 1800, clutch: 2400, ratio: 60 / 18, efficiency: 92, shaft: 'crosswise' },
  },
  {
    id: 'trophy', label: 'Trophy truck (long travel)',
    hint: 'Long-travel double wishbones in front, a 4-link solid rear axle, 40 in tires, 2700 kg, soft springs and lots of travel; rear-wheel drive with a locked rear.',
    front: { layout: SAMPLE_LAYOUTS.find((l) => l.id === 'A')!.geometry, halfTrack: 1100, tire: { diameter: 1016, width: 343, rim: 431.8, text: '40x13.50R17', pressure: 140 }, unsprung: 140, rideHz: 1.0, zeta: 0.35, camber: 0 , tune: { caster: 10, trail: -39.6, tilt: -2, tieIn: -46.2 } },
    rear: { layout: SAMPLE_BEAM4, halfTrack: 1080, tire: { diameter: 1016, width: 343, rim: 431.8, text: '40x13.50R17', pressure: 140 }, unsprung: 200, rideHz: 1.1, zeta: 0.35, camber: 0 },
    mass: 2700, cgHeight: 800, frontShare: 0.5, wheelbase: 3050, brakeBias: 0.75, driveSplit: 0, drive: 'rear', brakes: 'all', abs: false, diff: 'locked',
    steering: { assist: 1200, returnKmh: 80, returnG: 0.3, damper: 250, freePlay: 0.26 },
    // Race brakes for 2.7 t: hydraulic booster, 1" tandem, 6-piston front calipers on 380 mm rotors, 4-piston rear on 355 mm.
    brakeParts: { maxPedalForce: 700, pedalRatio: 5, boost: 3, mcBoreF: 25.4, mcBoreR: 25.4, pistonDiaF: 38, pistonsF: 3, pistonDiaR: 38, pistonsR: 2, padMuF: 0.45, padMuR: 0.45, rotorRF: 165, rotorRR: 152, padHeight: 50, brakeRoom: 25, rotorMassF: 12, rotorMassR: 10, cooling: 40, fadeStart: 500, fadeEnd: 750, fadeLoss: 35, complianceF: 150, complianceR: 150 },
    // 40 in off-road tires on pavement (μ ≈ 0.9, soft tall sidewalls), a long tube chassis.
    tireParts: { grip: { pDy1: 0.9, pDx1: 0.95, pKy1: 10 }, rolling: 0.015, relaxation: 350, damping: 400 }, frameTwist: 8000, seat: { behindFront: 1500, height: 950 },
    inertia: [1500, 5500, 6000], droop: 200, bump: 250, rack: [98, 70], bars: [25, 0],
    // A big V8 (≈ 870 hp) in one gear (≈ third: ≈ 215 km/h at the redline).
    engine: { torque: 1000, torqueRpm: 4800, power: 650, powerRpm: 6500, redline: 7000, idle: 900, clutch: 2500, ratio: 6, efficiency: 88 },
  },
  {
    id: 'supercar', label: 'Supercar (mid-engine)',
    hint: 'Double wishbones all round, 245/35 R20 front and 305/30 R20 rear, 1500 kg with 42 % on the front, a mid-mounted twin-turbo V8 driving the rear through a limited-slip differential, wings and ABS.',
    front: { layout: SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry, halfTrack: 830, tire: { diameter: 680, width: 245, rim: 508, text: '245/35R20', pressure: 220 }, unsprung: 40, rideHz: 1.9, zeta: 0.35, camber: -1.5 , tune: { caster: 7, trail: -16.7, tilt: -3.06, tieIn: -23.5 } },
    rear: { layout: SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry, halfTrack: 820, tire: { diameter: 691, width: 305, rim: 508, text: '305/30R20', pressure: 220 }, unsprung: 45, rideHz: 2.1, zeta: 0.35, camber: -2 , tune: { tilt: 2.38 } },
    mass: 1500, cgHeight: 440, frontShare: 0.42, wheelbase: 2650, brakeBias: 0.62, driveSplit: 0, drive: 'rear', brakes: 'all', abs: true, diff: 'lsd',
    steering: { assist: 800, returnKmh: 100, returnG: 0.5, damper: 80, freePlay: 0.29 },
    // Booster, 15/16" tandem, 6-piston front calipers on 380 mm iron rotors, 4-piston rear on 360 mm, performance pads, ducts.
    brakeParts: { pedalRatio: 3.5, boost: 3, mcBoreF: 23.8, mcBoreR: 23.8, pistonDiaF: 36, pistonsF: 3, pistonDiaR: 32, pistonsR: 2, padMuF: 0.45, padMuR: 0.45, rotorRF: 162, rotorRR: 152, padHeight: 56, brakeRoom: 55, rotorMassF: 11, rotorMassR: 9, cooling: 50, fadeStart: 550, fadeEnd: 800, fadeLoss: 35, complianceF: 110, complianceR: 100 },
    // Summer performance tires (μ ≈ 1.15), a stiff tub; the driver just ahead of the engine.
    tireParts: { grip: { pDy1: 1.15, pDx1: 1.2, pKy1: 22, pCy1: 1.35 }, rolling: 0.011, relaxation: 200, damping: 200 }, frameTwist: 35000, seat: { behindFront: 1250, height: 350 },
    inertia: [450, 1800, 2000], droop: 60, bump: 60, rack: [73, 70], bars: [40, 25],
    // ≈ 600 hp in one gear (≈ third: ≈ 250 km/h at the redline).
    engine: { torque: 770, torqueRpm: 3500, power: 450, powerRpm: 7000, redline: 8000, idle: 900, clutch: 2000, ratio: 4.3, efficiency: 88, sits: 'rear' },
    aero: { CdA: 0.75, downF: 0.4, downR: 0.6 },
  },
  {
    id: 'mower', label: 'Riding lawnmower',
    hint: 'No suspension (very stiff springs stand in for the frame and tire flex): 15 × 6-6 front and 20 × 8-8 rear tires, 200 kg with the driver, a 13 hp engine geared for ≈ 9 km/h, rear brakes, no differential lock, no ABS.',
    front: { layout: SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry, halfTrack: 400, tire: { diameter: 381, width: 152, rim: 152.4, text: '15x6.00-6', pressure: 100 }, unsprung: 6, rideHz: 6, zeta: 0.2, camber: 0 , tune: { caster: 3, tieIn: -8.1 } },
    rear: { layout: SAMPLE_BEAM4, halfTrack: 430, tire: { diameter: 508, width: 203, rim: 203.2, text: '20x8.00-8', pressure: 70 }, unsprung: 15, rideHz: 6, zeta: 0.2, camber: 0 },
    mass: 200, cgHeight: 420, frontShare: 0.35, wheelbase: 1200, brakeBias: 0, driveSplit: 0, drive: 'rear', brakes: 'rear', rearDriveline: true, abs: false, diff: 'open',
    steering: { assist: 0, returnKmh: 8, returnG: 0.15, damper: 20, freePlay: 1.6 },
    // A pedal to the transaxle's brake (a band or a small disc inside it), as the equal disc at the axle.
    brakeParts: { maxPedalForce: 400, pedalRatio: 5, boost: 1, mcBoreR: 12.7, pistonDiaR: 25.4, pistonsR: 1, padMuR: 0.35, rotorRR: 80, padHeight: 20, rotorMassR: 0.4, cooling: 5, fadeStart: 250, fadeEnd: 450, complianceR: 60 },
    // Turf tires on pavement (μ ≈ 0.8), a stamped steel frame; the seat over the rear axle's front.
    tireParts: { grip: { pDy1: 0.8, pDx1: 0.85, pKy1: 8 }, rolling: 0.025, relaxation: 130, damping: 80 }, frameTwist: 3000, seat: { behindFront: 850, height: 620 },
    inertia: [12, 25, 30], droop: 10, bump: 10, rack: [40, 30], bars: [0, 0],
    // A 13 hp single, governed at 3600 rpm, through a big reduction (≈ 9 km/h at full throttle).
    engine: { torque: 27, torqueRpm: 2600, power: 9.7, powerRpm: 3400, redline: 3600, idle: 1200, clutch: 1500, ratio: 38, efficiency: 80, shaft: 'crosswise', sits: 'rear' },
  },
  {
    id: 'ev', label: 'Electric hatchback',
    hint: 'MacPherson struts in front, a twist beam rear, 205/55 R16 tires, 1600 kg (the battery low in the floor) with 56 % on the front, a 150 kW motor driving the front wheels through one gear, ABS.',
    front: { layout: SAMPLE_MACPHERSON, halfTrack: 770, tire: { diameter: 632, width: 205, rim: 406.4, text: '205/55R16', pressure: 250 }, unsprung: 42, rideHz: 1.4, zeta: 0.3, camber: -0.7 , tune: { caster: 2.19, trail: -2.6, lcaIn: 21.8, tieIn: -6 } },
    rear: { layout: SAMPLE_TWIST_BEAM, halfTrack: 765, tire: { diameter: 632, width: 205, rim: 406.4, text: '205/55R16', pressure: 250 }, unsprung: 38, rideHz: 1.6, zeta: 0.3, camber: -1, toe: 0.1 },
    mass: 1600, cgHeight: 500, frontShare: 0.56, wheelbase: 2700, brakeBias: 0.7, driveSplit: 1, drive: 'front', brakes: 'all', abs: true, diff: 'open',
    steering: { assist: 500, returnKmh: 80, returnG: 0.4, damper: 80, freePlay: 0.27 },
    // A 1.6 t hatchback: electric booster, 15/16" tandem, 1 × 57 mm floating calipers on 300 mm vented rotors, 1 × 40 mm on 272 mm.
    brakeParts: { pedalRatio: 3.6, boost: 4, mcBoreF: 23.8, mcBoreR: 23.8, pistonDiaF: 57, pistonsF: 1, pistonDiaR: 40, pistonsR: 1, padMuF: 0.4, padMuR: 0.4, rotorRF: 127, rotorRR: 118, padHeight: 46, brakeRoom: 50, rotorMassF: 8, rotorMassR: 5, cooling: 30, fadeStart: 350, fadeEnd: 600, complianceF: 220, complianceR: 160 },
    // Low-rolling-resistance tires (μ ≈ 0.95), a stiff body.
    tireParts: { grip: { pDy1: 0.95, pDx1: 1.0, pKy1: 17 }, rolling: 0.008, relaxation: 220, damping: 200 }, frameTwist: 25000, seat: { behindFront: 1500, height: 520 },
    inertia: [550, 2200, 2400], droop: 80, bump: 80, rack: [72, 75], bars: [25, 0],
    // 150 kW, 310 N·m from standstill, 14 000 rpm, one gear (≈ 160 km/h at the most rpm).
    engine: { torque: 310, torqueRpm: 0, power: 150, powerRpm: 0, redline: 14000, idle: 0, clutch: 0, ratio: 10.5, efficiency: 94, electric: true },
  },
  {
    id: 'pickup', label: 'Pickup truck (leaf springs, tows)',
    hint: 'Double wishbones in front, a solid rear axle on leaf springs, 265/70 R17 tires, 2300 kg with 57 % on the front, a V8 driving the rear through an open differential, ABS; the hitch is rated for 450 kg of tongue load (Towing: switch the trailer on).',
    front: { layout: SAMPLE_LAYOUTS.find((l) => l.id === 'A')!.geometry, halfTrack: 860, tire: { diameter: 802, width: 265, rim: 431.8, text: '265/70R17', pressure: 240 }, unsprung: 70, rideHz: 1.2, zeta: 0.3, camber: 0 , tune: { caster: 3.95, tilt: -1.71, tieIn: -19.7, kpi: 5 } },
    rear: { layout: SAMPLE_LEAF, halfTrack: 860, tire: { diameter: 802, width: 265, rim: 431.8, text: '265/70R17', pressure: 280 }, unsprung: 110, rideHz: 1.5, zeta: 0.3, camber: 0 },
    mass: 2300, cgHeight: 720, frontShare: 0.57, wheelbase: 3550, brakeBias: 0.68, driveSplit: 0, drive: 'rear', brakes: 'all', abs: true, diff: 'open',
    steering: { assist: 1000, returnKmh: 80, returnG: 0.3, damper: 80, freePlay: 0.22 },
    // A half-ton pickup: booster, 1" tandem, twin 54 mm floating front calipers on 330 mm vented rotors, 1 × 54 mm rear on 335 mm.
    brakeParts: { pedalRatio: 3.5, boost: 5, mcBoreF: 25.4, mcBoreR: 25.4, pistonDiaF: 54, pistonsF: 2, pistonDiaR: 54, pistonsR: 1, padMuF: 0.4, padMuR: 0.4, rotorRF: 137, rotorRR: 140, padHeight: 55, brakeRoom: 45, rotorMassF: 13, rotorMassR: 11, cooling: 35, fadeStart: 350, fadeEnd: 600, complianceF: 250, complianceR: 200 },
    // All-terrain tires (μ ≈ 0.9), a ladder frame.
    tireParts: { grip: { pDy1: 0.9, pDx1: 0.95, pKy1: 12 }, rolling: 0.012, relaxation: 300, damping: 300 }, frameTwist: 5000, seat: { behindFront: 1700, height: 750 },
    inertia: [1100, 4800, 5200], droop: 110, bump: 110, rack: [64, 75], bars: [30, 0],
    // A 5.0 l V8 in one gear (≈ second: ≈ 120 km/h at the redline).
    engine: { torque: 540, torqueRpm: 4000, power: 300, powerRpm: 6000, redline: 6500, idle: 700, clutch: 1600, ratio: 7.5, efficiency: 88 },
    hitchRating: 450,
  },
  {
    id: 'utv', label: 'UTV / side-by-side',
    hint: 'Long-travel double wishbones in front, trailing arms behind, 30 × 10-14 tires, 800 kg with two people, a 1000 cc twin through a CVT (one ratio here) to all four wheels, a locked rear, no ABS.',
    front: { layout: SAMPLE_LAYOUTS.find((l) => l.id === 'A')!.geometry, halfTrack: 780, tire: { diameter: 762, width: 254, rim: 355.6, text: '30x10-14', pressure: 100 }, unsprung: 30, rideHz: 1.3, zeta: 0.4, camber: 0 , tune: { caster: 8, trail: -18.6, tilt: -2.48, tieIn: -29.3 } },
    rear: { layout: SAMPLE_TRAILING_ARM, halfTrack: 760, tire: { diameter: 762, width: 254, rim: 355.6, text: '30x10-14', pressure: 100 }, unsprung: 35, rideHz: 1.4, zeta: 0.4, camber: 0 , tune: { lcaIn: 166.6, tieIn: 127.4 } },
    mass: 800, cgHeight: 600, frontShare: 0.42, wheelbase: 2300, brakeBias: 0.6, driveSplit: 0.35, drive: 'all', brakes: 'all', abs: false, diff: 'locked',
    steering: { assist: 600, returnKmh: 50, returnG: 0.4, damper: 80, freePlay: 0.30 },
    // No booster, 5/8" master cylinder, twin 34 mm floating front calipers and twin 30 mm rear on 248 mm rotors, sintered pads.
    brakeParts: { pedalRatio: 5.5, boost: 1, mcBoreF: 15.9, mcBoreR: 15.9, pistonDiaF: 34, pistonsF: 2, pistonDiaR: 30, pistonsR: 2, padMuF: 0.42, padMuR: 0.42, rotorRF: 107, rotorRR: 107, padHeight: 35, brakeRoom: 45, rotorMassF: 1.6, rotorMassR: 1.6, cooling: 18, fadeStart: 400, fadeEnd: 650, complianceF: 150, complianceR: 150 },
    // Bias-ply trail tires on pavement (μ ≈ 0.85), a tube frame.
    tireParts: { grip: { pDy1: 0.85, pDx1: 0.9, pKy1: 9 }, rolling: 0.02, relaxation: 250, damping: 150 }, frameTwist: 6000, seat: { behindFront: 1150, height: 550 },
    inertia: [250, 800, 900], droop: 180, bump: 200, rack: [85, 70], bars: [15, 15],
    // ≈ 100 hp through a CVT, taken as one ratio (≈ 110 km/h at the most rpm).
    engine: { torque: 95, torqueRpm: 6000, power: 75, powerRpm: 8000, redline: 8500, idle: 1300, clutch: 2500, ratio: 10, efficiency: 82, sits: 'rear' },
  },
  {
    id: 'formula', label: 'Formula car (wings)',
    hint: 'Pushrod double wishbones, 13 in wheels, 580 kg with the driver and 45 % on the front, a 2.0 l engine behind the driver through a limited-slip differential, big wings and a low ride, no ABS.',
    front: { layout: SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry, halfTrack: 790, tire: { diameter: 550, width: 230, rim: 330.2, text: '230/550R13', pressure: 140 }, unsprung: 14, rideHz: 3.5, zeta: 0.5, camber: -2.5 , tune: { caster: 6, trail: -8.9, tilt: -1.46, tieIn: -17.2 } },
    rear: { layout: SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry, halfTrack: 760, tire: { diameter: 570, width: 290, rim: 330.2, text: '290/570R13', pressure: 140 }, unsprung: 16, rideHz: 3.8, zeta: 0.5, camber: -1.5 , tune: { tilt: 1.12 } },
    mass: 580, cgHeight: 270, frontShare: 0.45, wheelbase: 2750, brakeBias: 0.58, driveSplit: 0, drive: 'rear', brakes: 'all', abs: false, diff: 'lsd',
    steering: { assist: 0, returnKmh: 100, returnG: 0.6, damper: 20, freePlay: 0.35 },
    // No booster, race pedals, 3/4" master cylinder, 4-piston calipers on 278 / 267 mm iron rotors, race pads, ducts.
    brakeParts: { maxPedalForce: 800, pedalRatio: 4.5, boost: 1, mcBoreF: 19.05, mcBoreR: 19.05, pistonDiaF: 36, pistonsF: 2, pistonDiaR: 30, pistonsR: 2, padMuF: 0.5, padMuR: 0.5, rotorRF: 116, rotorRR: 111, padHeight: 45, brakeRoom: 22, rotorMassF: 3.5, rotorMassR: 3, cooling: 45, fadeStart: 600, fadeEnd: 850, fadeLoss: 30, complianceF: 70, complianceR: 70, maxPedalTravel: 60 },
    // Race slicks (μ ≈ 1.6), a monocoque; the driver lying back between the axles.
    tireParts: { grip: { pDy1: 1.6, pDx1: 1.6, pKy1: 30, pCy1: 1.4, pDy2: -0.15, pDx2: -0.15 }, rolling: 0.012, relaxation: 170, damping: 150 }, frameTwist: 20000, seat: { behindFront: 1700, height: 100 },
    inertia: [60, 400, 450], droop: 25, bump: 30, rack: [70, 25], bars: [60, 40],
    // ≈ 220 hp in one gear (≈ 200 km/h at the redline).
    engine: { torque: 250, torqueRpm: 5500, power: 164, powerRpm: 7000, redline: 7500, idle: 1500, clutch: 3000, ratio: 4.1, efficiency: 90, sits: 'rear' },
    aero: { CdA: 1.1, downF: 1.2, downR: 1.6 },
  },
];
