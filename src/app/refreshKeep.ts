/**
 * Round 39, L4 (the user: "I refreshed the window and fusion stayed connected … it didn't assume that on the refresh"): the
 * open project, saved or not, stays through a refresh of the page. It's written as the page goes away, in the tab's own
 * storage (sessionStorage: another tab has its own project, and closing the tab lets it go), and opened again as the
 * page comes back, with its unsaved changes still unsaved. (Undo starts again from there.)
 */
import { pickDesign, useApp } from './store';
import { importProject, modelSnapshot, serializeProject, testsSnapshot } from './project';
import { resetHistory } from './history';
import { projectPath, setProjectFile } from './desktop/projects';

const KEY = 'susp.refresh';
interface Kept { name: string | null; path: string | null; model: boolean; tests: boolean; workspace: string; test: string | null; project: unknown }

/** The project to the tab's storage; one with nothing to lose (untitled and unchanged) isn't kept. */
export function keepForRefresh(): boolean {
  try {
    const s = useApp.getState(), d = pickDesign(s);
    const model = modelSnapshot(d) !== s.savedSnapshot, tests = testsSnapshot(d) !== (s.savedTests ?? testsSnapshot({ tests: [] }));
    if (!s.fileName && !model && !tests) { sessionStorage.removeItem(KEY); return false; }
    const kept: Kept = {
      name: s.fileName, path: projectPath(s.fileName), model, tests, workspace: s.workspace, test: s.activeTestId,
      project: serializeProject(d, s.fileName ?? 'Untitled', { tests: true, base: s.opened }),
    };
    sessionStorage.setItem(KEY, JSON.stringify(kept));
    return true;
  } catch { try { sessionStorage.removeItem(KEY); } catch { /* */ } return false; } // (no storage, or no room)
}

/** An address with options (?preset=…) asks for its own start, unless this is that same page refreshed. */
const wanted = () => {
  if (new URLSearchParams(globalThis.location?.search ?? '').toString() === '') return true;
  return (globalThis.performance?.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload';
};

/** At the start: the project the page had before it was refreshed, opened again. False: none. */
export function openAfterRefresh(): boolean {
  let kept: Kept;
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw || !wanted()) return false;
    kept = JSON.parse(raw) as Kept;
    const r = importProject(kept.project), s = useApp.getState();
    // ('' is no design's snapshot: still to be saved.)
    s.applyDesign(r.design, kept.name, kept.model ? '' : modelSnapshot(r.design), kept.tests ? '' : testsSnapshot(r.design), r.base ?? undefined);
    setProjectFile(kept.name && kept.path ? { path: kept.path, name: kept.name } : null);
    s.set('workspace', kept.workspace as typeof s.workspace);
    if (kept.test && r.design.tests.some((t) => t.id === kept.test)) s.set('activeTestId', kept.test);
    resetHistory();
  } catch { return false; }
  const s = useApp.getState();
  s.notify(`${kept.name ? `“${kept.name}”` : 'Your project'} is as it was before the page was refreshed${kept.model || kept.tests ? ', its changes still to be saved' : ''}.`, 'info');
  return true;
}
