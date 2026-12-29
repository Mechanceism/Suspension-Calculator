//! Runs one of the app's calls natively from a file with its input: how long it takes, and what it answers (`--out file`).
//! With several files: each alone, then all at once on all cores.
use std::time::Instant;
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let name = args[0].clone();
    let out = args.iter().position(|a| a == "--out").map(|i| args[i + 1].clone());
    let files: Vec<String> = args[1..].iter().take_while(|a| *a != "--out").map(|f| std::fs::read_to_string(f).expect("reads the file")).collect();
    let mut alone = 0.0;
    for (i, f) in files.iter().enumerate() {
        let t = Instant::now(); let a = sim::api::call(&name, f); let ms = t.elapsed().as_secs_f64() * 1000.0; alone += ms;
        println!("{} {ms:.0} ms, {} bytes", args[1 + i], a.as_ref().map_or(0, |s| s.len()));
        match (a, &out) { (Ok(s), Some(o)) => std::fs::write(format!("{o}.{i}"), s).expect("writes the answer"), (Err(e), _) => println!("  {e}"), _ => {} }
    }
    if files.len() > 1 {
        let t = Instant::now();
        std::thread::scope(|s| for f in &files { s.spawn(|| sim::api::call(&name, f).is_ok()); });
        println!("one after the other {alone:.0} ms, all at once {:.0} ms", t.elapsed().as_secs_f64() * 1000.0);
    }
}
