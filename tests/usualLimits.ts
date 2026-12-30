/** The usual limits on (what every project had before format 96), with some ends of one's own. */
import { newLimit, USUAL_KINDS, type LimitRow } from '../src/app/limitList';
import type { ListKind } from '../src/app/goalList';

export const at = (x: number) => ({ text: String(x), value: x });
export const usualLimits = (own: Partial<Record<ListKind, Partial<LimitRow>>> = {}): LimitRow[] =>
  USUAL_KINDS.map((k) => ({ ...newLimit(k), id: k, ...own[k] }));
