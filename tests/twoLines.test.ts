/**
 * Round 22 (the user: running *Autocross (complex)* "looks like it finishes and then starts over"): O5's check — the
 * line picked by planned time driving more than 4 % over its plan gets the test driven again on the least curvature —
 * : the page's job (in a browser's worker: one line after the other) gives runTest's run, saying what it does. The desktop app drives them at
 * once when there are cores to spare: tested in the engine (sim/tests/two_lines.rs).
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { runTest, type TestRun } from '../src/core/tests/run';
import { baseDesign, type AppState } from '../src/app/store';
import { carProfileDesign } from '../src/app/carProfiles';
import { buildVehicleProblem, runTestJob, lineSlowText, isCancelled } from '../src/app/optimizer';
import { useFakeWorker } from './fakeWorker';
import { segmentSpec, planOption, driverSpeedOf, TEST_PRESETS, type TestDesign } from '../src/app/tests';
import { slow } from './slow';
import { withGenericTires } from './genericTires';

const setup = (car: string) => {
  // (Round 47, B11: the FSAE car on its generic tires, the case as found on them; the page's jobs are what's tested.)
  const { problem: p } = buildVehicleProblem((car === 'default' ? baseDesign() : car === 'fsae' ? withGenericTires(car) : carProfileDesign(car)) as unknown as AppState);
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry])) as never;
  const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Autocross (complex)'))!.make(), id: 't' } as TestDesign;
  const segments = t.segments.map((g) => segmentSpec(g, t));
  // (Round 33, D1: the cases as found, with the throttle held to the catch — eased as a slide starts, the default car's
  // smoothest line no longer goes off course and the FSAE car's no longer does either: no case left for the page's jobs. Round 34, L7: and lifting all at once, for the same reason.)
  const opts = { onFail: 'report' as const, speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t, false), slideEase: false, lineEase: false };
  return { p, geoms, segments, opts };
};

/** The page's job: what it answers, and the stages it says. */
async function job(p: Parameters<typeof runTestJob>[0], segments: Parameters<typeof runTestJob>[1], opts: Parameters<typeof runTestJob>[2]) {
  const stages: (string | null)[] = [];
  const run = await runTestJob(p, segments, opts, undefined, { onStage: (s) => stages.push(s) }).done;
  return { run, stages };
}
/** As the engine answers: what isn't there is left out or null. */
const plain = (r: TestRun) => JSON.parse(JSON.stringify(r)) as TestRun;
let putBack = () => {};
beforeAll(() => { putBack = useFakeWorker(); });
afterAll(() => putBack());

describe('round 22: the two lines at once', () => {
  it('the default car (its line falls behind early): driven again on the smoothest line; the page\u2019s job gives the same run, saying so', async () => {
    const { p, geoms, segments, opts } = setup('default');
    const ref = runTest(p, geoms, segments, opts);
    expect(ref.lineCheck).toBeDefined();
    expect(ref.lineCheck!.driven).toBeGreaterThan(1.04 * ref.lineCheck!.planned);
    // (The smoothest line goes off course: the chosen one kept.)
    expect(ref.lineCheck!.kept).toBe('chosen');
    expect(ref.lineCheck!.other).toBeUndefined();
    // The page's job: the same run, said as it goes.
    const slower = lineSlowText(ref.lineCheck!);
    expect(slower).toMatch(/^the chosen line drove \d+ % slower than planned$/);
    const page = await job(p, segments, opts);
    expect(page.run.time).toBe(ref.time);
    expect(page.run.lineCheck).toEqual(plain(ref).lineCheck);
    expect(page.run.ride!.frames.length).toBe(ref.ride!.frames.length);
    expect(page.stages).toEqual([`driving it again on the smoothest line (${slower})…`, null]);
  }, slow(600000));

  it('the road car: the smoothest line kept, its time the run\u2019s', () => {
    const { p, geoms, segments, opts } = setup('road');
    const ref = runTest(p, geoms, segments, opts);
    expect(ref.lineCheck!.kept).toBe('smoothest');
    expect(ref.lineCheck!.other).toBe(ref.time);
    expect(ref.segments[0]?.lineVariant).toBe(0);
  }, slow(600000));

  it('the FSAE car: behind early, then off course with its check not due — no second drive', async () => {
    const { p, geoms, segments, opts } = setup('fsae');
    const ref: TestRun = runTest(p, geoms, segments, opts);
    expect(ref.lineCheck).toBeUndefined();
    const page = await job(p, segments, opts);
    expect(page.run.lineCheck).toBeUndefined();
    expect(page.run.ended).toEqual(plain(ref).ended);
    expect(page.stages).toEqual([null]);
  }, slow(600000));

  it('stopped: the wait ends, and nothing more is said', async () => {
    const { p, segments, opts } = setup('fsae');
    const said: unknown[] = [];
    const j = runTestJob(p, segments, opts, undefined, { onStage: (s) => said.push(s) });
    j.cancel();
    const e = await j.done.catch((x: unknown) => x);
    expect(isCancelled(e)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(said).toEqual([]);
  });
});
