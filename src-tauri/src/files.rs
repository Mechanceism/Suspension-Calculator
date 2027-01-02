//! The project's files (round 35, T2): open, save, the recent ones, and exports.
//!
//! The page can't name any file it likes: a project is read or written only if it was picked in a window of this app
//! (now or before: the recent ones) or lies in the projects folder, and only as `.json`. (The console can run scripts, an
//! AI's too when allowed: they get no more than the menus have.)

use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, State, WebviewWindow};

const EXT: &str = ".susp.json";
const KEPT: usize = 30;

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct Recent {
    path: PathBuf,
    used: u64,
}

#[derive(Default)]
pub struct Files {
    recent: Mutex<Option<Vec<Recent>>>,
}

#[derive(Serialize)]
pub struct Listed {
    path: PathBuf,
    name: String,
    /// When the file was last written, and when the app last opened or saved it (ms since 1970).
    saved: u64,
    used: u64,
}

#[derive(Serialize)]
pub struct Opened {
    path: PathBuf,
    name: String,
    text: String,
}

fn ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn said<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// A project's name: its file's, without the ending.
fn name_of(path: &Path) -> String {
    let f = path.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let low = f.to_lowercase();
    for end in [EXT, ".json"] {
        if low.ends_with(end) {
            return f.get(..f.len() - end.len()).unwrap_or(&f).to_string();
        }
    }
    f
}

/// A name Windows takes as a file's.
pub fn safe_name(name: &str) -> String {
    let s: String = name.chars().map(|c| if c.is_control() || r#"\/:*?"<>|"#.contains(c) { '_' } else { c }).collect();
    let s = s.trim().trim_end_matches(['.', ' ']).to_string();
    let stem = s.split('.').next().unwrap_or("").to_uppercase();
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.ends_with(|c: char| c.is_ascii_digit()));
    match (s.is_empty(), device) {
        (true, _) => "Untitled".into(),
        (_, true) => format!("_{s}"),
        _ => s,
    }
}

/// Written beside it first, then put in its place: a crash or a full disk leaves the old file whole.
fn write_whole(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut part = path.as_os_str().to_owned();
    part.push(".part");
    let part = PathBuf::from(part);
    let done = fs::write(&part, bytes).and_then(|_| {
        // (A virus scanner or a sync program may hold the old file for a moment.)
        let mut last = Ok(());
        for wait in [0u64, 50, 150, 400, 900] {
            std::thread::sleep(std::time::Duration::from_millis(wait));
            last = fs::rename(&part, path);
            if last.is_ok() {
                break;
            }
        }
        last
    });
    if done.is_err() {
        let _ = fs::remove_file(&part);
    }
    done
}

/// The data folder (round 47, B2: Documents\Suspension Calculator unless moved; data.rs).
pub fn projects_dir(app: &AppHandle) -> Result<PathBuf, String> {
    crate::data::root(app)
}

impl Files {
    fn file(app: &AppHandle) -> Result<PathBuf, String> {
        Ok(app.path().app_data_dir().map_err(said)?.join("recent.json"))
    }

    fn with<T>(&self, app: &AppHandle, f: impl FnOnce(&mut Vec<Recent>) -> T) -> Result<T, String> {
        let mut held = self.recent.lock().map_err(said)?;
        if held.is_none() {
            let kept = fs::read_to_string(Self::file(app)?).ok().and_then(|t| serde_json::from_str(&t).ok());
            *held = Some(kept.unwrap_or_default());
        }
        let list = held.as_mut().expect("just filled");
        let before = list.clone();
        let out = f(list);
        if *list != before {
            let file = Self::file(app)?;
            fs::create_dir_all(file.parent().expect("a file in a folder")).map_err(said)?;
            write_whole(&file, serde_json::to_string(list).map_err(said)?.as_bytes()).map_err(said)?;
        }
        Ok(out)
    }

    /// Round 47, B2: the data folder moved: the recent files that were in it, where they are now.
    pub fn data_moved(&self, app: &AppHandle, from: &Path, to: &Path) -> Result<(), String> {
        self.with(app, |list| {
            for r in list.iter_mut() {
                if let Some(p) = crate::data::rebased(&r.path, from, to) {
                    r.path = p;
                }
            }
        })
    }

    fn used(&self, app: &AppHandle, path: &Path) -> Result<(), String> {
        self.with(app, |list| {
            list.retain(|r| r.path != path);
            list.insert(0, Recent { path: path.to_path_buf(), used: ms(SystemTime::now()) });
            list.truncate(KEPT);
        })
    }

