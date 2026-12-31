/**
 * What's running, always visible in the status bar: a test run (or Run all), the Tests optimize loop,
 * playback being prepared, the Corner / Vehicle optimizer. A spinner, what it is, and Stop. A thin
 * moving strip along the top of the window shows that something is busy from anywhere.
 */
import { useApp } from '../store';
import { useRun, stopRuns } from './TestsPanels';
import { useLoop } from '../testOptimize';
import { usePlayback } from './Playback';
import { stopWay, useCornerRun, useTestsGoals, useVehicleRun } from '../optimizeRuns';

export function BusyIndicator() {
  const run = useRun();
  const loop = useLoop();
  const playback = usePlayback((s) => s.computing);
  const corner = useCornerRun();
  const vehicle = useVehicleRun();
  const checking = ([['vehicle', vehicle.way], ['corner', corner.way], ['tests', useTestsGoals((s) => s.way)]] as const).find(([, w]) => w?.running)?.[0];
  const tests = useApp((s) => s.tests);
  const nameOf = (id: string | null) => tests.find((t) => t.id === id)?.name ?? 'test';

  let label: string | null = null;
  let stop: (() => void) | null = null;
  let where: 'tests' | 'vehicle' | 'corner' = 'tests';
  let waiting = false;
  if (loop.running && loop.limitAsk) {
    label = `Waiting for you: go past ${loop.limitAsk.items.length === 1 ? 'a limit' : `${loop.limitAsk.items.length} limits`}?`;
    waiting = true;
    stop = () => loop.cancel?.();
  } else if (loop.running && loop.rateProgress) {
    label = `Tuning springs & dampers · try ${loop.rateProgress.evaluation} of ${loop.rateProgress.budget}`;
    stop = () => loop.cancel?.();
  } else if (loop.running) {
    label = loop.mode === 'rates' ? 'Tuning springs & dampers' : loop.mode === 'explore'
      ? `Exploring wider ranges (×${loop.widen})`
      : `${loop.mode === 'improve' ? 'Improving' : 'Optimizing'} on ${loop.scope === 'all' ? 'every enabled test' : loop.scope === 'test' || loop.scope.length === 1 ? 'the test' : `${loop.scope.length} tests`} · round ${loop.round}${loop.widen > 1 ? ` · ranges ×${loop.widen}` : ''}`;
    stop = () => loop.cancel?.();
  } else if (run.batch) {
    label = `Running ${run.batch.total} tests · ${run.batch.index} done`;
    stop = stopRuns;
  } else if (run.running) {
    label = `Running ${nameOf(run.testId)}`;
    stop = stopRuns;
  } else if (playback) {
    label = 'Preparing playback';
  } else if (vehicle.running) {
    label = `Vehicle optimizer${vehicle.progress ? ` · iteration ${vehicle.progress.iteration}` : ''}`;
    stop = () => vehicle.handle?.stop();
    where = 'vehicle';
  } else if (corner.running) {
    label = `Corner optimizer${corner.progress ? ` · iteration ${corner.progress.iteration}` : ''}`;
    stop = () => corner.handle?.stop();
    where = 'corner';
  } else if (checking) {
    label = 'Checking what’s in a goal’s way';
    stop = () => stopWay(checking);
    where = checking;
  }
  if (!label) return null;
  return (
    <>
      <div className="busy-strip" aria-hidden />
      <span className={`busy-pill${waiting ? ' waiting' : ''}`} role="status" aria-live="polite" title={waiting ? 'The optimizer stopped to ask whether it may go past a limit: click to answer' : `Running in the ${where === 'tests' ? 'Tests' : where === 'vehicle' ? 'Vehicle' : 'Corner'} workspace`}>
        {waiting
          ? <button className="busy-answer" onClick={() => useLoop.setState({ limitAskLater: false })}><span className="pulse-dot" /> {label} Answer</button>
          : <><span className="spinner" /> {label}…</>}
        {stop && <button className="busy-stop" onClick={stop} title="Stop">■</button>}
      </span>
    </>
  );
}
