// Round 38, step 5: a Switch that works by itself (the user: "it could be configured to change automatically based on
// another value read"). During a run the steering ratio, the brakes' split or the aero follows a reading of the car.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign } from '../src/app/store';
import { wireFor, type WireOp } from '../src/app/nodes/graph';
import { addAero, addBrakePart, addSignal, addSteerRack, addSwitch, applyAct, applyChoice, applyEdit, applyMode, applyWire } from '../src/app/nodes/edits';
import { autoSwitchesOf, autoSwitchNames } from '../src/app/autoSwitches';
import { aeroOf, brakeBiasOf, buildVehicleProblem, steeringOf } from '../src/app/optimizer';
import { newSegment, segmentSpec, defaultChecks, type TestDesign } from '../src/app/tests';
import { rideRun } from '../src/core';
import type { RideOptions } from '../src/core/tests/ride';
import { slow } from './slow';

beforeEach(() => {
  useApp.getState().applyDesign(defaultDesign(), null, null);
  const s = useApp.getState();
  s.setLink('frontPair', false);
  s.setLink('rearPair', false);
  s.setLink('rearFromFront', false);
});
const st = () => useApp.getState();
const sock = (x: string) => ({ node: x.slice(0, x.indexOf(':')), row: x.slice(x.indexOf(':') + 1) });
const wire = (from: string, to: string) => {
  const r = wireFor(sock(from), sock(to), pickDesign(st()));
  expect(r).not.toHaveProperty('refused');
  applyWire(r as WireOp);
};
const v = (x: number) => ({ text: String(x), value: x });
const drive = (segs: Parameters<typeof newSegment>[0][], more: RideOptions = {}) => {
  const t = { id: 't', name: 't', checks: defaultChecks(), segments: segs.map((s) => newSegment(s)) } as unknown as TestDesign;
  const { problem } = buildVehicleProblem(st());
  const geoms = Object.fromEntries(Object.entries(problem.designs).map(([r, x]) => [r, x!.geometry]));
  return rideRun(problem, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { handling: true, driverSpeed: true, ...more });
};
const byItself = (id: string, source: string, at: string, blend = '0.2') => {
  applyChoice({ op: 'switchHow', id }, 'auto');
  applyChoice({ op: 'switchSource', id }, source);
  applyEdit({ op: 'switchNum', id, key: 0 }, at);
  applyEdit({ op: 'switchNum', id, key: 'blend' }, blend);
};
const kmh = (x: number) => v(x / 3.6);

/** The Aero (little downforce) below a speed, an Aero part (much) from it. */
function twoWings() {
  const x = addAero();
  applyEdit({ op: 'aeroPart', id: x, key: 'downF' } as never, '1.5');
  applyEdit({ op: 'aeroPart', id: x, key: 'downR' } as never, '1.5');
  applyMode('aero', 'on');
  applyMode({ aeroPart: x }, 'off');
  const id = addSwitch('car');
  wire('aero:air', `${id}:in0`);
  wire(`${x}:air`, `${id}:in1`);
  wire(`${id}:out`, 'body:aero');
  return { x, id };
}

