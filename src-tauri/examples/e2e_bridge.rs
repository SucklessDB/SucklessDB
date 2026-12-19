//! Lets a browser drive the built frontend against the real commands, for end-to-end tests.
//! Serves `dist` and answers `POST /invoke/<command>` the way the webview would.
//! Connections live in a temporary folder and secrets in memory, so nothing of the user is touched.
//!
//! Usage: `cargo run --example e2e_bridge -- <port>`

use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::{Component, Path, PathBuf},
    sync::Arc,
    thread,
};

use app_lib::{
    commands::AppState, connection_store::ConnectionStore, secrets::MemorySecrets, server::Sessions, specta_builder,
};
use tauri::{
    ipc::{CallbackFn, InvokeBody},
    test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY},
    webview::InvokeRequest,
    Manager, WebviewWindow, WebviewWindowBuilder,
};

type Response = (&'static str, &'static str, Vec<u8>);

fn main() {
    let port: u16 = std::env::args().nth(1).and_then(|p| p.parse().ok()).expect("pass a port");
    let data = tempfile::tempdir().expect("no temporary folder");
    let app = mock_builder()
        .invoke_handler(specta_builder::get_builder::<MockRuntime>().invoke_handler())
        .build(mock_context(noop_assets()))
        .expect("the app did not start");
    app.manage(AppState {
        connections: ConnectionStore::open(data.path().join("connections.json")),
        secrets: Arc::new(MemorySecrets::default()),
        sessions: Sessions::default(),
        known_hosts: data.path().join("known_hosts"),
        settings: data.path().join("settings.json"),
    });
    let window = WebviewWindowBuilder::new(&app, "main", Default::default()).build().expect("no window");

    let listener = TcpListener::bind(("127.0.0.1", port)).expect("the port is taken");
    println!("listening on http://127.0.0.1:{port}");
    for stream in listener.incoming().flatten() {
        let window = window.clone();
        thread::spawn(move || {
            // A browser closing a connection early is not worth reporting.
            let _ = handle(stream, &window);
        });
    }
}

fn handle(mut stream: TcpStream, window: &WebviewWindow<MockRuntime>) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut request = String::new();
    reader.read_line(&mut request)?;
    let mut length = 0;
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header)? == 0 || header == "\r\n" {
            break;
        }
        if let Some(value) = header.to_lowercase().strip_prefix("content-length:") {
            length = value.trim().parse().unwrap_or(0);
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body)?;

    let path = request.split_whitespace().nth(1).unwrap_or("/").split('?').next().unwrap_or("/");
    let (status, kind, content) = match path.strip_prefix("/invoke/") {
        Some(command) => invoke(window, command, &body),
        None => file(path),
    };
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        content.len()
    )?;
    stream.write_all(&content)
}

fn invoke(window: &WebviewWindow<MockRuntime>, command: &str, body: &[u8]) -> Response {
    let arguments = serde_json::from_slice(body).unwrap_or_default();
    let request = InvokeRequest {
        cmd: command.to_owned(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: "tauri://localhost".parse().expect("a valid address"),
        body: InvokeBody::Json(arguments),
        headers: Default::default(),
        invoke_key: INVOKE_KEY.to_owned(),
    };
    match get_ipc_response(window, request) {
        Ok(answer) => {
            let value: serde_json::Value = answer.deserialize().expect("commands answer with JSON");
            ("200 OK", "application/json", value.to_string().into_bytes())
        }
        Err(error) => ("400 Bad Request", "application/json", error.to_string().into_bytes()),
    }
}

/// Unknown paths are routes of the app.
fn file(path: &str) -> Response {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist/Sucklessdb/browser");
    let relative: PathBuf = Path::new(path).components().filter(|c| matches!(c, Component::Normal(_))).collect();
    let wanted = root.join(relative);
    let found = if wanted.is_file() { wanted } else { root.join("index.html") };
    let kind = match found.extension().and_then(|e| e.to_str()) {
        Some("js") => "text/javascript",
        Some("css") => "text/css",
        Some("svg") => "image/svg+xml",
        Some("woff2") => "font/woff2",
        Some("html") => "text/html; charset=utf-8",
        _ => "application/octet-stream",
    };
    match std::fs::read(found) {
        Ok(content) => ("200 OK", kind, content),
        Err(_) => ("404 Not Found", "text/plain", b"Build the frontend first: pnpm fe:build".to_vec()),
    }
}
