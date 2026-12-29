/** Round 35, T4: the OpenFOAM runner written out for the desktop app, which has it built in (src-tauri/src/aero.rs). */
import { mkdirSync, writeFileSync } from 'fs';
import { cfdRunnerPy } from '../src/app/cfd/runnerPy';

const dir = new URL('../src-tauri/resources/', import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL('sc_cfd_runner.py', dir), cfdRunnerPy());
