# The desktop app

Suspension Calculator can run as a program of its own on Windows, as well as in the browser. It is the same app inside; what differs is what a web page isn't allowed to do. It is made with [Tauri](https://tauri.app): the page is shown by Windows' own WebView2 (the engine Edge uses), and a small Rust program around it handles files, windows and starting other programs. The installer is about 5 MB.

## What it does that the browser version doesn't

- **Projects are files.** Save, Save as and Open use Windows' own windows. Projects go to `Documents\Suspension Calculator` unless you put them elsewhere, and *Recents* lists them wherever they are. Exports ask where to save.
- **Bring over from the browser…** (File menu, and asked the first time it opens): copies the projects and settings that the browser version keeps on this computer. They stay in the browser too.
- **Set up Aero**: one button in Aerodynamics → CFD. It says what it will install and how big it is, installs OpenFOAM when you agree (about 210 MB to download, about a minute on a fast connection; no administrator, no restart), tests it, and says *Aero ready*. See [OPENFOAM.md](OPENFOAM.md).
- **It asks before it closes** with unsaved changes.
- **It behaves as a program**: the top bar is its title bar, and the web page's own keys and right-click menu (reload, print, zoom) are switched off. Ctrl+F goes to the search.
- **Updates**: once a day it looks for a newer version, and *Check for updates…* in the File menu looks now. Nothing is installed until you press *Update now*. The app takes only updates signed with the project's key.

The links to Blender, Fusion and an AI work as in the browser. **Download the Blender or Fusion add-on again** from the app: an add-on from before the desktop app doesn't know its address and refuses it.

## What it may touch

The page inside can't read or write files by itself. It can only ask the program around it, and that allows: the files you picked in one of Windows' windows (and the recent ones, which were picked before), the projects folder, and the exports you place. *Set up Aero* installs into `%LOCALAPPDATA%\SuspensionCalculator` unless you pick another folder in its window, and can be removed in Windows Settings → Apps. What you pick is picked in Windows' own window and kept in `folders.json` in that usual folder.

## Building it

You need [Node.js](https://nodejs.org/) 20 or newer and [Rust](https://rustup.rs) with one of:

- **Microsoft C++ Build Tools** (Rust's default on Windows; its installer needs an administrator), or
- **the GNU toolchain** (`rustup default stable-x86_64-pc-windows-gnu`) with a MinGW-w64 `bin` folder on the path. No administrator needed. This is how it was built and tested so far.

```sh
npm install
npm run desktop          # the app in a window, reloading as you edit (its own settings; runs beside the installed one)
npm run desktop:build    # the installer, in src-tauri/target/release/bundle/nsis
```

**The simulation engine** (`sim/`, Rust) is part of the app: the long work (tests, optimizers, drops, tire fits) runs on as many processor cores as Settings gives it. The page's quick answers, the browser version and the tests use the same source as WebAssembly, `src/sim/sim.wasm`, which is in the repository. After changing `sim/`, build it again and check it:

```sh
rustup target add wasm32-unknown-unknown   # once
npm run engine                             # writes src/sim/sim.wasm (about 2 minutes)
npm run test:engine
npm test
```

`tests/engineBuild.test.ts` fails when `sim.wasm` isn't from the current source.

Use these rather than plain `cargo build`, which leaves the page out. `cargo test` in `src-tauri` tests the Rust side.

| Path | Contents |
|---|---|
| `src-tauri/src/files.rs` | Opening, saving, exporting; which files the page may reach |
| `src-tauri/src/carry.rs` | Bringing projects over from the browser version |
| `src-tauri/src/aero.rs` | Starting the wind tunnel's runner, and fetching the Python it needs |
| `src-tauri/resources/sc_cfd_runner.py` | The runner, written from `src/app/cfd/runnerPy.ts` by `npm run desktop:runner` |
| `src/app/desktop` | The page's side of it all |

## Publishing a version

1. Raise `version` in `package.json` (the installer takes it from there).
2. Build it signed. The key is a file that must never be in the repository; keep a backup, because an installed app takes updates from no other key:

   ```sh
   export TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/suspension-calculator.key)" TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
   npm run desktop:build -- --config src-tauri/tauri.release.json
   ```

   This writes the installer and its `.sig` beside it.
3. Make a GitHub release with the installer and a `latest.json`:

   ```json
   {
     "version": "0.3.0",
     "notes": "What's new.",
     "pub_date": "2027-01-01T00:00:00Z",
     "platforms": {
       "windows-x86_64": {
         "signature": "<the text of the .sig file>",
         "url": "https://github.com/Mechanceism/Suspension-Calculator/releases/download/v0.3.0/<the installer's file name there>"
       }
     }
   }
   ```

The apps look at the newest release's `latest.json`. No release has been published yet.

**The update's signature is not a Windows signature.** Without a code-signing certificate, Windows SmartScreen warns the first time someone opens the installer (*More info → Run anyway*).

## Checked (2026-12-28, Windows 11)

- The installer installs for the current user in 2 s without an administrator. Uninstalling takes everything away but your projects and settings.
- An update from a test server: one with a wrong signature is refused, a rightly signed one installs and opens the app again.
- *Set up Aero* from nothing: 67 s to *Aero ready*. One Coarse case of the default car, sent from the panel, took 106 s.
- The Blender and Fusion add-ons' server and the AI link's script both pair with the app.
- 120 frames a second in the 3D view standing still, 117 in a playback, on the desktop's 120 Hz screen.

Only Windows has been built and tried. Tauri also builds for macOS and Linux, but there *Set up Aero* isn't offered (use the scripts in [OPENFOAM.md](OPENFOAM.md)).
