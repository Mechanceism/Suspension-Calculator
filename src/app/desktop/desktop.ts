/**
 * Round 35: the page inside the desktop app (Tauri, src-tauri/). The same page as the browser version; where the two
 * differ (files, the aero setup, updates) it asks `isDesktop()` and calls the app's own commands (src-tauri/src/*.rs).
 */
import { invoke } from '@tauri-apps/api/core';

export const isDesktop = (): boolean => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** One of the app's commands. Its errors are plain text: thrown as an Error here. */
export async function call<T>(cmd: string, args?: Record<string, unknown> | Uint8Array, headers?: Record<string, string>): Promise<T> {
  try {
    return await invoke<T>(cmd, args, headers ? { headers } : undefined);
  } catch (e) {
    throw e instanceof Error ? e : new Error(String(e));
  }
}
