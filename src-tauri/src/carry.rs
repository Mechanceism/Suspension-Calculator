//! Bringing over what the browser version keeps (round 35, T2): its projects, settings and preferences.
//!
//! A browser gives a page's storage only to that page's own address. So for a few minutes this app answers at the browser
//! version's address (http://localhost:5173) with a page that sends what is kept there back, once, to this app only: the
//! request must be for that address and carry the page's own random key.

use std::{
    io::{Read, Write},
    net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};
use tauri_plugin_opener::OpenerExt;

const PORT: u16 = 5173;
const WAIT: Duration = Duration::from_secs(300);
const MOST: usize = 64 << 20;
/// Counts up when a wait starts or is stopped: an older one then ends.
static TURN: AtomicU64 = AtomicU64::new(0);

const PAGE: &str = r#"<!doctype html><html lang="en"><meta charset="utf-8"><title>Suspension Calculator</title>
<style>body{font:16px/1.5 system-ui,sans-serif;background:#14171c;color:#dfe4ea;max-width:34em;margin:18vh auto;padding:0 1em}h1{font-size:1.3em}</style>
<h1>Suspension Calculator</h1><p id="t">Sending what this browser keeps to the desktop app…</p>
<script>
const say = (t) => { document.getElementById('t').textContent = t; };
(async () => {
  const kept = {};
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/^susp/.test(k)) kept[k] = localStorage.getItem(k); }
  if (!Object.keys(kept).length) { say('This browser keeps nothing of the Suspension Calculator. If you used it in another browser, open this address there: ' + location.origin); return; }
  const r = await fetch('/__KEY__', { method: 'POST', body: JSON.stringify(kept) });
  say(r.ok ? 'Done: the desktop app has your projects and settings. You can close this tab.' : 'The desktop app did not take it. Try again from its File menu.');
})().catch(() => say('The desktop app is not answering. Try again from its File menu.'));
</script></html>"#;

struct Asked {
    method: String,
    path: String,
    host: String,
    body: Vec<u8>,
}

fn ask(s: &mut TcpStream) -> Option<Asked> {
    s.set_nonblocking(false).ok()?;
    s.set_read_timeout(Some(Duration::from_secs(10))).ok()?;
    let mut data = Vec::new();
    let mut buf = [0u8; 16384];
    let end = loop {
        if let Some(i) = data.windows(4).position(|w| w == b"\r\n\r\n") {
            break i;
        }
        if data.len() > 65536 {
            return None;
        }
        match s.read(&mut buf).ok()? {
            0 => return None,
            n => data.extend_from_slice(&buf[..n]),
        }
    };
    let head = String::from_utf8_lossy(&data[..end]).into_owned();
    let mut lines = head.split("\r\n");
    let mut first = lines.next()?.split(' ');
    let (method, path) = (first.next()?.to_string(), first.next()?.to_string());
    let field = |name: &str| head.split("\r\n").skip(1).filter_map(|l| l.split_once(':')).find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.trim().to_string());
    let len = field("content-length").and_then(|v| v.parse::<usize>().ok()).unwrap_or(0);
    if len > MOST {
        return None;
    }
    let mut body = data[end + 4..].to_vec();
    while body.len() < len {
        match s.read(&mut buf).ok()? {
            0 => return None,
            n => body.extend_from_slice(&buf[..n]),
        }
    }
    body.truncate(len);
    Some(Asked { method, path, host: field("host").unwrap_or_default(), body })
}

fn answer(s: &mut TcpStream, code: &str, kind: &str, text: &str) {
    let _ = write!(s, "HTTP/1.1 {code}\r\nContent-Type: {kind}; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{text}", text.len());
    let _ = s.flush();
}

