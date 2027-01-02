//! Round 42, G10: the design library's folder (the user: "a separate saved folder in case the program gets uninstalled and
//! have a setting in the app for leaving this folder if uninstalled … On first use the program would prompt the user for a
//! destination and if it should be left alone if uninstalled").
//!
//! The page keeps the library in its window's storage and writes each batch of drives here too, as a file of its own
//! (`designs-….susplib`, compressed by the page): when the window's storage is empty (after a reinstall), the page reads
//! them back. Kept if the app is uninstalled: a folder of the user's (Documents\Suspension Calculator\Library, or one they
//! pick); not: the app's own data folder, which the uninstaller takes away with the app's data. Only files named as the
//! library's are read or written, and only in its folder.

use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, WebviewWindow};

#[derive(Serialize, Deserialize, Default, Clone)]
struct Setting {
    folder: Option<PathBuf>,
    keep: bool,
}

#[derive(Serialize)]
pub struct LibraryFolder {
    /// The folder in use (none: not asked yet).
    folder: Option<PathBuf>,
    keep: bool,
    /// The folders offered: kept (in Documents) and with the app.
    kept: PathBuf,
    with_app: PathBuf,
    /// Its library files and their bytes.
    files: usize,
    bytes: u64,
}

fn setting_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("library.json"))
}
fn with_app(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("Library"))
}
/// Round 47, B2: in the data folder (data.rs).
fn kept_folder(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::data::root(app)?.join("Library"))
}
/// Round 47, B2: the data folder moved or another used: a library folder that was in it follows.
pub fn data_moved(app: &AppHandle, from: &Path, to: &Path) {
    let s = setting(app);
    let Some(folder) = s.folder.as_deref().and_then(|f| crate::data::rebased(f, from, to)) else { return };
    if let Ok(f) = setting_file(app) {
        if let Ok(t) = serde_json::to_vec_pretty(&Setting { folder: Some(folder), keep: s.keep }) {
            let _ = fs::write(f, t);
        }
    }
}
fn setting(app: &AppHandle) -> Setting {
    setting_file(app).ok().and_then(|f| fs::read(f).ok()).and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default()
}
/// A library file's name: `designs-` then letters, digits and dashes, `.susplib`.
fn is_library_file(name: &str) -> bool {
    name.strip_prefix("designs-").and_then(|r| r.strip_suffix(".susplib")).is_some_and(|m| !m.is_empty() && m.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
}
fn library_files_in(dir: &Path) -> Vec<(String, u64)> {
    let mut out: Vec<(String, u64)> = fs::read_dir(dir)
        .map(|d| d.flatten().filter_map(|e| { let n = e.file_name().to_string_lossy().to_string(); is_library_file(&n).then(|| (n, e.metadata().map_or(0, |m| m.len()))) }).collect())
        .unwrap_or_default();
    out.sort();
    out
}
fn state(app: &AppHandle) -> Result<LibraryFolder, String> {
    let s = setting(app);
    let (files, bytes) = s.folder.as_deref().map_or((0, 0), |f| { let l = library_files_in(f); (l.len(), l.iter().map(|x| x.1).sum()) });
    Ok(LibraryFolder { folder: s.folder, keep: s.keep, kept: kept_folder(app)?, with_app: with_app(app)?, files, bytes })
}

/// Where the library is kept, and what is there.
#[tauri::command]
pub fn library_folder(app: AppHandle) -> Result<LibraryFolder, String> {
    state(&app)
}

/// Where to keep it: kept if the app is uninstalled (Documents\Suspension Calculator\Library, or, with `pick`, a folder
/// picked in Windows' window: a folder of its own is made in it) or with the app's data. A cancelled pick changes nothing.
#[tauri::command]
pub async fn library_set(app: AppHandle, window: WebviewWindow, keep: bool, pick: bool) -> Result<LibraryFolder, String> {
    let folder = if !keep {
        with_app(&app)?
    } else if pick {
        let mut d = rfd::AsyncFileDialog::new().set_parent(&window).set_title("Where to keep the design library");
        if let Some(p) = kept_folder(&app)?.ancestors().find(|p| p.is_dir()) {
            d = d.set_directory(p);
        }
        let Some(p) = d.pick_folder().await else { return state(&app) };
        let p = p.path().to_path_buf();
        if p.file_name().is_some_and(|n| n.eq_ignore_ascii_case("Library") || n.eq_ignore_ascii_case("Design library")) { p } else { p.join("Design library") }
    } else {
        kept_folder(&app)?
    };
    fs::create_dir_all(&folder).map_err(|e| format!("{} can't be made ({e}). Pick another folder.", folder.display()))?;
    let try_file = folder.join(".suspension-calculator-try");
    fs::write(&try_file, b"").and_then(|_| fs::remove_file(&try_file)).map_err(|e| format!("{} can't be written to ({e}). Pick another folder.", folder.display()))?;
    let f = setting_file(&app)?;
    if let Some(d) = f.parent() {
        fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    fs::write(&f, serde_json::to_vec_pretty(&Setting { folder: Some(folder), keep }).map_err(|e| e.to_string())?).map_err(|e| format!("{}: {e}", f.display()))?;
    state(&app)
}

/// A batch of drives (the request's body: a library file's bytes) written to the folder as a file of its own.
#[tauri::command]
pub fn library_write(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("No bytes to keep.".into()) };
    let Some(dir) = setting(&app).folder else { return Err("The library has no folder yet.".into()) };
    fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
    let mut n = 0;
    let name = loop {
        let name = format!("designs-{ms}-{n}.susplib");
        if !dir.join(&name).exists() {
            break name;
        }
        n += 1;
    };
    let path = dir.join(&name);
    let part = dir.join(format!("{name}.part"));
    fs::write(&part, bytes).and_then(|_| fs::rename(&part, &path)).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(name)
}

/// The library files in the folder, oldest first.
#[tauri::command]
pub fn library_files(app: AppHandle) -> Result<Vec<String>, String> {
    Ok(setting(&app).folder.map_or_else(Vec::new, |f| library_files_in(&f).into_iter().map(|x| x.0).collect()))
}

/// One library file's bytes.
#[tauri::command]
pub fn library_file(app: AppHandle, name: String) -> Result<tauri::ipc::Response, String> {
    if !is_library_file(&name) {
        return Err("Not a library file.".into());
    }
    let Some(dir) = setting(&app).folder else { return Err("The library has no folder yet.".into()) };
    let p = dir.join(&name);
    fs::read(&p).map(tauri::ipc::Response::new).map_err(|e| format!("{}: {e}", p.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_library_files_are_read() {
        for ok in ["designs-1735689600000-0.susplib", "designs-a1.susplib"] {
            assert!(is_library_file(ok), "{ok}");
        }
        for bad in ["designs-.susplib", "designs-1/../x.susplib", "..\\designs-1.susplib", "project.susp.json", "designs-1.susplib.part", "designs-1 2.susplib"] {
            assert!(!is_library_file(bad), "{bad}");
        }
    }
}
