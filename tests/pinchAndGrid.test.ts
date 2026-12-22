// Round 22, W4 (user: "the other tabs with ortho barely zoom in or out now … using the track pad … There is also a
// really odd ground grid shake and tiling issue when in perspective"): a touchpad pinch reaches the page as wheel
// events with Ctrl held, which the camera controls took at a tenth of a wheel step (and, in perspective, as a
// change of lens); the ground grid's plane was tens of kilometres across.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { OrbitControls } from 'three-stdlib';
import { pinchScale } from '../src/app/viewport/Viewport';
import { groundGridArgs } from '../src/app/viewport/GroundGrid';
import { wheelZoomFactor, wheelZoomsBySize, type WheelControls } from '../src/app/viewport/CourseView';

// W5 (user: "now tests tab dynamic perspective moves way too sensitive. Is there a way to distinguish trackpad from
// mouse commands"): the Dynamic view's orbit controls took a 5 % step for every wheel event, however small.
describe('Dynamic view wheel (W5)', () => {
  const wheel = (deltaY: number, ctrlKey = false, deltaMode = 0) => ({ deltaY, deltaMode, ctrlKey });

  it('a mouse notch (100 px, or 3 lines) is still the controls’ one 5 % step', () => {
    expect(wheelZoomFactor(wheel(-100))).toBeCloseTo(1 / 0.95, 12);
    expect(wheelZoomFactor(wheel(100))).toBeCloseTo(0.95, 12);
    expect(wheelZoomFactor(wheel(-3, false, 1))).toBeCloseTo(1 / 0.95, 12);
    // A bigger step (a fast spin, a scaled display) is one step too, as theirs was.
    expect(wheelZoomFactor(wheel(-250))).toBeCloseTo(1 / 0.95, 12);
  });

  it('a touchpad swipe of 40 events of 5 px zooms as two notches, not 40 steps', () => {
    let k = 1;
    for (let i = 0; i < 40; i++) k *= wheelZoomFactor(wheel(-5));
    expect(k).toBeCloseTo(Math.pow(1 / 0.95, 2), 9);
    expect(Math.pow(1 / 0.95, 40)).toBeGreaterThan(7.6); // what the controls did
  });

  it('a pinch (Ctrl held) follows the fingers, as in the other views', () => {
    expect(wheelZoomFactor(wheel(-30, true))).toBeCloseTo(pinchScale(-30), 12);
  });

  it('with the real orbit controls: the wheel moves the camera by its size, and a listener after it never sees it', () => {
    const cam = new THREE.PerspectiveCamera();
    cam.position.set(0, 0, 1000);
    const c = new OrbitControls(cam);
    const el = new EventTarget();
    const undo = wheelZoomsBySize(c as unknown as WheelControls, el);
    let theirs = 0;
    el.addEventListener('wheel', () => { theirs++; });
    const ev = () => Object.assign(new Event('wheel', { cancelable: true }), { deltaY: -5, deltaMode: 0, ctrlKey: false });
    for (let i = 0; i < 40; i++) {
      const e = ev();
      el.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true); // the page doesn't scroll (or zoom, for a pinch)
    }
    expect(cam.position.length()).toBeCloseTo(1000 * 0.95 * 0.95, 6);
    expect(theirs).toBe(0);
    // Taken off: the event passes on again, and the camera stays.
    undo();
    el.dispatchEvent(ev());
    expect(theirs).toBe(1);
    expect(cam.position.length()).toBeCloseTo(1000 * 0.95 * 0.95, 6);
    // Turned off with the controls (a sweep between views): left alone.
    const undo2 = wheelZoomsBySize(c as unknown as WheelControls, el);
    c.enabled = false;
    el.dispatchEvent(ev());
    expect(cam.position.length()).toBeCloseTo(1000 * 0.95 * 0.95, 6);
    undo2();
  });
});

describe('touchpad pinch (W4)', () => {
  it('scales by the fingers’ spread: the deltas of a whole pinch multiply to it, whatever the steps', () => {
    // Chrome sends about −100·ln(spread) in all: a pinch spreading the fingers 3× ...
    const total = -100 * Math.log(3);
    const inForty = Array.from({ length: 40 }, () => pinchScale(total / 40)).reduce((a, b) => a * b, 1);
    const inFive = Array.from({ length: 5 }, () => pinchScale(total / 5)).reduce((a, b) => a * b, 1);
    expect(inForty).toBeCloseTo(3, 9);
    expect(inFive).toBeCloseTo(3, 9);
    // ... and back the other way.
    expect(pinchScale(total) * pinchScale(-total)).toBeCloseTo(1, 12);
  });

  it('fingers together zoom out, apart zoom in; no movement, no change', () => {
    expect(pinchScale(-10)).toBeGreaterThan(1);
    expect(pinchScale(10)).toBeLessThan(1);
    expect(pinchScale(0)).toBe(1);
  });

  it('a wheel in lines (deltaMode 1) is taken at about 33 px a line', () => {
    expect(pinchScale(-1, 1)).toBeCloseTo(pinchScale(-33), 12);
  });
});

describe('ground grid plane (W4)', () => {
  it('reaches the fade-out on each side, in triangles no bigger than 500 mm', () => {
    for (const fade of [9000, 12000]) {
      const [w, h, sx, sy] = groundGridArgs(fade);
      expect(w).toBe(h);
      expect(w / 2).toBeGreaterThanOrEqual(fade);
      expect(w / sx).toBeLessThanOrEqual(500);
      expect(h / sy).toBeLessThanOrEqual(500);
    }
  });

  it('kilometres smaller than what infiniteGrid drew (1 + fadeDistance times its size)', () => {
    const [w] = groundGridArgs(9000);
    expect(6000 * (1 + 9000)).toBeGreaterThan(50e6); // 54 km: the Corner view's old plane
    expect(w).toBeLessThan(30000); // now: 24 m
  });
});
