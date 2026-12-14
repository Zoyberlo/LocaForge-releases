// LocaForge — native Tauri shell.
// It spawns the existing Node server (serve.mjs) as a child process and shows a native window pointed
// at it. No Tauri IPC is used: the page talks to the local server over HTTP exactly as it does in the
// browser build, so 100% of the app works unchanged.
//
// The port is NOT fixed: Windows can reserve 8731 (Hyper-V / WSL / Docker port ranges), so serve.mjs picks
// a port it can actually bind and announces it on stdout as `LF_PORT=<port>`; we load whatever it says.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader};
use std::net::TcpStream;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
#[cfg(windows)]
use std::os::windows::process::CommandExt;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

// Only used if serve.mjs never announces a port (e.g. it failed to start) — the window then shows the
// connection error at the usual address instead of hanging.
const DEFAULT_PORT: u16 = 8731;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;   // spawn the Node child with no console window

// Holds the Node child so we can stop it when the window closes.
struct Server(Mutex<Option<Child>>);

// App root (where serve.mjs lives). LOCAFORGE_APP_DIR overrides it so a release exe can run against the
// dev repo without bundling. Otherwise: dev = repo root; bundled = the exe's own folder.
fn app_base() -> PathBuf {
    if let Ok(d) = std::env::var("LOCAFORGE_APP_DIR") {
        if !d.is_empty() { return PathBuf::from(d); }
    }
    if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..")
    } else {
        std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf())).unwrap_or_else(|| PathBuf::from("."))
    }
}

/// `LF_PORT=18731` → Some(18731). serve.mjs prints this once it has bound a port, or found a running
/// instance of itself to reuse.
fn parse_port_line(line: &str) -> Option<u16> {
    line.trim().strip_prefix("LF_PORT=")?.parse().ok()
}

/// Spawn serve.mjs. Returns the child plus a channel that yields the port it announces.
fn spawn_server() -> (Option<Child>, Option<mpsc::Receiver<u16>>) {
    let base = app_base();
    let serve = base.join("serve.mjs");
    let bundled_node = base.join("runtime").join("node").join("node.exe");
    // Node to run serve.mjs: explicit LOCAFORGE_NODE → bundled portable Node → system `node` on PATH.
    let mut nodes: Vec<String> = Vec::new();
    if let Ok(n) = std::env::var("LOCAFORGE_NODE") { if !n.is_empty() { nodes.push(n); } }
    nodes.push(bundled_node.to_string_lossy().into_owned());
    nodes.push("node".to_string());
    for node in nodes {
        let mut cmd = Command::new(&node);
        cmd.arg(&serve)
            .env("LOCAFORGE_NO_OPEN", "1")   // don't let serve.mjs open an Edge window
            .env("LOCAFORGE_NO_WARM", "1")
            .stdout(Stdio::piped())          // to read the announced port (an inherited LOCAFORGE_PORT still applies)
            .current_dir(&base);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);   // hide the Node console window
        if let Ok(mut child) = cmd.spawn() {
            let port_rx = child.stdout.take().map(|out| {
                let (tx, rx) = mpsc::channel();
                std::thread::spawn(move || {
                    // Find the announced port, then KEEP draining stdout for the server's whole life: a pipe
                    // nobody reads eventually fills up and would block the server's writes.
                    let mut sent = false;
                    for chunk in BufReader::new(out).split(b'\n') {
                        let Ok(bytes) = chunk else { break };
                        if !sent {
                            if let Some(p) = parse_port_line(&String::from_utf8_lossy(&bytes)) {
                                let _ = tx.send(p);
                                sent = true;
                            }
                        }
                    }
                });
                rx
            });
            return (Some(child), port_rx);
        }
    }
    (None, None)
}

fn wait_for_port(port: u16, timeout: Duration) -> bool {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if TcpStream::connect(("127.0.0.1", port)).is_ok() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    false
}

fn kill_server(app: &tauri::AppHandle) {
    if let Some(server) = app.try_state::<Server>() {
        if let Some(child) = server.0.lock().unwrap().as_mut() {
            let _ = child.kill();
        }
    }
}

