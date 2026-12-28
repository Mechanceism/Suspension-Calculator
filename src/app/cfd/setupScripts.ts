/**
 * Round 32, C9: setting up OpenFOAM for the app's CFD, written once as a list of steps — each a check, then what is
 * done only when it is missing — and turned into the scripts you download now: `setup-openfoam.ps1` (Windows: WSL2,
 * Ubuntu, a Linux user, ESI OpenFOAM, the runner, a test case) and `setup-openfoam.sh` (Linux: OpenFOAM, the runner,
 * the test). The desktop app (later) runs the same steps itself, by their ids, with its own progress.
 *
 * What a script can't do for you: Windows' administrator approval (WSL's own prompt) and its one restart (the setup
 * carries on by itself after it); virtualization turned off in the BIOS / UEFI (detected and explained); the download
 * (about 2–3 GB). The Linux steps run as root inside WSL (no sudo password needed); on Linux they ask for sudo.
 *
 * The Windows script is plain ASCII: Windows PowerShell 5.1 reads a .ps1 without a byte-order mark as the system's
 * code page, so anything else would be garbled.
 */
import { cfdRunnerPy, CFD_RUNNER_FILE } from './runnerPy';

export const SETUP_PS1_FILE = 'setup-openfoam.ps1';
export const SETUP_SH_FILE = 'setup-openfoam.sh';
/** The free disk space the setup asks for (GB): Ubuntu and OpenFOAM about 3, the rest room for cases (a Medium case ~0.3). */
export const SETUP_FREE_GB = 10;

export type SetupStepId = 'system' | 'wsl' | 'ubuntu' | 'user' | 'openfoam' | 'runner' | 'test';
export interface SetupStep {
  id: SetupStepId;
  title: string;
  /** What is checked. */
  check: string;
  /** What is done when it's missing. */
  fix: string;
  windows: boolean;
  linux: boolean;
}

/** The steps, in the order they run. */
export const SETUP_STEPS: SetupStep[] = [
  { id: 'system', title: 'This computer', windows: true, linux: true,
    check: `Windows 10 2004 (build 19041) or newer with virtualization on in the BIOS / UEFI, or Ubuntu / Debian; ${SETUP_FREE_GB} GB free.`,
    fix: 'Nothing a script can change: it says what to turn on (Intel VT-x / AMD SVM in the BIOS) or free up.' },
  { id: 'wsl', title: 'WSL2', windows: true, linux: false,
    check: 'wsl.exe is installed and runs.',
    fix: 'wsl --install --no-distribution (Windows asks for administrator approval), then one restart; the setup starts again by itself after it.' },
  { id: 'ubuntu', title: 'Ubuntu in WSL', windows: true, linux: false,
    check: 'WSL lists the Ubuntu distribution.',
    fix: 'wsl --install Ubuntu --no-launch (no administrator needed).' },
  { id: 'user', title: 'A Linux user', windows: true, linux: false,
    check: 'Ubuntu has a user of its own (not only root).',
    fix: 'Made for you, named after your Windows user, in the sudo group; you give it a password (for sudo in Ubuntu), asked once in the setup window.' },
  { id: 'openfoam', title: 'ESI OpenFOAM', windows: true, linux: true,
    check: 'An OpenFOAM in /usr/lib/openfoam (openfoamNNNN).',
    fix: 'The repository from dl.openfoam.com, then apt-get install -y the newest openfoamNNNN-default (about 2 GB).' },
  { id: 'runner', title: 'The runner', windows: true, linux: true,
    check: `${CFD_RUNNER_FILE} in your Linux home folder.`,
    fix: 'Copied in (always: the newest from the app), and a shortcut to start it (the Start menu on Windows, the applications menu on Linux).' },
  { id: 'test', title: 'A test case', windows: true, linux: true,
    check: 'OpenFOAM runs: its pitzDaily tutorial for 5 iterations, blockMesh and simpleFoam each ending cleanly (a few seconds).',
    fix: 'Nothing: if it fails, the setup shows the end of the program\u2019s log.' },
];

