/**
 * Round 29, K1: the console window — type a command (Enter), several lines (Shift+Enter between them, or paste a
 * script), Up / Down for the lines before, Tab to complete a command or a path. `help` lists the commands.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useConsole, submit, clearConsole } from './consoleStore';
import { complete } from './commands';

export function ConsoleWindow() {
  const entries = useConsole((s) => s.entries);
  const history = useConsole((s) => s.history);
  const [text, setText] = useState('');
  const [back, setBack] = useState(-1);
  const [hint, setHint] = useState<string[]>([]);
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [entries]);

  const run = () => {
    const t = text;
    if (!t.trim()) return;
    setText(''); setBack(-1); setHint([]);
    void submit(t, 'user');
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); run(); return; }
    if (e.key === 'Tab') {
      e.preventDefault();
      const all = complete(text);
      if (all.length === 1) {
        const ws = text.replace(/\S*$/, '');
        setText(`${ws}${all[0]}${all[0]!.includes('/') && !all[0]!.split('/')[2] ? '/' : ' '}`);
        setHint([]);
      } else {
        // The common start of them all, and the list to choose from.
        const last = text.match(/\S*$/)![0];
        let common = all[0] ?? last;
        for (const a of all) while (!a.toLowerCase().startsWith(common.toLowerCase())) common = common.slice(0, -1);
        if (common.length > last.length) setText(text.replace(/\S*$/, common));
        setHint(all.slice(0, 40));
      }
      return;
    }
    // (Up / Down: the lines before, when the box is one line.)
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !text.includes('\n')) {
      if (!history.length) return;
      e.preventDefault();
      const i = e.key === 'ArrowUp' ? (back < 0 ? history.length - 1 : Math.max(0, back - 1)) : back < 0 ? -1 : back + 1;
      if (i < 0 || i >= history.length) { setBack(-1); setText(''); return; }
      setBack(i); setText(history[i]!);
    }
  };

  return (
    <div className="console">
      <div className="console-log" ref={log} aria-live="polite">
        {!entries.length && <p className="muted small-text">Type a command and press Enter — <code>help</code> lists them, Tab completes a command or a path (car/…, FL/…). Each change is one Undo step.</p>}
        {entries.map((e) => (
          <div key={e.id} className={`console-entry ${e.source}${e.ok === false ? ' failed' : ''}`}>
            {e.line && <div className="console-line"><span className="console-who">{e.source === 'ai' ? 'AI' : e.source === 'user' ? '›' : ''}</span>{e.line}</div>}
            {e.running ? <div className="console-out muted"><span className="spinner" /> running…</div> : e.out && <pre className="console-out">{e.out}</pre>}
          </div>
        ))}
      </div>
      {hint.length > 0 && <div className="console-hint small-text muted">{hint.join('   ')}</div>}
      <div className="console-input">
        <span className="console-who">›</span>
        <textarea value={text} rows={Math.min(6, text.split('\n').length)} spellCheck={false} aria-label="Console command"
          placeholder="help" onChange={(e) => { setText(e.target.value); setHint([]); }} onKeyDown={onKey} />
        <button className="chip" onClick={run} title="Run (Enter)">Run</button>
        <button className="chip" onClick={clearConsole} title="Clear the log">Clear</button>
      </div>
    </div>
  );
}
