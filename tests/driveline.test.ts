// Round 24, W4: the drive wired in the node view (the user: "a motor node … can go directly to a corner and that would
// act like a hub, theres a diff node that can split the motor out to 2 ouputs that the user can select goes to which
// corners they want … a diff between 2 diffs too … welded/locked, open, or LSD … passthrough … would mean
// welded/locked"), nodes added, taken out and renamed, the Brakes On / Off / Bypass, and the center differential in the
// simulation.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign, brakesMode } from '../src/app/store';
import {
  canonicalDriveline, drivelineOf, driveSettings, wireDrive, checkDriveline, centerDiffOf, cutDrive, type Driveline,
} from '../src/app/driveline';
import { nodeGraph, wireFor } from '../src/app/nodes/graph';
import { applyWire, applyMode, applyChoice, addDiff, removeDiffNode } from '../src/app/nodes/edits';
import { serializeProject, importProject } from '../src/app/project';
import { undo, initHistory, resetHistory } from '../src/app/history';
import { combinedLimit, longLimits, type PlanCar } from '../src/core/tests/plan';
import { driveBand } from '../src/core/vehicle/vehicle';
import { brakesOf, brakeBiasOf, buildVehicleProblem } from '../src/app/optimizer';
import { hydraulicSplit, handbrakeCorners, handbrakeFor } from '../src/app/brakeLines';

beforeEach(() => {
  useApp.getState().applyDesign(defaultDesign(), null, null);
  const s = useApp.getState();
  s.setLink('frontPair', false);
  s.setLink('rearPair', false);
  s.setLink('rearFromFront', false);
  s.setActiveCorner('FL');
});

const dlNow = () => drivelineOf(useApp.getState());
const powered = () => (['FL', 'FR', 'RL', 'RR'] as const).map((id) => { const c = useApp.getState().settings[id]; return c.powered ? `${id}:${c.drive}` : `${id}:-`; });
const ok = (r: Driveline | { refused: string }): Driveline => { if ('refused' in r) throw new Error(r.refused); return r; };

describe('the tree', () => {
  it('the settings make one: the rear through its differential; both axles through one between them; hub motors from the motor', () => {
    const d = defaultDesign();
    expect(canonicalDriveline(d.settings)).toEqual({ motor: ['diff-rear'], diffs: [{ id: 'diff-rear', type: d.settings.RL.diff, outs: ['RL', 'RR'] }] });
    const awd = { ...d.settings, FL: { ...d.settings.FL, powered: true, drive: 'chassis' as const }, FR: { ...d.settings.FR, powered: true, drive: 'chassis' as const } };
    const t = canonicalDriveline(awd);
    expect(t.motor).toEqual(['diff-center']);
    expect(t.diffs.find((x) => x.id === 'diff-center')).toEqual({ id: 'diff-center', type: 'open', outs: ['diff-front', 'diff-rear'] });
    // (Open between the axles: by the drive split, as the model always shared it.)
    expect(driveSettings(t, awd).center).toBe('open');
    const hubs = { ...d.settings, RL: { ...d.settings.RL, drive: 'hub' as const }, RR: { ...d.settings.RR, drive: 'hub' as const } };
    expect(canonicalDriveline(hubs)).toEqual({ motor: ['RL', 'RR'], diffs: [] });
  });

  it('what the simulation can drive: an axle’s two corners, or front and rear — not two on one axle, no loops', () => {
    const base: Driveline = { motor: ['diff-1'], diffs: [{ id: 'diff-1', type: 'open', outs: [null, null] }, { id: 'diff-2', type: 'open', outs: [null, null] }] };
    expect(checkDriveline(ok(wireDrive(base, { diff: 'diff-1', out: 0 }, 'FL')))).toBeNull();
    // Front left and rear right: one corner at each end — shared between the front and the rear, as its type.
    const across = ok(wireDrive(ok(wireDrive(base, { diff: 'diff-1', out: 0 }, 'FL')), { diff: 'diff-1', out: 1 }, 'RR'));
    const set = defaultDesign().settings;
    const made = driveSettings({ ...across, diffs: across.diffs.map((x) => (x.id === 'diff-1' ? { ...x, type: 'lsd' } : x)) }, set);
    expect([made.settings.FL.powered, made.settings.FR.powered, made.settings.RL.powered, made.settings.RR.powered, made.center]).toEqual([true, false, false, true, 'lsd']);
    const one = ok(wireDrive(base, { diff: 'diff-1', out: 0 }, 'FL'));
    const two = wireDrive(ok(wireDrive(one, 'motor', 'diff-2')), { diff: 'diff-2', out: 1 }, 'FR');
    expect('refused' in two && two.refused).toMatch(/Two differentials on the front axle/);
    // (One output wired to another differential passes it all on: allowed while it's being wired.)
    expect(checkDriveline(ok(wireDrive(base, { diff: 'diff-2', out: 0 }, 'diff-1')))).toBeNull();
    // An output that reaches both ends, beside another: refused.
    const wide = ok(wireDrive(ok(wireDrive(ok(wireDrive(base, { diff: 'diff-2', out: 0 }, 'FL')), { diff: 'diff-2', out: 1 }, 'RL')), { diff: 'diff-1', out: 0 }, 'diff-2'));
    const both = wireDrive(wide, { diff: 'diff-1', out: 1 }, 'FR');
    expect('refused' in both && both.refused).toMatch(/one output reaches both ends/);
    const loop = wireDrive(ok(wireDrive(base, { diff: 'diff-1', out: 0 }, 'diff-2')), { diff: 'diff-2', out: 0 }, 'diff-1');
    expect('refused' in loop).toBe(true);
    expect(wireDrive(base, { diff: 'diff-1', out: 0 }, 'diff-1')).toEqual({ refused: 'A differential can’t drive itself.' });
    // A wire into an input replaces the one there (an input takes one wire).
    const moved = ok(wireDrive(ok(wireDrive(base, { diff: 'diff-1', out: 0 }, 'FL')), 'motor', 'FL'));
    expect([moved.motor, moved.diffs[0]!.outs]).toEqual([['diff-1', 'FL'], [null, null]]);
  });
});