const stepsFor = (os: 'windows' | 'linux') => SETUP_STEPS.filter((s) => s[os]);

// --- The Linux side, shared by both scripts (bash). Each ends with a line "SC-OK ..." or "SC-FAIL ...". ---

/** The newest OpenFOAM installed (its folder), or empty. */
const FIND_OF = `OF=$(ls -d /usr/lib/openfoam/openfoam[0-9]* 2>/dev/null | sort -V | tail -n 1)`;

/** Installs ESI OpenFOAM when none is there (as root). */
export const OPENFOAM_INSTALL_SH = `#!/bin/bash
# Suspension Calculator setup: ESI OpenFOAM (as root). Ends with SC-OK or SC-FAIL.
fail() { echo "SC-FAIL $*"; exit 3; }
export DEBIAN_FRONTEND=noninteractive
${FIND_OF}
if [ -n "$OF" ]; then echo "SC-OK already installed: $(basename "$OF")"; exit 0; fi
. /etc/os-release
case " $ID $ID_LIKE " in *" ubuntu "*|*" debian "*) ;; *) fail "ESI's packages are for Ubuntu and Debian; this is $PRETTY_NAME (see openfoam.com for others)";; esac
apt-get update -q || fail "apt-get update failed (no internet?)"
if ! command -v curl >/dev/null; then apt-get install -y -q curl ca-certificates || fail "couldn't install curl"; fi
curl -fsSL https://dl.openfoam.com/add-debian-repo.sh -o /tmp/sc-add-openfoam-repo.sh || fail "couldn't download https://dl.openfoam.com/add-debian-repo.sh"
bash /tmp/sc-add-openfoam-repo.sh || fail "adding the OpenFOAM repository failed"
rm -f /tmp/sc-add-openfoam-repo.sh
pkg=$(apt-cache search --names-only '^openfoam[0-9]+-default$' | awk '{print $1}' | sort -V | tail -n 1)
[ -n "$pkg" ] || fail "the OpenFOAM repository lists no openfoamNNNN-default for $PRETTY_NAME"
echo "Installing $pkg (about 2 GB to download and unpack)..."
apt-get install -y -q "$pkg" || fail "apt-get install $pkg failed"
${FIND_OF}
[ -n "$OF" ] || fail "$pkg installed, but there is no /usr/lib/openfoam/openfoamNNNN"
echo "SC-OK installed $(basename "$OF")"
`;

/** Runs OpenFOAM's pitzDaily tutorial for 5 iterations (as the user). */
export const OPENFOAM_TEST_SH = `#!/bin/bash
# Suspension Calculator setup: a test case (pitzDaily, 5 iterations). Ends with SC-OK or SC-FAIL.
${FIND_OF}
[ -n "$OF" ] || { echo "SC-FAIL no OpenFOAM in /usr/lib/openfoam"; exit 2; }
. "$OF/etc/bashrc" >/dev/null 2>&1
command -v simpleFoam >/dev/null || { echo "SC-FAIL simpleFoam not found after loading $OF/etc/bashrc"; exit 2; }
d=$(mktemp -d /tmp/sc-openfoam-test.XXXXXX)
cp -r "$FOAM_TUTORIALS/incompressible/simpleFoam/pitzDaily/." "$d/" || { echo "SC-FAIL no pitzDaily tutorial in $FOAM_TUTORIALS"; exit 2; }
cd "$d" || exit 2
[ -d 0 ] || cp -r 0.orig 0
foamDictionary -entry endTime -set 5 system/controlDict >/dev/null 2>&1
foamDictionary -entry writeInterval -set 5 system/controlDict >/dev/null 2>&1
for app in blockMesh simpleFoam; do
  if ! "$app" > "log.$app" 2>&1 || ! grep -q '^End' "log.$app"; then
    echo "The end of log.$app:"; tail -n 20 "log.$app"; echo "SC-FAIL $app didn't finish (the case is kept in $d)"; exit 2
  fi
  echo "$app: OK"
done
cd / && rm -rf "$d"
echo "SC-OK $(basename "$OF") ran a test case"
`;

