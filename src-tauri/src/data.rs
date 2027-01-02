//! Round 47, B2: the data folder (the user: an update or an uninstall must never take the user's data; "allow in the app
//! for the user to choose the location … the option to move the folder for the user").
//!
//! One folder, `Documents\Suspension Calculator` unless the user picked another: the projects (as before, round 35), the
//! snapshots, the design library (`Library`) and the app-wide settings (`Settings\settings.json`). The uninstaller never
//! touches it: it isn't the app's own data folder. Only where it is (`data.json`) is kept with the app; if that is lost
//! the usual folder is used, and a folder moved elsewhere is found again with *Use another folder*.
//!
//! *Move to…* copies every file, checks each against the original byte for byte, switches over, and only then removes the
//! originals; if anything fails before the switch, the copies are taken away again and nothing changes.

use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Read},
    path::{Component, Path, PathBuf},
};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_opener::OpenerExt;

const NAME: &str = "Suspension Calculator";
const SETTINGS: &str = "settings.json";

#[derive(Serialize, Deserialize, Default)]
struct Pointer {
    folder: Option<PathBuf>,
}

#[derive(Serialize)]
pub struct DataFolder {
    /// The folder in use.
    folder: PathBuf,
    /// The usual one (Documents\Suspension Calculator).
    usual: PathBuf,
    /// Set by the user (or found in use): not asked again at the start.
    chosen: bool,
    exists: bool,
    projects: usize,
    library: usize,
    /// Every file's bytes.
    bytes: u64,
    settings: bool,
}

#[derive(Serialize)]
pub struct Moved {
    from: PathBuf,
    folder: PathBuf,
    files: usize,
    /// Originals that couldn't be removed (in use): left where they were, the copies are in use.
    left: usize,
}

fn said<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}
fn pointer_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(said)?.join("data.json"))
}
fn pointer(app: &AppHandle) -> Pointer {
    pointer_file(app).ok().and_then(|f| fs::read(f).ok()).and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default()
}
fn set_pointer(app: &AppHandle, folder: &Path) -> Result<(), String> {
    let f = pointer_file(app)?;
    fs::create_dir_all(f.parent().expect("a file in a folder")).map_err(said)?;
    fs::write(&f, serde_json::to_vec_pretty(&Pointer { folder: Some(folder.to_path_buf()) }).map_err(said)?).map_err(|e| format!("{}: {e}", f.display()))
}
/// The usual folder; the development build's is its own (`… (dev)`), so trying the app never writes into the user's.
pub fn usual(app: &AppHandle) -> Result<PathBuf, String> {
    let dev = app.config().identifier.ends_with(".dev");
    Ok(app.path().document_dir().map_err(said)?.join(if dev { format!("{NAME} (dev)") } else { NAME.to_string() }))
}
/// The data folder: the one picked, else the usual one.
pub fn root(app: &AppHandle) -> Result<PathBuf, String> {
    match pointer(app).folder {
        Some(f) => Ok(f),
        None => usual(app),
    }
}