describe('wiring the drive in the node view', () => {
  it('the motor straight to a corner: a hub motor; a wire taken away: not driven', () => {
    applyWire({ op: 'drive', from: 'motor', to: 'FL' });
    expect(powered()).toEqual(['FL:hub', 'FR:-', 'RL:chassis', 'RR:chassis']);
    expect(nodeGraph(pickDesign(useApp.getState()), 'car').nodes.find((n) => n.id === 'corner-FL')!.rows.find((r) => r.id === 'drive')!.text).toBe('hub motor');
    applyWire({ op: 'driveCut', to: 'FL' });
    expect(powered()).toEqual(['FL:-', 'FR:-', 'RL:chassis', 'RR:chassis']);
    // The wire into the rear differential taken away: the rear isn't driven either (its own wires stay, faint).
    applyWire({ op: 'driveCut', to: 'diff-rear' });
    expect(powered()).toEqual(['FL:-', 'FR:-', 'RL:-', 'RR:-']);
    const g = nodeGraph(pickDesign(useApp.getState()), 'car');
    expect(g.edges.filter((e) => e.from === 'diff-rear').map((e) => [e.to, e.off])).toEqual([['corner-RL', true], ['corner-RR', true]]);
    expect(g.nodes.find((n) => n.id === 'diff-rear')!.off).toBe(true);
  });

  it('a differential added and wired to the front: four-wheel drive; between the axles its type is the center’s', () => {
    const id = addDiff([100, 200]);
    expect(id).toBe('diff-1');
    expect(useApp.getState().nodeLayout?.['car/diff-1']).toEqual([100, 200]);
    for (const [from, to] of [[{ diff: 'diff-1', out: 0 as const }, 'FL'], [{ diff: 'diff-1', out: 1 as const }, 'FR'], ['motor' as const, 'diff-1']] as const) applyWire({ op: 'drive', from, to });
    expect(powered()).toEqual(['FL:chassis', 'FR:chassis', 'RL:chassis', 'RR:chassis']);
    // Front and rear straight from the motor: their shafts tied (locked between them).
    expect(centerDiffOf(useApp.getState())).toBe('locked');
    // A differential between them, limited-slip.
    const c = addDiff();
    applyWire({ op: 'drive', from: 'motor', to: c });
    applyWire({ op: 'drive', from: { diff: c, out: 0 }, to: 'diff-1' });
    applyWire({ op: 'drive', from: { diff: c, out: 1 }, to: 'diff-rear' });
    applyChoice({ op: 'diffType', id: c }, 'lsd');
    expect(centerDiffOf(useApp.getState())).toBe('lsd');
    // Open: by the drive split (shown on it).
    applyChoice({ op: 'diffType', id: c }, 'open');
    expect(centerDiffOf(useApp.getState())).toBe('open');
    expect(nodeGraph(pickDesign(useApp.getState()), 'car').nodes.find((n) => n.id === c)!.rows.map((r) => r.id)).toEqual(['in', 'type', 'split', 'out0', 'out1']);
    // Bypass: locked (the user: "passthrough … would mean welded/locked").
    applyMode({ diff: c }, 'bypass');
    expect(centerDiffOf(useApp.getState())).toBe('locked');
    // An axle's differential: its type is the axle's.
    applyChoice({ op: 'diffType', id: 'diff-1' }, 'lsd');
    expect([useApp.getState().settings.FL.diff, useApp.getState().settings.FR.diff]).toEqual(['lsd', 'lsd']);
    applyMode({ diff: 'diff-1' }, 'bypass');
    expect(useApp.getState().settings.FL.diff).toBe('locked');
    // Off: passes no drive — the front isn't driven, its wires kept.
    applyMode({ diff: 'diff-1' }, 'off');
    expect(powered()).toEqual(['FL:-', 'FR:-', 'RL:chassis', 'RR:chassis']);
    expect(dlNow().diffs.find((x) => x.id === 'diff-1')!.outs).toEqual(['FL', 'FR']);
    applyMode({ diff: 'diff-1' }, 'on');
    expect(powered()).toEqual(['FL:chassis', 'FR:chassis', 'RL:chassis', 'RR:chassis']);
    // Taken out: what it drove isn't driven.
    removeDiffNode('diff-1');
    expect(powered()).toEqual(['FL:-', 'FR:-', 'RL:chassis', 'RR:chassis']);
    expect(dlNow().diffs.some((x) => x.id === 'diff-1')).toBe(false);
  });

  it('a wire the simulation can’t drive is refused with why; the node view checks it as it’s drawn', () => {
    const id = addDiff();
    applyWire({ op: 'drive', from: { diff: id, out: 0 }, to: 'FL' });
    // (RR is driven through the rear's differential: a second one on the rear axle.)
    const r = wireFor({ node: id, row: 'out1' }, { node: 'corner-RR', row: 'drive' }, useApp.getState());
    expect('refused' in r && r.refused).toMatch(/Two differentials on the rear axle/);
    expect(wireFor({ node: id, row: 'out1' }, { node: 'corner-FR', row: 'drive' }, useApp.getState())).toEqual({ op: 'drive', from: { diff: id, out: 1 }, to: 'FR' });
    expect(wireFor({ node: 'powertrain', row: 'drive' }, { node: 'corner-FR', row: 'brake' })).toEqual({ refused: 'The drive goes to a corner’s Drive socket or a differential’s input.' });
    const before = JSON.stringify(dlNow());
    applyWire({ op: 'drive', from: { diff: id, out: 1 }, to: 'RR' });
    expect(JSON.stringify(dlNow())).toBe(before);
  });

  it('the Vehicle panel’s Powered changes the wired drive to match, keeping the rest (a named center differential stays)', () => {
    const c = addDiff();
    const f = addDiff();
    applyWire({ op: 'drive', from: 'motor', to: c });
    applyWire({ op: 'drive', from: { diff: c, out: 1 }, to: 'diff-rear' });
    applyWire({ op: 'drive', from: { diff: c, out: 0 }, to: f });
    applyWire({ op: 'drive', from: { diff: f, out: 0 }, to: 'FL' });
    useApp.getState().renameNode(`car/${c}`, 'Transfer case');
    // Powered ticked on FR in the panel: it joins the front's differential.
    useApp.getState().setCornerSetting('FR', 'powered', true);
    expect(powered()).toEqual(['FL:chassis', 'FR:chassis', 'RL:chassis', 'RR:chassis']);
    expect(dlNow().diffs.find((x) => x.id === f)!.outs).toEqual(['FL', 'FR']);
    expect(dlNow().diffs.some((x) => x.id === c)).toBe(true);
    expect(nodeGraph(pickDesign(useApp.getState()), 'car').nodes.find((n) => n.id === c)!.title).toBe('Transfer case');
    // Unticked: its wire goes.
    useApp.getState().setCornerSetting('FL', 'powered', false);
    expect(dlNow().diffs.find((x) => x.id === f)!.outs).toEqual([null, 'FR']);
    // Set elsewhere wholesale (a car profile): the wired drive gives way to the one the settings make.
    useApp.setState({ settings: defaultDesign().settings });
    expect(dlNow()).toEqual(canonicalDriveline(defaultDesign().settings));
  });

  it('one Undo step a wire; saved with the project (format 81) and read back', () => {
    initHistory();
    resetHistory();
    applyWire({ op: 'drive', from: 'motor', to: 'FL' });
    expect(powered()[0]).toBe('FL:hub');
    undo();
    expect(powered()[0]).toBe('FL:-');
    const id = addDiff();
    applyWire({ op: 'drive', from: 'motor', to: id });
    applyWire({ op: 'drive', from: { diff: id, out: 0 }, to: 'FL' });
    applyWire({ op: 'drive', from: { diff: id, out: 1 }, to: 'FR' });
    applyMode({ diff: id }, 'bypass');
    useApp.getState().renameNode(`car/${id}`, 'Front diff');
    const back = importProject(JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'w4')))).design;
    expect(back.driveline).toEqual(useApp.getState().driveline);
    expect(back.nodeNames).toEqual({ [`car/${id}`]: 'Front diff' });
    expect((['FL', 'FR'] as const).map((c) => [back.settings[c].powered, back.settings[c].diff])).toEqual([[true, 'locked'], [true, 'locked']]);
    // A file's tree the simulation can't drive is dropped (the settings' is used).
    const bad = JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'w4')));
    bad.driveline.diffs[0].outs = ['FL', 'RR'];
    expect(importProject(bad).design.driveline).toBeUndefined();
    // An unchanged design saves no tree (the settings make it).
    useApp.getState().applyDesign(defaultDesign(), null, null);
    expect(JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'w4'))).driveline).toBeUndefined();
    void cutDrive;
  });
});