/** Makes the Linux user (as root): its name the first argument, its password the first line of stdin. */
export const LINUX_USER_SH = `#!/bin/bash
# Suspension Calculator setup: a Linux user (as root). Name: $1; password: stdin. Ends with SC-OK or SC-FAIL.
u="$1"
echo "$u" | grep -Eq '^[a-z][a-z0-9_-]{0,31}$' || { echo "SC-FAIL not a Linux user name: $u"; exit 2; }
id "$u" >/dev/null 2>&1 || useradd -m -s /bin/bash "$u" || { echo "SC-FAIL useradd $u failed"; exit 2; }
for g in sudo adm; do getent group "$g" >/dev/null && usermod -aG "$g" "$u"; done
# (Windows PowerShell 5.1 pipes a UTF-8 byte-order mark before the text and a carriage return after it.)
IFS= read -r pw; pw=\${pw#$'\\xef\\xbb\\xbf'}; pw=\${pw%$'\\r'}
[ -n "$pw" ] && printf '%s:%s\\n' "$u" "$pw" | chpasswd || { echo "SC-FAIL setting the password failed"; exit 2; }
echo "SC-OK user $u"
`;

/** Sets the default user in /etc/wsl.conf (as root; when wsl --manage can't). */
const WSL_DEFAULT_USER_SH = `#!/bin/bash
u="$1"; f=/etc/wsl.conf
touch "$f"
if grep -q '^\\[user\\]' "$f"; then sed -i "/^\\[user\\]/,/^\\[/ s/^default=.*/default=$u/" "$f"; grep -q "^default=$u" "$f" || sed -i "/^\\[user\\]/a default=$u" "$f";
else printf '\\n[user]\\ndefault=%s\\n' "$u" >> "$f"; fi
echo "SC-OK default user $u"
`;

// --- Base64 (the runner and the Linux steps embedded in the scripts, so the Windows one stays ASCII). ---
function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
/** Lines of at most 76 characters, for a here-string / here-doc. */
const wrap = (s: string) => s.replace(/.{1,76}/g, (m) => `${m}\n`).trimEnd();

