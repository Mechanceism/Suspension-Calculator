import { describe, it, expect } from 'vitest';
import { carProfileDesign } from '../src/app/carProfiles';
import { buildVehicleProblem, frameTwistOf } from '../src/app/optimizer';
import { serializeProject, importProject } from '../src/app/project';
import { nodeGraph } from '../src/app/nodes/graph';
import { assembleVehicle, vehicleInputOf, type VehicleProblem } from '../src/core/optimize/vehicle';
import { solveVehicle, CORNER_IDS, type CornerId, type VehicleResult } from '../src/core/vehicle/vehicle';
import { worldCar } from '../src/core/tests/world';
import { surfaceMap } from '../src/core/tests/surface';
import type { DesignState } from '../src/app/store';
const field = (value: number, _q?: string) => ({ text: String(value), value });

// Round 31, R2: a frame that twists between its front and rear halves.
const perDeg = (v: number) => (v * 180) / Math.PI; // N·m/° → N·m/rad
const carOf = (d: DesignState) => {
  const { problem } = buildVehicleProblem(d as never);
  const geoms = Object.fromEntries(Object.entries(problem.designs).map(([r, x]) => [r, x!.geometry]));
  return { problem: { ...problem, frameTwist: undefined } as VehicleProblem, asm: assembleVehicle(problem, geoms)! };
};
const { problem: pickup, asm } = carOf(carProfileDesign('pickup'));
const soft = (k: number, p: VehicleProblem = pickup): VehicleProblem => ({ ...p, frameTwist: { stiffness: perDeg(k), damping: 0.05 } });
const solveAt = (p: VehicleProblem, c: { lateralG?: number; accelG?: number; groundOffset?: Partial<Record<CornerId, number>> }) =>
  solveVehicle(vehicleInputOf(p, asm, { lateralG: c.lateralG ?? 0, brakingG: 0, accelG: c.accelG ?? 0, ...(c.groundOffset ? { groundOffset: c.groundOffset } : {}) }));
const loads = (r: VehicleResult) => Object.fromEntries(CORNER_IDS.map((id) => [id, r.corners[id].tireLoad])) as Record<CornerId, number>;

