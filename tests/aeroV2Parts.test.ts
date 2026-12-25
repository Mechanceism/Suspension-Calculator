import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign, syncFileParts, type AeroPart } from '../src/app/store';
import { nodeGraph } from '../src/app/nodes/graph';
import { applyMode, applyEdit, addAero } from '../src/app/nodes/edits';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';
import { aeroOf } from '../src/app/optimizer';
import { parseAero, aeroForces, type AeroModel } from '../src/core/vehicle/aero';

// Round 30, A3: an aero file's parts as Aero nodes, each On or Off; saved and opened.
const file = (parts: string[], extra: object = {}): AeroModel => {
  const r = parseAero(JSON.stringify({
    format: 'suspension-aero', version: 2, name: 'cfd', ref: [0, 300, -800], samples: [{ CdA: 0.6, ClA: -0.5 }],
    parts: parts.map((name, i) => ({ name, ref: [0, 500 + i * 100, i ? -1700 : 300], samples: [{ at: { yaw: 0 }, CdA: 0.1, ClA: -0.4 - i * 0.2 }, { at: { yaw: 10 }, CdA: 0.12, CsA: -0.1, ClA: -0.35 - i * 0.2 }] })),
    ...extra,
  }));
  expect(r.errors).toEqual([]);
  return r.model!;
};
const zero = { text: '0', value: 0 };
const st = () => useApp.getState();
const fileNodes = () => nodeGraph(pickDesign(st()), 'car').nodes.filter((n) => n.subtitle === 'From the aero file');
const forces = () => { const a = aeroOf(st())!; return aeroForces({ ...a, speed: 40 }, { front: 100, rear: 100 }, { front: 100, rear: 100 }, {}, 2600); };

beforeEach(() => {
  useApp.getState().applyDesign(defaultDesign(), null, null);
});

describe('the aero file\'s parts as nodes (round 30, A3)', () => {
  it('a part takes the node already its own, else one named as it, else a new one; a part gone takes its node away', () => {
    const mine: AeroPart = { id: 'aero-2', on: true, CdA: { text: '0.2', value: 0.2 }, downF: zero, downR: { text: '0.5', value: 0.5 } };
    const plain: AeroPart = { id: 'aero-3', on: false, CdA: zero, downF: zero, downR: zero };
    const a = syncFileParts([mine, plain], { 'car/aero-2': 'rear WING' }, file(['Front wing', 'Rear wing']));
    expect(a.map((x) => [x.id, x.filePart])).toEqual([['aero-2', 'Rear wing'], ['aero-3', undefined], ['aero-4', 'Front wing']]);
    // The node keeps its own areas (not counted while it's the file's).
    expect(a[0]!.downR.value).toBe(0.5);
    // A file without the front wing: the node it made goes; the user's node back to its own areas.
    const b = syncFileParts(a, { 'car/aero-2': 'rear WING' }, file(['Floor']));
    expect(b.map((x) => [x.id, x.filePart])).toEqual([['aero-2', undefined], ['aero-3', undefined], ['aero-4', 'Floor']]);
    expect(syncFileParts(b, undefined, null).map((x) => x.id)).toEqual(['aero-2', 'aero-3']);
  });

  it('opening a file makes its nodes; Off leaves that part out, and the node can\'t be taken out', () => {
    st().setAero({ on: true, file: file(['Front wing', 'Rear wing']) });
    const nodes = fileNodes();
    expect(nodes.map((n) => n.title)).toEqual(['Front wing', 'Rear wing']);
    expect(nodes.every((n) => n.removable === false)).toBe(true);
    expect(nodes[0]!.rows.find((r) => r.id === 'file')?.text).toBe('2 samples at (0, 500, 300) mm');
    const all = forces();
    const q = 0.5 * aeroOf(st())!.rho * 1600;
    expect(all.drag).toBeCloseTo(q * (0.6 + 0.1 + 0.1), 6);
    const rear = st().aeroParts!.find((x) => x.filePart === 'Rear wing')!;
    applyMode({ aeroPart: rear.id }, 'off');
    expect(forces().drag).toBeCloseTo(q * (0.6 + 0.1), 6);
    expect(forces().liftF + forces().liftR).toBeCloseTo(q * (-0.5 - 0.4), 6);
    expect(fileNodes().find((n) => n.title === 'Rear wing')?.off).toBe(true);
  });

  it('a constant-area node beside the file\'s parts still adds its areas', () => {
    st().setAero({ on: true, file: file(['Front wing']) });
    const id = addAero();
    applyEdit({ op: 'aeroPart', id, key: 'CdA' }, '0.3');
    const q = 0.5 * aeroOf(st())!.rho * 1600;
    expect(forces().drag).toBeCloseTo(q * (0.6 + 0.1 + 0.3), 6);
    // Generic values (the file let go): its parts' nodes go, the user's stays.
    st().setAero({ on: true, file: null });
    expect(st().aeroParts!.map((x) => x.id)).toEqual([id]);
  });

  it('saved and opened: the version 2 file and which of its parts are Off', () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(91);
    st().setAero({ on: true, file: file(['Front wing', 'Rear wing'], { symmetric: false, rideHeightRef: 'change', dragHeight: 350 }) });
    applyMode({ aeroPart: st().aeroParts!.find((x) => x.filePart === 'Front wing')!.id }, 'off');
    const back = importProject(JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'a3')))).design;
    expect(back.aero.file).toEqual(st().aero.file);
    expect(back.aeroParts).toEqual(st().aeroParts);
    expect(back.aero.file!.six!.symmetric).toBe(false);
    expect(back.aero.file!.rideHeightRef).toBe('change');
  });

  it('an older file (format 90) opens as it was', () => {
    st().setAero({ on: true, file: null });
    const f = JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'old')));
    const old = { ...f, formatVersion: 90, aeroParts: [{ id: 'aero-2', on: true, fields: { CdA: { text: '0.2', value: 0.2 }, downF: zero, downR: zero } }] };
    const d = importProject(old).design;
    expect(d.aeroParts).toEqual([{ id: 'aero-2', on: true, CdA: { text: '0.2', value: 0.2 }, downF: zero, downR: zero }]);
    expect(d.aero.file).toBeNull();
  });
});
