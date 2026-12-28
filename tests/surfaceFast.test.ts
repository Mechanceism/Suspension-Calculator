import { describe, expect, it } from 'vitest';
import { surfaceMap, surfaceAt, surfaceInto, SurfaceSlot, centerAt, type SurfaceSegment } from '../src/core/tests/surface';

// Round 34, L2: the driving model's fast road lookup is the general one, to the last digit.
const foot = { half: 0.06, reach: 0.26 };
const sg = (path: 'straight' | 'left' | 'right', distance: number, radius: number, grade = 0, bank = 0, over: Partial<SurfaceSegment> = {}): SurfaceSegment =>
  ({ path, distance, radius, grade, bank, ...over });
const courses: Record<string, SurfaceSegment[]> = {
  'flat turns': [sg('straight', 30, 0), sg('left', 25, 9), sg('straight', 12, 0), sg('right', 40, 15), sg('left', 20, 60), sg('straight', 30, 0)],
  'one grade, one bank': [sg('straight', 20, 0, 0.08, 0.05), sg('left', 25, 12, 0.08, 0.05), sg('right', 25, 20, 0.08, 0.05), sg('straight', 20, 0, 0.08, 0.05), sg('left', 9, 6, 0.08, 0.05)],
  'hills': [sg('straight', 20, 0), sg('straight', 15, 0, 0.1), sg('left', 25, 12, -0.12), sg('straight', 20, 0, -0.12), sg('straight', 20, 0, 0, 0, { gradeEnd: 0.1 }), sg('right', 20, 14, 0.1)],
  'banks and a bump': [sg('straight', 20, 0), sg('left', 25, 12, 0, 0.1), sg('straight', 20, 0, 0, 0, { road: { features: [{ kind: 'bump', at: 5, length: 0.4, height: 40 }] } as never }), sg('right', 20, 14)],
};

describe('the fast road lookup', () => {
  for (const [name, segs] of Object.entries(courses)) it(`gives the general one's numbers: ${name}`, () => {
    const m = surfaceMap(segs), out = new SurfaceSlot();
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    let quick = 0;
    for (let i = 0; i < 4000; i++) {
      const at = centerAt(m, -2 + rnd() * (m.length + 4)), off = (rnd() - 0.5) * 6;
      const x = at.x - off * Math.sin(at.heading), y = at.y + off * Math.cos(at.heading);
      const hint = Math.min(segs.length - 1, Math.max(0, at.segment + Math.floor(rnd() * 3) - 1));
      const a = surfaceAt(m, x, y, hint, foot);
      surfaceInto(m, x, y, hint, foot, out);
      expect({ z: out.z, normal: { x: out.nx, y: out.ny, z: out.nz } }).toStrictEqual(a.base);
      expect(out.where).toStrictEqual(a.where);
      expect(out.rough).toStrictEqual(a.rough);
      expect(out.kink).toBe(!!a.kink);
      if (m.fast[hint]!.even) quick++;
    }
    if (name === 'flat turns' || name === 'one grade, one bank') expect(quick).toBeGreaterThan(1000);
  });
});
