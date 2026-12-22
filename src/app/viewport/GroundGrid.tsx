import { Grid } from '@react-three/drei';

/** How far past the fade-out the plane reaches (it fades round the scene's origin, which can sit off the plane's centre). */
const MARGIN = 3000;
/** The plane's triangles: about this big (mm). */
const STEP = 500;

/**
 * Round 22, W4: the plane under the ground grid — square, out to the grid's fade-out (plus a margin) on each
 * side, in triangles about `STEP` wide. drei's `infiniteGrid` scales the plane by 1 + fadeDistance, which in
 * millimetres made the Corner view's grid one pair of triangles 54 km across (the Vehicle view's 96 km). Each
 * pixel's place on the grid is interpolated across those triangles; on graphics chips that interpolate at low
 * precision (and where the near plane clips them) the lines came out noisy, tiled and shaking in perspective.
 */
export function groundGridArgs(fadeDistance: number): [number, number, number, number] {
  const size = 2 * (fadeDistance + MARGIN);
  const segments = Math.ceil(size / STEP);
  return [size, size, segments, segments];
}

/**
 * The ground grid: 50 mm cells, 250 mm sections, fading out `fadeDistance` from the scene's origin (the car), not
 * from under the camera, so it stays round the car however far the camera backs off.
 */
export function GroundGrid({ position, fadeDistance, cellColor, sectionColor }: {
  position: [number, number, number]; fadeDistance: number; cellColor: string; sectionColor: string;
}) {
  return (
    <Grid
      position={position} args={groundGridArgs(fadeDistance)} cellSize={50} sectionSize={250}
      cellColor={cellColor} sectionColor={sectionColor} fadeDistance={fadeDistance} fadeFrom={0}
    />
  );
}
