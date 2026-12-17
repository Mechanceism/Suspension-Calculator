/**
 * Round 14, P1: this computer's settings (the Device menu): how many workers run tests and optimizer
 * evaluations at once, and how the 3D views use the GPU. Saved in this browser, not the project: they belong to
 * the computer, not the design (docs/MATH.md § Parallel evaluation).
 */
import { create } from 'zustand';
import { autoWorkers, autoRamCapGB, deviceThreads, ramCapFor, reportedRamGB, setPoolSize, setRamCapGB, storedRamCap, storedWorkers, workersFor, workersInCap } from './workerPool';

export type GpuPreference = 'high-performance' | 'low-power' | 'default';

export interface DeviceState {
  /** Workers asked for (0 = Auto: see autoWorkers). */
  workers: number;
  /** The 3D views' GPU: WebGL's power preference (on a laptop with two GPUs, which one draws). */
  gpu: GpuPreference;
  /** Draw the 3D views at up to 2× the screen's pixels (sharp) or at 1× (standard: less GPU work). */
  sharp: boolean;
  /** Round 14: the memory cap asked for, GB (0 = Auto: half what the browser reports). */
  ramCap: number;
  setWorkers(n: number): void;
  setRamCap(gb: number): void;
  setGpu(g: GpuPreference): void;
  setSharp(on: boolean): void;
}

const read = (key: string) => { try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; } };
const write = (key: string, v: string) => { try { globalThis.localStorage?.setItem(key, v); } catch { /* private mode: not saved */ } };

const GPUS: GpuPreference[] = ['high-performance', 'low-power', 'default'];
const storedGpu = (): GpuPreference => { const g = read('susp.gpu'); return GPUS.includes(g as GpuPreference) ? (g as GpuPreference) : 'high-performance'; };

export const useDevice = create<DeviceState>((set, get) => ({
  workers: storedWorkers(),
  gpu: storedGpu(),
  sharp: read('susp.sharp') !== '0',
  ramCap: storedRamCap(),
  setWorkers: (n) => {
    const w = Math.max(0, Math.min(deviceThreads(), Math.round(n)));
    write('susp.workers', String(w));
    setPoolSize(workersFor(w));
    set({ workers: w });
  },
  setRamCap: (gb) => {
    const v = gb > 0 ? gb : 0;
    write('susp.ramCap', String(v));
    setRamCapGB(ramCapFor(v));
    // (The workers the cap holds may change.)
    setPoolSize(workersFor(get().workers));
    set({ ramCap: v });
  },
  setGpu: (gpu) => { write('susp.gpu', gpu); set({ gpu }); },
  setSharp: (sharp) => { write('susp.sharp', sharp ? '1' : '0'); set({ sharp }); },
}));

/** The 3D views' WebGL settings and their key (a Canvas is rebuilt when they change). */
export function useCanvasSettings(): { gl: { powerPreference: GpuPreference }; dpr: number | [number, number]; key: string } {
  const gpu = useDevice((s) => s.gpu);
  const sharp = useDevice((s) => s.sharp);
  return { gl: { powerPreference: gpu }, dpr: sharp ? [1, 2] : 1, key: `${gpu}-${sharp ? 's' : '1'}` };
}

export { autoWorkers, autoRamCapGB, deviceThreads, reportedRamGB, ramCapFor, workersInCap };

/** The memory caps offered (GB). */
export const RAM_CAP_CHOICES = [1, 2, 4, 8, 12, 16, 24, 32, 48, 64, 96, 128];