/** The Windows script. */
export function setupPs1(runner: string = cfdRunnerPy()): string {
  const steps = stepsFor('windows');
  const n = (id: SetupStepId) => steps.findIndex((s) => s.id === id) + 1;
  const of = steps.length;
  const header = [
    '# Suspension Calculator: sets up OpenFOAM for its CFD on Windows (round 32, C9).',
    '# Right-click this file and choose "Run with PowerShell" (or: powershell -ExecutionPolicy Bypass -File setup-openfoam.ps1).',
    '# Each step is checked first and only done when it is missing, so it is safe to run again. The steps:',
    ...steps.map((s, k) => `#   ${k + 1}. ${s.title}: ${ascii(s.check)} If not: ${ascii(s.fix)}`),
    '# Options: -Distro <name> (default Ubuntu: the WSL distribution to use or install), -NoStart (don\'t start the runner at the end).',
  ];
  const b64 = (name: string, text: string) => `$${name} = @'\n${wrap(base64(text))}\n'@`;
  const body = String.raw`
$ErrorActionPreference = 'Continue'
$env:WSL_UTF8 = '1'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
$OutputEncoding = New-Object Text.UTF8Encoding $false
$Here = Join-Path $env:LOCALAPPDATA 'SuspensionCalculator'
New-Item -ItemType Directory -Force -Path $Here | Out-Null
$Log = Join-Path $Here 'setup-openfoam.log'
$Self = Join-Path $Here 'setup-openfoam.ps1'
if ($PSCommandPath -and ($PSCommandPath -ne $Self)) { Copy-Item -LiteralPath $PSCommandPath -Destination $Self -Force }
$NL = [string][char]10
function Write-Log([string]$t) { Add-Content -LiteralPath $Log -Value $t -Encoding UTF8 }
function Write-Step([int]$k, [string]$t) { Write-Host ''; Write-Host ('[' + $k + '/__OF__] ' + $t) -ForegroundColor Cyan; Write-Log ('[' + $k + '/__OF__] ' + $t) }
function Write-Ok([string]$t) { Write-Host ('  OK: ' + $t) -ForegroundColor Green; Write-Log ('  OK: ' + $t) }
function Write-Doing([string]$t) { Write-Host ('  ' + $t) -ForegroundColor Yellow; Write-Log ('  ' + $t) }
function Stop-Setup([string]$t) {
  Write-Host ('  FAILED: ' + $t) -ForegroundColor Red; Write-Log ('  FAILED: ' + $t)
  Write-Host ''; Write-Host ('The log: ' + $Log); Read-Host 'Press Enter to close' | Out-Null; exit 1
}
function ConvertFrom-B64([string]$s) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(($s -replace '\s', ''))) }
function Save-Lf([string]$path, [string]$text) { [IO.File]::WriteAllText($path, ($text -replace [string][char]13, ''), (New-Object Text.UTF8Encoding $false)) }
function Get-Distros { @(& wsl.exe -l -q 2>$null | ForEach-Object { ($_ -replace [string][char]0, '').Trim() } | Where-Object { $_ }) }
function Show-Line($line) {
  $t = [string]$line
  if ($t -match '^SC-(OK|FAIL)') { $script:ScLast = $t } else { Write-Host ('    ' + $t); Write-Log ('    ' + $t) }
}
# Runs one of the Linux steps in the distribution: its output shown as it comes and logged; the SC-OK / SC-FAIL line returned.
function Invoke-Linux([string]$Name, [string]$Script, [string]$User, [string[]]$Arguments, [string]$Stdin) {
  $f = Join-Path $Here ($Name + '.sh')
  Save-Lf $f $Script
  $lp = ((& wsl.exe -d $Distro -e wslpath -u $f) | Select-Object -First 1)
  if (-not $lp) { return 'SC-FAIL WSL could not run ' + $Distro }
  $a = @('-d', $Distro)
  if ($User) { $a += @('-u', $User) }
  $a += @('-e', 'bash', $lp.Trim())
  if ($Arguments) { $a += $Arguments }
  $script:ScLast = 'SC-FAIL ' + $Name + ' ended without saying'
  if ($Stdin) { $Stdin | & wsl.exe @a 2>&1 | ForEach-Object { Show-Line $_ } } else { & wsl.exe @a 2>&1 | ForEach-Object { Show-Line $_ } }
  Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue
  return $script:ScLast
}
function Read-NewPassword([string]$user) {
  while ($true) {
    $a = Read-Host ('  A password for ' + $user + ' in Ubuntu (for sudo there; it is not shown)') -AsSecureString
    $b = Read-Host '  The same again' -AsSecureString
    $pa = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($a))
    $pb = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($b))
    if (-not $pa) { Write-Host '  It cannot be empty.' -ForegroundColor Yellow; continue }
    if ($pa -ne $pb) { Write-Host '  They differ: try again.' -ForegroundColor Yellow; continue }
    return $pa
  }
}

Write-Log ('--- ' + (Get-Date -Format s) + ' setup-openfoam, distribution ' + $Distro)
Write-Host 'Suspension Calculator: setting up OpenFOAM for its CFD' -ForegroundColor White

# 1. This computer
Write-Step __N_system__ 'This computer'
$build = [Environment]::OSVersion.Version.Build
if ($build -lt 19041) { Stop-Setup ('Windows build ' + $build + ': WSL2 needs Windows 10 version 2004 (build 19041) or newer. Update Windows, then run this again.') }
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$hyper = (Get-CimInstance Win32_ComputerSystem).HypervisorPresent
if (-not ($cpu.VirtualizationFirmwareEnabled -or $hyper)) { Stop-Setup 'Virtualization is turned off in the BIOS / UEFI. Restart into its setup (often Del or F2 at start-up), turn on Intel VT-x (Intel Virtualization Technology) or AMD SVM, save, then run this again.' }
$drive = (Get-Item $env:LOCALAPPDATA).PSDrive
$free = [math]::Round($drive.Free / 1GB, 1)
if ($free -lt __FREE__) { Stop-Setup ('Only ' + $free + ' GB free on ' + $drive.Name + ': (__FREE__ GB needed for Ubuntu, OpenFOAM and the cases).') }
Write-Ok ('Windows build ' + $build + ', virtualization on, ' + $free + ' GB free')

# 2. WSL2
Write-Step __N_wsl__ 'WSL2'
& wsl.exe --version *> $null
if ($LASTEXITCODE -ne 0) {
  Write-Doing 'Installing WSL (Windows asks for administrator approval)...'
  & wsl.exe --install --no-distribution
  if ($LASTEXITCODE -ne 0) { & wsl.exe --install --no-launch }
  $runOnce = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce'
  New-ItemProperty -Path $runOnce -Name 'SuspensionCalculatorOpenFOAM' -Value ('powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + $Self + '" -Distro ' + $Distro) -PropertyType String -Force | Out-Null
  Write-Host ''
  Write-Host 'WSL is installed. Windows needs one restart: this setup starts again by itself when you sign in.' -ForegroundColor Yellow
  Write-Log '  WSL installed; restart needed (RunOnce set)'
  $r = Read-Host 'Restart now? (y / n)'
  if ($r -match '^[yY]') { Restart-Computer -Force } else { Write-Host 'Restart when you are ready; the setup carries on afterwards.' }
  exit 0
}
Write-Ok 'WSL runs'

# 3. Ubuntu in WSL
Write-Step __N_ubuntu__ ('Ubuntu in WSL (' + $Distro + ')')
if ((Get-Distros) -notcontains $Distro) {
  Write-Doing ('Installing Ubuntu as ' + $Distro + ' (a few hundred MB)...')
  if ($Distro -eq 'Ubuntu') { & wsl.exe --install Ubuntu --no-launch } else { & wsl.exe --install Ubuntu --name $Distro --no-launch }
  if ((Get-Distros) -notcontains $Distro) { Stop-Setup ('WSL did not install Ubuntu (wsl --install Ubuntu ended with ' + $LASTEXITCODE + '). Try it yourself in a terminal: wsl --install Ubuntu') }
}
Write-Ok ($Distro + ' is installed')

# 4. A Linux user
Write-Step __N_user__ 'A Linux user'
$uid = ((& wsl.exe -d $Distro -e id -u) | Select-Object -First 1)
if (-not $uid) { Stop-Setup ($Distro + ' does not start: try wsl -d ' + $Distro + ' in a terminal to see why.') }
if ($uid.Trim() -eq '0') {
  $name = ($env:USERNAME.ToLower() -replace '[^a-z0-9_-]', '')
  if ($name -notmatch '^[a-z]') { $name = 'u' + $name }
  if ($name.Length -gt 32) { $name = $name.Substring(0, 32) }
  Write-Doing ('Making the Linux user ' + $name + ' (in the sudo group).')
  $pw = Read-NewPassword $name
  $r = Invoke-Linux 'sc-user' (ConvertFrom-B64 $UserSh) 'root' @($name) $pw
  $pw = $null
  if ($r -notmatch '^SC-OK') { Stop-Setup $r.Substring(8) }
  & wsl.exe --manage $Distro --set-default-user $name *> $null
  if ($LASTEXITCODE -ne 0) {
    $r = Invoke-Linux 'sc-default-user' (ConvertFrom-B64 $DefaultUserSh) 'root' @($name) $null
    & wsl.exe --terminate $Distro *> $null
  }
  $uid = ((& wsl.exe -d $Distro -e id -u) | Select-Object -First 1)
  if ($uid.Trim() -eq '0') { Stop-Setup ('The user ' + $name + ' was made, but ' + $Distro + ' still starts as root.') }
}
$who = ((& wsl.exe -d $Distro -e whoami) | Select-Object -First 1).Trim()
Write-Ok ('Ubuntu starts as ' + $who)

# 5. ESI OpenFOAM
Write-Step __N_openfoam__ 'ESI OpenFOAM'
$r = Invoke-Linux 'sc-openfoam' (ConvertFrom-B64 $InstallSh) 'root' @() $null
if ($r -notmatch '^SC-OK') { Stop-Setup $r.Substring(8) }
Write-Ok $r.Substring(6)

# 6. The runner
Write-Step __N_runner__ 'The runner'
$py = Join-Path $Here '__RUNNER__'
Save-Lf $py (ConvertFrom-B64 $RunnerPy)
$lp = ((& wsl.exe -d $Distro -e wslpath -u $py) | Select-Object -First 1).Trim()
& wsl.exe -d $Distro --cd '~' -e cp $lp '__RUNNER__'
if ($LASTEXITCODE -ne 0) { Stop-Setup 'Copying the runner into Ubuntu failed.' }
$lnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'Suspension Calculator CFD runner.lnk'
$sh = New-Object -ComObject WScript.Shell
$s = $sh.CreateShortcut($lnk)
$s.TargetPath = (Join-Path $env:WINDIR 'System32\wsl.exe')
$s.Arguments = ('-d ' + $Distro + ' --cd ~ -e python3 __RUNNER__')
$s.Description = 'Runs the Suspension Calculator CFD cases in OpenFOAM: it shows a code to type into the app'
$s.Save()
Write-Ok ('~/__RUNNER__ in ' + $Distro + '; a Start menu shortcut: Suspension Calculator CFD runner')

# 7. A test case
Write-Step __N_test__ 'A test case'
$r = Invoke-Linux 'sc-test' (ConvertFrom-B64 $TestSh) '' @() $null
if ($r -notmatch '^SC-OK') { Stop-Setup $r.Substring(8) }
Write-Ok $r.Substring(6)

Write-Host ''
Write-Host 'All set: OpenFOAM is ready for the app.' -ForegroundColor Green
Write-Log '  all set'
Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce' -Name 'SuspensionCalculatorOpenFOAM' -ErrorAction SilentlyContinue
if (-not $NoStart) {
  Start-Process -FilePath (Join-Path $env:WINDIR 'System32\wsl.exe') -ArgumentList @('-d', $Distro, '--cd', '~', '-e', 'python3', '__RUNNER__')
  Write-Host 'The runner has started in its own window. It shows a pairing code: type it into the app (Aero > CFD > The linked runner > Connect).'
  Write-Host 'Next time, start it from the Start menu: Suspension Calculator CFD runner.'
}
Read-Host 'Press Enter to close' | Out-Null
`;
  const filled = body
    .replace(/__OF__/g, String(of)).replace(/__FREE__/g, String(SETUP_FREE_GB)).replace(/__RUNNER__/g, CFD_RUNNER_FILE)
    .replace(/__N_([a-z]+)__/g, (_, id: SetupStepId) => String(n(id)));
  return [
    ...header,
    "param([string]$Distro = 'Ubuntu', [switch]$NoStart)",
    '',
    '# The Linux steps and the runner, as base64 (so this file stays plain ASCII):',
    b64('InstallSh', OPENFOAM_INSTALL_SH), b64('TestSh', OPENFOAM_TEST_SH), b64('UserSh', LINUX_USER_SH),
    b64('DefaultUserSh', WSL_DEFAULT_USER_SH), b64('RunnerPy', runner),
    filled,
  ].join('\n');
}

