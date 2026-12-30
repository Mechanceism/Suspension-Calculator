/**
 * Round 35, T4 (round 32's C13; the user: "I imagine a setup aero button that prompts and after accepting installs
 * OpenFOAM and then it signals when connected"): the desktop app starts the OpenFOAM runner itself (src-tauri/src/aero.rs),
 * links to it with its own code, and has it install OpenFOAM the first time. Afterwards it's started when it's needed.
 */
import { create } from 'zustand';
import { listen } from '@tauri-apps/api/event';
import { call, isDesktop } from './desktop';
import { connectCfd, disconnectCfd, setupCfd, useCfd } from '../cfd/cfdLink';

export interface AeroSetupState {
  /** The window; `asking` until the user agrees. */
  open: boolean;
  step: 'asking' | 'working' | 'ready' | 'failed';
  /** Python's package, before the runner can say anything: bytes so far, of. */
  first: [number, number] | null;
  error: string | null;
  /** What this computer has (null: not looked yet). */
  has: AeroHas | null;
}
export interface AeroHas {
  can: boolean; ready: boolean; installed: boolean;
  /** Where OpenFOAM goes (or is), and where the runs are kept; each the usual folder, or one picked. */
  program: string; runs: string; programDefault: boolean; runsDefault: boolean;
  /** OpenFOAM can't work in one of them (an apostrophe in the user's name, say): why, and what to do. */
  trouble?: string | null;
}
export const useAero = create<AeroSetupState>(() => ({ open: false, step: 'asking', first: null, error: null, has: null }));

export async function lookAero(): Promise<AeroSetupState['has']> {
  if (!isDesktop()) return null;
  const has = await call<NonNullable<AeroSetupState['has']>>('aero_state').catch(() => null);
  useAero.setState({ has });
  return has;
}

let starting: Promise<void> | null = null;
/** The runner started (unless it runs already) and linked. */
function start(setup: boolean): Promise<void> {
  return (starting ??= (async () => {
    const r = await call<{ code: string; port: number }>('aero_start', { setup });
    if (useCfd.getState().status !== 'linked') connectCfd(r.code, r.port);
    await new Promise<void>((ok, no) => {
      const see = (s = useCfd.getState()) => {
        if (s.status === 'linked' && s.runner) ok(); else if (s.status === 'error') no(new Error(s.error ?? 'The runner refused the link.')); else return false;
        off(); clearTimeout(late);
        return true;
      };
      const late = setTimeout(() => { off(); no(new Error('The aero runner started but didn’t answer.')); }, 15000);
      const off = useCfd.subscribe((s) => { see(s); });
      see();
    });
  })().finally(() => { starting = null; }));
}

/** The CFD section opened: a computer that is set up links by itself. */
export async function linkAeroIfSetUp(): Promise<void> {
  const has = await lookAero();
  const s = useCfd.getState();
  if (has?.ready && has.installed && (s.status === 'off' || s.status === 'error')) await start(false).catch((e: Error) => { useCfd.setState({ status: 'error', error: e.message }); });
}

export const openAeroSetup = () => useAero.setState({ open: true, step: 'asking', first: null, error: null });

/** *Change…*: Windows' window to pick the folder in (the page never names one); `usual`: back to where it goes by itself. */
export async function pickAeroFolder(which: 'program' | 'runs', usual = false): Promise<void> {
  try {
    useAero.setState({ has: await call<AeroHas>('aero_folder', { which, usual }), error: null });
  } catch (e) {
    useAero.setState({ error: typeof e === 'string' ? e : (e as Error).message });
  }
}

/** *Install*: Python if missing, the runner, then OpenFOAM; its progress arrives as the runner's `cfd.setup`. */
export async function installAero(): Promise<void> {
  watch();
  useAero.setState({ step: 'working', first: null, error: null });
  const off = await listen<[number, number]>('aero-python', (e) => useAero.setState({ first: e.payload }));
  try {
    if (useCfd.getState().status === 'linked' && !useCfd.getState().runner?.openfoam) disconnectCfd();
    await start(true);
    useAero.setState({ first: null });
    // (A runner that was running already, or stopped the last time: asked to. One that has OpenFOAM: done.)
    const s = useCfd.getState();
    follow(s, s);
    if (!s.runner?.openfoam && (!s.setup || s.setup.error)) await setupCfd();
  } catch (e) {
    useAero.setState({ step: 'failed', error: (e as Error).message });
  } finally { off(); }
}

/** What the runner says moves the window along; done or failed, it says so with the window closed too. */
let watching = false;
const watch = () => { if (!watching) { watching = true; useCfd.subscribe(follow); } };
function follow(s: ReturnType<typeof useCfd.getState>, was: ReturnType<typeof useCfd.getState>): void {
  const a = useAero.getState();
  if (a.step !== 'working') return;
  if (s.runner?.openfoam) { useAero.setState({ step: 'ready', open: true }); void lookAero(); }
  else if (s.setup?.error && s.setup !== was.setup) useAero.setState({ step: 'failed', error: s.setup.error, open: true });
  else if (was.status === 'linked' && s.status !== 'linked') useAero.setState({ step: 'failed', error: 'The link to the runner was lost.', open: true });
}
