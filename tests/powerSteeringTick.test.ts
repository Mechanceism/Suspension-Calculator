/**
 * Round 21, V8: power steering per corner, beside *Steers*. On with the steering (a new car's fronts, 400 W); off on a
 * corner that doesn't steer; the system's power used only while a steered corner has it ticked. Older files steered by
 * hand and still do (unless they had set a power); the presets carry their class's power steering and return check.
 */
import { describe, expect, it } from 'vitest';
import { defaultDesign, useApp } from '../src/app/store';
import { CORNER_IDS } from '../src/core/vehicle/vehicle';
import { FORMAT_VERSION, serializeProject, importProject } from '../src/app/project';
import { powerSteeringOn, steerSystemOf } from '../src/app/optimizer';
import { carProfileDesign } from '../src/app/carProfiles';

const trip = (f: unknown) => importProject(JSON.parse(JSON.stringify(f))).design;

describe('round 21: power steering per corner', () => {
  it('a new car: the fronts steer with power steering at 400 W; the rears neither', () => {
    const d = defaultDesign();
    expect(d.settings.FL.powerSteering).toBe(true);
    expect(d.settings.FR.powerSteering).toBe(true);
    expect(d.settings.RL.powerSteering).toBe(false);
    expect(d.steer.assistPower.value).toBe(400);
    expect(steerSystemOf(d).assistPower).toBe(400);
  });

  it('the tick switches the power off (its watts kept); a corner that stops steering loses it, one that starts gains it', () => {
    const d = defaultDesign();
    const off = { ...d, settings: { ...d.settings, FL: { ...d.settings.FL, powerSteering: false }, FR: { ...d.settings.FR, powerSteering: false } } };
    expect(powerSteeringOn(off.settings)).toBe(false);
    expect(steerSystemOf(off).assistPower).toBe(0);
    expect(off.steer.assistPower.value).toBe(400);
    // A steered corner with the field absent has it (as Steers).
    const { powerSteering: _, ...bare } = d.settings.FL;
    expect(powerSteeringOn({ ...d.settings, FL: bare, FR: { ...d.settings.FR, powerSteering: false } } as never)).toBe(true);
    // Through the store: Steers off takes the corner's power steering with it; on again brings it back. (Round 24, W3:
    // per corner, as the node view wires it — the other side still steers through the power steering, and a corner
    // that doesn't steer isn't given it.)
    useApp.setState({ settings: d.settings, nodeModes: undefined } as never);
    useApp.getState().setCornerSetting('FL', 'steered', false);
    expect(CORNER_IDS.filter((id) => useApp.getState().settings[id].powerSteering)).toEqual(['FR']);
    useApp.getState().setCornerSetting('RL', 'steered', true);
    expect(useApp.getState().settings.RL.powerSteering).toBe(true);
    expect(useApp.getState().settings.RR.powerSteering).toBe(false);
  });

  it(`saves the tick (format ${FORMAT_VERSION}); older files steer by hand unless they had set a power`, () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(77);
    const d = defaultDesign();
    const off = { ...d, settings: { ...d.settings, FL: { ...d.settings.FL, powerSteering: false } } };
    expect(trip(serializeProject(off as never, 'P')).settings.FL.powerSteering).toBe(false);
    expect(trip(serializeProject(d as never, 'P')).settings.FR.powerSteering).toBe(true);
    // A format-76 file: no tick; its power 0 (by hand) or set.
    const old = (w: number) => {
      const f = JSON.parse(JSON.stringify(serializeProject(d as never, 'P')));
      f.formatVersion = 76;
      for (const id of CORNER_IDS) delete f.settings[id].powerSteering;
      f.steering.assistPower = { text: String(w), value: w };
      return trip(f);
    };
    const hand = old(0);
    expect(CORNER_IDS.map((id) => hand.settings[id].powerSteering)).toEqual([false, false, false, false]);
    expect(steerSystemOf(hand).assistPower).toBe(0);
    const set = old(500);
    expect(CORNER_IDS.map((id) => set.settings[id].powerSteering)).toEqual([true, true, false, false]);
    expect(steerSystemOf(set).assistPower).toBe(500);
  });

  it('the presets: race cars and the mower steer by hand, the road cars and the UTV with their class\u2019s power', () => {
    for (const id of ['fsae', 'kart', 'mower', 'formula']) {
      const p = carProfileDesign(id);
      expect(powerSteeringOn(p.settings)).toBe(false);
    }
    const w = (id: string) => steerSystemOf(carProfileDesign(id)).assistPower;
    expect(w('road')).toBe(400);
    expect(w('utv')).toBe(600);
    expect(w('pickup')).toBeGreaterThan(w('road'));
    expect(carProfileDesign('utv').settings.RL.powerSteering).toBe(false);
    // The return check within what each does: the mower at a walk, gently.
    const m = carProfileDesign('mower').steer;
    expect(m.returnSpeed.value).toBeCloseTo(8 / 3.6, 6);
    expect(m.returnG.value).toBeCloseTo(0.15, 6);
  });
});
