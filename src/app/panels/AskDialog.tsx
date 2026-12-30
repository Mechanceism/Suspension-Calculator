/** Round 38, step 4: shows the app's questions (ask.ts). Enter: yes (no, where something would be lost); Esc or a click outside: no. */
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { answerAsk, useAsk } from '../ask';
import { activeDoc } from '../windows/docs';

export function AskDialog() {
  const q = useAsk((s) => s.list[0]);
  const doc = useMemo(() => (q ? activeDoc() : null), [q]);
  const [value, setValue] = useState('');
  useEffect(() => { setValue(q?.value ?? ''); }, [q]);
  useEffect(() => {
    if (!q || !doc) return;
    // (Before anything else on the page: Esc must not also close what asked.)
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); answerAsk(null); } };
    doc.defaultView?.addEventListener('keydown', key, true);
    const was = doc.activeElement as HTMLElement | null;
    return () => { doc.defaultView?.removeEventListener('keydown', key, true); was?.focus?.(); };
  }, [q, doc]);
  if (!q || !doc) return null;
  const text = q.value !== undefined;
  return createPortal(
    <div className="modal-backdrop ask-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) answerAsk(null); }}>
      <form className="modal ask" role="alertdialog" aria-label={q.title} onSubmit={(e) => { e.preventDefault(); answerAsk(text ? value : ''); }}>
        <h3>{q.title}</h3>
        {q.text && <p>{q.text}</p>}
        {text && <input autoFocus className="text-input" value={value} onChange={(e) => setValue(e.target.value)} onFocus={(e) => e.target.select()} aria-label={q.title} />}
        <div className="modal-actions">
          <button type="button" autoFocus={q.danger && !text} onClick={() => answerAsk(null)}>{q.no}</button>
          <button type="submit" autoFocus={!text && !q.danger} className={q.danger ? 'danger' : 'primary'} disabled={text && !value.trim()}>{q.yes}</button>
        </div>
      </form>
    </div>, doc.body);
}
