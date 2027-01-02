import { describe, it, expect } from 'vitest';
import { carProfileDesign } from '../src/app/carProfiles';
import { torqueReactionOf, axleShafts, motorLayout } from '../src/app/torqueReaction';
import { drivelineOf } from '../src/app/driveline';
import { buildVehicleProblem } from '../src/app/optimizer';
import { serializeProject, importProject } from '../src/app/project';
import { nodeGraph } from '../src/app/nodes/graph';
import type { DesignState } from '../src/app/store';

// Round 31, R1: the torque reaction as the car is wired.
const withFinal = (d: DesignState, fd: number): DesignState => {
  const dl = drivelineOf(d);
  return { ...d, driveline: { ...dl, diffs: dl.diffs.map((x) => ({ ...x, finalDrive: fd })) } };
};

describe('the torque reaction as wired (round 31, R1)', () => {
  it('a front-engine truck: the rear solid axle turned by a lengthwise, clockwise shaft from the front half', () => {
    const d = carProfileDesign('pickup');
    expect(torqueReactionOf(d)).toEqual({ rear: { finalDrive: 3.5, spin: 'cw', from: 'front', on: 'axle' } });
    expect(buildVehicleProblem(d as never).problem.torqueReaction?.rear?.on).toBe('axle');
    // Its final drive from the differential; turned off on the motor: none.
    expect(torqueReactionOf(withFinal(d, 4.1))!.rear!.finalDrive).toBe(4.1);
    expect(torqueReactionOf({ ...d, powertrain: { ...d.powertrain, reaction: false } })).toBeUndefined();
    expect(buildVehicleProblem({ ...d, powertrain: { ...d.powertrain, reaction: false } } as never).problem.torqueReaction).toBeUndefined();
    // Sitting on the axle (an e-axle), or crosswise beside it: no shaft.
    expect(torqueReactionOf({ ...d, powertrain: { ...d.powertrain, sits: 'axle' } })).toBeUndefined();
    expect(torqueReactionOf({ ...d, powertrain: { ...d.powertrain, shaft: 'crosswise' } })).toBeUndefined();
    // Counter-clockwise.
    expect(torqueReactionOf({ ...d, powertrain: { ...d.powertrain, spin: 'ccw' } })!.rear!.spin).toBe('ccw');
  });

  it('independent suspension: the shaft is inside the frame (nothing on a rigid car); front drive: a crosswise transaxle', () => {
    // (Round 47, B11: the supercar's engine sits in the rear half, a shaft to its own axle: nothing to twist. The FSAE car's
    // crosswise motorcycle engine, chain-driving a frame-mounted differential beside it, has no shaft at all.)
    const sc = carProfileDesign('supercar');
    expect(torqueReactionOf(sc)).toBeUndefined();
    expect(axleShafts(sc).rear?.on).toBe('frame');
    expect(axleShafts(carProfileDesign('fsae'))).toEqual({});
    const road = carProfileDesign('road');
    expect(motorLayout(road.powertrain, ['FL', 'FR'])).toEqual({ reaction: true, shaft: 'crosswise', spin: 'cw', sits: 'front' });
    expect(axleShafts(road)).toEqual({});
  });

  it('saves and reads the motor’s layout and the final drive; an older file opens with it on, and says so', () => {
    const d = withFinal({ ...carProfileDesign('pickup'), powertrain: { ...carProfileDesign('pickup').powertrain, spin: 'ccw', shaft: 'lengthwise' } }, 4.1);
    const json = JSON.parse(JSON.stringify(serializeProject(d, 'Truck')));
    expect(json.powertrain.layout).toEqual({ shaft: 'lengthwise', spin: 'ccw' });
    const back = importProject(json);
    expect(back.design.powertrain.spin).toBe('ccw');
    expect(back.design.powertrain.shaft).toBe('lengthwise');
    expect(drivelineOf(back.design).diffs.every((x) => x.finalDrive === 4.1)).toBe(true);
    expect(back.warnings).toEqual([]);
    // Saved as format 91 (before the torque reaction): read with it on, and a note.
    const old = { ...JSON.parse(JSON.stringify(serializeProject(carProfileDesign('pickup'), 'Truck'))), formatVersion: 91 };
    const r = importProject(old);
    expect(torqueReactionOf(r.design)?.rear?.on).toBe('axle');
    expect(r.warnings.some((w) => /Torque reaction is now on/.test(w) && /rear axle/.test(w))).toBe(true);
    // A car it doesn't change: no note.
    const oldFsae = { ...JSON.parse(JSON.stringify(serializeProject(carProfileDesign('fsae'), 'FSAE'))), formatVersion: 91 };
    expect(importProject(oldFsae).warnings.some((w) => /Torque reaction/.test(w))).toBe(false);
  });

  it('the node view: the motor’s torque reaction and layout, the differential’s final drive', () => {
    const d = carProfileDesign('pickup');
    const g = nodeGraph(d, 'car');
    const motor = g.nodes.find((n) => n.id === 'powertrain')!;
    const row = (id: string) => motor.rows.find((x) => x.id === id);
    expect(row('reaction')!.checks![0]!.value).toBe(true);
    expect(row('shaft')!.choice!.value).toBe('auto');
    expect(row('spin')!.choice!.value).toBe('cw');
    expect(row('reacts')!.text).toBe('Rear: turns the axle');
    const diff = g.nodes.find((n) => n.title === 'Differential')!;
    expect(diff.rows.find((x) => x.id === 'final')!.inputs![0]!.field.value).toBe(3.5);
    // A final drive past the motor's overall ratio (7.5) is noted.
    const g2 = nodeGraph(withFinal(d, 9), 'car');
    expect(g2.nodes.find((n) => n.title === 'Differential')!.rows.some((x) => x.id === 'finalNote')).toBe(true);
    // Off: only the tick box.
    const off = nodeGraph({ ...d, powertrain: { ...d.powertrain, reaction: false } }, 'car').nodes.find((n) => n.id === 'powertrain')!;
    expect(off.rows.some((x) => x.id === 'shaft')).toBe(false);
  });
});
