//! *Set up Aero* (round 35, T4; round 32's C13): starts the OpenFOAM runner (`src/app/cfd/runnerPy.ts`), which installs
//! OpenFOAM itself when asked. The runner is a Python program; the first time, Python's own portable package is fetched
//! from python.org (checked against its known SHA-256) into the app's folder. Nothing needs an administrator.
//! The page can't choose what runs: the runner's text is built into the app. Nor where it goes: the two folders (the
//! program's, the runs') are picked in Windows' own window, opened from here, and kept in `folders.json` in the
//! default folder, which the runner reads too.

use serde::{Deserialize, Serialize};
use std::{
    net::{Ipv4Addr, SocketAddr, TcpStream},
    path::{Path, PathBuf},
    time::Duration,
};

/// Written by `npm run desktop:runner` from runnerPy.ts (tests/desktopRunner.test.ts checks they agree).
const RUNNER: &str = include_str!("../resources/sc_cfd_runner.py");
const PORT: u16 = 47934;

#[derive(Serialize)]
pub struct Started {
    code: String,
    port: u16,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AeroState {
    /// This system can be set up from the app (Windows).
    can: bool,
    /// The runner can be started: its Python is there.
    ready: bool,
    /// OpenFOAM is installed in the program's folder.
    installed: bool,
    /// Where the program goes (or is), and where the runs are kept.
    program: String,
    runs: String,
    /// Each is where it goes unless told otherwise.
    program_default: bool,
    runs_default: bool,
    /// OpenFOAM can't work in one of them (a user name with an apostrophe, say): why, and what to do.
    trouble: Option<String>,
}

/// `folders.json`: only what was picked.
#[derive(Default, Serialize, Deserialize)]
struct Picked {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    program: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    runs: Option<PathBuf>,
}

/// The two folders, and which file says so.
struct Folders {
    file: PathBuf,
    picked: Picked,
    program: PathBuf,
    runs: PathBuf,
}

fn folders() -> Option<Folders> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from)?;
    let own = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| home.clone()).join("SuspensionCalculator");
    Some(folders_in(&own, &home))
}

fn folders_in(own: &Path, home: &Path) -> Folders {
    let file = own.join("folders.json");
    let picked: Picked = std::fs::read(&file).ok().and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default();
    let program = picked.program.clone().filter(|p| p.is_absolute()).unwrap_or_else(|| own.to_path_buf());
    let runs = picked.runs.clone().filter(|p| p.is_absolute()).unwrap_or_else(|| home.join("sc-cfd"));
    Folders { file, picked, program, runs }
}

/// A folder of its own inside the one picked (unless that is one already): taking it away never touches anything else.
fn own_inside(picked: &Path, name: &str) -> PathBuf {
    if picked.file_name().is_some_and(|n| n.eq_ignore_ascii_case(name)) {
        picked.to_path_buf()
    } else {
        picked.join(name)
    }
}

/// OpenFOAM can't work in every folder (tried 2026-12-30: spaces, &, brackets and accents are fine): it drops an
/// apostrophe from the path, MPI fills in what stands between % signs, and both know only Windows' own code page.
fn trouble(dir: &Path) -> Option<String> {
    let t = dir.to_string_lossy();
    let odd = t.chars().find(|c| matches!(c, '\'' | '%') || !in_code_page(*c))?;
    Some(format!("OpenFOAM can't work in a folder with {odd} in its path ({t}). Pick another one, such as a folder at the top of a drive."))
}

#[cfg(windows)]
fn in_code_page(c: char) -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn WideCharToMultiByte(page: u32, flags: u32, wide: *const u16, n: i32, out: *mut u8, len: i32, standin: *const u8, used: *mut i32) -> i32;
        fn GetACP() -> u32;
    }
    if c.is_ascii() {
        return true;
    }
    let mut w = [0u16; 2];
    let n = c.encode_utf16(&mut w).len() as i32;
    let (mut out, mut used) = ([0u8; 8], 0i32);
    // SAFETY: both buffers outlive the call and their lengths are given.
    unsafe {
        let utf8 = GetACP() == 65001; // (Windows' UTF-8 setting: every letter; and it takes neither flag nor stand-in)
        utf8 || WideCharToMultiByte(0, 0x400, w.as_ptr(), n, out.as_mut_ptr(), 8, std::ptr::null(), &mut used) > 0 && used == 0
    }
}
#[cfg(not(windows))]
fn in_code_page(_: char) -> bool {
    true
}

