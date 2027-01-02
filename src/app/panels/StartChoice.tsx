/** The starting choice window (round 9, K5; actions: startChoice.ts). */
import { useEffect, useState } from 'react';
import { CAR_PROFILES } from '../carProfiles';
import { useDirtyParts } from '../fileActions';
import { useStartChoice, closeStartChoice, startWith, showAtStart, setShowAtStart, type StartPath } from '../startChoice';

const PATHS: { id: StartPath; title: string; text: string }[] = [
  { id: 'design', title: 'Design a car', text: 'For a new design that doesn\u2019t exist yet: set the sizes you\u2019re aiming for (wheelbase, track, frame width, ground clearance) on the Key dimensions page, and the suspension points are laid out to fit them.' },
  { id: 'model', title: 'Model my car', text: 'For a car you already have: the setup wizard asks for what you can measure on it, the easy values first, with tips and helpers for measuring them.' },
  { id: 'explore', title: 'Just explore', text: 'Start from a ready-made car with nothing locked, and change anything you like.' },
];

export function StartChoice() {
  const { open, startup } = useStartChoice();
  return open ? <StartChoiceWindow startup={startup} /> : null;
}

/** The window itself (`startup`: opened by the app starting, so closing it keeps the default car: the FSAE car, nothing locked). */
export function StartChoiceWindow({ startup }: { startup: boolean }) {
  const parts = useDirtyParts();
  const [profile, setProfile] = useState(CAR_PROFILES[0]!.id);
  const [atStart, setAtStart] = useState(showAtStart);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeStartChoice(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const hint = CAR_PROFILES.find((c) => c.id === profile)?.hint;
  return (
    <div className="modal-backdrop" onMouseDown={closeStartChoice}>
      <div className="modal start-choice" role="dialog" aria-label="Start a project" onMouseDown={(e) => e.stopPropagation()}>
        <h3>{startup ? 'What would you like to do?' : 'New project'}</h3>
        <div className="start-paths">
          {PATHS.map((p) => (
            <div key={p.id} className="start-path">
              <button className="start-go" data-path={p.id} onClick={() => startWith(p.id, parts, profile)}>{p.title}</button>
              <p className="hint">{p.text}</p>
              {p.id === 'explore' && (
                <label className="start-profile" title={hint}>
                  Car{' '}
                  <select value={profile} onChange={(e) => setProfile(e.target.value)}>
                    {CAR_PROFILES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                </label>
              )}
            </div>
          ))}
        </div>
        <div className="modal-actions start-actions">
          <label className="start-pref">
            <input type="checkbox" checked={atStart} onChange={(e) => { setAtStart(e.target.checked); setShowAtStart(e.target.checked); }} />
            {' '}Show this when the app opens
          </label>
          <button onClick={closeStartChoice}>{startup ? 'Keep the default car' : 'Cancel'}</button>
        </div>
      </div>
    </div>
  );
}
