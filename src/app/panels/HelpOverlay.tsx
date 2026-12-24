/** Keyboard & mouse help (press ? or click Keybinds in the top bar). */
import { useEffect } from 'react';

const SECTIONS: { title: string; rows: [string, string][] }[] = [
  {
    title: 'View',
    rows: [
      ['Drag', 'Orbit'],
      ['Right-drag', 'Pan'],
      ['Scroll / middle-drag', 'Zoom: scroll the wheel, or hold the wheel (middle button) and drag'],
      ['Double middle-click / ⤢ Fit', 'Fit everything in view'],
      ['Front / Rear / … buttons', 'Standard views'],
      ['View menu', 'Show / hide parts in every view'],
    ],
  },
  {
    title: 'Editing',
    rows: [
      ['Click a part or joint', 'Edit it in the Inspector (Corner and Vehicle tabs; Tests and Results only show the car)'],
      ['Shift / Ctrl + click', 'Add to a multi-selection'],
      ['Drag X / Y / Z arrows', 'Move the selection (snaps to the grid if on)'],
      ['Drag the yellow → arrow', 'Slide a joint along its line (Inspector → Along the line toward)'],
      ['🔓 / 🔒', 'Lock a value for the optimizer'],
      ['Esc', 'Clear the selection / leave the measure tool'],
    ],
  },
  {
    title: 'Nodes (3D | Nodes at the top of the view)',
    rows: [
      ['Double-click a corner / Tab', 'Open its design: its parts, wired joint by joint'],
      ['Tab / Car', 'Back to the whole car'],
      ['Click a node / a point’s row', 'Pick that part or point (as clicking it in 3D)'],
      ['Type in a node’s box', 'Edit that value (Enter or click away to set it, Esc to leave it), as in the panels'],
      ['Hover a blue result', 'What moves it: each point’s X / Y / Z per mm (click a line to pick the point)'],
      ['Drag from a ringed socket', 'Wire it: the steering, power steering, brakes or drive reach that corner (or the drive a differential)'],
      ['A wire’s ✕ / right-click it / drag its end off / click it + Delete', 'Take that wire away (a dragged end dropped on another socket moves there)'],
      ['Ctrl + right-drag across wires', 'Cut every wire the stroke crosses (as Blender’s knife; one Undo)'],
      ['On / Off / Bypass in a node’s title', 'Switch that system (Bypass: passes straight through)'],
      ['Shift+A / right-click the background / + Add', 'Add a node (a differential) at the pointer'],
      ['Click a differential + Delete / ✕', 'Take it out (its wires with it)'],
      ['Double-click a title / F2 / ✎', 'Rename the node (empty: its usual name)'],
      ['Drag a node', 'Move it (saved with the project; Undo puts it back)'],
      ['Drag the background / scroll', 'Pan / zoom'],
    ],
  },
  {
    title: 'Windows (the Window menu)',
    rows: [
      ['Drag a window’s tab or title bar', 'Move it around the page; near the left, right or bottom edge it docks there'],
      ['⇤ / ⤓ / ⇥ on a title bar', 'Dock it at the left / bottom / right (a dock with more than one shows tabs)'],
      ['❐', 'Float it over the page (size it from its corner)'],
      ['⧉', 'A browser window of its own (drag it to another screen); closing it docks it again'],
      ['✕', 'Close it (the Window menu opens it again)'],
      ['Drag a dock’s edge', 'Its size (double-click: back to the default)'],
    ],
  },
  {
    title: 'Measure & set',
    rows: [
      ['M / 📏 Measure', 'The measure tool (top right of a view): click any two points'],
      ['📏 beside a part', 'In the Inspector, by a two-point part (tie rod, coilover, link…): measure it, and set its length or angles'],
      ['📏 … from here', 'In a joint’s Inspector, Measure / set dimension from here: measure from that joint, click a second point'],
      ['Set dimension panel', 'Type a distance, ΔX/ΔY/ΔZ or a view angle to move one point'],
    ],
  },
  {
    title: 'File & history',
    rows: [
      ['Ctrl + Z', 'Undo'],
      ['Ctrl + Y / Ctrl + Shift + Z', 'Redo'],
      ['Ctrl + S', 'Save'],
      ['Ctrl + Shift + S', 'Save as'],
      ['Space', 'Play / pause the test playback (Tests)'],
      ['?', 'This help'],
    ],
  },
];

export function HelpOverlay({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' || e.key === '?') { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="help-backdrop" onMouseDown={onClose}>
      <div className="help-panel" role="dialog" aria-label="Keyboard and mouse help" onMouseDown={(e) => e.stopPropagation()}>
        <div className="help-head"><b>Keyboard & mouse</b><button className="icon-btn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="help-grid">
          {SECTIONS.map((s) => (
            <section key={s.title}>
              <h3 className="subhead">{s.title}</h3>
              <table>
                <tbody>
                  {s.rows.map(([k, v]) => <tr key={k}><td><kbd>{k}</kbd></td><td>{v}</td></tr>)}
                </tbody>
              </table>
            </section>
          ))}
        </div>
        <p className="hint">Values accept units (<code>5in</code>, <code>1ft 2in</code>, <code>12psi</code>); plain numbers use the Units menu.</p>
      </div>
    </div>
  );
}