    /// May the page have this file (see the top)?
    fn allowed(&self, app: &AppHandle, path: &Path) -> Result<(), String> {
        let json = path.to_string_lossy().to_lowercase().ends_with(".json");
        let known = self.with(app, |list| list.iter().any(|r| r.path == path))?;
        let ours = path.parent() == Some(projects_dir(app)?.as_path());
        if json && (known || ours) {
            Ok(())
        } else {
            Err(format!("{} wasn't picked in this app.", path.display()))
        }
    }
}

fn read(path: &Path) -> Result<Opened, String> {
    let text = fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(Opened { path: path.to_path_buf(), name: name_of(path), text })
}

/// The projects: the recent ones that are still there, then the others in the projects folder.
#[tauri::command]
pub fn projects_list(app: AppHandle, files: State<'_, Files>) -> Result<Vec<Listed>, String> {
    let mut paths = files.with(&app, |l| l.clone())?;
    for f in fs::read_dir(projects_dir(&app)?).into_iter().flatten().flatten() {
        let p = f.path();
        if p.to_string_lossy().to_lowercase().ends_with(EXT) && !paths.iter().any(|r| r.path == p) {
            paths.push(Recent { path: p, used: 0 });
        }
    }
    let list = paths.into_iter().filter_map(|r| {
        let m = fs::metadata(&r.path).ok().filter(|m| m.is_file())?;
        Some(Listed { name: name_of(&r.path), saved: m.modified().map(ms).unwrap_or(0), used: r.used, path: r.path })
    });
    Ok(list.collect())
}

#[tauri::command]
pub async fn project_open(app: AppHandle, window: WebviewWindow, files: State<'_, Files>) -> Result<Option<Opened>, String> {
    let mut d = rfd::AsyncFileDialog::new().set_parent(&window).set_title("Open a project").add_filter("Suspension Calculator project", &["json"]);
    let dir = projects_dir(&app)?;
    if dir.is_dir() {
        d = d.set_directory(dir);
    }
    let Some(f) = d.pick_file().await else { return Ok(None) };
    let o = read(f.path())?;
    files.used(&app, f.path())?;
    Ok(Some(o))
}

#[tauri::command]
pub fn project_read(app: AppHandle, files: State<'_, Files>, path: PathBuf) -> Result<Opened, String> {
    files.allowed(&app, &path)?;
    let o = read(&path)?;
    files.used(&app, &path)?;
    Ok(o)
}

#[tauri::command]
pub fn project_write(app: AppHandle, files: State<'_, Files>, path: PathBuf, text: String) -> Result<(), String> {
    files.allowed(&app, &path)?;
    write_whole(&path, text.as_bytes()).map_err(|e| format!("{}: {e}", path.display()))?;
    files.used(&app, &path)
}

/// *Save as*: a window to say where (the projects folder first); nothing when it's cancelled.
#[tauri::command]
pub async fn project_save_as(app: AppHandle, window: WebviewWindow, files: State<'_, Files>, name: String, beside: Option<PathBuf>) -> Result<Option<Opened>, String> {
    let dir = match beside.as_deref().and_then(Path::parent) {
        Some(d) if d.is_dir() => d.to_path_buf(),
        _ => {
            let d = projects_dir(&app)?;
            fs::create_dir_all(&d).map_err(said)?;
            d
        }
    };
    let picked = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("Save the project as")
        .set_directory(dir)
        .set_file_name(format!("{}{EXT}", safe_name(&name)))
        .add_filter("Suspension Calculator project", &["susp.json", "json"])
        .save_file()
        .await;
    let Some(f) = picked else { return Ok(None) };
    let mut path = f.path().to_path_buf();
    // (A name typed without the ending: Windows gives it only `.json`. A `.json` that's there already was picked as it is.)
    if !path.to_string_lossy().to_lowercase().ends_with(EXT) && !path.exists() {
        path = with_ending(&path);
        // (The window asked about the name without the ending: this one could be another project.)
        if path.exists() {
            return Err(format!("{} already exists: pick it to replace it, or give another name.", path.display()));
        }
    }
    files.used(&app, &path)?; // (picked: the page may write it)
    Ok(Some(Opened { name: name_of(&path), path, text: String::new() }))
}

/// The path with a project's whole ending (`two` and `two.json` → `two.susp.json`).
fn with_ending(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    let stem = if s.to_lowercase().ends_with(".json") { &s[..s.len() - 5] } else { &s[..] };
    PathBuf::from(format!("{stem}{EXT}"))
}

