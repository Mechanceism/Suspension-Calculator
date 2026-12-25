// Round 27, P8: Fusion's hardpoint sketch kept, never rebuilt (so a part or scan attached to it stays). The routine's
// behaviour is checked against the Fusion stand-in; here: the script and the add-in both use it, and neither deletes
// the sketch any more.
import { describe, it, expect, beforeEach } from 'vitest';
import { useApp, defaultDesign } from '../src/app/store';
import { fusionData, fusionPython, DEFAULT_FUSION, FUSION_SKETCH_PY } from '../src/app/fusionExport';
import { fusionAddinPy } from '../src/app/live/fusionAddin';

describe('the hardpoint sketch, kept', () => {
  beforeEach(() => { useApp.setState({ ...defaultDesign(), measureFrame: undefined, placement: undefined }); });

  it('one routine: moves points in place, adds or deletes only what the design gains or loses, tags its lines', () => {
    expect(FUSION_SKETCH_PY).toContain('def sc_sync_sketch(sk, names, lines, pos):');
    expect(FUSION_SKETCH_PY).toContain('sp.move(');
    expect(FUSION_SKETCH_PY).toContain("ln.attributes.add(SC_ATTR, 'line', '1')");
    // (A line is the app's only when tagged, or in a sketch from before the tags.)
    expect(FUSION_SKETCH_PY).toContain("not (ln.attributes.itemByName(SC_ATTR, 'line') or (not tagged and a and b))");
  });

  it('the script uses it and no longer deletes its sketch', () => {
    const py = fusionPython(fusionData(useApp.getState(), DEFAULT_FUSION, 'Car'));
    expect(py).toContain(FUSION_SKETCH_PY);
    expect(py).toContain("n_pts, n_lines = sc_sync_sketch(sk, DATA['points'], DATA['lines'], pos)");
    expect(py).not.toMatch(/comp\.sketches\.item\(i\)\.deleteMe\(\)/);
  });

  it('the add-in uses it and no longer deletes its sketch', () => {
    const py = fusionAddinPy();
    expect(py).toContain(FUSION_SKETCH_PY);
    expect(py).toContain("sc_sync_sketch(sk, data['points'], data['lines']");
    expect(py).not.toMatch(/\n\s+sk\.deleteMe\(\)/);
  });
});
