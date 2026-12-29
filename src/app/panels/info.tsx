/**
 * Round 38, step 3: a panel's instructions behind an ⓘ. A section, a topic or a "More…" gathers the hints inside it
 * (`Hint`) and shows an ⓘ beside its title; resting on it, or clicking it (it stays then), shows them. Warnings, errors
 * and what a panel says about the car now are not hints: they stay in the panel.
 *
 * Outside any of those (a dialog that walks you through something) a hint is an ordinary line of text.
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface InfoHost { add: () => () => void; slot: HTMLElement | null }
const InfoContext = createContext<InfoHost | null>(null);

/** An instruction: behind the ⓘ of the section it is in. */
export function Hint({ children, className }: { children: ReactNode; className?: string }) {
  const host = useContext(InfoContext);
  const add = host?.add;
  useEffect(() => add?.(), [add]);
  // (Also without a page: rendered to text, as the tests do.)
  if (!host || typeof document === 'undefined') return <p className={`hint${className ? ` ${className}` : ''}`}>{children}</p>;
  return host.slot ? createPortal(<p>{children}</p>, host.slot) : null;
}

/** For what gathers hints: `mark` goes beside its title, `wrap` around what it holds. */
export function useInfo(label: string): { mark: ReactNode; wrap: (children: ReactNode) => ReactNode } {
  const [n, setN] = useState(0);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const add = useCallback(() => { setN((v) => v + 1); return () => setN((v) => v - 1); }, []);
  const host = useMemo(() => ({ add, slot }), [add, slot]);
  return {
    mark: n > 0 ? <InfoMark label={label} onSlot={setSlot} /> : null,
    wrap: (children) => <InfoContext.Provider value={host}>{children}</InfoContext.Provider>,
  };
}

const WIDTH = 320;

function InfoMark({ label, onSlot }: { label: string; onSlot: (el: HTMLElement | null) => void }) {
  const [over, setOver] = useState(false);
  const [kept, setKept] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const later = (on: boolean, ms: number) => { clearTimeout(timer.current); timer.current = setTimeout(() => setOver(on), ms); };
  useEffect(() => () => clearTimeout(timer.current), []);
  const open = over || kept;
  return (
    <>
      <button ref={btn} type="button" className={`info-mark${open ? ' on' : ''}`} aria-label={`About ${label}`} aria-expanded={open}
        onPointerEnter={() => later(true, 220)} onPointerLeave={() => later(false, 180)}
        // (In a section's title: the click is the ⓘ's, it doesn't fold the section.)
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); clearTimeout(timer.current); setOver(false); setKept(!kept); }}>i</button>
      {open && btn.current && (
        <InfoCard anchor={btn.current} onSlot={onSlot} onOver={(on) => later(on, on ? 0 : 180)} onClose={() => { setKept(false); setOver(false); }} />
      )}
    </>
  );
}

function InfoCard({ anchor, onSlot, onOver, onClose }: { anchor: HTMLElement; onSlot: (el: HTMLElement | null) => void; onOver: (on: boolean) => void; onClose: () => void }) {
  const card = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  // (The page the ⓘ is on: a panel can be in a window of its own.)
  const doc = anchor.ownerDocument, win = doc.defaultView ?? window;
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.getBoundingClientRect(), h = card.current?.offsetHeight ?? 0;
      const x = Math.max(8, Math.min(a.left - 12, win.innerWidth - WIDTH - 8));
      const below = a.bottom + 6;
      setAt({ x, y: below + h > win.innerHeight - 8 ? Math.max(8, a.top - h - 6) : below });
    };
    place();
    // (Its text comes in after it opens.)
    const seen = new ResizeObserver(place);
    if (card.current) seen.observe(card.current);
    return () => seen.disconnect();
  }, [anchor, win]);
  useEffect(() => {
    const down = (e: Event) => { const t = e.target as Node; if (!card.current?.contains(t) && !anchor.contains(t)) onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    // (Scrolled away from its ⓘ: closed.)
    const scroll = (e: Event) => { if (!card.current?.contains(e.target as Node)) onClose(); };
    doc.addEventListener('pointerdown', down);
    doc.addEventListener('keydown', esc, true);
    doc.addEventListener('scroll', scroll, true);
    return () => { doc.removeEventListener('pointerdown', down); doc.removeEventListener('keydown', esc, true); doc.removeEventListener('scroll', scroll, true); };
  }, [anchor, doc]); // eslint-disable-line react-hooks/exhaustive-deps
  return createPortal(
    <div ref={card} className="info-card" role="note" style={{ width: WIDTH, left: at?.x ?? 0, top: at?.y ?? 0, visibility: at ? 'visible' : 'hidden' }}
      onPointerEnter={() => onOver(true)} onPointerLeave={() => onOver(false)}
      // (React hands these on to what the ⓘ is in: they are this card's.)
      onClick={(e) => e.stopPropagation()}>
      <div ref={onSlot} />
    </div>, doc.body);
}
