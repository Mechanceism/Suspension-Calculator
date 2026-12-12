import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { focusIn, middleOfCars, useTestView } from '../src/app/viewport/CourseView';

// Round 10, L5d (user): with two cars on the course (Results), the camera can follow either, or the middle of them.
describe('course camera focus', () => {
  it('a car by its label or between them while there are other cars, else the current car', () => {
    expect(useTestView.getState().focus).toBe('current');
    expect(focusIn('Base', ['Base'])).toBe('Base');
    expect(focusIn('between', ['Base'])).toBe('between');
    expect(focusIn('Snapshot', ['Base'])).toBe('current'); // that car isn't shown now
    expect(focusIn('between', [])).toBe('current'); // one car alone
    expect(focusIn('current', ['Base'])).toBe('current');
  });
  it('between two cars: the middle of them, headed between their headings', () => {
    const a = { pos: new THREE.Vector3(0, 0, 0), heading: 0.1, grade: 0, bank: 0.02, world: 0 };
    const b = { pos: new THREE.Vector3(4000, 200, 10000), heading: 0.5, grade: 0.04, bank: 0, world: 0.02 };
    const m = middleOfCars([a, b])!;
    expect(m.pos.toArray()).toEqual([2000, 100, 5000]);
    expect(m.heading).toBeCloseTo(0.3, 6);
    expect(m.grade).toBeCloseTo(0.02, 9);
    expect(m.bank).toBeCloseTo(0.01, 9);
    expect(m.world).toBeCloseTo(0.01, 9);
    // Headings either side of ±π: between them, not the opposite way.
    const c = middleOfCars([{ ...a, heading: Math.PI - 0.1 }, { ...a, heading: -Math.PI + 0.1 }])!;
    expect(Math.abs(c.heading)).toBeCloseTo(Math.PI, 6);
    expect(middleOfCars([])).toBeNull();
    expect(a.pos.toArray()).toEqual([0, 0, 0]); // the cars' own places untouched
  });
});
