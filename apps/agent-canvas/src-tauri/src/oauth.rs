use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

const CALLBACK_EVENT: &str = "oauth-callback";
const CALLBACK_PATH: &str = "/callback";
const LISTEN_TIMEOUT: Duration = Duration::from_secs(300);

const DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Agents</title>\
<body style=\"font:14px system-ui;display:grid;place-items:center;height:100vh;margin:0;background:#0a0a0a;color:#e5e5e5\">\
<p>Signed in. You can close this tab.</p><script>setTimeout(()=>window.close(),800)</script>";

fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.flush();
}

/// Binds an ephemeral loopback port for the OAuth redirect (RFC 8252 §7.3)
/// and returns it. The first request to `/callback` is answered with a page,
/// re-emitted to the webview as `oauth-callback` with the full URL, and ends
/// the listener; anything else (a favicon probe) is refused and the wait goes
/// on. The thread gives up after five minutes so an abandoned sign-in does
/// not pin a port for the life of the process.
#[tauri::command]
pub fn oauth_listen(app: tauri::AppHandle) -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;

    std::thread::spawn(move || {
        let deadline = Instant::now() + LISTEN_TIMEOUT;
        while Instant::now() < deadline {
            let (mut stream, _) = match listener.accept() {
                Ok(accepted) => accepted,
                Err(e) if e.kind() == ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                }
                Err(_) => return,
            };
            let _ = stream.set_nonblocking(false);
            let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));

            let mut buf = [0u8; 8192];
            let read = stream.read(&mut buf).unwrap_or(0);
            let request = String::from_utf8_lossy(&buf[..read]);
            let target = request
                .lines()
                .next()
                .and_then(|line| line.split_whitespace().nth(1))
                .unwrap_or("/")
                .to_string();

            if !target.starts_with(CALLBACK_PATH) {
                respond(&mut stream, "404 Not Found", "");
                continue;
            }

            respond(&mut stream, "200 OK", DONE_PAGE);
            let _ = app.emit(CALLBACK_EVENT, format!("http://127.0.0.1:{port}{target}"));
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
            }
            return;
        }
    });

    Ok(port)
}