/** The Linux script. */
export function setupSh(runner: string = cfdRunnerPy()): string {
  const steps = stepsFor('linux');
  const n = (id: SetupStepId) => steps.findIndex((s) => s.id === id) + 1;
  const of = steps.length;
  return `#!/bin/bash
# Suspension Calculator: sets up OpenFOAM for its CFD on Linux (round 32, C9). Run: bash ${SETUP_SH_FILE}
# Each step is checked first and only done when it is missing, so it is safe to run again. The steps:
${steps.map((s, k) => `#   ${k + 1}. ${s.title}: ${s.check} If not: ${s.fix}`).join('\n')}
# Option: --no-start (don't start the runner at the end).
here=$(mktemp -d /tmp/sc-setup.XXXXXX)
trap 'rm -rf "$here"' EXIT
step() { printf '\\n\\033[36m[%s/${of}] %s\\033[0m\\n' "$1" "$2"; }
ok() { printf '  \\033[32mOK: %s\\033[0m\\n' "$*"; }
die() { printf '  \\033[31mFAILED: %s\\033[0m\\n' "$*"; exit 1; }
# Runs one of the steps' scripts (from stdin) under the command given (sudo, env): its lines shown as they come, its
# last SC-OK / SC-FAIL line in $result.
run() {
  local f="$here/$1.sh" said="$here/$1.said"; shift
  cat > "$f"; : > "$said"
  "$@" bash "$f" 2>&1 | while IFS= read -r l; do case "$l" in SC-OK*|SC-FAIL*) printf '%s\\n' "$l" >> "$said";; *) printf '    %s\\n' "$l";; esac; done
  result=$(tail -n 1 "$said"); result=\${result:-"SC-FAIL ended without saying"}
}

