//! A run that falls behind its plan is also driven on the smoothest line: alongside with cores to spare, else after.
//! The answer is the same whichever, and it says what it does. (The cars before slides and lifts were eased: with
//! those the lines keep to their plans.)
use sim::{jobs::Workers, live::*};
use std::sync::Mutex;

const EARLY: &str = "also driving the smoothest line alongside, in case the chosen one drives slower than planned";
const LATE: &str = "the chosen line is driving slower than planned: also driving the smoothest line alongside";
fn drive(args: &str, workers: usize) -> (String, Vec<Option<String>>) {
    let stages = Mutex::new(vec![]);
    let tell = |m: String| { let m: serde_json::Value = serde_json::from_str(&m).unwrap(); if m["type"] == "stage" { stages.lock().unwrap().push(m["text"].as_str().map(String::from)); } };
    let run = run("test", args, Default::default(), &Watcher { tell: &tell, now: &|| 0.0, workers: Workers(workers) }).expect("not stopped").expect("a run");
    (run, stages.into_inner().unwrap())
}
/// (One test: the lines being driven are counted over the whole app.)
#[test]
fn alongside_or_after() {
    let args = include_str!("data/two_lines_default.json");
    let (one, said) = drive(args, 1);
    assert!(one.contains("\"lineCheck\""));
    assert!(said.len() == 2 && said[0].as_ref().unwrap().starts_with("driving it again on the smoothest line (the chosen line drove ") && said[1].is_none(), "{said:?}");
    for (workers, first) in [(8, EARLY), (2, LATE)] {
        let (r, said) = drive(args, workers);
        assert!(r == one, "{workers} workers: another run");
        assert_eq!(said.len(), 3, "{said:?}");
        assert_eq!(said[0].as_deref(), Some(first));
        assert!(said[1].as_ref().unwrap().ends_with(": finishing the drive on the smoothest line…"));
        assert!(said[2].is_none());
    }
    // Behind early, then off course with no check due: the second drive is started and dropped.
    let args = include_str!("data/two_lines_fsae.json");
    let (one, said) = drive(args, 1);
    assert!(!one.contains("\"lineCheck\"") && said == [None], "{said:?}");
    for (workers, first) in [(8, EARLY), (2, LATE)] {
        let (r, said) = drive(args, workers);
        assert!(r == one, "{workers} workers: another run");
        assert_eq!(said, [Some(first.to_string()), None]);
    }
}
