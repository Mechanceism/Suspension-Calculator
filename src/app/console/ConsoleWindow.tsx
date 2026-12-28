/**
 * Round 29, K1: the console window — type a command (Enter), several lines (Shift+Enter between them, or paste a
 * script), Up / Down for the lines before, Tab to complete a command or a path. `help` lists the commands.
 * K2: *JavaScript* mode — a script with `app` (Ctrl+Enter runs it; Enter is a new line, Tab two spaces).
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useConsole, submit, submitScript, clearConsole, setConsoleMode, answerAsk } from './consoleStore';
import { complete } from './commands';
import { useAiLink, clientLabel, setAiPaused } from '../ai/aiLink';
import { openAiLink } from '../panels/AiLinkDialog';

const JS_HELP = 'JavaScript, with `app`: await app.run(\'set car/body/mass 1250\') · app.get(path) · await app.set(path, value) · app.state(key) · app.results(\'FL\') · app.print(…) · app.store. Ctrl+Enter runs it, Ctrl+Up / Down the scripts before; the whole script is one Undo step; what it returns is shown.';

export function ConsoleWindow() {
  const entries = useConsole((s) => s.entries);
  const mode = useConsole((s) => s.mode);
  const js = mode === 'js';
  const history = useConsole((s) => (s.mode === 'js' ? s.scripts : s.history));
  const ai = useAiLink((s) => s.status);
  const aiClient = useAiLink((s) => s.client);
  const aiPaused = useAiLink((s) => s.paused);
  const asking = useConsole((s) => s.asking);
  const [text, setText] = useState('');
  const [back, setBack] = useState(-1);
  const [hint, setHint] = useState<string[]>([]);
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [entries]);

  const run = () => {
    const t = text;
    if (!t.trim()) return;
    setText(''); setBack(-1); setHint([]);
    void (js ? submitScript(t) : submit(t, 'user'));
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (js) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(); return; }
      if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault();
        const el = e.currentTarget, a = el.selectionStart, b = el.selectionEnd;
        setText(text.slice(0, a) + '  ' + text.slice(b));
        requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = a + 2; });
        return;
      }
    } else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); run(); return; }
    if (e.key === 'Tab' && !js) {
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
    // (Up / Down: the lines before, when the box is one line; in JavaScript, Ctrl+Up / Down the scripts before.)
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && (js ? e.ctrlKey || e.metaKey : !text.includes('\n'))) {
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
        {!entries.length && <p className="muted small-text">{js ? JS_HELP : <>Type a command and press Enter — <code>help</code> lists them, Tab completes a command or a path (car/…, FL/…). Each change is one Undo step.</>}</p>}
        {entries.map((e) => (
          <div key={e.id} className={`console-entry ${e.source}${e.ok === false ? ' failed' : ''}${e.script ? ' script' : ''}`}>
            {e.line && (e.script
              ? <pre className="console-line"><span className="console-who">{e.source === 'ai' ? 'AI JS' : 'JS'}</span>{e.source === 'ai' ? ' ' : ''}{e.line}</pre>
              : <div className="console-line"><span className="console-who">{e.source === 'ai' ? 'AI' : e.source === 'user' ? '›' : ''}</span>{e.line}</div>)}
            {e.out && <pre className="console-out">{e.out}</pre>}
            {e.running && <div className="console-out muted"><span className="spinner" /> running…</div>}
          </div>
        ))}
      </div>
      {asking && (
        <div className={`console-ask${asking.script !== undefined ? ' script' : ''}`} role="alertdialog" aria-label="Your AI asks">
          {asking.script !== undefined ? (
            <div className="console-ask-text"><b>{clientLabel(aiClient)} asks to run this script (JavaScript):</b>
              <pre className="console-ask-script">{asking.script}</pre>
              <span className="small-text muted">Read it first: a script can do anything this page can (change the design, run commands with no further asking, read what&apos;s kept on this computer). The whole script is one Undo step. Nothing runs until you choose.</span>
            </div>
          ) : (
            <div className="console-ask-text"><b>{clientLabel(aiClient)} asks to run:</b>
              <pre>{asking.lines.map((l) => `${asking.asked.includes(l) ? '▶ ' : '  '}${l}`).join('\n')}</pre>
              <span className="small-text muted">{asking.asked.length < asking.lines.length ? '▶ the lines your setting asks about (File → AI link…). ' : ''}Nothing runs until you choose.</span>
            </div>
          )}
          <button className="primary" onClick={() => answerAsk(true)}>Allow</button>
          <button onClick={() => answerAsk(false)}>Deny</button>
        </div>
      )}
      {hint.length > 0 && <div className="console-hint small-text muted">{hint.join('   ')}</div>}
      <div className="console-input">
        <span className="console-who">{js ? 'JS' : '›'}</span>
        <textarea value={text} rows={js ? Math.max(3, Math.min(12, text.split('\n').length)) : Math.min(6, text.split('\n').length)} spellCheck={false}
          aria-label={js ? 'Console script' : 'Console command'} placeholder={js ? "for (const y of [320, 330]) { await app.set('FL/part-uca/pt-ucaOut.y', y); app.print(y, app.results('FL').kpi.camberGain) }" : 'help'}
          onChange={(e) => { setText(e.target.value); setHint([]); }} onKeyDown={onKey} />
        <div className="seg console-mode" role="group" aria-label="What the box takes">
          <button className={js ? '' : 'on'} onClick={() => { setConsoleMode('commands'); setBack(-1); }} title="Commands, one a line (Enter runs)">Commands</button>
          <button className={js ? 'on' : ''} onClick={() => { setConsoleMode('js'); setBack(-1); }} title={JS_HELP}>JavaScript</button>
        </div>
        <button className="chip" onClick={run} title={js ? 'Run (Ctrl+Enter)' : 'Run (Enter)'}>Run</button>
        <button className="chip" onClick={clearConsole} title="Clear the log">Clear</button>
        <button className={`chip${ai === 'paired' ? ' on' : ''}`} onClick={openAiLink}
          title={ai === 'paired' ? `Linked to ${clientLabel(aiClient)}: its commands show here, marked AI` : ai === 'waiting' ? 'Waiting for your AI to come back' : 'Let an AI use this console (Claude Code, Claude Desktop…)'}>
          {ai === 'paired' ? `AI: ${clientLabel(aiClient)}` : ai === 'waiting' ? 'AI: waiting' : 'AI link'}
        </button>
        {ai === 'paired' && (
          <button className={`chip${aiPaused ? ' paused' : ''}`} onClick={() => setAiPaused(!aiPaused)}
            title={aiPaused ? 'Let the AI carry on' : 'Stop what the AI sends from running (it is told you paused it) until you carry on'}>
            {aiPaused ? '▶ Carry on' : '❚❚ Pause AI'}
          </button>
        )}
      </div>
    </div>
  );
}