echo "Suspension Calculator: setting up OpenFOAM for its CFD"

step ${n('system')} 'This computer'
. /etc/os-release
case " $ID $ID_LIKE " in *" ubuntu "*|*" debian "*) ;; *) die "ESI's OpenFOAM packages are for Ubuntu and Debian; this is $PRETTY_NAME. Install OpenFOAM from openfoam.com, then start the runner (python3 ~/${CFD_RUNNER_FILE})";; esac
free=$(df -Pk "$HOME" | awk 'NR==2 {printf "%.1f", $4 / 1048576}')
awk -v f="$free" 'BEGIN { exit !(f >= ${SETUP_FREE_GB}) }' || die "only $free GB free in $HOME (${SETUP_FREE_GB} GB needed for OpenFOAM and the cases)"
ok "$PRETTY_NAME, $free GB free"

step ${n('openfoam')} 'ESI OpenFOAM'
${FIND_OF}
if [ -n "$OF" ]; then ok "already installed: $(basename "$OF")"; else
  echo "  Installing it needs sudo:"
  run sc-openfoam sudo <<'SC_EOF'
${OPENFOAM_INSTALL_SH}SC_EOF
  case "$result" in SC-OK*) ok "\${result#SC-OK }";; *) die "\${result#SC-FAIL }";; esac
