// Round 18, S7 (GOALS): "Crash energy (too much bouncing; a crushing frame would be hard to understand): … bump stop types
// that absorb (rubber / urethane: about half returned; hydraulic: a damper in the last part of travel); past a rated force
// at the travel end the frame gives way at a constant force and doesn't spring back — a Fail with the energy taken and
// about how far it bent, nothing deformed on screen."
import { describe, it, expect } from 'vitest';
import { assembleVehicle, type VehicleProblem, type TireForceModel } from '../src/core';
import type { VehicleDesignIn } from '../src/core/optimize/vehicle';
import { worldCar, type WorldState } from '../src/core/tests/world';
import { surfaceMap, type SurfaceSegment } from '../src/core/tests/surface';
import { frameFindings } from '../src/core/tests/rideWorld';
import { PROFILES } from '../src/core/tests/checks';
import { CORNER_IDS, type CornerId } from '../src/core/vehicle/vehicle';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { serializeProject, importProject } from '../src/app/project';
import { defaultDesign, type DesignState } from '../src/app/store';
import type { BumpStopKind } from '../src/core/suspension/spring';

const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const profile = { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const des = { geometry: geom, profile, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12, damping: { bump: 1500, rebound: 2500 } };
const base = (bumpStop?: VehicleDesignIn['bumpStop']): VehicleProblem => ({
  designs: { FL: { ...des, ...(bumpStop ? { bumpStop } : {}) } }, roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' },
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } }, rear: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
  ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 },
});
const flat: SurfaceSegment[] = [{ distance: 400, path: 'straight', radius: 0, grade: 0, bank: 0 }];
const car = (p: VehicleProblem) => worldCar(p, assembleVehicle(p, { FL: geom })!, surfaceMap(flat));

describe('bump stop kinds (S7)', () => {
  // The FL wheel 40 mm into its 50 mm of bump, its stop 5 mm pressed (engaging 5 mm longer than the spring is there).
  const Q = 0.04, X = 5, RATE = 400;
  const lengthAt = (q: number) => { const c = car(base()); const st = c.place(10); st.q[0] = q; return c.evaluate(st).spring.FL.length; };
  const L = lengthAt(Q), dL = (lengthAt(Q + 1e-4) - lengthAt(Q - 1e-4)) / 0.2;
  /** The power the stop takes (W) with FL moving at qd (m/s; + up into bump) over what an elastic stop takes. */
  const extra = (kind: BumpStopKind, qd: number, damping = 0) => {
    const at = (k: BumpStopKind) => {
      const c = car(base({ length: L + X, rate: RATE, kind: k, damping }));
      const st: WorldState = c.place(10);
      st.q[0] = Q; st.qd[0] = qd;
      return c.evaluate(st).diss;
    };
    return at(kind) - at('elastic');
  };

  it('rubber / urethane: a third more force going on than coming off (half its energy back), either way it moves', () => {
    expect(dL).toBeLessThan(0);
    for (const qd of [0.5, -0.5]) {
      // (1/3)·k·x of hysteresis at the stop's speed |dL·qd| (the turn-over at 1 cm/s long past).
      expect(extra('rubber', qd)).toBeCloseTo(((RATE * X) / 3) * Math.abs(dL * qd), 0);
    }
    // At rest none: it holds the car as an elastic stop does.
    expect(Math.abs(extra('rubber', 0))).toBeLessThan(1e-6);
    // The loop: (1 + 1/3)·E going on, (1 − 1/3)·E coming off — half back.
    expect((1 - 1 / 3) / (1 + 1 / 3)).toBeCloseTo(0.5, 9);
  });

  it('hydraulic: a damper while it is pressed in, nothing on the way back out', () => {
    const c = 5000;
    expect(extra('hydraulic', 0.5, c)).toBeCloseTo(c * (dL * 0.5) ** 2, 0);
    expect(Math.abs(extra('hydraulic', -0.5, c))).toBeLessThan(1e-6);
  });

  it('a stop not pressed does nothing, whatever its kind', () => {
    const c = car(base({ length: L - 20, rate: RATE, kind: 'rubber' })), e = car(base({ length: L - 20, rate: RATE }));
    const s1 = c.place(10), s2 = e.place(10);
    s1.q[0] = s2.q[0] = Q; s1.qd[0] = s2.qd[0] = 0.5;
    expect(c.evaluate(s1).diss).toBeCloseTo(e.evaluate(s2).diss, 9);
  });
});

