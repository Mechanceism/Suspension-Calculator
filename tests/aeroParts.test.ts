// Round 24, W6: several Aero nodes (the user: "Please also check for that same kind of connection for all the other
// nodes"): a front wing, a rear wing… each its own drag and downforce, added to the Aero's on the body.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign } from '../src/app/store';
import { nodeGraph, ADDABLE, ONE_ONLY } from '../src/app/nodes/graph';
import { applyEdit, applyMode, addAero, removeDiffNode } from '../src/app/nodes/edits';
import { serializeProject, importProject } from '../src/app/project';
import { aeroOf, buildVehicleProblem } from '../src/app/optimizer';
import { aeroCoefficients, aeroForces } from '../src/core/vehicle/aero';

beforeEach(() => { useApp.getState().applyDesign(defaultDesign(), null, null); });
const st = () => useApp.getState();
const graph = () => nodeGraph(pickDesign(st()), 'car');

describe('aero parts', () => {
  it('added from the Add menu: its own node wired to the body, On / Off, removable', () => {
    expect(ADDABLE.some((a) => a.kind === 'aero')).toBe(true);
    expect(ONE_ONLY.map((a) => a.label as string)).not.toContain('Aero');
    const id = addAero([10, 20]);
    expect(id).toBe('aero-2');
    expect(addAero()).toBe('aero-3');
    const n = graph().nodes.find((x) => x.id === id)!;
    expect([n.title, n.removable, n.off, n.rows.map((r) => r.id)]).toEqual(['Aero', true, false, ['CdA', 'downF', 'downR', 'air']]);
    expect(graph().edges.filter((e) => e.to === 'body' && e.toRow === 'aero').map((e) => e.from)).toEqual(['aero', 'aero-2', 'aero-3']);
    applyMode({ aeroPart: id }, 'off');
    expect(graph().nodes.find((x) => x.id === id)!.off).toBe(true);
    expect(graph().edges.find((e) => e.from === id)!.off).toBe(true);
    removeDiffNode('aero-3');
    expect(st().aeroParts!.map((x) => x.id)).toEqual([id]);
    removeDiffNode(id);
    expect(st().aeroParts).toBeUndefined();
  });

  it('their areas add to the Aero’s (or stand alone with it Off); saved (format 83) and read back', () => {
    st().setAero({ on: true });
    const base = aeroOf(st())!.model;
    const w = addAero(), r = addAero();
    applyEdit({ op: 'aeroPart', id: w, key: 'downF' }, '0.4');
    applyEdit({ op: 'aeroPart', id: r, key: 'downR' }, '0.9');
    applyEdit({ op: 'aeroPart', id: r, key: 'CdA' }, '0.3');
    const m = aeroOf(st())!.model;
    const c0 = aeroCoefficients(base, 100, 100), c = aeroCoefficients(m, 100, 100);
    expect(c.CdA).toBeCloseTo(c0.CdA + 0.3, 9);
    expect(c.ClAf).toBeCloseTo(c0.ClAf - 0.4, 9);
    expect(c.ClAr).toBeCloseTo(c0.ClAr - 0.9, 9);
    // The forces: more downforce at 30 m/s.
    const f0 = aeroForces({ model: base, rho: 1.2, speed: 30 }, { front: 100, rear: 100 }, { front: 100, rear: 100 });
    const f = aeroForces({ model: m, rho: 1.2, speed: 30 }, { front: 100, rear: 100 }, { front: 100, rear: 100 });
    expect(f.liftR - f0.liftR).toBeCloseTo(-0.5 * 1.2 * 900 * 0.9, 6);
    // The Aero Off: the parts alone.
    st().setAero({ on: false });
    const alone = aeroCoefficients(aeroOf(st())!.model, 100, 100);
    expect([alone.CdA, alone.ClAf, alone.ClAr].map((x) => +x.toFixed(9))).toEqual([0.3, -0.4, -0.9]);
    expect(buildVehicleProblem(st()).problem.aero!.model.parts).toEqual({ CdA: 0.3, ClAf: -0.4, ClAr: -0.9 });
    // A part Off isn't counted; with none On and the Aero Off, no aero.
    applyMode({ aeroPart: w }, 'off');
    applyMode({ aeroPart: r }, 'off');
    expect(aeroOf(st())).toBeUndefined();
    applyMode({ aeroPart: r }, 'on');
    const back = importProject(JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'w7')))).design;
    expect(back.aeroParts).toEqual(st().aeroParts);
  });
});