fi

step ${n('runner')} 'The runner'
base64 -d > "$HOME/${CFD_RUNNER_FILE}" <<'SC_EOF' || die "writing ~/${CFD_RUNNER_FILE} failed"
${wrap(base64(runner))}
SC_EOF
mkdir -p "$HOME/.local/share/applications"
cat > "$HOME/.local/share/applications/sc-cfd-runner.desktop" <<SC_EOF
[Desktop Entry]
Type=Application
Name=Suspension Calculator CFD runner
Comment=Runs the Suspension Calculator CFD cases in OpenFOAM: it shows a code to type into the app
Exec=python3 $HOME/${CFD_RUNNER_FILE}
Path=$HOME
Terminal=true
Categories=Science;
SC_EOF
ok "~/${CFD_RUNNER_FILE}; a launcher in the applications menu: Suspension Calculator CFD runner"

step ${n('test')} 'A test case'
run sc-test env <<'SC_EOF'
${OPENFOAM_TEST_SH}SC_EOF
case "$result" in SC-OK*) ok "\${result#SC-OK }";; *) die "\${result#SC-FAIL }";; esac

printf '\\n\\033[32mAll set: OpenFOAM is ready for the app.\\033[0m\\n'
if [ "\${1:-}" != "--no-start" ]; then
  echo "Starting the runner: it shows a pairing code: type it into the app (Aero > CFD > The linked runner > Connect). Ctrl+C stops it."
  cd "$HOME" && exec python3 "$HOME/${CFD_RUNNER_FILE}"
fi
`;
}

/** The Windows script's texts are kept to ASCII (see the file's comment). */
function ascii(s: string): string {
  return s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/[^\x00-\x7f]/g, '?');
}
