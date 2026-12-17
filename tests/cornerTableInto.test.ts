import { describe, it, expect } from 'vitest';
import { DoubleWishbone, CornerTable } from '../src/core';
import type { CornerSampleAt } from '../src/core/vehicle/cornerTable';
import { SAMPLE_LAYOUTS } from '../src/examples/sampleLayouts';

const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;

// Round 14, the restructure: the world model reads its corner tables into its own records (atInto / wcInto) instead of a
// new object a read; the lap times stay the same to the last digit only if these give exactly at() / wcAt().
describe('corner table reads into a record', () => {
  it('atInto and wcInto give exactly at() and wcAt(), inside the table and past its ends', () => {
    const table = new CornerTable(new DoubleWishbone(geom), 0, [-50, 50]);
    const v = () => ({ x: 0.5, y: 0.5, z: 0.5 });
    const out: CornerSampleAt = { wc: v(), cp: v(), axis: v(), L: 0, ex: v(), dwc: v(), dcp: v(), dcpm: v(), dL: 0, dex: v() };
    const wc = v();
    for (const q of [-80, -50, -49.3, -12.25, 0, 0.001, 7.5, 33.3, 49.9, 50, 75]) {
      const a = table.at(q);
      const b = table.atInto(q, out);
      expect(b).toBe(out);
      // Every field, to the bit (toEqual on numbers is Object.is: 0 and −0 differ).
      expect({ ...b, wc: { ...b.wc }, cp: { ...b.cp }, axis: { ...b.axis }, ex: { ...b.ex }, dwc: { ...b.dwc }, dcp: { ...b.dcp }, dcpm: { ...b.dcpm }, dex: { ...b.dex } }).toEqual(a);
      expect({ ...table.wcInto(q, wc) }).toEqual(table.wcAt(q));
    }
  });
});
