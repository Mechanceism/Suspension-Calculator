/**
 * Round 32, C6: a stand-in OpenFOAM for the runner's tests — an etc/bashrc that puts its bin/ first on the PATH, and
 * a script a program (surfaceFeatureExtract … simpleFoam, mpirun) that checks the order the runner runs them in and
 * writes what the real one would leave that the runner reads: logs, and the forces function objects' files.
 */
import * as fs from 'fs';
import * as path from 'path';

const APPS = ['surfaceFeatureExtract', 'blockMesh', 'decomposePar', 'snappyHexMesh', 'checkMesh', 'potentialFoam', 'simpleFoam'];

/** Forces (tunnel frame, N) and moments (N·m) the stand-in's simpleFoam writes for each role. */
export const FAKE_FORCES: Record<string, { F: [number, number, number]; M: [number, number, number] }> = {
  car: { F: [120, 6, -60], M: [3, -40, 2] },
  part: { F: [15, 0, -90], M: [0, 25, 0] },
  wheel: { F: [8, 0.5, 0], M: [0, 0, 0.2] },
};

const FAKE_PY = String.raw`import sys, os, json, time
app, args = sys.argv[1], sys.argv[2:]
fail = os.environ.get('FAKE_FAIL', '')
print('fake ' + app + ' ' + ' '.join(args) + (' (parallel)' if '-parallel' in args else ''))
def need(p, why):
    if not os.path.exists(p):
        print('--> FOAM FATAL ERROR: ' + why + ' (' + p + ')')
        sys.exit(1)
if app == fail:
    print('--> FOAM FATAL ERROR: asked to fail')
    print('    in ' + app)
    sys.exit(1)
if app == 'surfaceFeatureExtract':
    need('system/surfaceFeatureExtractDict', 'no dictionary')
    for f in os.listdir('constant/triSurface'):
        if f.endswith('.stl'):
            open('constant/triSurface/' + f[:-4] + '.eMesh', 'w').write('fake')
elif app == 'blockMesh':
    need('system/blockMeshDict', 'no dictionary')
    os.makedirs('constant/polyMesh', exist_ok=True)
    open('constant/polyMesh/boundary', 'w').write('fake')
elif app == 'decomposePar':
    need('0', 'the fields not restored before decomposing')
    n = int(open('system/decomposeParDict').read().split('numberOfSubdomains')[1].split(';')[0])
    for k in range(n):
        os.makedirs('processor%d' % k, exist_ok=True)
elif app == 'snappyHexMesh':
    need('constant/polyMesh/boundary', 'no block mesh')
    for f in os.listdir('constant/triSurface'):
        if f.endswith('.stl'):
            need('constant/triSurface/' + f[:-4] + '.eMesh', 'features not extracted')
elif app == 'checkMesh':
    print('    cells:            123456')
elif app == 'potentialFoam':
    need('0/U', 'the fields not restored')
elif app == 'simpleFoam':
    need('0/U', 'the fields not restored')
    info = json.load(open('caseInfo.json'))
    forces = json.loads(os.environ['FAKE_FORCES'])
    n = info['iterations']
    delay = float(os.environ.get('FAKE_DELAY', '0'))
    hdr = '# Time total_x total_y total_z pressure_x pressure_y pressure_z viscous_x viscous_y viscous_z\n'
    tot = {'F': [0, 0, 0], 'M': [0, 0, 0]}
    def write(fo, v):
        d = 'postProcessing/%s/0' % fo
        os.makedirs(d, exist_ok=True)
        for kind, key in (('force', 'F'), ('moment', 'M')):
            with open(d + '/' + kind + '.dat', 'w') as f:
                f.write('# ' + kind.capitalize() + '\n' + hdr)
                for t in range(1, n + 1):
                    x = v[key]
                    f.write('%d %s %s\n' % (t, ' '.join('%.6e' % c for c in x), ' '.join('%.6e' % (0.9 * c) for c in x) + ' ' + ' '.join('%.6e' % (0.1 * c) for c in x)))
    for p in info['parts']:
        v = forces[p['role']]
        write(p['forces'], v)
        for k in range(3):
            tot['F'][k] += v['F'][k]
            tot['M'][k] += v['M'][k]
    write(info['total'], tot)
    for t in range(1, n + 1):
        print('Time = %d' % t)
        print('smoothSolver:  Solving for Ux, Initial residual = %.6g, Final residual = 1e-6, No Iterations 1' % (1.0 / t))
        print('GAMG:  Solving for p, Initial residual = %.6g, Final residual = 1e-6, No Iterations 3' % (2.0 / t))
        sys.stdout.flush()
        if delay:
            time.sleep(delay)
print('End')
`;

/** Make the stand-in in `dir`; returns its folder (give it as --openfoam). */
export function makeFakeOpenfoam(dir: string): string {
  const of = path.join(dir, 'fakeof');
  fs.mkdirSync(path.join(of, 'etc'), { recursive: true });
  fs.mkdirSync(path.join(of, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(of, 'etc', 'bashrc'), 'export WM_PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"\nexport PATH="$WM_PROJECT_DIR/bin:$PATH"\n');
  fs.writeFileSync(path.join(of, 'fake.py'), FAKE_PY);
  for (const app of APPS) fs.writeFileSync(path.join(of, 'bin', app), `#!/bin/bash\n# (A child, not exec: on Windows Git Bash's exec leaves the process tree, and stopping the tree would miss it.)\n"$FAKE_PY" "$WM_PROJECT_DIR/fake.py" ${app} "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(of, 'bin', 'mpirun'), '#!/bin/bash\n# (mpirun -np N program args…: the program on its own here.)\nshift 2\n"$@"\n', { mode: 0o755 });
  return of;
}
