/**
 * Loading `.tir` tire files (File → Import → Tire, and the tire grip editor): parse, report, use the model
 * on both axles / the front / the rear, and offer the file's tire size when it has one.
 */
import { ask } from './ask';
import { parseTir, type TirModel } from '../core/tire/tir';
import { useApp, type TireAxle } from './store';
import { CORNER_NAMES } from './store';
import { CORNER_IDS, type CornerId } from '../core/vehicle/vehicle';
import { tireOf } from './tireNodes';

/** Tire size in the file (mm), when it has one. */
export function tirDimensions(m: TirModel): { outerDiameter?: number; width?: number; rimDiameter?: number } | null {
  const r = m.p.UNLOADED_RADIUS, w = m.p.WIDTH, rim = m.p.RIM_RADIUS;
  const out = {
    ...(r && r > 0 ? { outerDiameter: 2 * r * 1000 } : {}),
    ...(w && w > 0 ? { width: w * 1000 } : {}),
    ...(rim && rim > 0 ? { rimDiameter: 2 * rim * 1000 } : {}),
  };
  return Object.keys(out).length ? out : null;
}

const axleText = (a: TireAxle) => (a === 'both' ? 'all four tires' : a === 'front' ? 'the front tires' : 'the rear tires');

export async function importTireFile(file: File, axle: TireAxle | CornerId | { tire: string } = 'both'): Promise<TirModel | null> {
  const s = useApp.getState();
  const r = parseTir(await file.text(), file.name);
  if (!r.model) { s.notify(`Couldn't use ${file.name}:\n${r.errors.join('\n')}`, 'error'); return null; }
  if (typeof axle === 'object') {
    // Round 24, W13: one Tire model node's (the corners wired to it). Its size is offered when they are an axle or all four.
    s.setTireNode(axle.tire, { file: r.model });
    const t = s.tires.find((x) => x.id === axle.tire);
    const on = t ? CORNER_IDS.filter((id) => tireOf(useApp.getState().tires, id).id === t.id) : [];
    s.notify(`Tire model from ${file.name} (Magic Formula ${r.model.version}, ${Object.keys(r.model.p).length} values)${on.length ? ` for ${on.join(', ')}` : ', on no corner yet'}.${r.warnings.length ? `\n${r.warnings.join('\n')}` : ''}`, r.warnings.length ? 'warn' : 'info');
    const whole: TireAxle | null = on.length === 4 ? 'both' : on.join() === 'FL,FR' ? 'front' : on.join() === 'RL,RR' ? 'rear' : null;
    const dims = tirDimensions(r.model);
    if (dims && whole) {
      const parts = [dims.outerDiameter ? `${dims.outerDiameter.toFixed(0)} mm diameter` : '', dims.width ? `${dims.width.toFixed(0)} mm wide` : '', dims.rimDiameter ? `${(dims.rimDiameter / 25.4).toFixed(1)}" rim` : ''].filter(Boolean).join(', ');
      if (await ask(`Use the file’s tire size for ${axleText(whole)}?`, { text: `${file.name} gives ${parts}.`, yes: 'Use it', no: 'Keep mine' })) s.applyTireDims(whole, dims);
    }
    return r.model;
  }
  if (axle !== 'both' && axle !== 'front' && axle !== 'rear') {
    // Round 16, R6: one corner's own model (its tire size is its design's: Inputs). W13: its Tire model node's, split
    // off the corners it shared.
    s.setTireFile(r.model, axle);
    s.notify(`Tire model from ${file.name} for the ${CORNER_NAMES[axle].toLowerCase()} tire (Magic Formula ${r.model.version}, ${Object.keys(r.model.p).length} values).${r.warnings.length ? `\n${r.warnings.join('\n')}` : ''}`, r.warnings.length ? 'warn' : 'info');
    return r.model;
  }
  s.setTireFile(r.model, axle);
  s.notify(`Tire model from ${file.name} for ${axleText(axle)} (Magic Formula ${r.model.version}, ${Object.keys(r.model.p).length} values).${r.warnings.length ? `\n${r.warnings.join('\n')}` : ''}`, r.warnings.length ? 'warn' : 'info');
  const dims = tirDimensions(r.model);
  if (dims) {
    const parts = [dims.outerDiameter ? `${dims.outerDiameter.toFixed(0)} mm diameter` : '', dims.width ? `${dims.width.toFixed(0)} mm wide` : '', dims.rimDiameter ? `${(dims.rimDiameter / 25.4).toFixed(1)}" rim` : ''].filter(Boolean).join(', ');
    if (await ask(`Use the file’s tire size for ${axleText(axle)}?`, { text: `${file.name} gives ${parts}.`, yes: 'Use it', no: 'Keep mine' })) s.applyTireDims(axle, dims);
  }
  return r.model;
}