/// `s` as a JavaScript string literal: quotes, backslashes, control characters and the two line separators escaped.
fn js_str(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 2);
    o.push('"');
    for c in s.chars() {
        let n = c as u32;
        if c == '"' || c == '\\' {
            o.push('\\');
            o.push(c);
        } else if n < 0x20 || n == 0x2028 || n == 0x2029 {
            o.push_str(&format!("\\u{:04x}", n));
        } else {
            o.push(c);
        }
    }
    o.push('"');
    o
}

/// Files dragged onto the window → the page, as a `lf-drop` event with their FULL paths (`detail: {kind, paths}`, kind
/// enter / drop / leave). On Windows Tauri's own drop handler takes every file drop, so HTML5 drop events never reach
/// the page; and a path is what the page needs: a dropped video is opened where it lies, never copied (decisions.md →
/// "A dropped file reaches the page as its path").
fn forward_drop(window: &tauri::Window, d: &tauri::DragDropEvent) {
    let (kind, paths) = match d {
        tauri::DragDropEvent::Enter { paths, .. } => ("enter", paths.as_slice()),
        tauri::DragDropEvent::Drop { paths, .. } => ("drop", paths.as_slice()),
        tauri::DragDropEvent::Leave => ("leave", [].as_slice()),
        _ => return,   // Over: many a second, and the page needs none
    };
    let list: Vec<String> = paths.iter().map(|p| js_str(&p.to_string_lossy())).collect();
    let js = format!(
        "window.dispatchEvent(new CustomEvent(\"lf-drop\",{{detail:{{kind:{},paths:[{}]}}}}))",
        js_str(kind),
        list.join(",")
    );
    if let Some(w) = window.app_handle().get_webview_window("main") {
        let _ = w.eval(js);
    }
}

/// The window follows the page's fullscreen: WebView2 reports when an element of the page goes fullscreen (the Video
/// page's player — `requestFullscreen`) or leaves it, and wry doesn't handle that event, so without this the element
/// only fills the window. The window's own change is made from another thread: on the UI thread Tauri would run it at
/// once, inside WebView2's callback.
#[cfg(windows)]
fn follow_fullscreen(w: &tauri::WebviewWindow) {
    use webview2_com::ContainsFullScreenElementChangedEventHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2;
    let win = w.clone();
    let _ = w.with_webview(move |pw| unsafe {
        let Ok(core) = pw.controller().CoreWebView2() else { return };
        let handler = ContainsFullScreenElementChangedEventHandler::create(Box::new(
            move |sender: Option<ICoreWebView2>, _| {
                let Some(sender) = sender else { return Ok(()) };
                let mut full = windows::core::BOOL::default();
                sender.ContainsFullScreenElement(&mut full)?;
                let (win, full) = (win.clone(), full.as_bool());
                std::thread::spawn(move || {
                    let _ = win.set_fullscreen(full);
                });
                Ok(())
            },
        ));
        let mut token = 0i64;
        let _ = core.add_ContainsFullScreenElementChanged(&handler, &mut token);
    });
}

fn main() {
    let (child, port_rx) = spawn_server();

    tauri::Builder::default()
        .manage(Server(Mutex::new(child)))
        .setup(move |app| {
            // Wait for serve.mjs to say which port it got (it also says so when it hands over to an
            // already-running instance). If it exits without announcing, the channel closes at once.
            let port = port_rx
                .and_then(|rx| rx.recv_timeout(Duration::from_secs(25)).ok())
                .unwrap_or(DEFAULT_PORT);
            wait_for_port(port, Duration::from_secs(5));
            let url = tauri::Url::parse(&format!("http://127.0.0.1:{}/", port)).expect("bad url");
            #[allow(unused_mut)]
            let mut b = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("LocaForge")
                .inner_size(1120.0, 760.0)
                .min_inner_size(820.0, 560.0);
            // Keep timers/polling alive when the window is in the background (WebView2 throttles otherwise).
            #[cfg(windows)]
            {
                b = b.additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows");
            }
            let _w = b.build()?;
            #[cfg(windows)]
            follow_fullscreen(&_w);
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Destroyed => kill_server(window.app_handle()),   // stop Node when the window closes
            tauri::WindowEvent::DragDrop(d) => forward_drop(window, d),
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running LocaForge");
}
