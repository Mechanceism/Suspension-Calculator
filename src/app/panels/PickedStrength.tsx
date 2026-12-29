/**
 * Round 38, step 3: in the Inspector, how strong the picked part (or joint) is and the most the tests loaded it: its own
 * rows of the strength list, beside its settings.
 */
import { useApp } from '../store';
import { partPlace, rowPicked } from '../strengthTable';
import { factorOf, strengthRoot } from '../../core/suspension/strength';
import { loadText } from '../../core/tests/partUse';
import { openWindow } from '../windows/windowStore';
import { useDisplay } from '../units';
import { marginText } from './PartMargins';
import { useTestsPartWorst } from './StrengthMenu';
import { Section, fmt } from './FieldRows';
import { Local } from './UnitText';
import type { Model } from '../useModel';

export function PickedStrength({ model }: { model: Model }) {
  const sel = useApp((s) => s.selection);
  const active = useApp((s) => s.activeCorner);
  const strength = useApp((s) => s.strength);
  const worst = useTestsPartWorst();
  const disp = useDisplay();
  const st = model.strength;
  const parts = st?.parts.filter((p) => rowPicked(partPlace(p.part), sel)) ?? [];
  if (!st || !parts.length) return null;
  return (
    <Section title="Loads & strength" extra={<button className="link-btn small-text" onClick={(e) => { e.preventDefault(); openWindow('strength'); }} title="Every part's strength, and where it comes from">Edit…</button>}>
      <table className="corner-table picked-strength">
        <thead><tr><th>Part</th><th title="The least tire force that breaks it, against this corner's static load">Breaks at</th><th title="Its strength ÷ the most any test loaded it (each test's last run on the design as it is)">Margin in tests</th></tr></thead>
        <tbody>
          {parts.map((p) => {
            const w = worst.get(`${active} ${p.part}`);
            const need = factorOf(strength.parts[strengthRoot(active, strength.links)]?.[p.part], strength);
            return (
              <tr key={p.part}>
                <td>{p.part}</td>
                <td title={`${fmt(p.multiple, 2)}× the static load`}>{disp.format(p.multiple * st.staticLoad, 'N', 0)}</td>
                <td className={w && w.w.use * need > 1 ? 'warn-text' : undefined} title={w ? `Needs ${+need.toFixed(2)}×` : undefined}>
                  {w ? <>{marginText(w.w.use)}<span className="muted small-text"> <Local text={loadText(w.w.load)} />, {w.test}</span></> : <span className="muted">not run</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Section>
  );
}