/// Every file under `dir` (not following links), as paths relative to it, sorted.
fn files_under(dir: &Path) -> io::Result<Vec<PathBuf>> {
    let mut out = Vec::new();
    let mut todo = vec![PathBuf::new()];
    while let Some(rel) = todo.pop() {
        for e in fs::read_dir(dir.join(&rel))? {
            let e = e?;
            let t = e.file_type()?;
            let r = rel.join(e.file_name());
            if t.is_dir() {
                todo.push(r);
            } else if t.is_file() {
                out.push(r);
            }
        }
    }
    out.sort();
    Ok(out)
}
fn lower_parts(p: &Path) -> Vec<String> {
    p.components().filter(|c| !matches!(c, Component::CurDir)).map(|c| c.as_os_str().to_string_lossy().to_lowercase()).collect()
}
/// `a` is `b` or inside it (Windows' names: case ignored).
fn within(a: &Path, b: &Path) -> bool {
    let (a, b) = (lower_parts(a), lower_parts(b));
    a.len() >= b.len() && a[..b.len()] == b[..]
}
/// The folder made in the one picked (unless it is already named so).
fn target_in(picked: &Path) -> PathBuf {
    if picked.file_name().is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(NAME)) { picked.to_path_buf() } else { picked.join(NAME) }
}
/// What a folder picked for *Use another folder* means: a data folder in it (`Suspension Calculator`), the folder itself
/// when it is one (it has projects, a library or settings), else a new data folder made in it.
fn chosen_in(picked: &Path) -> PathBuf {
    if picked.join(NAME).is_dir() {
        return picked.join(NAME);
    }
    let ours = picked.join("Library").is_dir()
        || picked.join("Settings").join(SETTINGS).is_file()
        || fs::read_dir(picked).map_or(false, |d| d.flatten().any(|e| e.file_name().to_string_lossy().to_lowercase().ends_with(".susp.json")));
    if ours { picked.to_path_buf() } else { target_in(picked) }
}
fn same_bytes(a: &Path, b: &Path) -> io::Result<bool> {
    let (mut fa, mut fb) = (fs::File::open(a)?, fs::File::open(b)?);
    if fa.metadata()?.len() != fb.metadata()?.len() {
        return Ok(false);
    }
    let (mut ba, mut bb) = (vec![0u8; 1 << 20], vec![0u8; 1 << 20]);
    loop {
        let n = fa.read(&mut ba)?;
        if n == 0 {
            return Ok(true);
        }
        fb.read_exact(&mut bb[..n])?;
        if ba[..n] != bb[..n] {
            return Ok(false);
        }
    }
}
fn writable(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("{} can't be made ({e}). Pick another folder.", dir.display()))?;
    let t = dir.join(".suspension-calculator-try");
    fs::write(&t, b"").and_then(|_| fs::remove_file(&t)).map_err(|e| format!("{} can't be written to ({e}). Pick another folder.", dir.display()))
}

/// The copy, checked: every file of `from` to `to` (which must be new or empty), each compared byte for byte. On any
/// failure the copies are taken away (and `to` if it was made here) and `from` is untouched.
pub fn copy_checked(from: &Path, to: &Path) -> Result<Vec<PathBuf>, String> {
    if lower_parts(to) == lower_parts(from) {
        return Err(format!("The data folder is in {} already.", to.display()));
    }
    if within(to, from) {
        return Err(format!("{} is inside the data folder. Pick a folder outside it.", to.display()));
    }
    if within(from, to) {
        return Err(format!("The data folder is inside {}. Pick another folder.", to.display()));
    }
    let made = !to.exists();
    if !made && fs::read_dir(to).map_err(said)?.next().is_some() {
        return Err(format!("{} has files in it already. To use what is there, choose Use another folder instead.", to.display()));
    }
    let files = if from.exists() { files_under(from).map_err(|e| format!("{}: {e}", from.display()))? } else { Vec::new() };
    let undo = |e: String| {
        for r in &files {
            let _ = fs::remove_file(to.join(r));
        }
        remove_empty_dirs(to, made);
        e
    };
    writable(to)?;
    for r in &files {
        let (a, b) = (from.join(r), to.join(r));
        if let Some(d) = b.parent() {
            fs::create_dir_all(d).map_err(|e| undo(format!("{}: {e}", d.display())))?;
        }
        fs::copy(&a, &b).map_err(|e| undo(format!("{} couldn't be copied: {e}", a.display())))?;
        match same_bytes(&a, &b) {
            Ok(true) => {}
            Ok(false) => return Err(undo(format!("The copy of {} isn't the same as the original. Nothing was moved.", a.display()))),
            Err(e) => return Err(undo(format!("{} couldn't be checked: {e}", b.display()))),
        }
    }
    Ok(files)
}
/// Empty folders under `dir` removed, the deepest first (and `dir` itself when `itself`).
fn remove_empty_dirs(dir: &Path, itself: bool) {
    let mut dirs = Vec::new();
    let mut todo = vec![dir.to_path_buf()];
    while let Some(d) = todo.pop() {
        if let Ok(rd) = fs::read_dir(&d) {
            for e in rd.flatten() {
                if e.file_type().is_ok_and(|t| t.is_dir()) {
                    todo.push(e.path());
                    dirs.push(e.path());
                }
            }
        }
    }
    dirs.sort_by_key(|d| std::cmp::Reverse(d.components().count()));
    for d in dirs {
        let _ = fs::remove_dir(d);
    }
    if itself {
        let _ = fs::remove_dir(dir);
    }
}
/// The originals removed once the copies are in use; returns how many couldn't be (left where they were).
pub fn remove_moved(from: &Path, files: &[PathBuf]) -> usize {
    let left = files.iter().filter(|r| fs::remove_file(from.join(r)).is_err()).count();
    remove_empty_dirs(from, true);
    left
}
/// `p` with `from` at its start replaced by `to` (None: not inside `from`).
pub fn rebased(p: &Path, from: &Path, to: &Path) -> Option<PathBuf> {
    if !within(p, from) {
        return None;
    }
    let rest: PathBuf = p.components().skip(from.components().count()).collect();
    Some(to.join(rest))
}

