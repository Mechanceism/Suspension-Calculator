/**
 * Round 32, C1: one OpenFOAM case (ESI, openfoam.com) per sweep condition — the car in a wind tunnel with a moving
 * road and spinning wheels, steady RANS (simpleFoam, k-ω SST), each part's forces and moments recorded.
 *
 * Built on ESI's own motorBike tutorial: blockMesh for the tunnel, surfaceFeatureExtract and snappyHexMesh for the car
 * (each part its own surface and patch, refined near the car and in its wake), potentialFoam to start the flow, then
 * simpleFoam. Everything is written out (no includes from OpenFOAM's etc/ but its RunFunctions), so a case reads the
 * same on any ESI version since v2006.
 *
 * The files are text keyed by their path in the case; `caseInfo.json` carries what the results reader needs (the
 * condition, the frame, the reference point, the air, the parts), so a case's output reads back with nothing else.
 */
import { bounds, patchName, stlAscii, type P3, type Surface } from './mesh';
import { tunnelFrame, type CfdCondition, type CfdDesign } from './tunnel';
import type { CarShape } from './genericBody';

export type MeshLevel = 'coarse' | 'medium' | 'fine';

export interface MeshSpec {
  /** Base cells along the car's length. */
  perLength: number;
  /** snappyHexMesh's levels: on the car's surfaces (min, max), near the car, in its wake. */
  surface: [number, number];
  near: number;
  wake: number;
  /** Cells wanted between the car's floor and the road (0: only what the box round the car gives), no finer than the car's own surface. */
  floor: number;
  /** Prism layers on the car (0: none). */
  layers: number;
  /** simpleFoam's iterations, and how many of the last are averaged. */
  iterations: number;
  average: number;
}

/** Coarse: a quick look (a laptop, a few hundred thousand cells); Medium: a sweep overnight or over a weekend; Fine: for the final numbers. Both fill the gap under the floor (round 38: without that the lift was 2.5 times as much on Medium, and 30 % more on Fine). */
export const MESH_LEVELS: Record<MeshLevel, MeshSpec> = {
  coarse: { perLength: 6, surface: [3, 4], near: 2, wake: 1, floor: 0, layers: 0, iterations: 800, average: 200 },
  medium: { perLength: 8, surface: [4, 5], near: 3, wake: 2, floor: 12, layers: 2, iterations: 1500, average: 400 },
  fine: { perLength: 10, surface: [5, 6], near: 3, wake: 2, floor: 12, layers: 3, iterations: 2500, average: 600 },
};

export interface CaseInput {
  /** The case's folder name. */
  name: string;
  shape: CarShape;
  design: CfdDesign;
  condition: CfdCondition;
  /** The forces' reference point (mm: x left, y above the ground at the design ride height, z forward of the front axle). */
  ref: P3;
  mesh: MeshLevel;
  /** Cores to run on (1: no decomposition). */
  cores?: number;
  /** Air: density (kg/m³) and kinematic viscosity (m²/s). */
  air?: { rho: number; nu: number };
  /** Overrides of the level's iterations. */
  iterations?: number;
  average?: number;
}

export interface CaseInfo {
  format: 'suspension-cfd-case';
  version: 1;
  name: string;
  condition: CfdCondition;
  design: CfdDesign;
  ref: P3;
  air: { rho: number; nu: number };
  mesh: MeshLevel;
  iterations: number;
  average: number;
  cores: number;
  /**
   * Each part's patch, its role and its function object's name (postProcessing/<forces>/). Role: the car's body (the
   * part named body, or the first that isn't a wheel), one of its own parts (a wing, the floor: an Aero node each), or
   * a wheel.
   */
  parts: { name: string; patch: string; role: PartRole; forces: string }[];
  /** All the parts together. */
  total: string;
  cellsEstimate: number;
}

export type PartRole = 'car' | 'part' | 'wheel';

export interface FoamCase { files: Record<string, string>; info: CaseInfo }

export const AIR = { rho: 1.225, nu: 1.5e-5 };
/** The tunnel's own patches (a part's name may not be one of these). */
const TUNNEL_PATCHES = ['inlet', 'outlet', 'ground', 'top', 'sides'];

