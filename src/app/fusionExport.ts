/**
 * Round 25, Z5: the Fusion script (the user: "Yes and Yes. Live add in will be important later"). A Fusion 360 script
 * folder, zipped: run in Fusion it creates or updates the user parameters (every point's X, Y and Z, and optionally
 * the wheel and tire sizes, the wheelbase, tracks and ride heights, the springs) and builds a 3D sketch of the points
 * and their links from those parameters' values. Run again after a new export: the parameters update in place (what
 * refers to them in the model follows) and the sketch is rebuilt. The live add-in comes in round 26.
 */
import type { DesignState } from './store';
import { placedModel, placementOf, placementText, fusionParams, type CadModel, type FusionParam } from './cadExport';
import { zipFiles } from './zip';

export const FUSION_SCRIPT = 'SuspensionHardpoints';
export interface FusionOptions { sizes: boolean; car: boolean; springs: boolean; sketch: boolean }
export const DEFAULT_FUSION: FusionOptions = { sizes: true, car: true, springs: true, sketch: true };

/** The data the script carries (JSON, read by the script with `json.loads`). */
export function fusionData(s: DesignState, opts: FusionOptions, name = 'Untitled', model: CadModel = placedModel(s, 'fusion'), seenUp: 'Z' | 'Y' | null = null): { name: string; parameters: FusionParam[]; points: string[]; lines: [string, string][]; sketch: string | null; source: string } {
  return {
    name,
    parameters: fusionParams(s, model, opts),
    points: model.points.map((p) => p.name),
    lines: model.lines.map((l) => [l.a, l.b]),
    sketch: opts.sketch ? 'Suspension hardpoints' : null,
    source: `${name}; points in mm, ${placementText(placementOf(s, 'fusion'), model, seenUp)}`,
  };
}

/** The script's Python (the data embedded). */
export function fusionPython(data: ReturnType<typeof fusionData>): string {
  const json = JSON.stringify(data).replace(/'''/g, "\\'\\'\\'");
  return `# Suspension Calculator -> Fusion 360: user parameters and a hardpoint sketch.
# Exported from: ${data.source.replace(/\n/g, ' ')}
#
# In Fusion: Utilities > Add-Ins > Scripts and Add-Ins, then + (add a script from your computer) and pick the
# ${FUSION_SCRIPT} folder (unzipped). Open the design to change, select the script and Run.
# Run it again after a new export: the parameters update in place (whatever uses them follows) and the sketch
# "${data.sketch ?? ''}" is rebuilt. Your own sketches can refer to the parameters, e.g. FL_UCA_Out_X.
import adsk.core, adsk.fusion, traceback, json

DATA = json.loads(r'''${json}''')


def run(context):
    ui = None
    try:
        app = adsk.core.Application.get()
        ui = app.userInterface
        design = adsk.fusion.Design.cast(app.activeProduct)
        if not design:
            ui.messageBox('Open (or create) a design first, then run this script again.')
            return
        if design.designType != adsk.fusion.DesignTypes.ParametricDesignType:
            ui.messageBox('User parameters need a parametric design: turn on "Capture Design History" and run again.')
            return
        params = design.userParameters
        added = updated = 0
        for p in DATA['parameters']:
            old = params.itemByName(p['name'])
            if old:
                old.expression = p['expr']
                old.comment = p['comment']
                updated += 1
            else:
                params.add(p['name'], adsk.core.ValueInput.createByString(p['expr']), p['unit'], p['comment'])
                added += 1
        note = ''
        if DATA['sketch']:
            root = design.rootComponent
            for i in range(root.sketches.count - 1, -1, -1):
                if root.sketches.item(i).name == DATA['sketch']:
                    root.sketches.item(i).deleteMe()
            sk = root.sketches.add(root.xYConstructionPlane)
            sk.name = DATA['sketch']
            sk.isComputeDeferred = True
            pts = {}
            for name in DATA['points']:
                x, y, z = (params.itemByName(name + '_' + a).value for a in 'XYZ')  # Fusion's internal cm
                pts[name] = sk.sketchPoints.add(sk.modelToSketchSpace(adsk.core.Point3D.create(x, y, z)))
            for a, b in DATA['lines']:
                if a in pts and b in pts:
                    sk.sketchCurves.sketchLines.addByTwoPoints(pts[a], pts[b])
            sk.isComputeDeferred = False
            note = '\\nSketch "{}": {} points, {} lines.'.format(DATA['sketch'], len(pts), len(DATA['lines']))
        ui.messageBox('Suspension Calculator: {} parameters added, {} updated.{}'.format(added, updated, note))
    except:
        if ui:
            ui.messageBox('Failed:\\n{}'.format(traceback.format_exc()))
`;
}

/** The script's manifest (Fusion lists the script by it). */
export function fusionManifest(): string {
  return `${JSON.stringify({
    autodeskProduct: 'Fusion360', type: 'script', author: 'Suspension Calculator',
    description: { '': 'Sets the suspension user parameters and builds a hardpoint sketch' },
    supportedOS: 'windows|mac', editEnabled: true,
  }, null, '\t')}\n`;
}

/** The zip: the script folder, ready to add in Fusion. */
export function fusionZip(s: DesignState, opts: FusionOptions = DEFAULT_FUSION, name = 'Untitled', seenUp: 'Z' | 'Y' | null = null): Uint8Array {
  const data = fusionData(s, opts, name, placedModel(s, 'fusion', seenUp), seenUp);
  return zipFiles([
    { path: `${FUSION_SCRIPT}/${FUSION_SCRIPT}.py`, text: fusionPython(data) },
    { path: `${FUSION_SCRIPT}/${FUSION_SCRIPT}.manifest`, text: fusionManifest() },
    { path: `${FUSION_SCRIPT}/README.txt`, text: `Suspension Calculator: Fusion 360 script\n\n1. Unzip; keep the ${FUSION_SCRIPT} folder (the .py and .manifest inside it).\n2. In Fusion: Utilities > Add-Ins > Scripts and Add-Ins, then + and pick that folder.\n3. Open your design, select ${FUSION_SCRIPT}, Run.\n\nIt sets ${data.parameters.length} user parameters (points in ${data.source.replace(/^[^;]*; points in /, '')})${data.sketch ? ` and builds the sketch "${data.sketch}" (${data.points.length} points, ${data.lines.length} lines)` : ''}.\nRun it again after a new export: the parameters update and the sketch is rebuilt.\n` },
  ]);
}