describe('the nodes', () => {
  it('a name of its own (any node, at either level); empty or its usual name puts the usual one back', () => {
    useApp.getState().renameNode('car/diff-rear', '  Rear diff ');
    useApp.getState().renameNode('FL/part-uca', 'Top arm');
    expect(nodeGraph(pickDesign(useApp.getState()), 'car').nodes.find((n) => n.id === 'diff-rear')!).toMatchObject({ title: 'Rear diff', defaultTitle: 'Differential', nameKey: 'car/diff-rear' });
    expect(nodeGraph(pickDesign(useApp.getState()), 'FL').nodes.find((n) => n.id === 'part-uca')!.title).toBe('Top arm');
    useApp.getState().renameNode('car/diff-rear', '');
    expect(nodeGraph(pickDesign(useApp.getState()), 'car').nodes.find((n) => n.id === 'diff-rear')!.title).toBe('Differential');
    expect(useApp.getState().nodeNames).toEqual({ 'FL/part-uca': 'Top arm' });
  });

  it('the master cylinder On / Off: Off takes the brakes away (wires kept, faint) and gives them back; the hydraulics are its own setting', () => {
    const s = useApp.getState();
    const was = (['FL', 'FR', 'RL', 'RR'] as const).map((id) => s.settings[id].brake);
    const hyd = s.brakes.on;
    applyMode('brakes', 'off');
    expect(brakesMode(useApp.getState())).toBe('off');
    expect(useApp.getState().brakes.on).toBe(hyd);
    expect((['FL', 'FR', 'RL', 'RR'] as const).map((id) => useApp.getState().settings[id].brake)).toEqual(['none', 'none', 'none', 'none']);
    const g = nodeGraph(pickDesign(useApp.getState()), 'car');
    // (W14: the pedal's lines; the handbrake's wires into the same Brake socket are its own.)
    expect(g.edges.filter((e) => e.kind === 'brake' && e.to.startsWith('corner-') && e.from !== 'handbrake').map((e) => e.off)).toEqual(was.filter((b) => b !== 'none').map(() => true));
    expect(g.nodes.find((n) => n.id === 'corner-FL')!.rows.find((r) => r.id === 'brake')!.text).toBe('off');
    // Taken away while Off: forgotten.
    applyWire({ op: 'brake', corner: 'FL', from: null });
    applyMode('brakes', 'on');
    expect(useApp.getState().settings.FL.brake).toBe('none');
    expect(useApp.getState().settings.FR.brake).toBe(was[1]);
    applyChoice({ op: 'hydraulics' }, 'on');
    expect(useApp.getState().brakes.on).toBe(true);
    applyChoice({ op: 'hydraulics' }, 'off');
    expect(useApp.getState().brakes.on).toBe(false);
    // A brake set in the panel while Off turns the master cylinder back on.
    applyMode('brakes', 'off');
    useApp.getState().setCornerSetting('FL', 'brake', 'inboard');
    expect(brakesMode(useApp.getState())).toBe('on');
    expect(useApp.getState().settings.FL.brake).toBe('inboard');
    expect(useApp.getState().settings.FR.brake).toBe(was[1]);
  });

  it('the proportioning valve: its bias, the hydraulics’ own split straight from the master cylinder, and between them', () => {
    const set = useApp.getState().vehicle.brakeBias.value / 100;
    // (W8: the hydraulics' own split, the valve bypassed — through it, the capacity is trimmed to the bias set.)
    const nat = brakesOf({ ...useApp.getState(), brakes: { ...useApp.getState().brakes, on: true }, nodeModes: { valve: 'bypass' } })!.capacity.bias;
    expect(brakesOf({ ...useApp.getState(), brakes: { ...useApp.getState().brakes, on: true } })!.capacity.bias).toBeCloseTo(set, 9);
    expect(Math.abs(nat - set)).toBeGreaterThan(0.01);
    // Through the valve (as every design starts): the bias set.
    expect(brakeBiasOf(useApp.getState())).toBeCloseTo(set, 9);
    // Straight from the master cylinder: the hydraulics' own (an axle moves as one: its other corner moves with it).
    applyWire({ op: 'brake', corner: 'FL', from: 'mc' });
    expect(useApp.getState().brakeLines?.direct).toEqual(['FL', 'FR']);
    // Rears through the valve only (W8: a valve shares the braking among its own outputs; with only the rears' wired it
    // has nothing to share it with): the hydraulics' own.
    expect(brakeBiasOf(useApp.getState())).toBeCloseTo(nat, 9);
    applyWire({ op: 'brake', corner: 'RR', from: 'mc' });
    expect(hydraulicSplit(useApp.getState())).toBe(true);
    expect(brakeBiasOf(useApp.getState())).toBeCloseTo(nat, 9);
    expect(nodeGraph(pickDesign(useApp.getState()), 'car').edges.filter((e) => e.kind === 'brake' && e.to.startsWith('corner-') && e.from !== 'handbrake').map((e) => e.from)).toEqual(['mc', 'mc', 'mc', 'mc']);
    // Bypass: the hydraulics' own; Off: the corners wired through it don't brake (their wires faint).
    useApp.getState().setBrakeSplit(false);
    applyMode('valve', 'bypass');
    expect(brakeBiasOf(useApp.getState())).toBeCloseTo(nat, 9);
    applyMode('valve', 'off');
    expect((['FL', 'FR', 'RL', 'RR'] as const).map((id) => useApp.getState().settings[id].brake)).toEqual(['none', 'none', 'none', 'none']);
    applyWire({ op: 'brake', corner: 'FL', from: 'mc' });
    expect([useApp.getState().settings.FL.brake, useApp.getState().settings.RL.brake]).toEqual(['outboard', 'none']);
    applyMode('valve', 'on');
    expect(useApp.getState().settings.RL.brake).toBe('outboard');
    // Saved and opened again: the same; a format-81 file that took the bias from the hydraulics is wired straight.
    const back = importProject(JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'w5')))).design;
    expect(back.brakeLines).toEqual({ direct: ['FL', 'FR'] });
    const old = JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'w4')));
    delete old.brakeLines;
    const opened = importProject({ ...old, formatVersion: 81, brakes: { ...old.brakes, on: true, useBias: true } }).design;
    // (W14, format 90: straight from the master cylinder through the ABS module, as their ABS ticks were.)
    expect(opened.brakeLines).toEqual({ abs: [{ id: 'abs', inputs: { 0: 'mc', 1: 'mc', 2: 'mc', 3: 'mc' } }] });
  });

  it('the handbrake: the rears until wired; wired to other corners, those in the simulation; Off, none', () => {
    expect(handbrakeCorners(useApp.getState())).toEqual(['RL', 'RR']);
    expect(handbrakeFor(useApp.getState())).toBeUndefined();
    expect(nodeGraph(pickDesign(useApp.getState()), 'car').edges.filter((e) => e.kind === 'brake' && e.from === 'handbrake').map((e) => e.to)).toEqual(['corner-RL', 'corner-RR']);
    applyWire({ op: 'hand', corner: 'RR', on: false });
    applyWire({ op: 'hand', corner: 'FL', on: true });
    expect(handbrakeFor(useApp.getState())).toEqual(['FL', 'RL']);
    expect(buildVehicleProblem(useApp.getState()).problem.handbrake).toEqual(['FL', 'RL']);
    applyMode('handbrake', 'off');
    expect(buildVehicleProblem(useApp.getState()).problem.handbrake).toEqual([]);
    expect(nodeGraph(pickDesign(useApp.getState()), 'car').edges.filter((e) => e.kind === 'brake' && e.from === 'handbrake').every((e) => e.off)).toBe(true);
  });
});

