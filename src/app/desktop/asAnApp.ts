/** Round 38, step 4: the desktop app's windows behave as a program's, not a page's. */
import { eachDoc } from '../windows/docs';

/** The web page's own keys: reload, print, save as a page, page search, zoom, view the source. */
const PAGE_KEYS = /^(r|p|g|u|j|\+|-|=|0)$/i;
/** Is this key press one of the web page's own that would do nothing useful in a program (or lose work: reload)? */
export const isPageKey = (e: { key: string; ctrlKey: boolean; altKey: boolean }): boolean =>
  /^(F3|F5|F7|BrowserBack|BrowserForward|BrowserRefresh)$/.test(e.key) || (e.ctrlKey && !e.altKey && PAGE_KEYS.test(e.key))
  || (e.altKey && !e.ctrlKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight'));

const typedIn = (t: EventTarget | null) => !!(t as Element | null)?.closest?.('input, textarea, [contenteditable]');

export function asAnApp(): void {
  eachDoc((doc) => {
    doc.documentElement.classList.add('desktop');
    // (While developing, the page's menu and reload stay: they are the way to its tools.)
    if (import.meta.env.DEV) return;
    // The page's right-click menu, except in a box being typed in (copy, paste).
    const menu = (e: Event) => { if (!typedIn(e.target)) e.preventDefault(); };
    const key = (e: KeyboardEvent) => {
      if (isPageKey(e)) { e.preventDefault(); return; }
      // Ctrl+F: the app's own search.
      if (e.ctrlKey && !e.altKey && !e.shiftKey && /^f$/i.test(e.key)) {
        e.preventDefault();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
      }
    };
    doc.addEventListener('contextmenu', menu);
    doc.addEventListener('keydown', key);
    return () => { doc.removeEventListener('contextmenu', menu); doc.removeEventListener('keydown', key); };
  });
}
