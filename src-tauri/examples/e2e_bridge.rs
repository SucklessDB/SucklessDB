//! Lets a browser drive the built frontend against the real commands, for end-to-end tests.
//! Serves `dist` and answers `POST /invoke/<command>` the way the webview would.
//! Connections live in a temporary folder and secrets in memory, so nothing of the user is touched.
//!
//! Usage: `cargo run --example e2e_bridge -- <port>`

use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex},
    thread,
};

use app_lib::{
    commands::AppState, connection_store::ConnectionStore, error::AppResult, secrets::SecretStore, server::Sessions,
    specta_builder,
};
use tauri::{
    ipc::{CallbackFn, InvokeBody},
    test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY},
    webview::InvokeRequest,
    Manager, WebviewWindow, WebviewWindowBuilder,
};

/// Forgets everything when the process ends.
#[derive(Default)]
struct MemorySecrets(Mutex<HashMap<String, String>>);

impl MemorySecrets {
    fn map(&self) -> std::sync::MutexGuard<'_, HashMap<String, String>> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl SecretStore for MemorySecrets {
    fn get(&self, key: &str) -> AppResult<Option<String>> {
        Ok(self.map().get(key).cloned())
    }

    fn set(&self, key: &str, value: &str) -> AppResult<()> {
        self.map().insert(key.to_owned(), value.to_owned());
        Ok(())
    }

    fn delete(&self, key: &str) -> AppResult<()> {
        self.map().remove(key);
        Ok(())
    }
}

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
        // Instead of a dialog, which a test could not click in.
        ask_where_to_save: Arc::new(|name, extension| {
            Some(PathBuf::from(std::env::var_os("SAVE_TO")?).join(format!("{name}.{extension}")))
        }),
        export_path: Default::default(),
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
    let mut origin = None;
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header)? == 0 || header == "\r\n" {
            break;
        }
        let header = header.to_lowercase();
        if let Some(value) = header.strip_prefix("content-length:") {
            length = value.trim().parse().unwrap_or(0);
        } else if let Some(value) = header.strip_prefix("origin:") {
            origin = Some(value.trim().to_owned());
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body)?;

    let path = request.split_whitespace().nth(1).unwrap_or("/").split('?').next().unwrap_or("/");
    // Any other page open in a browser could call the commands too. The test itself sends no origin.
    let own = format!("http://{}", stream.local_addr()?);
    let is_foreign = origin.is_some_and(|o| o != own);
    let (status, kind, content) = match path.strip_prefix("/invoke/") {
        Some(_) if is_foreign => ("403 Forbidden", "text/plain", b"Not from here".to_vec()),
        Some(command) => invoke(window, command, &body),
        None => file(path),
    };
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nContent-Security-Policy: {}\r\n\
         Connection: close\r\n\r\n",
        content.len(),
        policy()
    )?;
    stream.write_all(&content)
}

/// The one of the real window, except that commands are called over HTTP here.
fn policy() -> String {
    let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).expect("valid JSON");
    let policy = config["app"]["security"]["csp"].as_str().expect("the app has a policy");
    policy.replace("connect-src ", "connect-src 'self' ")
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
