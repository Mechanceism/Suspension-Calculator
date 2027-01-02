/**
 * Round 48, C2: this page as one of Improve's other starts (`?start=<n>`, a hidden frame of the page that runs it;
 * src/app/severalStarts.ts). No window of its own: it takes the project it is sent, runs Improve on it with the seed it
 * is given (never pausing to ask: no one sees it), and sends back the best design it found, its tree of tries and log.
 * It keeps nothing: no project, settings or drives of its own are saved.
 */
import { useApp, pickDesign } from './store';
import { importProject, serializeProject } from './project';
import { useLoop, searchSeed, asStart, optimizeAsStart, roundLimit, givenPlans, testsInScope } from './testOptimize';
import { runTestsTogether } from './panels/TestsPanels';
import type { StartGo } from './severalStarts';

const post = (m: unknown) => { try { parent.postMessage(m, location.origin); } catch { /* (the page is gone) */ } };

export function runAsStart(): void {
  let going = false;
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.source !== parent || e.origin !== location.origin) return;
    const m = e.data as { type?: string };
    if (m.type === 'stop') { useLoop.getState().cancel?.(); return; }
    if (m.type !== 'go' || going) return;
    going = true;
    void go(e.data as StartGo);
  });
  post({ type: 'ready' });
}

async function go(m: StartGo): Promise<void> {
  try {
    const r = importProject(m.project);
    useApp.getState().applyDesign(r.design, m.name, null);
    // (Nobody sees this page: it doesn't stop to ask about a limit; it goes on as if each was kept.)
    useApp.getState().updateVehicleOptimizer((o) => ({ ...o, askLimits: false }));
    searchSeed.value = m.seed;
    roundLimit.rounds = m.rounds;
    givenPlans.value = m.plans as typeof givenPlans.value;
    asStart.on = true;
    asStart.roadSeed = m.roadSeed;
    useLoop.setState({ picked: m.picked });
    let last = -1;
    const unsub = useLoop.subscribe((l) => {
      if (l.round === last) return;
      last = l.round;
      const kept = [...l.trace].reverse().find((p) => p.kept);
      post({ type: 'progress', round: l.round, score: kept?.score ?? null });
    });
    const active = useApp.getState().tests.find((t) => t.id === m.activeId) ?? null;
    // The tests run once first, as the page's were before its Improve (its first round works from their plans).
    await runTestsTogether(testsInScope(m.scope, active));
    await optimizeAsStart(m.scope, active, 'improve');
    unsub();
    const l = useLoop.getState();
    post({
      type: 'done',
      project: JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), m.name, { tests: true }))),
      tree: l.tree, log: l.log, outcome: l.outcome,
      ...(l.outcome === 'error' ? { error: l.explanation.join(' ') } : {}),
    });
  } catch (e) {
    post({ type: 'done', tree: [], log: [], outcome: 'error', error: e instanceof Error ? e.message : String(e) });
  }
}
