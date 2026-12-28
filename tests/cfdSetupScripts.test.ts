import { describe, expect, it } from 'vitest';
import { setupPs1, setupSh, SETUP_STEPS, OPENFOAM_INSTALL_SH, OPENFOAM_TEST_SH, LINUX_USER_SH } from '../src/app/cfd/setupScripts';
import { cfdRunnerPy, CFD_RUNNER_FILE } from '../src/app/cfd/runnerPy';

// Round 32, C9: the OpenFOAM setup, written once as steps and turned into a Windows and a Linux script. (Run for real
// on the desktop: the Windows script against an installed Ubuntu, and from nothing into a new distribution.)
const fromB64 = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), (c) => c.charCodeAt(0)));

describe('the OpenFOAM setup scripts (round 32, C9)', () => {
  it('has the steps in order: Windows all seven, Linux the four that apply there', () => {
    expect(SETUP_STEPS.map((s) => s.id)).toEqual(['system', 'wsl', 'ubuntu', 'user', 'openfoam', 'runner', 'test']);
    expect(SETUP_STEPS.filter((s) => s.linux).map((s) => s.id)).toEqual(['system', 'openfoam', 'runner', 'test']);
    for (const s of SETUP_STEPS) { expect(s.check.length, s.id).toBeGreaterThan(10); expect(s.fix.length, s.id).toBeGreaterThan(5); }
  });

  it('the Windows script: plain ASCII (PowerShell 5.1 reads it in the system code page), its steps numbered in order, the Linux steps and the runner embedded exactly', () => {
    const ps = setupPs1();
    expect([...ps].filter((c) => c.charCodeAt(0) > 127)).toEqual([]);
    expect(ps).not.toMatch(/__[A-Z_a-z]+__/);
    // param() is the first statement (only comments before it).
    const firstCode = ps.split('\n').find((l) => l.trim() && !l.startsWith('#'));
    expect(firstCode).toMatch(/^param\(\[string\]\$Distro = 'Ubuntu', \[switch\]\$NoStart\)$/);
    const steps = [...ps.matchAll(/^Write-Step (\d+) /gm)].map((m) => Number(m[1]));
    expect(steps).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const blocks = Object.fromEntries([...ps.matchAll(/^\$(\w+) = @'\n([\s\S]*?)\n'@$/gm)].map((m) => [m[1], fromB64(m[2]!)]));
    expect(blocks.InstallSh).toBe(OPENFOAM_INSTALL_SH);
    expect(blocks.TestSh).toBe(OPENFOAM_TEST_SH);
    expect(blocks.UserSh).toBe(LINUX_USER_SH);
    expect(blocks.RunnerPy).toBe(cfdRunnerPy());
    expect(blocks.DefaultUserSh).toMatch(/\[user\]/);
    // Each base64 line short enough for a here-string, and the order of what it does.
    expect(Math.max(...ps.split('\n').filter((l) => /^[A-Za-z0-9+/=]+$/.test(l)).map((l) => l.length))).toBeLessThanOrEqual(76);
    const at = (s: string) => { const i = ps.indexOf(s); expect(i, s).toBeGreaterThan(0); return i; };
    expect(at('VirtualizationFirmwareEnabled')).toBeLessThan(at('wsl.exe --install --no-distribution'));
    expect(at('wsl.exe --install --no-distribution')).toBeLessThan(at('RunOnce'));
    expect(at("& wsl.exe --install Ubuntu --no-launch")).toBeLessThan(at('Read-NewPassword $name'));
    expect(at('--set-default-user')).toBeLessThan(at("Invoke-Linux 'sc-openfoam'"));
    expect(at("Invoke-Linux 'sc-openfoam'")).toBeLessThan(at("Invoke-Linux 'sc-test'"));
    // OpenFOAM is installed as root (no sudo password in WSL); the test runs as the user.
    expect(ps).toMatch(/Invoke-Linux 'sc-openfoam' \(ConvertFrom-B64 \$InstallSh\) 'root'/);
    expect(ps).toMatch(/Invoke-Linux 'sc-test' \(ConvertFrom-B64 \$TestSh\) ''/);
  });

  it('the Linux script: the runner and the steps embedded, OpenFOAM through sudo', () => {
    const sh = setupSh();
    expect(sh.startsWith('#!/bin/bash\n')).toBe(true);
    expect(sh).not.toMatch(/__[A-Z_a-z]+__/);
    expect(sh).not.toContain('\r');
    expect([...sh.matchAll(/^step (\d+) /gm)].map((m) => Number(m[1]))).toEqual([1, 2, 3, 4]);
    const runner = sh.match(new RegExp(`base64 -d > "\\$HOME/${CFD_RUNNER_FILE}" <<'SC_EOF'[^\\n]*\\n([\\s\\S]*?)\\nSC_EOF`));
    expect(fromB64(runner![1]!)).toBe(cfdRunnerPy());
    expect(sh).toContain(`run sc-openfoam sudo <<'SC_EOF'\n${OPENFOAM_INSTALL_SH}SC_EOF`);
    expect(sh).toContain(`run sc-test env <<'SC_EOF'\n${OPENFOAM_TEST_SH}SC_EOF`);
  });

  it('the Linux steps: each says how it ended (SC-OK / SC-FAIL), LF only; OpenFOAM the newest openfoamNNNN-default, left alone if there', () => {
    for (const s of [OPENFOAM_INSTALL_SH, OPENFOAM_TEST_SH, LINUX_USER_SH]) {
      expect(s.startsWith('#!/bin/bash\n')).toBe(true);
      expect(s).not.toContain('\r');
      expect(s).toMatch(/echo "SC-OK /);
      expect(s).toMatch(/SC-FAIL /);
    }
    expect(OPENFOAM_INSTALL_SH.indexOf('already installed')).toBeLessThan(OPENFOAM_INSTALL_SH.indexOf('apt-get update'));
    expect(OPENFOAM_INSTALL_SH).toMatch(/\^openfoam\[0-9\]\+-default\$/);
    expect(OPENFOAM_INSTALL_SH).toMatch(/sort -V \| tail -n 1/);
    expect(OPENFOAM_TEST_SH).toMatch(/pitzDaily/);
    // The password is read from stdin with the byte-order mark and the carriage return Windows PowerShell 5.1's pipe
    // adds taken off (found on the desktop: the password set was "\uFEFF" + it, and sudo refused it).
    expect(LINUX_USER_SH).toContain("IFS= read -r pw; pw=${pw#$'\\xef\\xbb\\xbf'}; pw=${pw%$'\\r'}");
  });
});