const n6 = (v: number) => (Math.abs(v) < 1e-12 ? '0' : Number(v.toPrecision(7)).toString());
const vec = (v: P3) => `(${v.map(n6).join(' ')})`;
const header = (cls: string, object: string, location?: string) =>
  `FoamFile\n{\n    version     2.0;\n    format      ascii;\n    class       ${cls};\n${location ? `    location    "${location}";\n` : ''}    object      ${object};\n}\n\n`;

/** Unique patch names for the parts, none a tunnel patch. */
function partPatches(parts: Surface[]): string[] {
  const used = new Set(TUNNEL_PATCHES);
  return parts.map((p) => {
    let n = patchName(p.name);
    if (used.has(n)) n = `${n}_part`;
    let k = 2;
    const base = n;
    while (used.has(n)) n = `${base}_${k++}`;
    used.add(n);
    return n;
  });
}

/** How far the car's floor sits off the road: the height a quarter (by area) of its lower half's downward faces
 *  are below, so neither a low lip nor ends that curve up decide it. 0: no floor. */
export function floorHeight(parts: Surface[]): number {
  if (!parts.length) return 0;
  const { lo, hi } = bounds(parts);
  const mid = (lo[2] + hi[2]) / 2;
  const faces: { z: number; a: number }[] = [];
  for (const s of parts) for (const [p, q, r] of s.tris) {
    const z = (p[2] + q[2] + r[2]) / 3;
    if (z > mid) continue;
    const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
    const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    // Within 45° of straight down; its area as seen from below.
    if (-n[2]! > 0.7071 * Math.hypot(n[0]!, n[1]!, n[2]!)) faces.push({ z, a: -n[2]! });
  }
  faces.sort((a, b) => a.z - b.z);
  let left = faces.reduce((s, f) => s + f.a, 0) / 4;
  for (const f of faces) if ((left -= f.a) <= 0) return Math.max(0, f.z);
  return 0;
}

