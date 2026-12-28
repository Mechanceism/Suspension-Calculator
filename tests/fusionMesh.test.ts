import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { fusionAddinPy } from '../src/app/live/fusionAddin';
import { sidewaysText, triCount } from '../src/app/cfd/ownShape';

// Round 32, C3: which bodies the add-in sends for what is picked in Fusion (the add-in as downloaded, against stand-in
// classes of Fusion's; found in real Fusion 2026-12-27: a click on a body picks its face, which counted as nothing).
const python = ['python3', 'python'].find((p) => spawnSync(p, ['--version']).status === 0);

const DRIVE = String.raw`
import sys, types, json
class C(list):
    @property
    def count(self): return len(self)
    def item(self, i): return self[i]
fusion, core = types.ModuleType('adsk.fusion'), types.ModuleType('adsk.core')
for n in ('BRepBody', 'MeshBody', 'BRepFace', 'BRepEdge', 'BRepVertex', 'Occurrence', 'Component', 'Sketch'):
    setattr(fusion, n, type(n, (), {}))
fusion.TriangleMeshQualityOptions = types.SimpleNamespace(NormalQualityTriangleMesh=1)
core.CustomEventHandler = core.CommandCreatedEventHandler = core.CommandEventHandler = object
adsk = types.ModuleType('adsk'); adsk.core, adsk.fusion = core, fusion
class Any(types.ModuleType):
    def __getattr__(self, n):
        if n.startswith('__'): raise AttributeError(n)
        return type(n, (), {})
core.__class__ = Any
sys.modules.update({'adsk': adsk, 'adsk.core': core, 'adsk.fusion': fusion})
sys.path.insert(0, sys.argv[1])
import addin as a

def body(name, occ=None, visible=True):
    b = fusion.BRepBody(); b.name, b.assemblyContext, b.isVisible = name, occ, visible
    mesh = types.SimpleNamespace(nodeCoordinatesAsDouble=[0, 0, 0, 1, 0, 0, 0, 1, 0], nodeIndices=[0, 1, 2])
    b.meshManager = types.SimpleNamespace(createMeshCalculator=lambda: types.SimpleNamespace(setQuality=lambda q: None, calculate=lambda: mesh))
    return b
def occ(name, bodies=(), kids=()):
    o = fusion.Occurrence(); o.name, o.isVisible = name + ':1', True
    o.component = types.SimpleNamespace(name=name, meshBodies=C())
    o.bRepBodies = C(body(n, o) for n in bodies); o.childOccurrences = list(kids)
    return o
def on(kind, b):
    e = kind(); e.body = b; return e
wing = occ('Wing', ['Flap']); shell = occ('Shell', ['Skin'], [wing]); ours = occ(a.COMPONENT, ['ours'])
box, hidden = body('Box'), body('Hidden', visible=False)
root = fusion.Component(); root.bRepBodies, root.meshBodies, root.allOccurrences = C([box, hidden]), C(), C([shell, wing, ours])
design = types.SimpleNamespace(rootComponent=root)
a._doc_name = lambda: 'Car'
def ask(*picks):
    a._app = types.SimpleNamespace(userInterface=types.SimpleNamespace(activeSelections=C(types.SimpleNamespace(entity=e) for e in picks)))
    m = a._mesh_msg(design)
    return [[p['name'] for p in m['parts']], m['selected'], m['other']]
F, E, V = fusion.BRepFace, fusion.BRepEdge, fusion.BRepVertex
print('RESULT' + json.dumps({'none': ask(), 'body': ask(box), 'face': ask(on(F, box)), 'many': ask(on(F, box), on(F, box), on(E, box), on(V, box), box),
  'nested': ask(on(F, wing.bRepBodies[0])), 'component': ask(shell), 'both': ask(shell, wing), 'sketch': ask(fusion.Sketch()), 'mixed': ask(fusion.Sketch(), on(F, box)), 'root': ask(root)}))
`;

describe('the model from Fusion', () => {
  it.skipIf(!python)('the picked bodies, a clicked face, edge or corner as its body, each once; else every visible one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-fmesh-'));
    try {
      fs.writeFileSync(path.join(dir, 'addin.py'), fusionAddinPy());
      fs.writeFileSync(path.join(dir, 'drive.py'), DRIVE);
      const p = spawnSync(python!, [path.join(dir, 'drive.py'), dir], { encoding: 'utf8', timeout: 30000 });
      expect(p.stdout, p.stderr).toMatch(/RESULT/);
      const r = JSON.parse(p.stdout.split('RESULT')[1]!);
      const all = ['Box', 'Shell Skin', 'Wing Flap'];
      expect(r).toEqual({
        none: [all, false, 0], body: [['Box'], true, 0], face: [['Box'], true, 0], many: [['Box'], true, 0],
        nested: [['Wing Flap'], true, 0], component: [['Shell Skin', 'Wing Flap'], true, 0], both: [['Shell Skin', 'Wing Flap'], true, 0],
        sketch: [all, false, 1], mixed: [['Box'], true, 1], root: [all, false, 0],
      });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('says where the model sits sideways (a move to the side leaves its width as it was)', () => {
    expect(sidewaysText(-200, 200)).toBe('centred on the car');
    expect(sidewaysText(-985, 700)).toBe('off centre: from 700 mm left of the car\u2019s centreline to 985 mm right of it');
    expect(sidewaysText(300, 700)).toBe('off centre: from 700 mm left of the car\u2019s centreline to 300 mm left of it');
  });

  it('says a small model\'s triangles as they are', () => {
    expect([12, 999, 1240, 9949, 9960, 150_400].map(triCount)).toEqual(['12', '999', '1.2 k', '9.9 k', '10 k', '150 k']);
  });
});
