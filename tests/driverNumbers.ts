/** The driver's and the ladder's numbers the engine uses (sim/src/world_driver.rs, ladder.rs, line.rs). */
import { call } from '../src/sim/engine';

export const driverNumbers = call<{
  SLIDE_BETA: number; SLIDE_YAW: number; DRIFT_GAIN: number; CLUTCH_TIME: number; ENTRY_LEAD: number; KICK_MIN: number;
  PEDAL_APPLY: number; PEDAL_RELEASE: number; PEDAL_SWITCH: number; LIFT_BAND: number; LINE_MARGIN: number; LINE_MARGIN_SHARE: number;
  LINE_SHARES: number[]; CREST_KEEPS: number[]; PLAN_SHAPES: ('brakeIn' | 'coastIn' | 'hold' | 'accelIn')[]; O11_WIDE_SHARE: number; O11_STEP: number; O11_STEPS: number;
  LOCK_SHARE: number; OFF_COURSE_WIDTHS: number; LOST_SPEED_FAIL: number; ABS_SLIP: number;
}>('driverNumbers', []);