fn state(app: &AppHandle) -> Result<DataFolder, String> {
    let folder = root(app)?;
    let list = if folder.exists() { files_under(&folder).unwrap_or_default() } else { Vec::new() };
    let low = |r: &PathBuf| r.to_string_lossy().to_lowercase();
    let projects = list.iter().filter(|r| r.components().count() == 1 && low(r).ends_with(".json")).count();
    let library = list.iter().filter(|r| r.starts_with("Library") && low(r).ends_with(".susplib")).count();
    let bytes = list.iter().map(|r| fs::metadata(folder.join(r)).map_or(0, |m| m.len())).sum();
    Ok(DataFolder {
        settings: folder.join("Settings").join(SETTINGS).is_file(),
        chosen: pointer(app).folder.is_some(),
        exists: folder.is_dir(),
        usual: usual(app)?,
        folder,
        projects,
        library,
        bytes,
    })
}

/// Where the data folder is, and what is in it.
#[tauri::command]
pub fn data_folder(app: AppHandle) -> Result<DataFolder, String> {
    state(&app)
}

/// Use a folder as it is (nothing copied): the usual one, or (`pick`) one picked in Windows' window, such as a data
/// folder moved before or one on another drive (`chosen_in`). A cancelled pick changes nothing.
#[tauri::command]
pub async fn data_use(app: AppHandle, window: WebviewWindow, pick: bool) -> Result<DataFolder, String> {
    let from = root(&app)?;
    let to = if pick {
        let mut d = rfd::AsyncFileDialog::new().set_parent(&window).set_title("Use the data folder in…");
        if let Some(p) = from.ancestors().find(|p| p.is_dir()) {
            d = d.set_directory(p);
        }
        let Some(p) = d.pick_folder().await else { return state(&app) };
        chosen_in(p.path())
    } else {
        usual(&app)?
    };
    writable(&to)?;
    set_pointer(&app, &to)?;
    crate::library::data_moved(&app, &from, &to);
    state(&app)
}

/// Move it: pick where, copy and check every file, switch over, then remove the originals.
#[tauri::command]
pub async fn data_move(app: AppHandle, window: WebviewWindow, files: State<'_, crate::files::Files>) -> Result<Option<Moved>, String> {
    let from = root(&app)?;
    let mut d = rfd::AsyncFileDialog::new().set_parent(&window).set_title("Move the data folder to…");
    if let Some(p) = from.parent().filter(|p| p.is_dir()) {
        d = d.set_directory(p);
    }
    let Some(p) = d.pick_folder().await else { return Ok(None) };
    let to = target_in(p.path());
    let (f, t) = (from.clone(), to.clone());
    let copied = tauri::async_runtime::spawn_blocking(move || copy_checked(&f, &t)).await.map_err(said)??;
    set_pointer(&app, &to)?;
    crate::library::data_moved(&app, &from, &to);
    files.data_moved(&app, &from, &to)?;
    let (f, c) = (from.clone(), copied.clone());
    let left = tauri::async_runtime::spawn_blocking(move || remove_moved(&f, &c)).await.map_err(said)?;
    Ok(Some(Moved { from, folder: to, files: copied.len(), left }))
}