/// Saved by its name in the projects folder (the console's `file save`, projects brought over from the browser).
/// An existing one is replaced only with `replace`; without, a free name is found.
#[tauri::command]
pub fn project_save_named(app: AppHandle, files: State<'_, Files>, name: String, text: String, replace: bool) -> Result<Opened, String> {
    let dir = projects_dir(&app)?;
    fs::create_dir_all(&dir).map_err(said)?;
    let base = safe_name(&name);
    let path = if replace { dir.join(format!("{base}{EXT}")) } else { free(&dir, &base, EXT, text.as_bytes()) };
    write_whole(&path, text.as_bytes()).map_err(|e| format!("{}: {e}", path.display()))?;
    files.used(&app, &path)?;
    Ok(Opened { name: name_of(&path), path, text: String::new() })
}

/// `base` + `ext`, or with (2), (3)… when that is taken by something else.
fn free(dir: &Path, base: &str, ext: &str, bytes: &[u8]) -> PathBuf {
    let mut path = dir.join(format!("{base}{ext}"));
    let mut n = 2;
    while path.exists() && fs::read(&path).map(|b| b != bytes).unwrap_or(true) {
        path = dir.join(format!("{base} ({n}){ext}"));
        n += 1;
    }
    path
}

/// Off the recent list (the file stays).
#[tauri::command]
pub fn project_forget(app: AppHandle, files: State<'_, Files>, path: PathBuf) -> Result<(), String> {
    files.with(&app, |l| l.retain(|r| r.path != path))
}

/// A snapshot, kept in its folder without asking.
#[tauri::command]
pub fn snapshot_save(app: AppHandle, name: String, text: String) -> Result<PathBuf, String> {
    let dir = projects_dir(&app)?.join("Snapshots");
    fs::create_dir_all(&dir).map_err(said)?;
    let base = safe_name(name.strip_suffix(EXT).unwrap_or(&name));
    let path = free(&dir, &base, EXT, text.as_bytes());
    write_whole(&path, text.as_bytes()).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(path)
}

/// An export (its bytes the request's body, its name in a header): a window to say where; null when it's cancelled.
#[tauri::command]
pub async fn export_save(window: WebviewWindow, request: tauri::ipc::Request<'_>) -> Result<Option<PathBuf>, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("No bytes to save.".into()) };
    let name = request.headers().get("name").and_then(|v| v.to_str().ok()).map(unescape).unwrap_or_default();
    let name = safe_name(&name);
    let mut d = rfd::AsyncFileDialog::new().set_parent(&window).set_title("Export").set_file_name(&name);
    if let Some(ext) = name.rsplit_once('.').map(|(_, e)| e.to_string()) {
        d = d.add_filter(format!("{} file", ext.to_uppercase()), &[ext]).add_filter("All files", &["*"]);
    }
    let Some(f) = d.save_file().await else { return Ok(None) };
    write_whole(f.path(), bytes).map_err(|e| format!("{}: {e}", f.path().display()))?;
    Ok(Some(f.path().to_path_buf()))
}

/// `encodeURIComponent` undone (a header holds plain characters only).
fn unescape(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = (b[i] == b'%').then(|| b.get(i + 1..i + 3)).flatten().and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
        match hex {
            Some(v) => {
                out.push(v);
                i += 3;
            }
            None => {
                out.push(b[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!(safe_name("My car: 2/3?"), "My car_ 2_3_");
        assert_eq!(safe_name("  ..  "), "Untitled");
        assert_eq!(safe_name("con"), "_con");
        assert_eq!(safe_name("COM1.susp"), "_COM1.susp");
        assert_eq!(safe_name("Ünï 5.0"), "Ünï 5.0");
        assert_eq!(name_of(Path::new("a/My car.susp.json")), "My car");
        assert_eq!(name_of(Path::new("a/My car.SUSP.JSON")), "My car");
        assert_eq!(name_of(Path::new("a/x.json")), "x");
        assert_eq!(unescape("a%20%C3%A9%zz"), "a é%zz");
        for typed in ["a/two", "a/two.json"] {
            assert_eq!(with_ending(Path::new(typed)), Path::new("a/two.susp.json"));
        }
    }

    #[test]
    fn whole_or_not_at_all() {
        let dir = std::env::temp_dir().join(format!("sc-files-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let p = dir.join("a.susp.json");
        write_whole(&p, b"1").unwrap();
        write_whole(&p, b"22").unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"22");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1); // (nothing left beside it)
        assert_eq!(free(&dir, "a", EXT, b"22"), p); // (the same project again: the same file)
        assert_eq!(free(&dir, "a", EXT, b"3"), dir.join("a (2).susp.json"));
        fs::remove_dir_all(&dir).unwrap();
    }
}
