/**
 * Round 38, step 4: the app's own tooltips. Every `title` in the app stays what it is; while the pointer is on it, the
 * text is shown in the app's look and the attribute is set aside (so the browser's doesn't show too), then put back.
 */
import { eachDoc } from './windows/docs';

const FIRST = 500, NEXT = 90, WARM = 400;

function tipsIn(doc: Document): () => void {
  const win = doc.defaultView!;
  let on: Element | null = null, text = '', card: HTMLDivElement | null = null;
  let timer = 0, hiddenAt = -Infinity;

  const hide = () => {
    win.clearTimeout(timer);
    if (card) { card.remove(); card = null; hiddenAt = win.performance.now(); }
  };
  const leave = () => {
    hide();
    // (Its text may have changed meanwhile: then it has the newer one already.)
    if (on && !on.hasAttribute('title')) on.setAttribute('title', text);
    on = null;
  };
  const show = () => {
    if (!on?.isConnected || !text.trim()) return;
    card = doc.createElement('div');
    card.className = 'tip';
    card.textContent = text;
    doc.body.appendChild(card);
    const a = on.getBoundingClientRect(), w = card.offsetWidth, h = card.offsetHeight;
    // Under it, or over it where there is no room; along a wide one, by the pointer.
    const x = a.width > 260 ? at.x - 12 : a.left + a.width / 2 - w / 2;
    const tall = a.height > 120;
    const below = tall ? at.y + 18 : a.bottom + 6, above = tall ? at.y - h - 12 : a.top - h - 6;
    card.style.left = `${Math.round(Math.max(6, Math.min(x, win.innerWidth - w - 6)))}px`;
    card.style.top = `${Math.round(below + h > win.innerHeight - 6 && above > 6 ? above : Math.max(6, Math.min(below, win.innerHeight - h - 6)))}px`;
  };
  const at = { x: 0, y: 0 };
  const over = (e: PointerEvent) => {
    at.x = e.clientX; at.y = e.clientY;
    if (e.pointerType === 'touch') return;
    const el = (e.target as Element | null)?.closest?.('[title]') ?? null;
    // Still on the same one (or something in it with no text of its own).
    if (on && (el === null || el === on) && on.contains(e.target as Node)) {
      if (el === on) { text = on.getAttribute('title')!; on.removeAttribute('title'); if (card) { hide(); show(); } }
      return;
    }
    leave();
    if (!el) return;
    on = el;
    text = el.getAttribute('title')!;
    el.removeAttribute('title');
    timer = win.setTimeout(show, win.performance.now() - hiddenAt < WARM ? NEXT : FIRST);
  };
  const move = (e: PointerEvent) => { at.x = e.clientX; at.y = e.clientY; if (on && !on.isConnected) leave(); };
  const events: [string, EventListener][] = [
    ['pointerover', over as EventListener], ['pointermove', move as EventListener],
    ['pointerdown', hide], ['keydown', hide], ['wheel', hide], ['pointerleave', leave],
  ];
  const passive = { capture: true, passive: true };
  for (const [k, f] of events) doc.addEventListener(k, f, passive);
  win.addEventListener('blur', leave);
  return () => { leave(); for (const [k, f] of events) doc.removeEventListener(k, f, passive); win.removeEventListener('blur', leave); };
}

export const startTips = () => eachDoc(tipsIn);
