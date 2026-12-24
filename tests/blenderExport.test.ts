// Round 25, Z6: the Blender script: Blender's frame, the sweeps, the points' and parts' motion, the bones, the sizes.
import { describe, it, expect, beforeEach } from 'vitest';
import { writeFileSync } from 'node:fs';
import { useApp, defaultDesign } from '../src/app/store';
import { SUSPENSION_KINDS } from '../src/core/suspension/doubleWishbone';
import { blenderData, blenderPython, blenderZip, quatOf, sweepFrames, DEFAULT_BLENDER, BLENDER_SCRIPT, type BlenderData } from '../src/app/blenderExport';

const st = () => useApp.getState();
type V3 = [number, number, number];

/** A unit quaternion [w, x, y, z] turning a vector. */
function rotate(q: number[], v: V3): V3 {
  const [w, x, y, z] = q as [number, number, number, number];
  const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  return [v[0] + w * t[0]! + (y * t[2]! - z * t[1]!), v[1] + w * t[1]! + (z * t[0]! - x * t[2]!), v[2] + w * t[2]! + (x * t[1]! - y * t[0]!)];
}
const at = (d: BlenderData, name: string, i: number): V3 => {
  const p = d.points.find((x) => x.name === name)!;
  return p.keys ? (p.keys.slice(3 * i, 3 * i + 3) as V3) : p.rest;
};
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('the Blender script', () => {
  beforeEach(() => { useApp.setState({ ...defaultDesign(), measureFrame: undefined, droop: 50, bump: 50 }); });

  it('Blender’s frame: metres, Z up, the car facing −Y, the origin on the ground mid-car', () => {
    const d = blenderData(st(), { ...DEFAULT_BLENDER, sweeps: { bump: false, roll: false, steer: false } });
    const g = st().geom;
    const wb = st().vehicle.wheelbase.value;
    const [hx, hy, hz] = g.points.wheelCenter.map((f) => f.value) as V3;
    const fl = d.points.find((p) => p.name === 'FL_Hub_Ctr')!.rest, fr = d.points.find((p) => p.name === 'FR_Hub_Ctr')!.rest;
    const rl = d.points.find((p) => p.name === 'RL_Hub_Ctr')!.rest;
    expect(fl[0]).toBeCloseTo(hx / 1000, 4); // left is +X
    expect(fr[0]).toBeCloseTo(-hx / 1000, 4);
    expect(fl[1]).toBeCloseTo(-(hz + wb / 2) / 1000, 4); // the front at −Y
    expect(rl[1]).toBeCloseTo(-(hz - wb + wb / 2) / 1000, 4);
    // The hub's height above the ground is about the tire's radius.
    expect(fl[2]).toBeGreaterThan(0.8 * g.scalars.tireDiameter.value / 2000);
    expect(fl[2]).toBeLessThan(1.2 * g.scalars.tireDiameter.value / 2000);
    expect(d.frameEnd).toBe(1);
    expect(d.points.every((p) => p.keys === null)).toBe(true);
    // Facing +Y: X and Y turned over.
    const e = blenderData(st(), { ...DEFAULT_BLENDER, forward: '+Y', sweeps: { bump: false, roll: false, steer: false } });
    const fl2 = e.points.find((p) => p.name === 'FL_Hub_Ctr')!.rest;
    expect(fl2[0]).toBeCloseTo(-fl[0], 5); expect(fl2[1]).toBeCloseTo(-fl[1], 5); expect(fl2[2]).toBeCloseTo(fl[2], 5);
  });

  it('the sweeps: their frames and markers at the frame rate', () => {
    const r = { bump: 50, droop: 40, rack: 30 };
    const a = sweepFrames(DEFAULT_BLENDER, r);
    expect(a.frames.length).toBe(1 + 48 + 48 + 72);
    expect(a.markers.map((m) => m[0])).toEqual(['Design', 'Bump and droop', 'Roll', 'Steering, lock to lock']);
    expect(a.markers[2]![1]).toBe(50);
    expect(Math.max(...a.frames.map((f) => f.travel.FL))).toBeCloseTo(50, 6);
    expect(Math.min(...a.frames.map((f) => f.travel.FL))).toBeCloseTo(-40, 6);
    expect(Math.max(...a.frames.map((f) => f.rack))).toBeCloseTo(30, 6);
    expect(sweepFrames({ ...DEFAULT_BLENDER, fps: 60, sweeps: { bump: true, roll: false, steer: false } }, r).frames.length).toBe(121);
  });

  it('through bump the hubs rise by the travel; in roll the sides go opposite ways', () => {
    const d = blenderData(st());
    const bumpAt = d.markers.find((m) => m[0] === 'Bump and droop')![1] - 1 + 12; // a quarter of 48 frames: full bump
    expect(at(d, 'FL_Hub_Ctr', bumpAt)[2] - at(d, 'FL_Hub_Ctr', 0)[2]).toBeCloseTo(0.05, 2);
    expect(at(d, 'RR_Hub_Ctr', bumpAt)[2] - at(d, 'RR_Hub_Ctr', 0)[2]).toBeCloseTo(0.05, 2);
    const rollAt = d.markers.find((m) => m[0] === 'Roll')![1] - 1 + 12;
    expect(at(d, 'FL_Hub_Ctr', rollAt)[2] - at(d, 'FL_Hub_Ctr', 0)[2]).toBeGreaterThan(0.03);
    expect(at(d, 'FR_Hub_Ctr', rollAt)[2] - at(d, 'FR_Hub_Ctr', 0)[2]).toBeLessThan(-0.03);
    // The chassis points stay put; a frame's hub returns at the sweep's end.
    expect(d.points.find((p) => p.name === 'FL_UCA_Fwd')!.keys).toBeNull();
    expect(dist(at(d, 'FL_Hub_Ctr', d.frameEnd - 1), at(d, 'FL_Hub_Ctr', 0))).toBeLessThan(1e-4);
  });

  it('a bone on a part moves exactly as the part does: its ends where the points are, every frame', () => {
    const d = blenderData(st());
    const bodies = new Map(d.bodies.map((b) => [b.name, b.keys]));
    const legs = d.bones.filter((b) => b.part === 'uca' && b.a.startsWith('FL_'));
    expect(legs.length).toBe(2);
    for (const b of legs) expect(b.body).toBe('FL_uca');
    expect(d.bones.find((b) => b.part === 'upright' && b.a.startsWith('FL_'))!.body).toBe('FL_upright');
    let worst = 0;
    for (const b of d.bones.filter((x) => x.body)) {
      const k = bodies.get(b.body!)!;
      expect(k.length).toBe(7 * d.frameEnd);
      for (let i = 0; i < d.frameEnd; i += 7) {
        const t = k.slice(7 * i, 7 * i + 3) as V3, q = k.slice(7 * i + 3, 7 * i + 7);
        expect(Math.hypot(...q)).toBeCloseTo(1, 5);
        for (const n of [b.a, b.b]) {
          const r = d.points.find((p) => p.name === n)!.rest;
          const p = rotate(q, r).map((v, j) => v + t[j]!) as V3;
          worst = Math.max(worst, dist(p, at(d, n, i)));
        }
      }
    }
    expect(worst).toBeLessThan(1e-4);
    // The rods between parts are aimed end to end; the spring stretches.
    const tie = d.bones.find((b) => b.part === 'tieRod' && b.a.startsWith('FL_'))!;
    expect(tie.body).toBeNull(); expect(tie.stretch).toBe(false);
    const spring = d.bones.find((b) => b.part === 'spring' && b.a.startsWith('FL_'))!;
    expect(spring.body).toBeNull(); expect(spring.stretch).toBe(true);
    // Each wheel rides on its upright.
    for (const w of d.wheels) expect(w.body).toBe(`${w.corner}_upright`);
    expect(d.notes).toEqual([]);
  });

  it('a rotation matrix to a quaternion and back', () => {
    for (const [ax, an] of [[[1, 0, 0], 0.3], [[0, 1, 0], 2.9], [[0, 0, 1], -3.1], [[0.6, 0, 0.8], 1.7]] as const) {
      const [x, y, z] = ax; const c = Math.cos(an), s = Math.sin(an), C = 1 - c;
      const m = [c + x * x * C, x * y * C - z * s, x * z * C + y * s, y * x * C + z * s, c + y * y * C, y * z * C - x * s, z * x * C - y * s, z * y * C + x * s, c + z * z * C];
      const q = quatOf(m);
      const v: V3 = [0.2, -0.7, 0.4];
      const want = [0, 1, 2].map((i) => m[3 * i]! * v[0] + m[3 * i + 1]! * v[1] + m[3 * i + 2]! * v[2]) as V3;
      expect(dist(rotate(q, v), want)).toBeLessThan(1e-12);
    }
  });

  it('every suspension type: bones between points that are there, wheels on a part', () => {
    for (const kind of SUSPENSION_KINDS) {
      useApp.setState({ ...defaultDesign(), measureFrame: undefined, droop: 50, bump: 50 });
      st().setSuspensionKindFor('FL', kind);
      const d = blenderData(st(), { ...DEFAULT_BLENDER, fps: 24 });
      const names = new Set(d.points.map((p) => p.name));
      for (const b of d.bones) { expect(names.has(b.a), `${kind} ${b.name}`).toBe(true); expect(names.has(b.b), `${kind} ${b.name}`).toBe(true); }
      expect(new Set(d.bones.map((b) => b.name)).size, kind).toBe(d.bones.length);
      for (const b of d.bones) expect(b.name.length, b.name).toBeLessThan(64);
      for (const w of d.wheels.filter((x) => x.corner === 'FL' || x.corner === 'FR')) expect(w.body, `${kind} ${w.corner}`).not.toBeNull();
      if (kind !== 'custom') expect(d.bones.length, kind).toBeGreaterThan(8);
    }
  });

  it('sizes: generic, or the Strength menu’s tube', () => {
    const tube = { source: 'tube' as const, material: '4130', od: 16, wall: 1.65 };
    useApp.setState({ strength: { ...st().strength, parts: { FL: { 'tie rod': tube } } } });
    const g = blenderData(st(), { ...DEFAULT_BLENDER, detail: 'generic', sweeps: { bump: false, roll: false, steer: false } });
    const s = blenderData(st(), { ...DEFAULT_BLENDER, detail: 'strength', sweeps: { bump: false, roll: false, steer: false } });
    const tie = (d: BlenderData, c: string) => d.bones.find((b) => b.part === 'tieRod' && b.a.startsWith(c))!;
    expect(tie(g, 'FL').radius).toBeCloseTo(0.009, 6); expect(tie(g, 'FL').sized).toBe('generic');
    expect(tie(s, 'FL').radius).toBeCloseTo(0.008, 6); expect(tie(s, 'FL').sized).toBe('strength');
    // (Linked left and right: the right shares the left's strengths.)
    expect(tie(s, 'FR').sized).toBe('strength');
    expect(tie(s, 'RL').sized).toBe('generic');
  });

  it('the script carries its data as JSON; the zip holds it and a note', () => {
    const d = blenderData(st(), DEFAULT_BLENDER, 'Test car');
    const py = blenderPython(d);
    const json = /DATA = json\.loads\(r'''([\s\S]*?)'''\)/.exec(py)![1]!;
    expect(JSON.parse(json).points.length).toBe(d.points.length);
    expect(py).toContain('def run():');
    const zip = blenderZip(st(), DEFAULT_BLENDER, 'Test car');
    const text = new TextDecoder().decode(zip);
    expect(text).toContain(`${BLENDER_SCRIPT}/${BLENDER_SCRIPT}.py`);
    expect(text).toContain(`${BLENDER_SCRIPT}/README.txt`);
    // (Written out for a Python check when asked: one per detail.)
    if (process.env.SC_BLENDER_OUT) {
      for (const detail of ['points', 'generic', 'strength'] as const) writeFileSync(`${process.env.SC_BLENDER_OUT}-${detail}.py`, blenderPython(blenderData(st(), { ...DEFAULT_BLENDER, detail }, 'Test car')));
    }
  });
});
