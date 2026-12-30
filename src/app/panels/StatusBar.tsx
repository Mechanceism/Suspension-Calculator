/**
 * Round 38, step 4: the status bar along the bottom: what the mouse does in the view now, what is running (with
 * Stop), the live link, the units and this computer's settings.
 */
import type { ReactNode } from 'react';
import { BusyIndicator } from './BusyIndicator';
import { LiveBadge } from './LiveLinkDialog';
import { UnitsMenu } from './UnitsMenu';
import { DeviceMenu } from './DeviceMenu';
import { useApp } from '../store';
import { useNodeView } from '../nodes/nodeViewStore';
import { usePlayback } from './Playback';

export type HintView = 'corner' | 'vehicle' | 'testsStatic' | 'testsDynamic';
type Keys = [key: string, does: string][];

const ORBIT: Keys = [['Drag', 'orbit'], ['Right-drag', 'pan'], ['Scroll', 'zoom']];
/** What the mouse and keys do now, by what the view shows. */
export function hintsFor(view: HintView, on: { nodes: boolean; inCorner: boolean; measuring: boolean; editable: boolean; playable: boolean }): Keys {
  if (on.nodes) {
    return on.inCorner ? [['Click', 'pick a part or point'], ['Drag', 'move a node'], ['Shift+A', 'add'], ['Tab', 'back to the car']]
      : [['⤢ Expand', 'a corner or group, here'], ['Double-click', 'its own page'], ['Drag a socket', 'wire it'], ['Ctrl+right-drag', 'cut wires'], ['Shift+A', 'add']];
  }
  if (on.measuring) return [['Click two points', 'measure between them'], ['Esc', 'leave Measure'], ...ORBIT.slice(0, 1)];
  if (view === 'testsDynamic') return [['Space', on.playable ? 'play / pause' : 'drive the course'], ...ORBIT];
  if (!on.editable) return [['M', 'measure'], ...ORBIT];
  return [['Click', view === 'vehicle' ? 'pick a joint (its mirror moves too)' : 'pick a part or joint'], ...(view === 'vehicle' ? [['Double-click a corner', 'edit it alone'] as [string, string]] : [['Shift+click', 'add to the picked'] as [string, string]]), ['M', 'measure'], ...ORBIT];
}

export function StatusBar({ view, editable }: { view: HintView; editable: boolean }) {
  const nodes = useNodeView((s) => s.on), inCorner = useNodeView((s) => s.level !== 'car');
  const measuring = useApp((s) => s.measureMode);
  const playable = usePlayback((s) => s.frames.length > 0);
  const hints = hintsFor(view, { nodes, inCorner, measuring, editable, playable });
  return (
    <footer className="statusbar">
      <div className="status-hints">{hints.map(([k, does]): ReactNode => <span key={k}><kbd>{k}</kbd> {does}</span>)}</div>
      <div className="status-now">
        <LiveBadge />
        <BusyIndicator />
      </div>
      <div className="status-menus">
        <UnitsMenu />
        <DeviceMenu />
      </div>
    </footer>
  );
}