/// It can be made and written to (a drive's root or a program folder may refuse).
fn can_write(dir: &Path) -> Result<(), String> {
    let made = !dir.exists();
    let try_it = || -> std::io::Result<()> {
        std::fs::create_dir_all(dir)?;
        let t = dir.join(".suspension-calculator-try");
        std::fs::write(&t, b"")?;
        std::fs::remove_file(&t)
    };
    let r = try_it().map_err(|e| format!("{} can't be written to ({e}). Pick another folder.", dir.display()));
    if made {
        let _ = std::fs::remove_dir(dir); // (only if it's empty: nothing is left behind by asking)
    }
    r
}

fn answers() -> bool {
    TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, PORT)), Duration::from_millis(400)).is_ok()
}

/// The code of the runner that is running, from the runs' folder (runner.json).
fn kept_code() -> Option<String> {
    let text = std::fs::read_to_string(folders()?.runs.join("runner.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    Some(v.get("code")?.as_str()?.to_string())
}

#[cfg(windows)]
mod win {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::{fs, io::Read, os::windows::process::CommandExt, process::Command, time::Instant};
    use tauri::{AppHandle, Emitter};

    const PYTHON_URL: &str = "https://www.python.org/ftp/python/3.13.12/python-3.13.12-embed-amd64.zip";
    const PYTHON_SHA256: &str = "76f238f606250c87c6beac75dccd35ee99070a13490555936abb6cb64ecce3d0";
    const PYTHON_BYTES: u64 = 10941233;
    const NO_WINDOW: u32 = 0x0800_0000;

    pub fn python(base: &Path) -> PathBuf {
        base.join("python").join("pythonw.exe")
    }

    fn fetch(app: &AppHandle) -> Result<Vec<u8>, String> {
        let no = |e: String| format!("Python's package couldn't be downloaded ({e}). Check the internet connection, then try again.");
        let r = ureq::get(PYTHON_URL).call().map_err(|e| no(e.to_string()))?;
        let mut from = r.into_body().into_reader().take(4 * PYTHON_BYTES);
        let mut out = Vec::with_capacity(PYTHON_BYTES as usize);
        let mut buf = vec![0u8; 1 << 16];
        let mut last = Instant::now();
        loop {
            let n = from.read(&mut buf).map_err(|e| no(e.to_string()))?;
            if n == 0 {
                break;
            }
            out.extend_from_slice(&buf[..n]);
            if last.elapsed() > Duration::from_millis(300) {
                last = Instant::now();
                let _ = app.emit("aero-python", (out.len() as u64, PYTHON_BYTES));
            }
        }
        let sum: String = Sha256::digest(&out).iter().map(|b| format!("{b:02x}")).collect();
        if sum != PYTHON_SHA256 {
            return Err("What was downloaded is not the Python package expected, so it was not used. Try again later.".into());
        }
        Ok(out)
    }

    fn put_python(app: &AppHandle, base: &Path) -> Result<(), String> {
        let bytes = fetch(app)?;
        let new = base.join("python.new");
        let _ = fs::remove_dir_all(&new);
        fs::create_dir_all(&new).map_err(|e| e.to_string())?;
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| e.to_string())?;
        zip.extract(&new).map_err(|e| e.to_string())?;
        let to = base.join("python");
        let _ = fs::remove_dir_all(&to);
        for wait in [0u64, 200, 500, 1000, 2000] {
            // (A virus scanner may still hold a file just unpacked.)
            std::thread::sleep(Duration::from_millis(wait));
            if fs::rename(&new, &to).is_ok() {
                return Ok(());
            }
        }
        Err(format!("Python couldn't be put in {}.", to.display()))
    }

    pub fn start(app: &AppHandle, setup: bool) -> Result<Started, String> {
        let Folders { program: base, runs, .. } = folders().ok_or("There is no folder for the app's data (LOCALAPPDATA).")?;
        if answers() {
            // (Already running: with its own code. One started by hand too.)
            return kept_code().map(|code| Started { code, port: PORT }).ok_or_else(|| format!("Another program answers on port {PORT}."));
        }
        let py = python(&base);
        if !py.is_file() {
            if !setup {
                return Err("Aero isn't set up yet.".into());
            }
            fs::create_dir_all(&base).map_err(|e| e.to_string())?;
            put_python(app, &base)?;
        }
        let file = base.join("sc_cfd_runner.py");
        if fs::read_to_string(&file).map(|t| t != RUNNER).unwrap_or(true) {
            fs::write(&file, RUNNER).map_err(|e| format!("{}: {e}", file.display()))?;
        }
        let mut n = [0u8; 4];
        getrandom::fill(&mut n).map_err(|e| e.to_string())?;
        let code = kept_code().unwrap_or_else(|| format!("{:06}", u32::from_le_bytes(n) % 1_000_000));
        let mut c = Command::new(&py);
        // (Python's isolated mode: nothing from the user's own Python or the folder it's started in.)
        c.arg("-I").arg(&file).args(["--app", "--code", &code, "--folder"]).arg(&runs).current_dir(&base).creation_flags(NO_WINDOW);
        if setup {
            c.arg("--setup");
        }
        let mut child = c.spawn().map_err(|e| format!("The aero runner didn't start: {e}"))?;
        for _ in 0..150 {
            std::thread::sleep(Duration::from_millis(100));
            if answers() {
                return Ok(Started { code, port: PORT });
            }
            if let Ok(Some(_)) = child.try_wait() {
                break;
            }
        }
        let log = fs::read_to_string(base.join("runner.log")).unwrap_or_default();
        let tail: Vec<&str> = log.lines().rev().take(3).collect();
        Err(format!("The aero runner didn't start. {}", tail.into_iter().rev().collect::<Vec<_>>().join(" ")))
    }
}

#[tauri::command]
pub fn aero_state() -> AeroState {
    #[cfg(windows)]
    {
        let f = folders();
        let ready = f.as_ref().is_some_and(|f| win::python(&f.program).is_file());
        let installed = f.as_ref().is_some_and(|f| has_openfoam(&f.program));
        state(true, ready, installed, f)
    }
    #[cfg(not(windows))]
    state(false, false, false, folders())
}

fn has_openfoam(program: &Path) -> bool {
    std::fs::read_dir(program).is_ok_and(|d| d.flatten().any(|e| e.file_name().to_string_lossy().starts_with("OpenFOAM-")))
}

fn state(can: bool, ready: bool, installed: bool, f: Option<Folders>) -> AeroState {
    let s = |p: &Path| p.display().to_string();
    let (program, runs, program_default, runs_default, trouble) = f
        .map(|f| (s(&f.program), s(&f.runs), f.picked.program.is_none(), f.picked.runs.is_none(), trouble(&f.program).or_else(|| trouble(&f.runs))))
        .unwrap_or_default();
    AeroState { can, ready, installed, program, runs, program_default, runs_default, trouble }
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Which {
    Program,
    Runs,
}

/// Another folder for the program or for the runs: Windows' window to pick it in (nothing changes when it's cancelled),
/// or back to the usual one. Before the setup only: what is installed, or waiting to run, isn't moved.
#[tauri::command]
pub async fn aero_folder(window: tauri::WebviewWindow, which: Which, usual: bool) -> Result<AeroState, String> {
    let mut f = folders().ok_or("There is no folder for the app's data.")?;
    if has_openfoam(&f.program) || answers() {
        return Err("Aero is set up already. To move it, take it away first (Windows Settings → Apps → Suspension Calculator Aero (OpenFOAM)), then set it up again.".into());
    }
    let to = if usual {
        None
    } else {
        let (title, name) = match which {
            Which::Program => ("Where to install OpenFOAM", "SuspensionCalculator"),
            Which::Runs => ("Where to keep the wind-tunnel runs", "sc-cfd"),
        };
        let mut d = rfd::AsyncFileDialog::new().set_parent(&window).set_title(title);
        let now = if which == Which::Program { &f.program } else { &f.runs };
        if let Some(p) = now.ancestors().find(|p| p.is_dir()) {
            d = d.set_directory(p);
        }
        let Some(p) = d.pick_folder().await else { return Ok(aero_state()) };
        let p = own_inside(p.path(), name);
        if let Some(t) = trouble(&p) {
            return Err(t);
        }
        can_write(&p)?;
        Some(p)
    };
    match which {
        Which::Program => f.picked.program = to,
        Which::Runs => f.picked.runs = to,
    }
    if let Some(d) = f.file.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_vec_pretty(&f.picked).map_err(|e| e.to_string())?;
    std::fs::write(&f.file, text).map_err(|e| format!("{}: {e}", f.file.display()))?;
    Ok(aero_state())
}

/// The runner, started unless it is running, and how to link to it. `setup`: fetch Python and install OpenFOAM if missing
/// (only from the *Set up Aero* window, where the user agreed to it).
#[tauri::command]
pub async fn aero_start(app: tauri::AppHandle, setup: bool) -> Result<Started, String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || win::start(&app, setup)).await.map_err(|e| e.to_string())?;
    #[cfg(not(windows))]
    {
        let _ = (app, setup);
        if answers() {
            return kept_code().map(|code| Started { code, port: PORT }).ok_or_else(|| format!("Another program answers on port {PORT}."));
        }
        Err("On this system the runner is started by hand (Advanced).".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sc-aero-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn the_usual_folders_and_the_picked() {
        let (own, home) = (dir("own"), dir("home"));
        let f = folders_in(&own, &home);
        assert_eq!((f.program, f.runs), (own.clone(), home.join("sc-cfd")));
        let at = dir("a b");
        std::fs::write(own.join("folders.json"), serde_json::to_vec(&Picked { program: Some(at.clone()), runs: None }).unwrap()).unwrap();
        let f = folders_in(&own, &home);
        assert_eq!((f.program, f.runs, f.picked.runs.is_none()), (at, home.join("sc-cfd"), true));
        // (Not a whole path, or not readable: the usual one.)
        std::fs::write(own.join("folders.json"), br#"{"program":"x\\y"}"#).unwrap();
        assert_eq!(folders_in(&own, &home).program, own);
        std::fs::write(own.join("folders.json"), b"{").unwrap();
        assert_eq!(folders_in(&own, &home).program, own);
    }

    #[test]
    fn folders_openfoam_cannot_work_in() {
        for ok in ["C:\\a b\\(x86) [R&D] #1", "D:\\a;b,c{d}$e", "C:\\Users\\Zo\u{eb}"] {
            assert_eq!(trouble(Path::new(ok)), None);
        }
        for bad in ["C:\\Users\\O'Brien", "C:\\100%", "C:\\\u{65e5}\u{672c}\u{141}"] {
            if cfg!(windows) || !bad.contains('\u{141}') {
                assert!(trouble(Path::new(bad)).is_some(), "{bad}");
            }
        }
    }

    #[test]
    fn a_folder_of_its_own_in_the_one_picked() {
        let d = dir("pick");
        assert_eq!(own_inside(&d, "sc-cfd"), d.join("sc-cfd"));
        assert_eq!(own_inside(&d.join("SC-CFD"), "sc-cfd"), d.join("SC-CFD"));
        can_write(&d.join("sc-cfd")).unwrap();
        assert!(!d.join("sc-cfd").exists());
        std::fs::write(d.join("file"), b"").unwrap();
        assert!(can_write(&d.join("file").join("sc-cfd")).is_err());
    }
}
