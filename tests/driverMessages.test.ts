import { describe, expect, it } from 'vitest';
import { runTest, classifyState, PROFILES } from '../src/core';
import { speedNote } from '../src/core/tests/ride';
import type { AppState } from '../src/app/store';
import { carProfileDesign } from '../src/app/carProfiles';
import { buildVehicleProblem } from '../src/app/optimizer';
import { TEST_PRESETS, segmentSpec } from '../src/app/tests';
import { slow } from './slow';

// The kart on Balanced: its rear-only brakes lock in "Brake 50–30", it enters the first turn sliding and
// ends up at full lock getting back to the line (user review 4). Since round 4 (F25) the run ends there, off
// course (2.6 m off the line: twice its width) — before, it weaved on up to 9 m off the line at full lock.
// Round 11 (M3e3): on the world model the locked rears spin it out in that turn instead (the run ends there, "spun").
describe('driver messages say what the driver is doing', () => {
  const p = buildVehicleProblem(carProfileDesign('kart') as unknown as AppState).problem;
  const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Balanced'))!.make(), id: 'x' };
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry]));
  const specs = t.segments.map((s) => segmentSpec(s, t as never));
  const idx = (name: string) => t.segments.findIndex((s) => s.name === name);

  // (M3f2: the two messages below were checked on a run of the old road-frame model, where the kart got to full lock and
  // the pedal driver lifted in that turn; on the world model it spins out there first (the test after). Checked here on
  // the facts that make them.)
  it('full lock while recovering is reported as getting back to the line, not a too-tight turn', () => {
    const steer = { rack: 40, rackUsed: 30, wheelAngle: 24.3, slip: 1.2, maxAngle: 21.5, steeringWheel: 300, limit: 30, over: true, none: false, offLine: -1.84, turnAngle: 6.1 };
    const facts = { result: null, lateralG: 0.8, rolloverG: 1.5, weight: 2000, brakeForce: 0, requiredG: 0.8, availableG: 1.2, steer };
    const lock = classifyState(facts, PROFILES.default.checks).filter((f) => f.check === 'steerLimit');
    expect(lock.length).toBe(1);
    expect(lock[0]!.text).toBe('Steering at full lock to get back to the line (1.84 m right of it): it asks 24.3° at the road wheels, the turn itself 6.1°; full lock gives 21.5°');
    const onLine = classifyState({ ...facts, steer: { ...steer, offLine: undefined } }, PROFILES.default.checks).find((f) => f.check === 'steerLimit')!;
    expect(onLine.text).toMatch(/^Too tight for the steering/);
  });

  it('the pedal driver "slows down to stay on the line" and the lowest speed is given', () => {
    const sg = specs[idx('Left turn 1')]!;
    const f = speedNote(sg, PROFILES.default.checks, { lifted: 1.4, slowed: 0, held: 0, uEnd: sg.v1 - 3, vMin: sg.v1 - 5, canDrive: true, t: 9 });
    expect(f?.text).toMatch(/^The driver slowed down to stay on the line \(for 1\.4 s\): down to \d+ km\/h, \d+ km\/h at the end instead of \d+ km\/h/);
    expect(f?.text).not.toContain('lifted');
  });

  it('on the world model the locked rears spin the kart out in that turn: the run ends there', () => {
    const run = runTest(p, geoms, specs, { onFail: 'report', ride: true, handling: true });
    expect(run.ended?.segment).toBe(idx('Left turn 1'));
    expect(run.ended?.why).toBe('spun');
    expect(run.segments[idx('Brake 50–30')]!.findings.some((f) => f.check === 'lockup')).toBe(true);
    expect(run.segments[idx('Accelerate 30–45')]!.notReached).toBe(true);
  }, slow(120000));
});