/// The data folder in Windows' file window.
#[tauri::command]
pub fn data_open(app: AppHandle) -> Result<(), String> {
    let f = root(&app)?;
    fs::create_dir_all(&f).map_err(|e| format!("{}: {e}", f.display()))?;
    app.opener().open_path(f.to_string_lossy(), None::<&str>).map_err(said)
}

/// The app-wide settings kept in the data folder (none yet: null).
#[tauri::command]
pub fn settings_read(app: AppHandle) -> Result<Option<String>, String> {
    let f = root(&app)?.join("Settings").join(SETTINGS);
    match fs::read_to_string(&f) {
        Ok(t) => Ok(Some(t)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{}: {e}", f.display())),
    }
}

/// The app-wide settings written to the data folder (whole or not at all).
#[tauri::command]
pub fn settings_write(app: AppHandle, text: String) -> Result<(), String> {
    serde_json::from_str::<serde_json::Value>(&text).map_err(|e| format!("Not settings: {e}"))?;
    let dir = root(&app)?.join("Settings");
    fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let (f, part) = (dir.join(SETTINGS), dir.join(format!("{SETTINGS}.part")));
    fs::write(&part, text.as_bytes()).and_then(|_| fs::rename(&part, &f)).map_err(|e| format!("{}: {e}", f.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sc-data-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        d
    }
    fn put(dir: &Path, rel: &str, text: &str) {
        let p = dir.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, text).unwrap();
    }

    #[test]
    fn a_move_copies_checks_then_removes() {
        let (base, from) = (temp("move"), temp("move").join("old").join(NAME));
        put(&from, "car.susp.json", "{}");
        put(&from, "Library/designs-1-0.susplib", "lib");
        put(&from, "Settings/settings.json", "{\"a\":\"1\"}");
        put(&from, "Snapshots/s.susp.json", "{}");
        let to = target_in(&base.join("new"));
        assert_eq!(to, base.join("new").join(NAME));
        let copied = copy_checked(&from, &to).unwrap();
        assert_eq!(copied.len(), 4);
        for r in &copied {
            assert!(same_bytes(&from.join(r), &to.join(r)).unwrap());
        }
        assert_eq!(remove_moved(&from, &copied), 0);
        assert!(!from.exists(), "the old folder is gone once empty");
        assert_eq!(fs::read_to_string(to.join("Settings").join(SETTINGS)).unwrap(), "{\"a\":\"1\"}");
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn a_move_refuses_a_folder_with_files_or_inside_itself() {
        let base = temp("refuse");
        let from = base.join(NAME);
        put(&from, "car.susp.json", "{}");
        let full = base.join("full");
        put(&full, "x.txt", "x");
        assert!(copy_checked(&from, &full).unwrap_err().contains("has files"));
        assert!(copy_checked(&from, &from.join("Sub")).unwrap_err().contains("inside the data folder"));
        assert!(copy_checked(&from, &base).unwrap_err().contains("is inside"));
        assert!(from.join("car.susp.json").is_file(), "nothing moved");
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn another_folder_is_found_or_made() {
        let base = temp("use");
        put(&base.join("a").join(NAME), "car.susp.json", "{}");
        assert_eq!(chosen_in(&base.join("a")), base.join("a").join(NAME));
        put(&base.join("moved"), "Library/designs-1-0.susplib", "lib");
        assert_eq!(chosen_in(&base.join("moved")), base.join("moved"));
        put(&base.join("synced"), "car.susp.json", "{}");
        assert_eq!(chosen_in(&base.join("synced")), base.join("synced"));
        fs::create_dir_all(base.join("drive")).unwrap();
        assert_eq!(chosen_in(&base.join("drive")), base.join("drive").join(NAME));
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn paths_follow_the_move() {
        let (from, to) = (PathBuf::from("C:/Users/a/Documents/Suspension Calculator"), PathBuf::from("D:/Data/Suspension Calculator"));
        assert_eq!(rebased(Path::new("C:/Users/a/documents/suspension calculator/Library"), &from, &to), Some(to.join("Library")));
        assert_eq!(rebased(Path::new("C:/Users/a/Desktop/car.susp.json"), &from, &to), None);
        assert!(within(Path::new("C:/A/B"), Path::new("c:/a")));
        assert!(!within(Path::new("C:/AB"), Path::new("C:/A")));
    }
}
