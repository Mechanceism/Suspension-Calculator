import { describe, expect, it } from 'vitest';
import { surfaceMap, locate, roadZ, surfaceAt, centerAt, type SurfaceSegment } from '../src/core/tests/surface';
import { course } from '../src/core/tests/course';
import { wheelHeights } from '../src/core/tests/road';

const deg = Math.PI / 180;
const seg = (o: Partial<SurfaceSegment>): SurfaceSegment => ({ distance: 20, path: 'straight', radius: 30, grade: 0, bank: 0, ...o });

const mixed: SurfaceSegment[] = [
  seg({ distance: 25 }),
  seg({ distance: 40, path: 'left', radius: 30, bank: 8 * deg }),
  seg({ distance: 15, grade: 4 * deg, gradeEnd: -6 * deg }),
  seg({ distance: 35, path: 'right', radius: 20, grade: -6 * deg, bank: -5 * deg }),
  seg({ distance: 30, path: 'left', radius: 25, grade: -2 * deg, gradeEnd: 5 * deg }),
  seg({ distance: 20, grade: 3 * deg }),
];

describe('the road in the world (round 11, M3a)', () => {
  it('finds each point of the drawn centerline where it was drawn', () => {
    const m = surfaceMap(mixed);
    let hint = 0;
    for (const p of course(mixed, 0.5)) {
      const w = locate(m, p.x, p.y, hint);
      hint = w.segment;
      expect(w.total).toBeCloseTo(p.total, 4);
      expect(Math.abs(w.lateral)).toBeLessThan(1e-6);
      expect(Math.cos(w.heading - p.heading)).toBeCloseTo(1, 8);
      expect(w.grade).toBeCloseTo(p.grade, 6);
      expect(roadZ(m, p.x, p.y, hint).z).toBeCloseTo(p.z, 5);
    }
  });

  it('measures the offset across the road; the bank tilts it (+ = the left side lower)', () => {
    const m = surfaceMap(mixed);
    const c = centerAt(m, 25 + 20); // mid-arc, bank 8°
    for (const n of [-1.5, -0.4, 0.7, 2]) {
      const x = c.x - n * Math.sin(c.heading), y = c.y + n * Math.cos(c.heading);
      const r = roadZ(m, x, y, 1);
      expect(r.where.lateral).toBeCloseTo(n, 6);
      expect(r.where.total).toBeCloseTo(45, 6);
      expect(r.z).toBeCloseTo(c.z - n * Math.tan(8 * deg), 6);
    }
  });

  it('puts the bumps and potholes under each wheel where the old per-wheel offsets did', () => {
    const road = { rough: { seed: 7, maxHeight: 30, scale: 0.8, coverage: 0.6 }, features: [{ kind: 'bump' as const, at: 6, length: 0.5, height: 60, side: 'left' as const }, { kind: 'pothole' as const, at: 9, length: 0.8, height: 40, side: 'both' as const }] };
    const m = surfaceMap([seg({ distance: 30, road })]);
    const wb = 2.6, ht = 0.78;
    for (let s = wb; s <= 28; s += 0.37) {
      const old = wheelHeights(road, s, wb, ht);
      expect(roadZ(m, s, ht).z * 1000).toBeCloseTo(old.FL, 6);
      expect(roadZ(m, s, -ht).z * 1000).toBeCloseTo(old.FR, 6);
      expect(roadZ(m, s - wb, ht).z * 1000).toBeCloseTo(old.RL, 6);
      expect(roadZ(m, s - wb, -ht).z * 1000).toBeCloseTo(old.RR, 6);
    }
  });

  it('has no steps across the joins: a change of bank eases in, 1 m along per cm 1 m out (at least 4 m)', () => {
    const m = surfaceMap(mixed);
    // 1 m left of the centerline, the whole course in 2 cm steps: the height changes smoothly.
    let prev: number | null = null, worst = 0, hint = 0;
    for (let d = -5; d <= m.length + 5; d += 0.02) {
      const c = centerAt(m, d);
      const x = c.x - Math.sin(c.heading), y = c.y + Math.cos(c.heading);
      const r = roadZ(m, x, y, hint);
      hint = r.where.segment;
      if (prev !== null) worst = Math.max(worst, Math.abs(r.z - prev));
      prev = r.z;
    }
    // The steepest: the 6° grade (2.1 mm per 2 cm) plus the 8° bank coming in over 14 m (0.2 mm) — a step of the
    // bank at the join would be 140 mm at 1 m out.
    expect(worst).toBeLessThan(0.003);
  });

  it('eases a big change of bank over its runoff: 0 → 24° over 44.5 m (1 m along per cm 1 m out), at most half of a short segment', () => {
    const bankAtD = (m: ReturnType<typeof surfaceMap>, d: number) => { const c = centerAt(m, d); return locate(m, c.x, c.y).bank; };
    const m = surfaceMap([seg({ distance: 100 }), seg({ distance: 100, bank: 24 * deg })]);
    const L = Math.tan(24 * deg) / 0.01;
    expect(bankAtD(m, 100)).toBeCloseTo(12 * deg, 6);
    expect(bankAtD(m, 100 - L / 2 + 0.5)).toBeCloseTo((24 * deg * 0.5) / L, 6);
    expect(bankAtD(m, 100 - L / 2 - 0.5)).toBe(0);
    expect(bankAtD(m, 100 + L / 2 + 0.5)).toBeCloseTo(24 * deg, 9);
    // A 20 m segment between: the ease takes at most its half on each side.
    const s = surfaceMap([seg({ distance: 100 }), seg({ distance: 20, bank: 24 * deg }), seg({ distance: 100 })]);
    expect(bankAtD(s, 110)).toBeCloseTo(24 * deg, 9);
    expect(bankAtD(s, 100)).toBeCloseTo(12 * deg, 6);
    // A small change still over the 4 m least: 0 → 1° (1.7 m by its runoff).
    const t = surfaceMap([seg({ distance: 50 }), seg({ distance: 50, bank: 1 * deg })]);
    expect(bankAtD(t, 51)).toBeCloseTo(0.75 * deg, 6);
  });

  it('goes straight on before the start and past the end', () => {
    const m = surfaceMap(mixed);
    const before = locate(m, -10, 0.5);
    expect(before.segment).toBe(0);
    expect(before.total).toBeCloseTo(-10, 6);
    expect(before.lateral).toBeCloseTo(0.5, 6);
    const end = centerAt(m, m.length);
    const x = end.x + 8 * Math.cos(end.heading), y = end.y + 8 * Math.sin(end.heading);
    const past = roadZ(m, x, y, mixed.length - 1);
    expect(past.where.segment).toBe(mixed.length - 1);
    expect(past.where.total).toBeCloseTo(m.length + 8 / Math.cos(3 * deg), 6);
    expect(past.z).toBeCloseTo(end.z + 8 * Math.tan(3 * deg), 6);
  });

  it('keeps a car on the part of a course it is driving where the course passes near itself', () => {
    // A hairpin: out 30 m, a 180° turn of 2 m radius, back 30 m — the two legs 4 m apart.
    const m = surfaceMap([seg({ distance: 30 }), seg({ distance: 2 * Math.PI, path: 'left', radius: 2 }), seg({ distance: 30 })]);
    const back = locate(m, 15, 4, 2);
    expect(back.segment).toBe(2);
    expect(back.lateral).toBeCloseTo(0, 6);
    expect(Math.cos(back.heading - Math.PI)).toBeCloseTo(1, 8);
    const out = locate(m, 15, 0.5, 0);
    expect(out.segment).toBe(0);
    expect(out.lateral).toBeCloseTo(0.5, 6);
  });

  it('gives the surface normal: tilted by the grade and the bank', () => {
    const m = surfaceMap([seg({ distance: 20, grade: 10 * deg }), seg({ distance: 20, bank: 12 * deg })]);
    const up = surfaceAt(m, 8, 0.3);
    expect(up.normal.x).toBeCloseTo(-Math.sin(10 * deg), 4);
    expect(up.normal.y).toBeCloseTo(0, 6);
    const c = centerAt(m, 30);
    const banked = surfaceAt(m, c.x, c.y, 1);
    // Heading along +x: left is +y, the left side lower, so the normal leans to the left.
    expect(banked.normal.y).toBeCloseTo(Math.sin(12 * deg), 4);
    expect(Math.hypot(banked.normal.x, banked.normal.y, banked.normal.z)).toBeCloseTo(1, 9);
  });

  it('lays an arc that changes grade out exactly: turning by its road distance, over the ground at cos(grade)', () => {
    const sgs = [seg({ distance: 10 }), seg({ distance: 40, path: 'right', radius: 18, grade: -4 * deg, gradeEnd: 12 * deg })];
    const m = surfaceMap(sgs);
    // Step by step: 0.1 mm road steps, midpoint rule.
    let x = 10, y = 0, h = 0;
    const ds = 1e-4, k = (16 * deg) / 40;
    for (let s = 0; s < 40; s += ds) {
      const g = -4 * deg + k * (s + ds / 2), hm = h - ds / 2 / 18;
      x += ds * Math.cos(g) * Math.cos(hm); y += ds * Math.cos(g) * Math.sin(hm);
      h -= ds / 18;
    }
    const end = centerAt(m, 50);
    expect(end.x).toBeCloseTo(x, 5);
    expect(end.y).toBeCloseTo(y, 5);
    expect(end.heading).toBeCloseTo(-40 / 18, 9);
    const w = locate(m, end.x, end.y, 1);
    expect(w.total).toBeCloseTo(50, 6);
  });

  it('the normal from the road slopes matches the finite differences of the height (arcs, grade changes, bank easing, rough road)', () => {
    const road = { rough: { seed: 3, maxHeight: 25, scale: 1.2, coverage: 1 }, features: [{ kind: 'bump' as const, at: 4, length: 1.5, height: 50, side: 'both' as const }] };
    const sgs = [...mixed.slice(0, 2), seg({ distance: 20, path: 'right', radius: 15, bank: -10 * deg, road }), ...mixed.slice(2)];
    const m = surfaceMap(sgs);
    let worst = 0;
    for (let d = 0.3; d < m.length; d += 0.71) {
      for (const n of [-1.3, 0, 0.9]) {
        const c = centerAt(m, d);
        const x = c.x - n * Math.sin(c.heading), y = c.y + n * Math.cos(c.heading);
        const sp = surfaceAt(m, x, y, c.segment);
        const e = 1e-4, seg0 = sp.where.segment;
        const gx = (roadZ(m, x + e, y, seg0).z - roadZ(m, x - e, y, seg0).z) / (2 * e);
        const gy = (roadZ(m, x, y + e, seg0).z - roadZ(m, x, y - e, seg0).z) / (2 * e);
        const k = 1 / Math.sqrt(1 + gx * gx + gy * gy);
        worst = Math.max(worst, Math.hypot(sp.normal.x + gx * k, sp.normal.y + gy * k, sp.normal.z - k));
      }
    }
    expect(worst).toBeLessThan(2e-3);
  });

  it('places a distance on the centerline where the lookup finds it again', () => {
    const m = surfaceMap(mixed);
    let hint = 0;
    for (let d = 0; d <= m.length; d += 3.3) {
      const c = centerAt(m, d);
      const w = locate(m, c.x, c.y, hint);
      hint = w.segment;
      expect(w.total).toBeCloseTo(d, 5);
      expect(Math.abs(w.lateral)).toBeLessThan(1e-6);
    }
  });
});