describe('What the engine is given', () => {
  it('nothing while every Switch is worked by hand', () => {
    const { id } = twoWings();
    expect(buildVehicleProblem(st()).problem).not.toHaveProperty('switches');
    expect(buildVehicleProblem(st()).problem).not.toHaveProperty('signals');
    byItself(id, 'speed', '90');
    expect(buildVehicleProblem(st()).problem.switches).toHaveLength(1);
  });

  it('each input as the car would be with it picked, whichever is picked now', () => {
    const { id } = twoWings();
    byItself(id, 'speed', '90');
    const a = autoSwitchesOf(st())!.switches[0]!;
    expect([a.kind, a.pick, a.at, a.blend]).toEqual(['air', 0, [90], 0.2]);
    applyAct({ op: 'switchPick', id, input: 1 });
    expect(a.sets[1]!.aero).toEqual(aeroOf(st()));
    expect(autoSwitchesOf(st())!.switches[0]!.sets[0]!.aero).toBeTruthy();
    expect(autoSwitchNames(st())[0]).toHaveLength(2);
  });

  it('two steerings and two valves the same way; a reading to either side goes by its size', () => {
    const r = addSteerRack();
    applyEdit({ op: 'steerRack', id: r, key: 'cFactor' }, '80');
    const s1 = addSwitch('car');
    wire('steering:steer', `${s1}:in0`); wire(`${r}:steer`, `${s1}:in1`);
    wire(`${s1}:out`, 'corner-FL:steer'); wire(`${s1}:out`, 'corner-FR:steer');
    byItself(s1, 'latG', '0.5');
    const v2 = addBrakePart('valve');
    applyEdit({ op: 'valveShare', id: v2, out: 0 }, '50');
    const s2 = addSwitch('car');
    wire('valve:out0', `${s2}:in0`); wire(`${v2}:out0`, `${s2}:in1`);
    wire(`${s2}:out`, 'abs:ch0'); wire(`${s2}:out`, 'abs:ch1');
    byItself(s2, 'speed', '60');
    const got = autoSwitchesOf(st())!;
    expect(got.switches.map((x) => x.kind)).toEqual(['steer', 'brake']);
    expect(got.signals.find((n) => n.id === got.switches[0]!.signal)?.op).toBe('abs');
    applyAct({ op: 'switchPick', id: s1, input: 1 });
    expect(got.switches[0]!.sets[1]!.steering).toEqual(steeringOf(st()));
    applyAct({ op: 'switchPick', id: s2, input: 1 });
    expect(got.switches[1]!.sets[1]!.brake!.bias).toBeCloseTo(brakeBiasOf(st()), 9);
  });
});

