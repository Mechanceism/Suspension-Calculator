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
                        let mut fails = Vec::new();
                        fails_in(&v, "", &mut fails);
                        fails.sort();
                        fails.dedup();
                        serde_json::json!({ "id": id, "ms": ms, "time": v["time"], "planned": v["plannedTime"], "passed": v["passed"], "severity": v["severity"],
                            "segs": segs.map(|a| a.iter().map(|g| g["time"].clone()).collect::<Vec<_>>()),
                            "plan": segs.map(|a| a.iter().map(|g| serde_json::json!({ "planned": g["plannedTime"], "approach": g["approach"], "variant": g["lineVariant"], "level": g["lineLevel"], "grip": g["gripTarget"], "pushFrom": g["pushFrom"], "quicker": g["drivenQuicker"], "capped": g["capped"], "wider": g["wider"], "corner": g["cornerSpeed"], "crest": g["crestKeep"] })).collect::<Vec<_>>()),
                            "line": v["lineCheck"], "ended": v["ended"], "error": v["error"],
                            // (What failed, by where it is in the run and its check: which one a design fails.)
                            "fails": fails })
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

/** Where in a run's result something is marked failed (its path, and its check or kind when it says one). */
fn fails_in(v: &serde_json::Value, path: &str, out: &mut Vec<String>) {
    match v {
        serde_json::Value::Object(m) => {
            if m.get("severity").and_then(|s| s.as_str()) == Some("fail") && !path.is_empty() {
                let what = m.get("check").or_else(|| m.get("kind")).and_then(|s| s.as_str()).unwrap_or("");
                let p: String = path.split('.').filter(|s| s.parse::<usize>().is_err()).collect::<Vec<_>>().join(".");
                out.push(format!("{p}:{what}"));
            }
            for (k, x) in m { if k != "frames" { fails_in(x, &format!("{path}.{k}"), out); } }
        }
        serde_json::Value::Array(a) => for (i, x) in a.iter().enumerate() { fails_in(x, &format!("{path}.{i}"), out); },
        _ => {}
    }
}