/// Answers until the browser has sent what it keeps: that text. None: stopped, or nothing came in time.
fn serve(listeners: &[TcpListener], key: &str, turn: u64, wait: Duration) -> Option<String> {
    let host = format!("localhost:{}", listeners[0].local_addr().ok()?.port());
    let until = Instant::now() + wait;
    while Instant::now() < until && TURN.load(Ordering::SeqCst) == turn {
        let mut idle = true;
        for l in listeners {
            let Ok((mut s, from)) = l.accept() else { continue };
            idle = false;
            if !from.ip().is_loopback() {
                continue;
            }
            let Some(q) = ask(&mut s) else { continue };
            if !q.host.eq_ignore_ascii_case(&host) {
                answer(&mut s, "403 Forbidden", "text/plain", "Not for this address.");
            } else if q.method == "POST" && q.path == format!("/{key}") {
                match String::from_utf8(q.body) {
                    Ok(t) if serde_json::from_str::<std::collections::HashMap<String, String>>(&t).is_ok() => {
                        answer(&mut s, "200 OK", "text/plain", "ok");
                        return Some(t);
                    }
                    _ => answer(&mut s, "400 Bad Request", "text/plain", "Not what was expected."),
                }
            } else if q.method == "GET" && !q.path.contains('.') {
                answer(&mut s, "200 OK", "text/html", &PAGE.replace("__KEY__", key));
            } else {
                answer(&mut s, "404 Not Found", "text/plain", "");
            }
        }
        if idle {
            std::thread::sleep(Duration::from_millis(40));
        }
    }
    None
}

/// The address on both of this computer's loopbacks (a browser may take either for "localhost").
fn listen(port: u16) -> Result<Vec<TcpListener>, String> {
    let mut out = Vec::new();
    for a in [SocketAddr::from((Ipv4Addr::LOCALHOST, port)), SocketAddr::from((Ipv6Addr::LOCALHOST, port))] {
        match TcpListener::bind(a) {
            Ok(l) => {
                l.set_nonblocking(true).map_err(|e| e.to_string())?;
                out.push(l);
            }
            Err(e) if a.is_ipv6() && e.kind() == std::io::ErrorKind::AddrNotAvailable => {}
            Err(_) => return Err(format!("The browser version is running (something answers on port {port}). Close its window (npm start or npm run dev), then try again.")),
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn carry_browser(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let listeners = listen(PORT)?;
    let mut raw = [0u8; 16];
    getrandom::fill(&mut raw).map_err(|e| e.to_string())?;
    let key: String = raw.iter().map(|b| format!("{b:02x}")).collect();
    let turn = TURN.fetch_add(1, Ordering::SeqCst) + 1;
    app.opener().open_url(format!("http://localhost:{PORT}/"), None::<&str>).map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || serve(&listeners, &key, turn, WAIT)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn carry_stop() {
    TURN.fetch_add(1, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn talk(port: u16, text: &str) -> String {
        let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        s.write_all(text.as_bytes()).unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        out
    }

    /// The page in a real browser (run by hand: `cargo test in_a_browser -- --ignored --nocapture`, then open the address
    /// with something kept there).
    #[test]
    #[ignore]
    fn in_a_browser() {
        let got = serve(&listen(5199).unwrap(), "k3y", TURN.load(Ordering::SeqCst), Duration::from_secs(40));
        println!("GOT {got:?}");
        assert!(got.is_some());
    }

    #[test]
    fn only_the_page_with_its_key() {
        let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        l.set_nonblocking(true).unwrap();
        let port = l.local_addr().unwrap().port();
        let turn = TURN.load(Ordering::SeqCst);
        let t = std::thread::spawn(move || serve(&[l], "k3y", turn, Duration::from_secs(20)));
        let page = talk(port, &format!("GET / HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n"));
        assert!(page.starts_with("HTTP/1.1 200") && page.contains("/k3y"));
        // Another site's name for this computer, a wrong key, not the storage's shape: refused, and still waiting.
        assert!(talk(port, &format!("GET / HTTP/1.1\r\nHost: evil.example:{port}\r\n\r\n")).starts_with("HTTP/1.1 403"));
        assert!(talk(port, &format!("POST /no HTTP/1.1\r\nHost: localhost:{port}\r\nContent-Length: 2\r\n\r\n{{}}")).starts_with("HTTP/1.1 404"));
        assert!(talk(port, &format!("POST /k3y HTTP/1.1\r\nHost: localhost:{port}\r\nContent-Length: 2\r\n\r\n[]")).starts_with("HTTP/1.1 400"));
        let kept = r#"{"susp.units":"é"}"#;
        assert!(talk(port, &format!("POST /k3y HTTP/1.1\r\nHost: localhost:{port}\r\nContent-Length: {}\r\n\r\n{kept}", kept.len())).starts_with("HTTP/1.1 200"));
        assert_eq!(t.join().unwrap().as_deref(), Some(kept));
    }
}
