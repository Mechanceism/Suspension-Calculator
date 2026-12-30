/**
 * Round 38 (U4; the user: "OpenFOAM is such a large component that it deserves its own tab"): the Aero tab. On the left
 * the steps — the aero in use, then the wind tunnel's: shape, mesh, conditions, run — one at a time; on the right the
 * results: what the aero gives this car, and the sweeps run.
 */
import { useApp } from '../store';
import { useCfd } from '../cfd/cfdLink';
import { AeroInUse, AeroNumbers } from './AeroPanel';
import { CfdJobs, CfdStep, cfdStepNotes } from './CfdPanel';
import { Section } from './FieldRows';
import { useAeroStep, type AeroStep } from './aeroStep';

const STEPS: { id: AeroStep; label: string; title: string }[] = [
  { id: 'use', label: 'In use', title: 'The aerodynamics the car has now: off, generic values, or a file' },
  { id: 'shape', label: 'Shape', title: 'What is put in the wind tunnel: a body from the sizes, or your model' },
  { id: 'mesh', label: 'Mesh', title: 'How finely the air round it is divided: better numbers, longer runs' },
  { id: 'conditions', label: 'Conditions', title: 'The ride heights, yaw, roll and speeds run' },
  { id: 'run', label: 'Run', title: 'Set up OpenFOAM, run the sweep, bring the results in' },
];

export function AeroSidebar() {
  const step = useAeroStep((s) => s.step);
  const aero = useApp((s) => s.aero);
  useCfd();
  const notes: Partial<Record<AeroStep, string>> = { use: !aero.on ? 'off' : aero.file ? aero.file.name : 'generic values', ...cfdStepNotes() };
  return (
    <>
      <nav className="steps" role="tablist" aria-label="Aero steps">
        {STEPS.map((s, i) => (
          <button key={s.id} role="tab" aria-selected={step === s.id} className={step === s.id ? 'on' : ''} title={s.title} onClick={() => useAeroStep.setState({ step: s.id })}>
            <span className="step-n">{i === 0 ? '•' : i}</span><span className="step-label">{s.label}</span><span className="step-note">{notes[s.id]}</span>
          </button>
        ))}
      </nav>
      <div className="tab-body"><div className="inspector aero-step">{step === 'use' ? <AeroInUse /> : <CfdStep step={step} />}</div></div>
    </>
  );
}

export function AeroResults() {
  return (
    <div className="inspector">
      <Section title="On this car"><AeroNumbers /></Section>
      <Section title="Wind-tunnel sweeps"><CfdJobs /></Section>
    </div>
  );
}
