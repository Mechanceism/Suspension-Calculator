/**
 * Round 22, W3: the corner picker of the Corner tab and of Results → Corners — a button a corner (the active one on),
 * then All (the four corners at once: the 3D view in quarters, the curves a line a corner; Results: the four tables).
 * All is the same choice in both tabs, as the active corner is.
 */
import type { ReactNode } from 'react';
import { useApp, type CornerSettings } from '../store';
import { useCompareView } from '../compareView';
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';

export const setAllCorners = (on: boolean) => useCompareView.setState({ allCorners: on });

/** A corner's flags under its name: S steers, P powered; brakes i inboard, d on the driveline, – none (at the wheel: nothing). */
export const cornerFlags = (s: CornerSettings): string =>
  `${s.steered ? 'S' : ''}${s.powered ? 'P' : ''}${s.brake === 'inboard' ? 'i' : s.brake === 'driveline' ? 'd' : s.brake === 'none' ? '–' : ''}`;

export function CornerButtons({ active, all, label, titleOf, flagsOf }: {
  active: CornerId; all: boolean; label: string;
  /** Each corner button's tooltip. */
  titleOf: (id: CornerId) => string;
  /** A corner's small second line (the Corner tab: steers, powered, brakes). */
  flagsOf?: (id: CornerId) => ReactNode;
}) {
  return (
    <div className="corner-picker with-all" role="group" aria-label={label}>
      {CORNER_IDS.map((id) => (
        <button key={id} aria-pressed={id === active} className={id === active ? 'on' : ''} onClick={() => useApp.getState().setActiveCorner(id)} title={titleOf(id)}>
          {id}
          <span className="corner-flags">{flagsOf?.(id) ?? ''}</span>
        </button>
      ))}
      <button aria-pressed={all} className={`all-btn${all ? ' on' : ''}`} onClick={() => setAllCorners(!all)}
        title={all ? 'Back to one corner (the one picked)' : 'All four corners at once: the 3D view in four quarters (FL FR above, RL RR below, turning together), the curves with a line for each corner. The corner picked stays the one edited and moved by the sliders.'}>
        All
        <span className="corner-flags">{all ? 'on' : '4 at once'}</span>
      </button>
    </div>
  );
}
