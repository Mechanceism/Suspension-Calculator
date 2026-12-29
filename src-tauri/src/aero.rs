//! *Set up Aero* (round 35, T4; round 32's C13): starts the OpenFOAM runner (`src/app/cfd/runnerPy.ts`), which installs
//! OpenFOAM itself when asked. The runner is a Python program; the first time, Python's own portable package is fetched
//! from python.org (checked against its known SHA-256) into the app's folder. Nothing needs an administrator.
//! The page can't choose what runs: the runner's text is built into the app.

use serde::Serialize;
use std::{
    net::{Ipv4Addr, SocketAddr, TcpStream},
    path::PathBuf,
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
pub struct AeroState {
    /// This system can be set up from the app (Windows).
    can: bool,
    /// The runner can be started: its Python is there.
    ready: bool,
    /// OpenFOAM is installed in the app's folder.
    installed: bool,
}

fn answers() -> bool {
    TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, PORT)), Duration::from_millis(400)).is_ok()
}

/// The code of the runner that is running, from its folder (~/sc-cfd/runner.json).
fn kept_code() -> Option<String> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    let text = std::fs::read_to_string(PathBuf::from(home).join("sc-cfd").join("runner.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    Some(v.get("code")?.as_str()?.to_string())
}

#[cfg(windows)]
mod win {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::{fs, io::Read, os::windows::process::CommandExt, path::Path, process::Command, time::Instant};
    use tauri::{AppHandle, Emitter};

    const PYTHON_URL: &str = "https://www.python.org/ftp/python/3.13.12/python-3.13.12-embed-amd64.zip";
    const PYTHON_SHA256: &str = "76f238f606250c87c6beac75dccd35ee99070a13490555936abb6cb64ecce3d0";
    const PYTHON_BYTES: u64 = 10941233;
    const NO_WINDOW: u32 = 0x0800_0000;

    pub fn base() -> Option<PathBuf> {
        Some(PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("SuspensionCalculator"))
    }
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
        let base = base().ok_or("There is no folder for the app's data (LOCALAPPDATA).")?;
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
        c.arg("-I").arg(&file).args(["--app", "--code", &code]).current_dir(&base).creation_flags(NO_WINDOW);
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
        let base = win::base();
        let ready = base.as_deref().is_some_and(|b| win::python(b).is_file());
        let of = |e: std::fs::DirEntry| e.file_name().to_string_lossy().starts_with("OpenFOAM-");
        let installed = base.and_then(|b| std::fs::read_dir(b).ok()).is_some_and(|d| d.flatten().any(of));
        AeroState { can: true, ready, installed }
    }
    #[cfg(not(windows))]
    AeroState { can: false, ready: false, installed: false }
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