describe('the center differential in the simulation', () => {
  const car: PlanCar = {
    muFront: 1.1, muRear: 1.1, frontShare: 0.45, cgHeight: 450, wheelbase: 2600, brakeBias: 0.65, driveSplit: 0.3,
    brakesFront: true, brakesRear: true, drivenFront: true, drivenRear: true, mass: 1200,
  } as PlanCar;
  it('open: the drive split; locked: the best split (more push), limited-slip in between', () => {
    expect(driveBand('open', 0.3)).toEqual([0.3, 0.3]);
    expect(driveBand('locked', 0.3)).toEqual([0, 1]);
    const [lo, hi] = driveBand('lsd', 0.3);
    expect(lo).toBeCloseTo(0.222, 3);
    expect(hi).toBeCloseTo(0.778, 3);
    const open = longLimits(car, 1).drive;
    const locked = longLimits({ ...car, driveBand: driveBand('locked', 0.3) }, 1).drive;
    const lsd = longLimits({ ...car, driveBand: driveBand('lsd', 0.3) }, 1).drive;
    expect(locked).toBeGreaterThan(open);
    expect(lsd).toBeGreaterThanOrEqual(open - 1e-9);
    expect(lsd).toBeLessThanOrEqual(locked + 1e-4);
    // (A band of one share is the open one.)
    expect(longLimits({ ...car, driveBand: [0.3, 0.3] }, 1).drive).toBeCloseTo(open, 9);
    const cOpen = combinedLimit(car, 1, 0.5, 'drive'), cLocked = combinedLimit({ ...car, driveBand: [0, 1] }, 1, 0.5, 'drive');
    expect(cLocked).toBeGreaterThan(cOpen);
    // Braking isn't touched.
    expect(combinedLimit({ ...car, driveBand: [0, 1] }, 1, 0.5, 'brake')).toBe(combinedLimit(car, 1, 0.5, 'brake'));
  });
});