describe('In a run', () => {
  const pull = [{ name: 'Pull', distance: v(150), speedStart: kmh(60), speedEnd: kmh(120) }];

  it('the aero changes at the speed it is set to, over its time; the same run gives the same result', () => {
    const { id } = twoWings();
    byItself(id, 'speed', '90');
    const a = drive(pull), b = drive(pull);
    const f = a.frames;
    expect(JSON.stringify(b.frames)).toBe(JSON.stringify(f));
    const first = f.findIndex((x) => x.switches![0] === 1);
    expect(first).toBeGreaterThan(0);
    // (Counted as changed once it has most of it: half the 0.2 s after 90 km/h.)
    expect(f[first]!.speed * 3.6).toBeGreaterThan(90);
    expect(f[first]!.speed * 3.6).toBeLessThan(95);
    expect(f.slice(first).every((x) => x.switches![0] === 1)).toBe(true);
    // Before it, the run is the one without a Switch; after it, the car carries more on its tires.
    applyChoice({ op: 'switchHow', id }, 'hand');
    const h = drive(pull).frames;
    const load = (x: (typeof f)[number]) => Object.values(x.ride!.tireLoad).reduce((p, q) => p + q, 0);
    expect(h[0]).not.toHaveProperty('switches');
    const near = (list: typeof f, kph: number) => list.reduce((p, q) => (Math.abs(q.speed * 3.6 - kph) < Math.abs(p.speed * 3.6 - kph) ? q : p));
    expect(load(near(f, 80))).toBeCloseTo(load(near(h, 80)), 0);
    expect(load(near(f, 115)) - load(near(h, 115))).toBeGreaterThan(500);
  }, slow(300000));

  it('set never to change, it drives exactly as the car without it', () => {
    const { id } = twoWings();
    byItself(id, 'speed', '900');
    const a = drive(pull);
    applyChoice({ op: 'switchHow', id }, 'hand');
    const b = drive(pull);
    const bare = (f: object[]) => JSON.stringify(f.map((x) => ({ ...x, switches: undefined, racks: undefined })));
    expect(bare(a.frames)).toBe(bare(b.frames));
  }, slow(300000));

  it('set to change at once, it drives as the car with the other input picked', () => {
    const { id } = twoWings();
    byItself(id, 'speed', '0');
    const a = drive(pull).frames;
    applyAct({ op: 'switchPick', id, input: 1 });
    applyChoice({ op: 'switchHow', id }, 'hand');
    const b = drive(pull).frames;
    expect(a.at(-1)!.speed).toBeCloseTo(b.at(-1)!.speed, 6);
    expect(a.at(-1)!.ride!.tireLoad.FL).toBeCloseTo(b.at(-1)!.ride!.tireLoad.FL, 3);
  }, slow(300000));

  it('the steering ratio by the speed: the wheels at the angle of the rack in use, the car still on its line', () => {
    const r = addSteerRack();
    applyEdit({ op: 'steerRack', id: r, key: 'cFactor' }, String(st().steer.cFactor.value / 2));
    const id = addSwitch('car');
    wire('steering:steer', `${id}:in0`); wire(`${r}:steer`, `${id}:in1`);
    wire(`${id}:out`, 'corner-FL:steer'); wire(`${id}:out`, 'corner-FR:steer');
    byItself(id, 'speed', '50');
    const course = [{ name: 'In', distance: v(20), speedStart: kmh(40), speedEnd: kmh(40) }, { name: 'Turn', path: 'left', radius: v(40), distance: v(60), speedStart: kmh(40), speedEnd: kmh(58) }, { name: 'On', path: 'left', radius: v(40), distance: v(15), speedStart: kmh(58), speedEnd: kmh(58) }] as Parameters<typeof drive>[0];
    const out = drive(course);
    expect(out.ended).toBeUndefined();
    const f = out.frames;
    const slowPart = f.filter((x) => x.segment === 1 && x.switches![0] === 0 && Math.abs(x.rack) > 1), fast = f.filter((x) => x.switches![0] === 1);
    expect(slowPart.length).toBeGreaterThan(3); expect(fast.length).toBeGreaterThan(3);
    expect(slowPart[0]!.racks!.FL / slowPart[0]!.rack).toBeCloseTo(1, 1);
    const end = fast.at(-1)!;
    // Half the ratio: twice the turn of the steering wheel for the same wheels.
    expect(end.racks!.FL / end.rack).toBeCloseTo(0.5, 1);
    expect(Math.max(...f.map((x) => Math.abs(x.handling!.pathError)))).toBeLessThan(0.6);
    // Taken up from the start of the last segment, the rest is the same drive.
    const rest = drive(course, { resume: out.checkpoints![2]! }).frames;
    expect(JSON.stringify(rest)).toBe(JSON.stringify(f.slice(-rest.length)));
  }, slow(300000));

  it('the brakes’ split by the speed: the fronts’ share of a stop changes on the way down', () => {
    const v2 = addBrakePart('valve');
    applyEdit({ op: 'valveShare', id: v2, out: 0 }, '40');
    const id = addSwitch('car');
    wire('valve:out0', `${id}:in0`); wire(`${v2}:out0`, `${id}:in1`);
    wire(`${id}:out`, 'abs:ch0'); wire(`${id}:out`, 'abs:ch1');
    byItself(id, 'speed', '60', '0.1');
    const { switches } = autoSwitchesOf(st())!;
    // (On its own circuit now, the fronts get more of the braking.)
    expect(switches[0]!.sets[1]!.brake!.bias).toBeGreaterThan(brakeBiasOf(st()) + 0.05);
    const stop = [{ name: 'Stop', distance: v(90), speedStart: kmh(100), speedEnd: kmh(20) }];
    const f = drive(stop).frames;
    expect(f[1]!.switches).toEqual([1]);
    expect(f.at(-1)!.switches).toEqual([0]);
    applyChoice({ op: 'switchHow', id }, 'hand');
    const h = drive(stop).frames;
    const front = (x: (typeof f)[number]) => x.utilization.FL / x.utilization.RL;
    const at = (list: typeof f, kph: number) => list.reduce((p, q) => (Math.abs(q.speed * 3.6 - kph) < Math.abs(p.speed * 3.6 - kph) ? q : p));
    expect(front(at(f, 80))).toBeGreaterThan(front(at(h, 80)) * 1.1);
    expect(front(at(f, 40))).toBeCloseTo(front(at(h, 40)), 1);
  }, slow(300000));

  it('by a signal of the user’s own', () => {
    const { id } = twoWings();
    const speed = addSignal('input'), range = addSignal('range');
    applyEdit({ op: 'signalNum', id: range, key: 'lo' }, '0');
    applyEdit({ op: 'signalNum', id: range, key: 'hi' }, '80');
    wire(`${speed}:out`, `${range}:a`);
    applyChoice({ op: 'switchHow', id }, 'auto');
    applyChoice({ op: 'switchSource', id }, 'signal');
    wire(`${range}:out`, `${id}:when`);
    applyEdit({ op: 'switchNum', id, key: 0 }, '0.5');
    const f = drive(pull).frames;
    expect(f[0]!.switches).toEqual([1]);
    expect(f.at(-1)!.switches).toEqual([0]);
  }, slow(300000));
});
