//! The simulation's long work, in the app itself on as many cores as asked (sim/src/live.rs).
use std::collections::HashMap;
use std::sync::{atomic::Ordering, Mutex};
use std::time::Instant;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

/// The work going on, by the page's number for it.
#[derive(Default)]
pub struct Jobs(Mutex<HashMap<u32, sim::live::Flag>>);
impl Jobs {
    fn all(&self) -> std::sync::MutexGuard<'_, HashMap<u32, sim::live::Flag>> { self.0.lock().unwrap_or_else(|e| e.into_inner()) }
}

/// Do a piece of work; its news and its answer go to `news` as JSON.
#[tauri::command]
pub async fn sim_start(id: u32, name: String, args: String, workers: usize, news: Channel<InvokeResponseBody>, jobs: State<'_, Jobs>) -> Result<(), String> {
    let stop = sim::live::Flag::default();
    jobs.all().insert(id, stop.clone());
    let done = tauri::async_runtime::spawn_blocking(move || {
        let from = Instant::now();
        let tell = |m: String| { let _ = news.send(InvokeResponseBody::Raw(m.into_bytes())); };
        let w = sim::live::Watcher { tell: &tell, now: &|| from.elapsed().as_secs_f64() * 1000.0, workers: sim::jobs::Workers(workers.max(1)) };
        match sim::live::run(&name, &args, stop, &w) {
            Some(Ok(r)) => tell(format!("{{\"type\":\"done\",\"result\":{r}}}")),
            Some(Err(message)) => tell(serde_json::json!({ "type": "error", "message": message }).to_string()),
            None => {}
        }
    }).await;
    jobs.all().remove(&id);
    done.map_err(|_| "The simulation failed: a fault in the program (the design and the test would help find it).".into())
}

#[tauri::command]
pub fn sim_stop(id: u32, jobs: State<'_, Jobs>) {
    if let Some(f) = jobs.all().get(&id) { f.store(true, Ordering::Relaxed); }
}
/// A page loaded again starts afresh: nothing from the one before goes on.
#[tauri::command]
pub fn sim_stop_all(jobs: State<'_, Jobs>) { for f in jobs.all().values() { f.store(true, Ordering::Relaxed); } }