export function openfoamCase(i: CaseInput): FoamCase {
  const spec = { ...MESH_LEVELS[i.mesh], ...(i.iterations ? { iterations: i.iterations } : {}), ...(i.average ? { average: i.average } : {}) };
  const air = i.air ?? AIR;
  const cores = Math.max(1, Math.floor(i.cores ?? 1));
  const V = i.condition.speed;
  if (!(V > 0)) throw new Error('A CFD case needs a speed above 0.');
  const frame = tunnelFrame(i.design, i.condition);
  const wheelNames = new Set(i.shape.wheels.map((w) => w.name));
  const patches = partPatches(i.shape.parts);
  // Into the tunnel (m): the body posed, the wheels on the road.
  const surfaces = i.shape.parts.map((p, k) => {
    const f = wheelNames.has(p.name) ? frame.wheel : frame.body;
    return { name: patches[k]!, tris: p.tris.map((t) => t.map(f) as typeof t) };
  });
  const { lo, hi } = bounds(surfaces);
  const L = Math.max(hi[0] - lo[0], 1e-3);
  // The tunnel: 3 lengths ahead, 7 behind, 2 to each side, 2.5 above the car; the road its floor.
  const X0 = lo[0] - 3 * L, X1 = hi[0] + 7 * L, Y0 = lo[1] - 2 * L, Y1 = hi[1] + 2 * L, Z1 = hi[2] + 2.5 * L;
  const h = L / spec.perLength;
  const nx = Math.max(4, Math.round((X1 - X0) / h)), ny = Math.max(4, Math.round((Y1 - Y0) / h)), nz = Math.max(4, Math.round(Z1 / h));
  const near = { min: [lo[0] - 0.3 * L, lo[1] - 0.3 * L, 0] as P3, max: [hi[0] + 1.0 * L, hi[1] + 0.3 * L, hi[2] + 0.4 * L] as P3 };
  const wake = { min: [lo[0] - 0.6 * L, lo[1] - 0.6 * L, 0] as P3, max: [hi[0] + 3 * L, hi[1] + 0.6 * L, hi[2] + 0.8 * L] as P3 };
  // The air between the floor and the road: a thin gap whose suction needs cells of its own (V6). Its level comes from the
  // car as designed, so every case of a sweep has the same; the box follows the car's own pose.
  const pieces = surfaces.filter((_, k) => !wheelNames.has(i.shape.parts[k]!.name));
  const asDesigned = tunnelFrame(i.design, { rhF: i.design.rhF, rhR: i.design.rhR, yaw: 0, roll: 0, speed: V });
  const designed = i.shape.parts.map((p) => ({ name: p.name, tris: p.tris.map((t) => t.map(wheelNames.has(p.name) ? asDesigned.wheel : asDesigned.body) as typeof t) }));
  const dBox = bounds(designed), gap0 = floorHeight(designed.filter((p) => !wheelNames.has(p.name)));
  const floorLevel = spec.floor > 0 && gap0 > 0
    ? Math.min(spec.surface[1], Math.ceil(Math.log2((dBox.hi[0] - dBox.lo[0]) / spec.perLength * spec.floor / gap0))) : 0;
  const gap = floorLevel > spec.near ? floorHeight(pieces) : 0;
  const under = gap > 0 ? bounds(pieces) : null;
  const floor = under && {
    min: [under.lo[0] - 0.1 * L, under.lo[1] - 0.03 * L, 0] as P3, max: [under.hi[0] + 0.1 * L, under.hi[1] + 0.03 * L, 1.2 * gap] as P3,
  };
  // In the air ahead of the car, off any cell face.
  const inside: P3 = [lo[0] - 1.5 * L + 0.0137 * h, (lo[1] + hi[1]) / 2 + 0.0213 * h, Math.min(Z1 / 2, hi[2] + 0.5 * L) + 0.0179 * h];

  const refCar: P3 = [i.ref[0], i.design.groundY + i.ref[1], i.ref[2]];
  const CofR = frame.point(refCar);
  const wheels = i.shape.wheels.map((w) => {
    const k = i.shape.parts.findIndex((p) => p.name === w.name);
    return { patch: patches[k]!, origin: frame.wheel(w.center), axis: frame.dir(w.axis), omega: V / (w.radius / 1000) };
  });
  const wheelPatch = new Set(wheels.map((w) => w.patch));
  const named = patches.findIndex((p) => !wheelPatch.has(p) && /^body$/i.test(i.shape.parts[patches.indexOf(p)]!.name));
  const carAt = named >= 0 ? named : patches.findIndex((p) => !wheelPatch.has(p));
  const partInfo = patches.map((p, k) => ({
    name: i.shape.parts[k]!.name, patch: p, role: (wheelPatch.has(p) ? 'wheel' : k === carAt ? 'car' : 'part') as PartRole, forces: `forces_${p}`,
  }));

  const files: Record<string, string> = {};
  for (const s of surfaces) files[`constant/triSurface/${s.name}.stl`] = stlAscii(s);

  files['system/blockMeshDict'] = header('dictionary', 'blockMeshDict', 'system') + [
    'scale 1;', '',
    'vertices', '(',
    ...[[X0, Y0, 0], [X1, Y0, 0], [X1, Y1, 0], [X0, Y1, 0], [X0, Y0, Z1], [X1, Y0, Z1], [X1, Y1, Z1], [X0, Y1, Z1]].map((v) => `    ${vec(v as P3)}`),
    ');', '',
    'blocks', '(', `    hex (0 1 2 3 4 5 6 7) (${nx} ${ny} ${nz}) simpleGrading (1 1 1)`, ');', '',
    'edges', '(', ');', '',
    'boundary', '(',
    '    inlet  { type patch; faces ((0 4 7 3)); }',
    '    outlet { type patch; faces ((1 2 6 5)); }',
    '    ground { type wall;  faces ((0 3 2 1)); }',
    '    top    { type patch; faces ((4 5 6 7)); }',
    '    sides  { type patch; faces ((0 1 5 4) (3 7 6 2)); }',
    ');', '',
    'mergePatchPairs', '(', ');', '',
  ].join('\n');

  files['system/surfaceFeatureExtractDict'] = header('dictionary', 'surfaceFeatureExtractDict', 'system') + patches.map((p) => [
    `${p}.stl`, '{', '    extractionMethod    extractFromSurface;', '    includedAngle       150;',
    '    subsetFeatures', '    {', '        nonManifoldEdges    no;', '        openEdges           yes;', '    }', '    writeObj            no;', '}', '',
  ].join('\n')).join('\n');

  const [sMin, sMax] = spec.surface;
  files['system/snappyHexMeshDict'] = header('dictionary', 'snappyHexMeshDict', 'system') + [
    'castellatedMesh true;', 'snap            true;', `addLayers       ${spec.layers > 0 ? 'true' : 'false'};`, '',
    'geometry', '{',
    ...patches.map((p) => `    ${p} { type triSurfaceMesh; file "${p}.stl"; }`),
    `    refineNear { type searchableBox; min ${vec(near.min)}; max ${vec(near.max)}; }`,
    ...(floor ? [`    refineFloor { type searchableBox; min ${vec(floor.min)}; max ${vec(floor.max)}; }`] : []),
    `    refineWake { type searchableBox; min ${vec(wake.min)}; max ${vec(wake.max)}; }`,
    '}', '',
    'castellatedMeshControls', '{',
    '    maxLocalCells       2000000;', '    maxGlobalCells      30000000;', '    minRefinementCells  10;', '    maxLoadUnbalance    0.10;', '    nCellsBetweenLevels 3;', '',
    '    features', '    (',
    ...patches.map((p) => `        { file "${p}.eMesh"; level ${sMax}; }`),
    '    );', '',
    '    refinementSurfaces', '    {',
    ...patches.map((p) => `        ${p} { level (${sMin} ${sMax}); patchInfo { type wall; } }`),
    '    }', '',
    '    resolveFeatureAngle 30;', '',
    '    refinementRegions', '    {',
    `        refineNear { mode inside; levels ((1e15 ${spec.near})); }`,
    ...(floor ? [`        refineFloor { mode inside; levels ((1e15 ${floorLevel})); }`] : []),
    `        refineWake { mode inside; levels ((1e15 ${spec.wake})); }`,
    '    }', '',
    `    locationInMesh ${vec(inside)};`, '    allowFreeStandingZoneFaces true;', '}', '',
    'snapControls', '{',
    '    nSmoothPatch 3;', '    tolerance 2.0;', '    nSolveIter 30;', '    nRelaxIter 5;', '    nFeatureSnapIter 10;',
    '    implicitFeatureSnap false;', '    explicitFeatureSnap true;', '    multiRegionFeatureSnap false;', '}', '',
    'addLayersControls', '{',
    '    relativeSizes true;', '    layers', '    {',
    ...patches.map((p) => `        ${p} { nSurfaceLayers ${spec.layers}; }`),
    '    }',
    '    expansionRatio 1.2;', '    finalLayerThickness 0.5;', '    minThickness 0.1;', '    nGrow 0;', '    featureAngle 60;', '    slipFeatureAngle 30;',
    '    nRelaxIter 3;', '    nSmoothSurfaceNormals 1;', '    nSmoothNormals 3;', '    nSmoothThickness 10;', '    maxFaceThicknessRatio 0.5;',
    '    maxThicknessToMedialRatio 0.3;', '    minMedialAxisAngle 90;', '    nBufferCellsNoExtrude 0;', '    nLayerIter 50;', '}', '',
    'meshQualityControls', '{',
    '    maxNonOrtho 65;', '    maxBoundarySkewness 20;', '    maxInternalSkewness 4;', '    maxConcave 80;', '    minVol 1e-13;', '    minTetQuality 1e-15;',
    '    minArea -1;', '    minTwist 0.02;', '    minDeterminant 0.001;', '    minFaceWeight 0.05;', '    minVolRatio 0.01;', '    minTriangleTwist -1;',
    '    nSmoothScale 4;', '    errorReduction 0.75;', '    relaxed', '    {', '        maxNonOrtho 75;', '    }', '}', '',
    'mergeTolerance 1e-6;', '',
  ].join('\n');

  files['system/decomposeParDict'] = header('dictionary', 'decomposeParDict', 'system') + `numberOfSubdomains ${cores};\n\nmethod          scotch;\n`;

  const forces = (name: string, ps: string[]) => [
    `    ${name}`, '    {', '        type            forces;', '        libs            (forces);', '        writeControl    timeStep;', '        writeInterval   1;',
    `        patches         (${ps.join(' ')});`, '        rho             rhoInf;', `        rhoInf          ${n6(air.rho)};`, `        CofR            ${vec(CofR)};`, '        log             false;', '    }',
  ].join('\n');
  files['system/controlDict'] = header('dictionary', 'controlDict', 'system') + [
    'application     simpleFoam;', 'startFrom       latestTime;', 'startTime       0;', 'stopAt          endTime;', `endTime         ${spec.iterations};`, 'deltaT          1;',
    'writeControl    timeStep;', `writeInterval   ${spec.iterations};`, 'purgeWrite      1;', 'writeFormat     binary;', 'writePrecision  6;', 'writeCompression off;',
    'timeFormat      general;', 'timePrecision   6;', 'runTimeModifiable true;', '',
    'functions', '{',
    ...partInfo.map((p) => forces(p.forces, [p.patch])),
    forces('forces_total', patches),
    '}', '',
  ].join('\n');

  files['system/fvSchemes'] = header('dictionary', 'fvSchemes', 'system') + [
    'ddtSchemes      { default steadyState; }',
    'gradSchemes     { default Gauss linear; grad(U) cellLimited Gauss linear 1; }',
    'divSchemes', '{', '    default         none;', '    div(phi,U)      bounded Gauss linearUpwindV grad(U);', '    div(phi,k)      bounded Gauss upwind;',
    '    div(phi,omega)  bounded Gauss upwind;', '    div((nuEff*dev2(T(grad(U))))) Gauss linear;', '}',
    'laplacianSchemes { default Gauss linear limited corrected 0.5; }',
    'interpolationSchemes { default linear; }',
    'snGradSchemes   { default limited corrected 0.5; }',
    'wallDist        { method meshWave; }', '',
  ].join('\n');

  files['system/fvSolution'] = header('dictionary', 'fvSolution', 'system') + [
    'solvers', '{',
    '    p { solver GAMG; smoother GaussSeidel; tolerance 1e-7; relTol 0.01; }',
    '    Phi { solver GAMG; smoother GaussSeidel; tolerance 1e-7; relTol 0.01; }',
    '    "(U|k|omega)" { solver smoothSolver; smoother GaussSeidel; nSweeps 1; tolerance 1e-8; relTol 0.1; }',
    '}', '',
    'SIMPLE', '{', '    nNonOrthogonalCorrectors 0;', '    consistent      no;', '    residualControl', '    {', '        p           1e-5;', '        U           1e-5;', '        "(k|omega)" 1e-5;', '    }', '}', '',
    'potentialFlow', '{', '    nNonOrthogonalCorrectors 10;', '}', '',
    'relaxationFactors', '{', '    fields { p 0.3; }', '    equations { U 0.7; "(k|omega)" 0.7; }', '}', '',
  ].join('\n');

  files['constant/transportProperties'] = header('dictionary', 'transportProperties', 'constant') + `transportModel  Newtonian;\n\nnu              ${n6(air.nu)};\n`;
  files['constant/turbulenceProperties'] = header('dictionary', 'turbulenceProperties', 'constant') +
    'simulationType  RAS;\n\nRAS\n{\n    model           kOmegaSST;\n    turbulence      on;\n    printCoeffs     on;\n}\n';

  // The incoming air: 1 % turbulence, a 0.1 m length scale.
  const k0 = 1.5 * (0.01 * V) ** 2, w0 = Math.sqrt(k0) / (0.09 ** 0.25 * 0.1);
  const U0: P3 = [V, 0, 0];
  const field = (cls: string, name: string, dims: string, internal: string, bc: Record<string, string>) =>
    header(cls, name, '0') + `dimensions      ${dims};\n\ninternalField   ${internal};\n\nboundaryField\n{\n    #includeEtc "caseDicts/setConstraintTypes"\n\n` +
    Object.entries(bc).map(([p, b]) => `    ${p}\n    {\n${b.split('\n').map((l) => `        ${l}`).join('\n')}\n    }`).join('\n') + '\n}\n';
  const wallBC = (fn: (p: string) => string) => Object.fromEntries(patches.map((p) => [p, fn(p)]));
  const wheelOf = (p: string) => wheels.find((w) => w.patch === p);
  files['0.orig/U'] = field('volVectorField', 'U', '[0 1 -1 0 0 0 0]', `uniform ${vec(U0)}`, {
    inlet: `type fixedValue;\nvalue uniform ${vec(U0)};`,
    outlet: `type inletOutlet;\ninletValue uniform (0 0 0);\nvalue uniform ${vec(U0)};`,
    ground: `type fixedValue;\nvalue uniform ${vec(U0)};`,
    top: 'type slip;', sides: 'type slip;',
    ...wallBC((p) => { const w = wheelOf(p); return w ? `type rotatingWallVelocity;\norigin ${vec(w.origin)};\naxis ${vec(w.axis)};\nomega ${n6(w.omega)};\nvalue uniform (0 0 0);` : 'type noSlip;'; }),
  });
  files['0.orig/p'] = field('volScalarField', 'p', '[0 2 -2 0 0 0 0]', 'uniform 0', {
    inlet: 'type zeroGradient;', outlet: 'type fixedValue;\nvalue uniform 0;', ground: 'type zeroGradient;', top: 'type slip;', sides: 'type slip;',
    ...wallBC(() => 'type zeroGradient;'),
  });
  const turb = (name: string, v: number, wall: string) => field('volScalarField', name, name === 'k' ? '[0 2 -2 0 0 0 0]' : '[0 0 -1 0 0 0 0]', `uniform ${n6(v)}`, {
    inlet: `type fixedValue;\nvalue uniform ${n6(v)};`, outlet: `type inletOutlet;\ninletValue uniform ${n6(v)};\nvalue uniform ${n6(v)};`,
    ground: `type ${wall};\nvalue uniform ${n6(v)};`, top: 'type slip;', sides: 'type slip;',
    ...wallBC(() => `type ${wall};\nvalue uniform ${n6(v)};`),
  });
  files['0.orig/k'] = turb('k', k0, 'kqRWallFunction');
  files['0.orig/omega'] = turb('omega', w0, 'omegaWallFunction');
  files['0.orig/nut'] = field('volScalarField', 'nut', '[0 2 -1 0 0 0 0]', 'uniform 0', {
    inlet: 'type calculated;\nvalue uniform 0;', outlet: 'type calculated;\nvalue uniform 0;', ground: 'type nutkWallFunction;\nvalue uniform 0;',
    top: 'type calculated;\nvalue uniform 0;', sides: 'type calculated;\nvalue uniform 0;',
    ...wallBC(() => 'type nutkWallFunction;\nvalue uniform 0;'),
  });

  const par = cores > 1;
  files['Allrun'] = [
    '#!/bin/sh',
    `# ${i.name}: one condition of the Suspension Calculator's aero sweep (ESI OpenFOAM). Run in an OpenFOAM shell: ./Allrun`,
    'cd "${0%/*}" || exit 1',
    '. ${WM_PROJECT_DIR:?}/bin/tools/RunFunctions',
    'runApplication surfaceFeatureExtract',
    'runApplication blockMesh',
    ...(par
      // (The fields wait in 0.orig until the mesh is made, as in ESI's motorBike.)
      ? ['restore0Dir', 'runApplication decomposePar -copyZero', 'runParallel snappyHexMesh -overwrite', 'runParallel checkMesh', 'runParallel potentialFoam -writephi', 'runParallel simpleFoam']
      : ['runApplication snappyHexMesh -overwrite', 'restore0Dir', 'runApplication checkMesh', 'runApplication potentialFoam -writephi', 'runApplication simpleFoam']),
    '',
  ].join('\n');

  // Rough: the tunnel's base cells, each refinement box's cells at its level, and the car's surface cells at its finest.
  const box = (b: { min: P3; max: P3 }) => (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]);
  const area = surfaces.reduce((a, s) => a + s.tris.reduce((b, [p, q, r]) => {
    const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
    return b + 0.5 * Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!);
  }, 0), 0);
  const cellsEstimate = Math.round(nx * ny * nz + box(wake) / (h / 2 ** spec.wake) ** 3 + box(near) / (h / 2 ** spec.near) ** 3 + (floor ? box(floor) / (h / 2 ** floorLevel) ** 3 : 0) + 3 * area / (h / 2 ** sMax) ** 2);

  const info: CaseInfo = {
    format: 'suspension-cfd-case', version: 1, name: i.name, condition: i.condition, design: i.design, ref: i.ref, air, mesh: i.mesh,
    iterations: spec.iterations, average: spec.average, cores, parts: partInfo, total: 'forces_total', cellsEstimate,
  };
  files['caseInfo.json'] = JSON.stringify(info, null, 1) + '\n';
  return { files, info };
}