describe('the frame giving way (S7)', () => {
  /** A 0.8 m flat drop, followed 1.5 s: how high it bounced back (m, from rest) and what gave. */
  const drop = (giveX: number | null) => {
    const c = car(base({ length: 0, rate: 400 }));
    const st = c.place(10);
    if (giveX !== null) c.setFrameGive(Object.fromEntries(CORNER_IDS.map((id) => [id, giveX * c.staticLoad[id]])));
    const z0 = st.p[2];
    st.p = [st.p[0], st.p[1], z0 + 0.8];
    st.v = [0, 0, 0]; st.w = [0, 0, 0]; st.qd = [0, 0, 0, 0];
    let bottom = Infinity, bottomT = 0, back = -Infinity, peak = 0;
    for (let n = 1; n * 0.002 < 1.5; n++) {
      const e = c.step(st, 0.002);
      const z = st.p[2] - z0;
      if (z < bottom) { bottom = z; bottomT = n; }
      if (n > bottomT + 10 && z > back) back = z;
      for (const id of CORNER_IDS) if (st.q[CORNER_IDS.indexOf(id)]! * 1000 >= 50 - 1e-6) peak = Math.max(peak, e.tires[id].load / c.staticLoad[id]);
    }
    return { back, gave: c.frameGave(), peak, car: c };
  };
  const stiff = drop(null), give = drop(4);

  it('past its rating at the travel stop it gives way at that force, bending and taking the energy, never springing back', () => {
    // Without it the tires take the hit at the stop, far past 4× the static load.
    expect(stiff.peak).toBeGreaterThan(4.5);
    expect(CORNER_IDS.every((id) => stiff.gave[id].mm === 0)).toBe(true);
    // With it: the force at a tire on its stop is held to the rating.
    expect(give.peak).toBeLessThan(4 * 1.02);
    for (const id of CORNER_IDS) {
      const g = give.gave[id];
      expect(g.mm).toBeGreaterThan(1);
      // A constant force: the energy is that force times how far it bent.
      expect(g.J).toBeCloseTo((4 * give.car.staticLoad[id] * g.mm) / 1000, 6);
    }
  });

  it('less of the landing comes back as a bounce', () => {
    expect(give.back).toBeLessThan(stiff.back);
  });

  it('placing the car again straightens it (a new run); a saved state carries what bent', () => {
    const c = give.car, m = c.memory(), bent = c.frameGave().FL.mm;
    c.place(10);
    expect(c.frameGave().FL.mm).toBe(0);
    c.recall(m);
    expect(c.frameGave().FL.mm).toBeCloseTo(bent, 9);
  });

  it('a Fail with the energy taken and about how far it bent; by default it gives at 6× the static load', () => {
    expect(PROFILES.default.checks.frameGive).toEqual({ severity: 'fail', threshold: 6 });
    const zero = Object.fromEntries(CORNER_IDS.map((id) => [id, { mm: 0, J: 0 }])) as Record<CornerId, { mm: number; J: number }>;
    const out: Parameters<typeof frameFindings>[5] = [];
    frameFindings('fail', 6, zero, { ...zero, RL: { mm: 37.4, J: 1234 } }, { RL: 1.234 }, out);
    expect(out).toEqual([{ check: 'frameGive', severity: 'fail', corners: ['RL'], t: 1.234, text: 'RL: the frame gave way at its bump travel stop at 1.23 s: 1.23 kJ taken, bent about 37 mm (it gives at 6× its static load at the tire)' }]);
  });
});

describe('saved with the design (S7)', () => {
  const roundTrip = (d: DesignState) => importProject(JSON.parse(JSON.stringify(serializeProject(d, 'Test car'))));
  it('the bump stop kind and a hydraulic stop damping round-trip; an elastic stop writes nothing new', () => {
    const d = defaultDesign();
    const root = 'FL' as const;
    const corners = { ...d.corners, [root]: { ...d.corners[root], bumpStopKind: 'hydraulic' as const, damper: { ...d.corners[root].damper, bumpStopDamping: { text: '7000', value: 7000 } } } };
    const r = roundTrip({ ...d, corners, bumpStopKind: 'hydraulic', damper: corners[root].damper });
    expect(r.warnings).toEqual([]);
    expect(r.design.corners[root].bumpStopKind).toBe('hydraulic');
    expect(r.design.corners[root].damper.bumpStopDamping.value).toBe(7000);
    const plain = serializeProject(d, 'Plain') as unknown as { corners: Record<string, { damper: Record<string, unknown> }> };
    expect(JSON.stringify(plain)).not.toContain('bumpStopKind');
  });
});
