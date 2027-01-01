//! Round 43: the consistency sweeps' drives (scripts/consistency.ts makes them), done natively as the desktop app does
//! them, `at_once` at a time, each on one thread. One line out per drive: its id, the time it took, and what it gave
//! (the lap, passed, each segment's time and plan choices, the line kept, where it ended).
//!   cargo run --release --example sweep -- drives.jsonl 12 > results.jsonl
use std::io::BufRead;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let file = a.get(1).expect("the drives' file");
    let at_once: usize = a.get(2).and_then(|s| s.parse().ok()).unwrap_or(1).max(1);
    let f = std::io::BufReader::new(std::fs::File::open(file).expect("the drives' file"));
    let jobs: Vec<(String, String, String)> = f.lines().filter_map(|l| {
        let l = l.ok()?;
        let v: serde_json::Value = serde_json::from_str(&l).ok()?;
        Some((v["id"].as_str()?.to_string(), v["name"].as_str()?.to_string(), v["args"].as_str()?.to_string()))
    }).collect();
    let next = AtomicUsize::new(0);
    let outs = Mutex::new(vec![String::new(); jobs.len()]);
    let t = Instant::now();
    std::thread::scope(|sc| {
        for _ in 0..at_once {
            sc.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some((id, name, args)) = jobs.get(i) else { break };
                let from = Instant::now();
                let tell = |_m: String| {};
                let now = || from.elapsed().as_secs_f64() * 1000.0;
                let w = sim::live::Watcher { tell: &tell, now: &now, workers: sim::jobs::Workers(1) };
                let r = sim::live::run(name, args, Default::default(), &w);
                let ms = from.elapsed().as_secs_f64() * 1000.0;
                let o = match r {
                    Some(Ok(s)) => {
                        let v: serde_json::Value = serde_json::from_str(&s).unwrap_or_default();
                        let segs = v["segments"].as_array();
                        serde_json::json!({ "id": id, "ms": ms, "time": v["time"], "planned": v["plannedTime"], "passed": v["passed"], "severity": v["severity"],
                            "segs": segs.map(|a| a.iter().map(|g| g["time"].clone()).collect::<Vec<_>>()),
                            "plan": segs.map(|a| a.iter().map(|g| serde_json::json!({ "planned": g["plannedTime"], "approach": g["approach"], "variant": g["lineVariant"], "level": g["lineLevel"], "grip": g["gripTarget"], "pushFrom": g["pushFrom"], "quicker": g["drivenQuicker"], "capped": g["capped"] })).collect::<Vec<_>>()),
                            "line": v["lineCheck"], "ended": v["ended"], "error": v["error"] })
                    }
                    Some(Err(e)) => serde_json::json!({ "id": id, "ms": ms, "error": e }),
                    None => serde_json::json!({ "id": id, "ms": ms, "error": "stopped" }),
                };
                outs.lock().unwrap()[i] = o.to_string();
            });
        }
    });
    for o in outs.into_inner().unwrap() { println!("{o}"); }
    eprintln!("{} drives, {at_once} at once: {:.1} s", jobs.len(), t.elapsed().as_secs_f64());
}