describe('frame twist (round 31, R2)', () => {
  it('settles with the twist as a fourth unknown; a very stiff frame is the rigid car', () => {
    const rigid = solveAt(pickup, { lateralG: 0.4 });
    const stiff = solveAt(soft(1e7), { lateralG: 0.4 });
    expect(rigid.converged && stiff.converged).toBe(true);
    expect(rigid.pose.twist).toBeUndefined();
    expect(Math.abs(stiff.pose.twist!)).toBeLessThan(1e-5);
    for (const id of CORNER_IDS) expect(stiff.corners[id].tireLoad).toBeCloseTo(rigid.corners[id].tireLoad, -1);
    expect(asm.frameAxisY).toBeGreaterThan(asm.groundY);
  });

  it('a soft frame moves the load transfer toward each half carrying its own (springs in series)', () => {
    // A front much stiffer in roll than the rear (a big front bar): rigid, the front takes most of the transfer.
    const bar: VehicleProblem = { ...pickup, shared: { ...pickup.shared, front: { ...pickup.shared.front, antiRollBar: { kind: 'wheelRate', rate: 2000 } } } };
    const share = (r: VehicleResult) => {
      const l = loads(r);
      const f = Math.abs(l.FL - l.FR), b = Math.abs(l.RL - l.RR);
      return f / (f + b);
    };
    const asm2 = assembleVehicle(bar, Object.fromEntries(Object.entries(bar.designs).map(([r, x]) => [r, x!.geometry])))!;
    const at = (p: VehicleProblem) => solveVehicle(vehicleInputOf(p, asm2, { lateralG: 0.4, brakingG: 0, accelG: 0 }));
    const rigid = at(bar), mid = at(soft(3000, bar)), floppy = at(soft(300, bar));
    expect(rigid.converged && mid.converged && floppy.converged).toBe(true);
    expect(share(mid)).toBeLessThan(share(rigid));
    expect(share(floppy)).toBeLessThan(share(mid));
    // The rear half leans further than the front: the twist the same way as the body's roll.
    expect(Math.sign(floppy.pose.twist!)).toBe(Math.sign(floppy.pose.roll));
    // Its balance: k·twist is what the rear half carries about the axis (the residual is zero there, to the solver's tolerance).
    expect(Math.abs(floppy.pose.twist!)).toBeGreaterThan(Math.abs(mid.pose.twist!));
  });

  it('across a ditch (one front wheel raised) the frame takes up the warp: the diagonal loads change less, and a wheel lifts later', () => {
    const lift = (p: VehicleProblem, mm: number) => loads(solveAt(p, { groundOffset: { FL: mm } }));
    const flat = lift(pickup, 0), rigid = lift(pickup, 60), flex = lift(soft(1500), 60);
    // Raising the front left loads it and the rear right, unloads the other two.
    expect(rigid.FL - flat.FL).toBeGreaterThan(0);
    expect(rigid.RL - flat.RL).toBeLessThan(0);
    expect(Math.abs(flex.FL - flat.FL)).toBeLessThan(Math.abs(rigid.FL - flat.FL));
    // How far the wheel can be raised before a tire leaves the ground: further with the soft frame.
    const firstLift = (p: VehicleProblem) => {
      for (let mm = 20; mm <= 600; mm += 20) if (Math.min(...Object.values(lift(p, mm))) < 1) return mm;
      return Infinity;
    };
    const r = firstLift(pickup), f = firstLift(soft(1500));
    expect(r).toBeLessThan(Infinity);
    expect(f).toBeGreaterThan(r);
  });

  it('a driveshaft from the front half to a frame-mounted differential at the rear twists the frame', () => {
    const { problem, asm: a2 } = carOf(carProfileDesign('fsae'));
    const shaft = { finalDrive: 3.5, spin: 'cw' as const, from: 'front' as const, on: 'frame' as const };
    const at = (p: VehicleProblem) => solveVehicle(vehicleInputOf(p, a2, { lateralG: 0, brakingG: 0, accelG: 0.5 }));
    const rigid = at({ ...problem, torqueReaction: { rear: shaft } });
    const flex = at({ ...problem, torqueReaction: { rear: shaft }, frameTwist: { stiffness: perDeg(1500) } });
    const none = at({ ...problem, frameTwist: { stiffness: perDeg(1500) } });
    expect(rigid.converged && flex.converged && none.converged).toBe(true);
    expect(Math.abs(none.pose.twist!)).toBeLessThan(1e-6);
    // Clockwise: the rear half gets −M (its left side down).
    expect(flex.pose.twist!).toBeLessThan(-1e-5);
    expect(flex.torqueReaction!.rear!.moment).toBeLessThan(0);
  });

  it('the app: off at 0 (rigid); the stiffness, axis and damping to the solver; in the Body node; saved', () => {
    // (Round 47, B11: the pickup preset's ladder frame twists, about 5000 N·m/°; made rigid here.)
    const p0 = carProfileDesign('pickup');
    expect(p0.vehicle.frameStiffness.value).toBe(5000);
    const d: DesignState = { ...p0, vehicle: { ...p0.vehicle, frameStiffness: field(0, 'ratio') } };
    expect(frameTwistOf(d as never)).toBeUndefined();
    expect(buildVehicleProblem(d as never).problem.frameTwist).toBeUndefined();
    const body = (x: DesignState) => nodeGraph(x, 'car').nodes.find((n) => n.id === 'body')!.rows.map((r) => r.id);
    expect(body(d)).toContain('frameK');
    expect(body(d)).not.toContain('frameAxis');
    const soft2: DesignState = { ...d, vehicle: { ...d.vehicle, frameStiffness: field(2000, 'ratio'), frameAxis: field(450), frameDamping: field(8, 'percent') } };
    const ft = frameTwistOf(soft2 as never)!;
    expect(ft.stiffness).toBeCloseTo(perDeg(2000), 6);
    expect(ft.damping).toBeCloseTo(0.08, 9);
    expect(ft.axisHeight).toBe(450);
    expect(body(soft2)).toEqual(expect.arrayContaining(['frameK', 'frameAxis', 'frameDamp']));
    const { asm: a3 } = carOf(soft2);
    const inp = vehicleInputOf(buildVehicleProblem(soft2 as never).problem, a3, { lateralG: 0, brakingG: 0, accelG: 0 });
    expect(inp.frameTwist!.axisY).toBeCloseTo(a3.groundY + 450, 6);
    // Automatic axis: the frame mounts' average height.
    const auto = vehicleInputOf({ ...pickup, frameTwist: { stiffness: 1 } }, asm, { lateralG: 0, brakingG: 0, accelG: 0 });
    expect(auto.frameTwist!.axisY).toBeCloseTo(asm.frameAxisY, 9);
    const back = importProject(JSON.parse(JSON.stringify(serializeProject(soft2, 'Truck')))).design;
    expect(back.vehicle.frameStiffness.value).toBe(2000);
    expect(back.vehicle.frameAxis.value).toBe(450);
    expect(back.vehicle.frameDamping.value).toBe(8);
  });

  it('over time the same: the world settles across the raised wheel to the steady solve’s twist', () => {
    const FLAT = surfaceMap([{ distance: 60, path: 'straight', radius: 0, grade: 0, bank: 0 }]);
    const p = soft(1500);
    const car = worldCar(p, asm, FLAT);
    const st = car.place(10);
    expect(st.tw).toBeDefined();
    car.hold({ FL: 60 });
    let e = car.step(st, 0.002);
    for (let i = 0; i < 1500; i++) e = car.step(st, 0.002);
    const steady = solveAt(p, { groundOffset: { FL: 60 } });
    const r = car.result(st, e);
    expect(Math.abs(st.tw![1])).toBeLessThan(0.01);
    expect(Math.abs(steady.pose.twist!)).toBeGreaterThan(1e-4);
    expect(r.pose.twist! / steady.pose.twist!).toBeGreaterThan(0.9);
    expect(r.pose.twist! / steady.pose.twist!).toBeLessThan(1.1);
  });
});
