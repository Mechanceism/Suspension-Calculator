import { describe, expect, it } from 'vitest';
import { runTest } from '../src/core';
import type { AppState } from '../src/app/store';
import { carProfileDesign } from '../src/app/carProfiles';
import { buildVehicleProblem } from '../src/app/optimizer';
import { TEST_PRESETS, segmentSpec } from '../src/app/tests';

// The kart on Balanced: its rear-only brakes lock in "Brake 50–30", it enters the first turn sliding and
// ends up at full lock getting back to the line (user review 4). Since round 4 (F25) the run ends there, off
// course (2.6 m off the line: twice its width) — before, it weaved on up to 9 m off the line at full lock.
// Round 11 (M3e3): these messages are checked on the old model (model 'road'), where the kart gets to full lock.
// On the world model the locked rears spin it out in that turn instead (the run ends there, "spun").
describe('driver messages say what the driver is doing', () => {
  const p = buildVehicleProblem(carProfileDesign('kart') as unknown as AppState).problem;
  const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Balanced'))!.make(), id: 'x' };
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry]));
  const specs = t.segments.map((s) => segmentSpec(s, t as never));
  const idx = (name: string) => t.segments.findIndex((s) => s.name === name);

  it('full lock while recovering is reported as getting back to the line, not a too-tight turn; far off, the run ends', () => {
    const run = runTest(p, geoms, specs, { onFail: 'report', ride: true, handling: true, model: 'road' });
    const turn = run.segments[idx('Left turn 1')]!.findings;
    const lock = turn.filter((f) => f.check === 'steerLimit');
    expect(lock.length).toBeGreaterThan(0);
    expect(lock[0]!.text).toMatch(/^Steering at full lock to get back to the line \(\d+\.\d\d m (left|right) of it\)/);
    expect(lock[0]!.text).toContain('the turn itself');
    expect(lock[0]!.text).not.toContain('Too tight');
    // Off course there: the run ends, the straight after it isn't driven.
    expect(run.ended?.segment).toBe(idx('Left turn 1'));
    expect(turn.some((f) => f.check === 'offCourse' && f.severity === 'fail')).toBe(true);
    expect(run.segments[idx('Accelerate 30–45')]!.notReached).toBe(true);
  }, 120000);

  it('the pedal driver "slows down to stay on the line" and the lowest speed is given', () => {
    const run = runTest(p, geoms, specs, { onFail: 'report', ride: true, handling: true, driverSpeed: true, model: 'road' });
    const f = run.segments[idx('Left turn 1')]!.findings.find((x) => x.check === 'speedNotReached');
    expect(f?.text).toMatch(/^The driver slowed down to stay on the line \(for \d+\.\d s\): down to \d+ km\/h, \d+ km\/h at the end instead of \d+ km\/h/);
    expect(f?.text).not.toContain('lifted');
  }, 120000);

  it('on the world model the locked rears spin the kart out in that turn: the run ends there', () => {
    const run = runTest(p, geoms, specs, { onFail: 'report', ride: true, handling: true });
    expect(run.ended?.segment).toBe(idx('Left turn 1'));
    expect(run.ended?.why).toBe('spun');
    expect(run.segments[idx('Brake 50–30')]!.findings.some((f) => f.check === 'lockup')).toBe(true);
    expect(run.segments[idx('Accelerate 30–45')]!.notReached).toBe(true);
  }, 120000);
});
