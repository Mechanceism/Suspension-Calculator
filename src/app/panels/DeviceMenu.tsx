/**
 * Round 14, P1: the Device menu (top bar): this computer's settings — the workers that run tests and optimizer
 * evaluations at once, and how the 3D views use the GPU. Saved in this browser, not in the project.
 */
import { useEffect, useRef, useState } from 'react';
import { autoWorkers, autoRamCapGB, deviceThreads, reportedRamGB, ramCapFor, workersInCap, RAM_CAP_CHOICES, useDevice, type GpuPreference } from '../device';
import { RUN_MEMO_SHARE } from '../runMemo';
import { workersFor } from '../workerPool';

const GPU_CHOICES: { id: GpuPreference; label: string; hint: string }[] = [
  { id: 'high-performance', label: 'High performance', hint: 'the faster GPU, on a computer with two' },
  { id: 'low-power', label: 'Power saving', hint: 'the built-in GPU: cooler, longer battery' },
  { id: 'default', label: 'Browser default', hint: 'let the browser choose' },
];

export function DeviceMenu() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const workers = useDevice((s) => s.workers);
  const gpu = useDevice((s) => s.gpu);
  const sharp = useDevice((s) => s.sharp);
  const setWorkers = useDevice((s) => s.setWorkers);
  const setGpu = useDevice((s) => s.setGpu);
  const setSharp = useDevice((s) => s.setSharp);
  const ramCap = useDevice((s) => s.ramCap);
  const setRamCap = useDevice((s) => s.setRamCap);
  const threads = deviceThreads();
  const auto = autoWorkers(threads);
  const cap = ramCapFor(ramCap);
  const using = workersFor(workers, threads, cap);
  const reported = reportedRamGB();
  const gb = (v: number) => `${Number(v.toFixed(1))} GB`;

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc); };
  }, [open]);

  return (
    <div className="file-menu" ref={root}>
      <button className={`menu-btn${open ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}
        title="This computer's settings: workers (CPU), memory (RAM) and the 3D views (GPU)">
        Device <span className="muted small-text">{using} workers</span>
      </button>
      {open && (
        <div className="menu device-menu" role="menu">
          <div className="menu-head">Workers (CPU)</div>
          <label className="device-row">
            <span>Run at once</span>
            <select value={workers} onChange={(e) => setWorkers(Number(e.target.value))} aria-label="Workers">
              <option value={0}>Auto ({auto})</option>
              {Array.from({ length: threads }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <p className="hint device-hint">
            This computer reports {threads} threads. Each test run and each optimizer evaluation runs in its own worker;
            the optimizer drives its tries and the tests side by side. More at once finish more per minute only up to
            about the physical cores (often half the threads): past that they slow each other, as they share the memory.
            Measured on 12 cores / 24 threads: the most runs per minute at about 12. <i>Auto</i> = half the threads, at
            least 8, one left for the page. A change applies to the runs started after it.
            {using < workersFor(workers, threads, Infinity) && <> <b>Limited to {using} by the memory cap below.</b></>}
          </p>
          <div className="menu-sep" />
          <div className="menu-head">Memory (RAM)</div>
          <label className="device-row">
            <span>Use up to</span>
            <select value={ramCap} onChange={(e) => setRamCap(Number(e.target.value))} aria-label="Memory cap">
              <option value={0}>Auto ({gb(autoRamCapGB(reported))})</option>
              {RAM_CAP_CHOICES.map((v) => <option key={v} value={v}>{gb(v)}</option>)}
            </select>
          </label>
          <p className="hint device-hint">
            <i>Auto</i> = half the memory the browser reports: {gb(reported)}{reported >= 8 ? ' — browsers round it down and stop at a maximum (8 GB in older ones, 32 GB in newer), so on a computer with more, pick its share here' : ''}.
            Within the cap: the workers (150 MB kept for each — measured about 120 MB while a test drives: {workersInCap(cap)} fit in 80 % of {gb(cap)}),
            and the test runs an optimize run remembers ({Math.round(RUN_MEMO_SHARE * 100)} %: a design asked for again isn't driven again,
            and its playback comes with it). Measured: 12 workers take about 1.5 GB — more memory doesn't make a run faster (the runs
            wait on the memory's speed, not its size), it lets more be remembered.
          </p>
          <div className="menu-sep" />
          <div className="menu-head">3D views (GPU)</div>
          {GPU_CHOICES.map((c) => (
            <label key={c.id} className="units-choice">
              <input type="radio" name="device-gpu" checked={gpu === c.id} onChange={() => setGpu(c.id)} />
              <span><b>{c.label}</b> <span className="muted small-text">{c.hint}</span></span>
            </label>
          ))}
          <label className="units-choice">
            <input type="checkbox" checked={sharp} onChange={(e) => setSharp(e.target.checked)} />
            <span><b>Sharp</b> <span className="muted small-text">draw at up to 2× the screen's pixels (off: 1×, less GPU work)</span></span>
          </label>
          <p className="hint device-hint">
            The tests and the optimizer run on the CPU: a test is one long chain of small time steps, each from the
            last, in double precision, with the driver deciding as it goes. A GPU is fast at thousands of the same
            short sums side by side, so it can't run them; it draws the 3D views. Saved in this browser, not in the project.
          </p>
        </div>
      )}
    </div>
  );
}
