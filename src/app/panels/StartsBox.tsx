/** Round 48, C2: Improve's several starts — how far each has got while they run, and every start's best after. */
import { useLoop, takeStartDesign } from '../testOptimize';

export function StartsBox() {
  const running = useLoop((s) => s.running);
  const now = useLoop((s) => s.startsNow);
  const after = useLoop((s) => s.otherStarts);
  if (running && now.length) {
    return (
      <div className="opt-result starts-box">
        <div className="locks-head">The other starts</div>
        <table className="opt-table">
          <thead><tr><th>Start</th><th>Seed</th><th>Round</th><th>Best so far</th></tr></thead>
          <tbody>
            {now.map((p) => (
              <tr key={p.index}>
                <td>{p.index + 1}</td><td>{p.seed}</td><td>{p.round || '—'}</td>
                <td>{p.done ? (p.error ? <span className="warn-text">{p.error}</span> : 'done') : p.score !== null ? p.score.toFixed(2) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (running || !after.length) return null;
  return (
    <div className="opt-result starts-box">
      <div className="locks-head">Every start’s best</div>
      <p className="small-text muted">Each start’s best design driven here on the road as designed (score: lower is better). The best is the design now; another can be put in place to compare.</p>
      <table className="opt-table">
        <thead><tr><th>Start</th><th>Seed</th><th>Score</th><th>Lap</th><th>From the best</th><th /></tr></thead>
        <tbody>
          {after.map((o) => (
            <tr key={o.index} className={o.best ? 'ok' : ''}>
              <td>{o.index + 1}{o.best ? ' ✓' : ''}</td>
              <td>{o.seed}</td>
              <td>{Number.isFinite(o.score) ? o.score.toFixed(2) : '—'}</td>
              <td>{o.lap !== null ? `${o.lap.toFixed(2)} s` : '—'}</td>
              <td className="small-text">{o.error ? <span className="warn-text">{o.error}</span> : o.best ? 'in use' : o.differs ? `${o.differs.mean.toFixed(1)} mm on average${o.differs.largest ? `; most ${o.differs.largest}` : ''}` : '—'}</td>
              <td>{!o.best && !o.error && <button className="chip" onClick={() => { void takeStartDesign(o.index); }} title="Put this start's design in place (its ranges too) and run the tests on it. Undo (Ctrl+Z) puts the one before back.">Use this design</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
