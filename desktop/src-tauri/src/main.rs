// Hide the extra console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use reqwest::cookie::{CookieStore, Jar};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_updater::UpdaterExt;

const ALLOWED_METHODS: [&str; 7] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
/// Calls to Dakiya's own backend.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// Requests sent by the user: connecting must finish within this time...
const SEND_CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
/// ...and after that the request runs as long as it needs (slow APIs, long downloads), unless the
/// server sends nothing at all for this long. The user can also press Cancel.
const SEND_IDLE_TIMEOUT: Duration = Duration::from_secs(5 * 60);

/// Binary responses up to this size are passed to the UI (as base64) for preview and saving.
const MAX_BINARY_VIEW_BYTES: usize = 25 * 1024 * 1024;
/// Maximum response body size read into memory for user-sent requests.
const MAX_RESPONSE_BYTES: usize = 50 * 1024 * 1024;
/// Maximum decoded binary size accepted by `save_binary_file`.
const MAX_SAVE_BINARY_BYTES: usize = 256 * 1024 * 1024;
/// Maximum base64 input length corresponding to `MAX_SAVE_BINARY_BYTES`.
const MAX_SAVE_BINARY_BASE64_BYTES: usize = MAX_SAVE_BINARY_BYTES.div_ceil(3) * 4;

/// True when the body must not be turned into text: images (SVG is text and stays text), PDF, audio,
/// video, or bytes that are not valid UTF-8.
fn is_binary_body(content_type: &str, bytes: &[u8]) -> bool {
    let kind = content_type.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    if kind.starts_with("image/") && !kind.starts_with("image/svg") {
        return true;
    }
    if kind == "application/pdf" || kind.starts_with("audio/") || kind.starts_with("video/") {
        return true;
    }
    std::str::from_utf8(bytes).is_err()
}

// ---------- Shared types ----------

mod local;
mod mcp;
mod servers;

#[derive(Serialize, Deserialize, Clone)]
struct KeyValue {
    key: String,
    value: String,
}

// ---------- App state and sessions ----------

struct AppState {
    /// Currently active Dakiya API/Auth server origins and TLS preference.
    server: Mutex<servers::ActiveServer>,
    /// Normalized compile-time default API origin.
    default_api_url: String,
    /// Normalized compile-time default Auth origin.
    default_auth_url: String,
    /// True when `DAKIYA_API_URL` or `DAKIYA_AUTH_URL` was set at startup.
    env_override: bool,
    /// The Authelia session: a cookie-enabled client and its cookie jar. Replaced on sign-out.
    session: Mutex<Session>,
    /// The account this window is signed in as.
    user: Mutex<Option<String>>,
    /// This copy of the app's slot (see "Remembered sign-in"). Set once the window starts.
    instance: Mutex<Option<Instance>>,
    /// %LOCALAPPDATA%\com.dakiya.desktop. Holds approved-files.json.
    data_dir: Mutex<Option<PathBuf>>,
    /// Stops the request being sent (Cancel button). Set while `send_request` runs.
    send_cancel: Mutex<Option<Arc<tokio::sync::Notify>>>,
    /// An update found by `check_update`, kept until `install_update` installs it.
    pending_update: Mutex<Option<tauri_plugin_updater::Update>>,
    /// Responses shown in the Visualize tab, served by the `dkpreview` protocol.
    previews: Mutex<PreviewStore>,
    /// True when running without a backend/account (button or `DAKIYA_LOCAL=1`).
    local_mode: Mutex<bool>,
    /// In-memory local store, persisted to `<data_dir>/local-data.json`.
    local_store: Mutex<Option<local::LocalStore>>,
    /// Built-in opt-in local MCP server (127.0.0.1 loopback JSON-RPC 2.0).
    mcp_server: Arc<mcp::McpServer>,
    mcp_config: Mutex<mcp::McpConfig>,
}

fn ensure_local_store<'a>(state: &'a AppState) -> Result<std::sync::MutexGuard<'a, Option<local::LocalStore>>, String> {
    let mut guard = state.local_store.lock().map_err(|_| "Local store lock failed.".to_string())?;
    if guard.is_none() {
        let dir = state.data_dir.lock().map_err(|_| "Data dir lock failed.".to_string())?.clone();
        *guard = Some(local::LocalStore::load_or_seed(dir.as_deref()));
    }
    Ok(guard)
}

#[tauri::command]
fn enter_local_mode(state: State<'_, AppState>) -> Result<Value, String> {
    drop(ensure_local_store(&state)?);
    *state.local_mode.lock().map_err(|_| "State lock failed.".to_string())? = true;
    set_user(&state, Some("local".to_string()))?;
    set_slot_local(&state, true);
    Ok(local::local_me())
}

// ---------- Response preview (Visualize tab) ----------
//
// A response page must not run inside the app's own security context: the app's CSP would break
// its styles, and its scripts must never run. So the page is stored here and loaded in an iframe
// from its own address (dkpreview), which carries its own CSP: no scripts, no forms.

/// Previews kept in memory; the oldest goes first.
const MAX_PREVIEWS: usize = 16;

struct Preview {
    id: u64,
    bytes: Vec<u8>,
    mime: &'static str,
    html: bool,
}

#[derive(Default)]
struct PreviewStore {
    next: u64,
    items: Vec<Preview>,
}

/// The only types the preview serves, and what they are served as.
fn preview_mime(content_type: &str) -> Option<&'static str> {
    let kind = content_type.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    Some(match kind.as_str() {
        "text/html" | "application/xhtml+xml" => "text/html; charset=utf-8",
        "application/pdf" => "application/pdf",
        "image/png" => "image/png",
        "image/jpeg" | "image/jpg" => "image/jpeg",
        "image/gif" => "image/gif",
        "image/webp" => "image/webp",
        "image/bmp" => "image/bmp",
        "image/avif" => "image/avif",
        "image/x-icon" | "image/vnd.microsoft.icon" => "image/x-icon",
        "image/svg+xml" => "image/svg+xml",
        _ => return None,
    })
}

/// Returns true when HTML already contains a `<base` tag (followed by ASCII whitespace).
fn has_base_tag(lower_html: &str) -> bool {
    let bytes = lower_html.as_bytes();
    let mut offset = 0;
    while let Some(rel) = lower_html[offset..].find("<base") {
        let pos = offset + rel;
        let next = pos + "<base".len();
        if bytes.get(next).is_some_and(u8::is_ascii_whitespace) {
            return true;
        }
        offset = next;
    }
    false
}

/// Finds the insertion offset right after the opening `<head...>` tag.
/// Ignores tags that only share the prefix, such as `<header>` or `<heading>`.
fn find_head_end(lower_html: &str) -> Option<usize> {
    let bytes = lower_html.as_bytes();
    let mut offset = 0;
    while let Some(rel) = lower_html[offset..].find("<head") {
        let pos = offset + rel;
        let next = pos + "<head".len();
        if let Some(&ch) = bytes.get(next) {
            if ch == b'>' || ch.is_ascii_whitespace() {
                return lower_html[next..].find('>').map(|end| next + end + 1);
            }
        }
        offset = next;
    }
    None
}

/// Adds <base href> so relative links and images in the page load from the address it came from.
fn with_base(html: &str, base: &str) -> String {
    let safe = base.starts_with("http://") || base.starts_with("https://");
    let lower = html.to_ascii_lowercase();
    if !safe || has_base_tag(&lower) {
        return html.to_string();
    }
    let escaped = base
        .replace('&', "&amp;")
        .replace('"', "%22")
        .replace('<', "%3C")
        .replace('>', "%3E");
    let tag = format!("<base href=\"{escaped}\">");
    if let Some(at) = find_head_end(&lower) {
        return format!("{}{}{}", &html[..at], tag, &html[at..]);
    }
    format!("{tag}{html}")
}

/// Keeps a response for the Visualize tab and returns the address to load it from.
#[tauri::command]
fn preview_store(
    state: State<'_, AppState>,
    body: Option<String>,
    body_base64: Option<String>,
    content_type: String,
    base_url: String,
) -> Result<String, String> {
    let mime = preview_mime(&content_type).ok_or("This type cannot be previewed.")?;
    let html = mime.starts_with("text/html");
    let bytes = match (body_base64, body) {
        (Some(b64), _) => BASE64.decode(b64.as_bytes()).map_err(|_| "The data could not be read.".to_string())?,
        (None, Some(text)) if html => with_base(&text, &base_url).into_bytes(),
        (None, Some(text)) => text.into_bytes(),
        _ => return Err("There is nothing to preview.".into()),
    };
    let mut store = state.previews.lock().map_err(|_| "Preview store is busy.".to_string())?;
    store.next += 1;
    let id = store.next;
    store.items.push(Preview { id, bytes, mime, html });
    while store.items.len() > MAX_PREVIEWS {
        store.items.remove(0);
    }
    #[cfg(target_os = "windows")]
    let url = format!("http://dkpreview.localhost/{id}");
    #[cfg(not(target_os = "windows"))]
    let url = format!("dkpreview://localhost/{id}");
    Ok(url)
}

fn preview_response(app: &tauri::AppHandle, uri_path: &str) -> tauri::http::Response<Vec<u8>> {
    let id: Option<u64> = uri_path.trim_matches('/').parse().ok();
    let state = app.state::<AppState>();
    let found = id.and_then(|id| {
        let store = state.previews.lock().ok()?;
        store.items.iter().find(|p| p.id == id).map(|p| (p.bytes.clone(), p.mime, p.html))
    });
    let Some((bytes, mime, html)) = found else {
        return tauri::http::Response::builder().status(404).body(Vec::new()).expect("response");
    };
    // No scripts, no forms, no plugins. Images, styles and fonts may load from anywhere, as in a browser.
    // A PDF gets none: the browser's PDF viewer does not work inside a sandboxed document. Its own
    // scripts run in the viewer, which is isolated, and this address has no access to the app.
    let csp = if html {
        "default-src 'none'; style-src * 'unsafe-inline'; img-src * data: blob:; font-src * data:; media-src * data:; base-uri *; form-action 'none'; sandbox"
    } else if mime == "application/pdf" {
        ""
    } else {
        "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox"
    };
    let mut builder = tauri::http::Response::builder().status(200).header("Content-Type", mime);
    if !csp.is_empty() {
        builder = builder.header("Content-Security-Policy", csp);
    }
    builder
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "no-store")
        .body(bytes)
        .expect("response")
}

#[derive(Clone)]
struct Session {
    client: reqwest::Client,
    jar: Arc<Jar>,
}

/// True for development hosts: localhost and names under .localhost.
fn is_local_dev_url(url: &str) -> bool {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_ascii_lowercase))
        .map(|h| h == "localhost" || h.ends_with(".localhost"))
        .unwrap_or(false)
}

fn current_server(state: &AppState) -> Result<servers::ActiveServer, String> {
    state
        .server
        .lock()
        .map(|guard| guard.clone())
        .map_err(|_| "Internal error: server lock poisoned.".to_string())
}

fn build_session_for(server: &servers::ActiveServer) -> Result<Session, String> {
    build_session(&server.api_url, server.allow_invalid_certs)
}

/// Builds the client used for Dakiya's own API and sign-in.
///
/// The local Caddy CA is accepted when the selected server profile opts in
/// (`allow_invalid_certs`), when `DAKIYA_ACCEPT_INVALID_CERTS=1`, or in a debug build talking
/// to a `*.localhost` server. Release builds never accept it on their own. The client for
/// user requests (`send_request`) is always strict unless the user explicitly adds an exception.
fn build_session(api_base: &str, allow_invalid_certs: bool) -> Result<Session, String> {
    let accept_invalid = allow_invalid_certs
        || std::env::var("DAKIYA_ACCEPT_INVALID_CERTS")
            .map(|v| v == "1")
            .unwrap_or(false)
        || (cfg!(debug_assertions) && is_local_dev_url(api_base));
    let jar = Arc::new(Jar::default());
    let client = reqwest::Client::builder()
        .cookie_provider(jar.clone())
        .timeout(REQUEST_TIMEOUT)
        .danger_accept_invalid_certs(accept_invalid)
        .build()
        .map_err(|e| format!("Could not create HTTP client: {e}"))?;
    Ok(Session { client, jar })
}

fn reset_session_for(state: &AppState, next: servers::ActiveServer) -> Result<(), String> {
    let fresh = build_session_for(&next)?;
    *state
        .server
        .lock()
        .map_err(|_| "Internal error: server lock poisoned.".to_string())? = next;
    replace_session(state, fresh)?;
    set_user(state, None)?;
    *state
        .local_mode
        .lock()
        .map_err(|_| "State lock failed.".to_string())? = false;
    set_slot_local(state, false);
    Ok(())
}

fn current_session(state: &AppState) -> Result<Session, String> {
    state
        .session
        .lock()
        .map(|guard| guard.clone())
        .map_err(|_| "Internal error: session lock poisoned.".to_string())
}

fn current_client(state: &AppState) -> Result<reqwest::Client, String> {
    current_session(state).map(|s| s.client)
}

fn replace_session(state: &AppState, fresh: Session) -> Result<(), String> {
    let mut guard = state
        .session
        .lock()
        .map_err(|_| "Internal error: session lock poisoned.".to_string())?;
    *guard = fresh;
    Ok(())
}

// ---------- Remembered sign-in, several accounts and windows ----------
//
// With "Keep me signed in", the Authelia session cookies are kept in the operating system's
// credential store (Windows Credential Manager), one entry per account, never in a plain file.
// They are removed on sign-out, and when the backend no longer accepts them.
//
// Several copies of the app can run at once (Shift+click on the taskbar icon), each signed in
// as a different account. Every running copy holds a numbered slot through a locked file; the
// slot remembers its last account, so the second window reopens as the account it had before.
// accounts.json (in the app's local data folder) holds only usernames, never secrets.

const KEYRING_SERVICE: &str = "com.dakiya.desktop";
const MAX_SLOTS: usize = 32;

#[derive(Serialize, Deserialize, Default)]
struct StoredCookies {
    /// Cookie header values, per host, as the jar would send them.
    auth: String,
    api: String,
}

#[derive(Serialize, Deserialize, Default)]
struct AccountsFile {
    /// Accounts with a stored session on this machine, most recently used first.
    #[serde(default)]
    accounts: Vec<String>,
    /// Slot number (as text) to the account that slot used last.
    #[serde(default)]
    slots: BTreeMap<String, String>,
    /// Slot numbers (as text) that last used Local Mode and should reopen straight into it.
    #[serde(default)]
    local_slots: BTreeSet<String>,
}

fn update_slot_local(file: &mut AccountsFile, slot: &str, enabled: bool) {
    if enabled {
        file.local_slots.insert(slot.to_string());
        file.slots.remove(slot);
    } else {
        file.local_slots.remove(slot);
    }
}

fn set_slot_local(state: &AppState, enabled: bool) {
    if let Some(slot) = slot_key(state) {
        update_accounts(state, |f| update_slot_local(f, &slot, enabled));
    }
}

fn slot_prefers_local(file: &AccountsFile, slot: Option<&str>) -> bool {
    slot.is_some_and(|k| file.local_slots.contains(k))
}

struct Instance {
    slot: usize,
    dir: PathBuf,
    /// Held for the life of the process: the slot is free again once this copy exits.
    _lock: File,
}

/// Takes the lowest free slot. None when the data folder cannot be used: the app then works
/// as a single copy that does not remember which account it had.
fn claim_slot(dir: &Path) -> Option<Instance> {
    std::fs::create_dir_all(dir).ok()?;
    for slot in 0..MAX_SLOTS {
        let path = dir.join(format!("instance-{slot}.lock"));
        let Ok(file) = OpenOptions::new().create(true).truncate(false).write(true).open(&path) else {
            continue;
        };
        if file.try_lock().is_ok() {
            return Some(Instance { slot, dir: dir.to_path_buf(), _lock: file });
        }
    }
    None
}

fn accounts_path(state: &AppState) -> Option<PathBuf> {
    let guard = state.instance.lock().ok()?;
    guard.as_ref().map(|i| i.dir.join("accounts.json"))
}

fn slot_key(state: &AppState) -> Option<String> {
    let guard = state.instance.lock().ok()?;
    guard.as_ref().map(|i| i.slot.to_string())
}

fn read_accounts(state: &AppState) -> AccountsFile {
    accounts_path(state)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// Read, change, write. Copies of the app rarely write at the same moment; the worst case is a
/// lost "last account" hint, never a lost session.
fn update_accounts(state: &AppState, change: impl FnOnce(&mut AccountsFile)) {
    let Some(path) = accounts_path(state) else { return };
    let mut file = read_accounts(state);
    change(&mut file);
    if let Ok(text) = serde_json::to_string_pretty(&file) {
        let tmp = path.with_file_name(format!("accounts.json.{}.tmp", std::process::id()));
        if std::fs::write(&tmp, text).is_ok() && std::fs::rename(&tmp, &path).is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
    }
}

fn keyring_entry(server: &servers::ActiveServer, username: &str) -> Result<keyring::Entry, String> {
    // One entry per Dakiya server and account, so a dev and a production install never mix.
    keyring::Entry::new(KEYRING_SERVICE, &format!("{}#{}", server.auth_url, username))
        .map_err(|e| format!("Could not open the credential store: {e}"))
}

fn cookie_header(jar: &Jar, base: &str) -> String {
    reqwest::Url::parse(base)
        .ok()
        .and_then(|url| jar.cookies(&url))
        .and_then(|value| value.to_str().ok().map(str::to_string))
        .unwrap_or_default()
}

fn store_session(
    state: &AppState,
    server: &servers::ActiveServer,
    username: &str,
    session: &Session,
) -> Result<(), String> {
    let cookies = StoredCookies {
        auth: cookie_header(&session.jar, &server.auth_url),
        api: cookie_header(&session.jar, &server.api_url),
    };
    if cookies.auth.is_empty() && cookies.api.is_empty() {
        return Ok(());
    }
    let text = serde_json::to_string(&cookies).map_err(|e| e.to_string())?;
    keyring_entry(server, username)?
        .set_password(&text)
        .map_err(|e| format!("Could not save the session: {e}"))?;
    update_accounts(state, |f| {
        f.accounts.retain(|a| a != username);
        f.accounts.insert(0, username.to_string());
    });
    Ok(())
}

fn forget_account(state: &AppState, server: &servers::ActiveServer, username: &str) {
    if let Ok(entry) = keyring_entry(server, username) {
        // NoEntry is fine: nothing was stored.
        let _ = entry.delete_credential();
    }
    update_accounts(state, |f| {
        f.accounts.retain(|a| a != username);
        f.slots.retain(|_, a| a != username);
    });
}

fn load_stored_cookies(server: &servers::ActiveServer, username: &str) -> Option<StoredCookies> {
    let text = keyring_entry(server, username).ok()?.get_password().ok()?;
    serde_json::from_str(&text).ok()
}

/// Puts stored cookies back in a jar, each for the host it was sent to.
fn restore_cookies(jar: &Jar, base: &str, header: &str) {
    let Ok(url) = reqwest::Url::parse(base) else { return };
    let secure = if url.scheme() == "https" { "; Secure" } else { "" };
    for pair in header.split(';').map(str::trim).filter(|p| p.contains('=')) {
        jar.add_cookie_str(&format!("{pair}; Path=/{secure}; HttpOnly"), &url);
    }
}

/// Reads /api/me/ with a session. Ok(None) means the session is not valid (any more).
async fn fetch_me(server: &servers::ActiveServer, client: &reqwest::Client) -> Result<Option<Value>, String> {
    let response = client
        .get(format!("{}/api/me/", server.api_url))
        .send()
        .await
        .map_err(|e| format!("Could not reach the API: {e}"))?;
    if !response.status().is_success() {
        return Ok(None);
    }
    // Without a valid session the gateway may redirect to the sign-in page, which is HTML.
    let me = response.json::<Value>().await.ok();
    Ok(me.filter(|v| v.get("username").and_then(Value::as_str).is_some()))
}

fn set_user(state: &AppState, username: Option<String>) -> Result<(), String> {
    let mut guard = state.user.lock().map_err(|_| "Internal error: user lock poisoned.".to_string())?;
    *guard = username;
    Ok(())
}

fn current_user(state: &AppState) -> Option<String> {
    state.user.lock().ok().and_then(|g| g.clone())
}

/// Makes this window use an account: its session, and the slot's "last account".
fn activate(state: &AppState, username: &str, session: Session) -> Result<(), String> {
    replace_session(state, session)?;
    set_user(state, Some(username.to_string()))?;
    if let Some(slot) = slot_key(state) {
        update_accounts(state, |f| {
            f.local_slots.remove(&slot);
            f.slots.insert(slot, username.to_string());
        });
    }
    Ok(())
}

/// Tries a stored session. Ok(None) when there is none or it has ended (it is then forgotten).
async fn try_stored(state: &AppState, username: &str) -> Result<Option<Value>, String> {
    let server = current_server(state)?;
    let Some(cookies) = load_stored_cookies(&server, username) else {
        return Ok(None);
    };
    let session = build_session_for(&server)?;
    restore_cookies(&session.jar, &server.auth_url, &cookies.auth);
    restore_cookies(&session.jar, &server.api_url, &cookies.api);
    match fetch_me(&server, &session.client).await? {
        Some(me) => {
            activate(state, username, session)?;
            Ok(Some(me))
        }
        None => {
            forget_account(state, &server, username);
            Ok(None)
        }
    }
}

/// Earlier versions kept one session per server, without the account name. Moves it over once.
async fn migrate_legacy(state: &AppState) -> Result<Option<Value>, String> {
    let server = current_server(state)?;
    let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, &server.auth_url) else {
        return Ok(None);
    };
    let Ok(text) = entry.get_password() else { return Ok(None) };
    let _ = entry.delete_credential();
    let Ok(cookies) = serde_json::from_str::<StoredCookies>(&text) else { return Ok(None) };
    let session = build_session_for(&server)?;
    restore_cookies(&session.jar, &server.auth_url, &cookies.auth);
    restore_cookies(&session.jar, &server.api_url, &cookies.api);
    let Some(me) = fetch_me(&server, &session.client).await? else { return Ok(None) };
    let username = me.get("username").and_then(Value::as_str).unwrap_or_default().to_string();
    let _ = store_session(state, &server, &username, &session);
    activate(state, &username, session)?;
    Ok(Some(me))
}

/// Signs this window back in as the account its slot used last, if that session still works.
/// Returns the user, or null when the sign-in page should be shown.
#[tauri::command]
async fn restore_session(state: State<'_, AppState>) -> Result<Option<Value>, String> {
    if *state.local_mode.lock().map_err(|_| "State lock failed.".to_string())? {
        drop(ensure_local_store(&state)?);
        set_user(&state, Some("local".to_string()))?;
        return Ok(Some(local::local_me()));
    }
    let file = read_accounts(&state);
    let slot = slot_key(&state);
    if slot_prefers_local(&file, slot.as_deref()) {
        drop(ensure_local_store(&state)?);
        *state.local_mode.lock().map_err(|_| "State lock failed.".to_string())? = true;
        set_user(&state, Some("local".to_string()))?;
        return Ok(Some(local::local_me()));
    }
    let slot_account = slot.as_deref().and_then(|k| file.slots.get(k).cloned());
    if let Some(username) = slot_account {
        return try_stored(&state, &username).await;
    }
    if slot.as_deref() == Some("0") || slot.is_none() {
        return migrate_legacy(&state).await;
    }
    Ok(None)
}

/// Accounts with a stored session on this machine, for "Continue as …" on the sign-in page.
#[tauri::command]
fn remembered_accounts(state: State<'_, AppState>) -> Vec<String> {
    let Ok(server) = current_server(&state) else {
        return Vec::new();
    };
    read_accounts(&state)
        .accounts
        .into_iter()
        .filter(|a| load_stored_cookies(&server, a).is_some())
        .collect()
}

/// Switches this window to a remembered account.
#[tauri::command]
async fn use_account(state: State<'_, AppState>, username: String) -> Result<Value, String> {
    let me = try_stored(&state, &username)
        .await?
        .ok_or_else(|| format!("The saved session of {username} has ended. Sign in again."))?;
    *state.local_mode.lock().map_err(|_| "State lock failed.".to_string())? = false;
    Ok(me)
}

/// Removes a remembered account from this machine without signing it out elsewhere.
#[tauri::command]
fn forget_remembered(state: State<'_, AppState>, username: String) {
    if let Ok(server) = current_server(&state) {
        forget_account(&state, &server, &username);
    }
}

// ---------- Sign-in ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FirstFactorBody<'a> {
    username: &'a str,
    password: &'a str,
    keep_me_logged_in: bool,
}

/// Signs in through Authelia's API and returns the backend's view of the user (/api/me/).
/// With `remember`, the session survives restarts (see "Remembered sign-in").
#[tauri::command]
async fn login(
    state: State<'_, AppState>,
    username: String,
    password: String,
    remember: Option<bool>,
) -> Result<Value, String> {
    let remember = remember.unwrap_or(false);
    let server = current_server(&state)?;
    // Start from a clean session so cookies of an earlier user never carry over.
    let session = build_session_for(&server)?;
    let client = session.client.clone();
    let body = FirstFactorBody {
        username: username.trim(),
        password: &password,
        keep_me_logged_in: remember,
    };

    let response = client
        .post(format!("{}/api/firstfactor", server.auth_url))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Could not reach the sign-in service: {e}"))?;

    if !response.status().is_success() {
        return Err("Sign-in failed. Check your username and password.".to_string());
    }

    let me = fetch_me(&server, &client)
        .await
        .map_err(|e| format!("Signed in, but {e}"))?
        .ok_or_else(|| "Signed in, but the API did not accept the session.".to_string())?;
    // The directory's spelling of the name, which is also what the API knows.
    let account = me.get("username").and_then(Value::as_str).unwrap_or(username.trim()).to_string();

    if remember {
        // Not fatal: the user is signed in either way, just not remembered.
        if let Err(e) = store_session(&state, &server, &account, &session) {
            eprintln!("{e}");
        }
    } else {
        forget_account(&state, &server, &account);
    }
    *state.local_mode.lock().map_err(|_| "State lock failed.".to_string())? = false;
    activate(&state, &account, session)?;
    Ok(me)
}

/// Ends this window's Authelia session on the server, forgets its stored session and drops
/// the cookies. Other windows signed in as other accounts are not affected.
#[tauri::command]
async fn logout(state: State<'_, AppState>) -> Result<(), String> {
    if *state.local_mode.lock().map_err(|_| "State lock failed.".to_string())? {
        *state.local_mode.lock().map_err(|_| "State lock failed.".to_string())? = false;
        set_user(&state, None)?;
        set_slot_local(&state, false);
        return Ok(());
    }
    let server = current_server(&state)?;
    let client = current_client(&state)?;
    // Best effort: sign-out on this machine must work even when the server is unreachable.
    let _ = client.post(format!("{}/api/logout", server.auth_url)).send().await;
    if let Some(username) = current_user(&state) {
        forget_account(&state, &server, &username);
    }
    set_user(&state, None)?;
    replace_session(&state, build_session_for(&server)?)
}

// ---------- Dakiya API proxy ----------

#[derive(Deserialize)]
struct ApiCall {
    method: String,
    path: String,
    #[serde(default)]
    body: Option<Value>,
}

/// Validates and resolves an API path against `api_base`, ensuring the result stays on the
/// exact same origin (scheme, host, port) and under `/api/`.
fn validate_api_url(api_base: &str, path: &str) -> Result<reqwest::Url, String> {
    if !path.starts_with("/api/") || path.contains("://") || path.contains("..") {
        return Err("Invalid API path.".to_string());
    }
    let base = reqwest::Url::parse(api_base).map_err(|_| "Invalid API path.".to_string())?;
    let joined = reqwest::Url::parse(&format!("{}{}", api_base.trim_end_matches('/'), path))
        .map_err(|_| "Invalid API path.".to_string())?;
    if joined.scheme() != base.scheme()
        || joined.host_str().map(str::to_ascii_lowercase) != base.host_str().map(str::to_ascii_lowercase)
        || joined.port_or_known_default() != base.port_or_known_default()
        || !joined.path().starts_with("/api/")
    {
        return Err("Invalid API path.".to_string());
    }
    Ok(joined)
}

/// Calls the Dakiya backend. The path must start with /api/ so the webview cannot reach other hosts.
#[tauri::command]
async fn api_call(state: State<'_, AppState>, call: ApiCall) -> Result<Value, String> {
    let server = current_server(&state)?;
    let url = validate_api_url(&server.api_url, &call.path)?;
    let method = call.method.trim().to_ascii_uppercase();
    if !ALLOWED_METHODS.contains(&method.as_str()) {
        return Err(format!("Unsupported method: {method}"));
    }
    let method = reqwest::Method::from_bytes(method.as_bytes())
        .map_err(|e| format!("Invalid method: {e}"))?;

    if *state.local_mode.lock().map_err(|_| "State lock failed.".to_string())? {
        let mut guard = ensure_local_store(&state)?;
        let store = guard.as_mut().expect("local store initialized");
        let (res, dirty) = store.handle(method.as_str(), &call.path, call.body);
        if dirty {
            let dir = state.data_dir.lock().map_err(|_| "Data dir lock failed.".to_string())?.clone();
            store.save(dir.as_deref())?;
        }
        return res;
    }

    let client = current_client(&state)?;
    let mut request = client.request(method, url);
    if let Some(body) = call.body {
        request = request.json(&body);
    }

    let response = request
        .send()
        .await
        .map_err(|e| format!("Could not reach the API: {e}"))?;
    let status = response.status().as_u16();
    let text = response
        .text()
        .await
        .map_err(|e| format!("Could not read the API response: {e}"))?;

    if status == 401 {
        return Err("Your session has expired. Sign in again.".to_string());
    }
    if !(200..300).contains(&status) {
        return Err(error_message(status, &text));
    }
    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&text).map_err(|e| format!("Unexpected response from the API: {e}"))
}

/// Turns Django REST Framework error bodies into readable text.
fn error_message(status: u16, body: &str) -> String {
    if let Ok(value) = serde_json::from_str::<Value>(body) {
        // "detail" and "non_field_errors" are messages for the whole request: show them without a field name.
        for key in ["detail", "non_field_errors"] {
            if let Some(message) = value.get(key) {
                return flatten(message);
            }
        }
        if let Some(map) = value.as_object() {
            let lines: Vec<String> = map
                .iter()
                .map(|(field, message)| format!("{field}: {}", flatten(message)))
                .collect();
            if !lines.is_empty() {
                return lines.join("\n");
            }
        }
        if value.is_array() {
            return flatten(&value);
        }
    }
    format!("Request failed with status {status}.")
}

fn flatten(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Array(items) => items.iter().map(flatten).collect::<Vec<_>>().join(" "),
        other => other.to_string(),
    }
}

// ---------- Arbitrary HTTP requests (the user's own API under test) ----------

const USER_AGENT_VALUE: &str = concat!("Dakiya/", env!("CARGO_PKG_VERSION"));
const MAX_REDIRECTS: usize = 10;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendRequestInput {
    method: String,
    url: String,
    #[serde(default)]
    headers: Vec<KeyValue>,
    body: Option<String>,
    /// Form-data parts. When present, `body` is ignored.
    form: Option<Vec<FormPart>>,
    /// Path of a file sent as the whole body (binary). When present, `body` is ignored.
    file: Option<String>,
    /// Skip certificate checks. The UI sets it only for hosts the user added as exceptions
    /// on this computer; it is never part of a saved or shared request.
    #[serde(default)]
    ignore_tls: bool,
}

#[derive(Deserialize)]
struct FormPart {
    key: String,
    #[serde(default)]
    value: String,
    /// "text" or "file".
    #[serde(default)]
    kind: String,
    /// File path, for file parts.
    #[serde(default)]
    src: String,
}

/// What actually went out, after defaults were added. Shown in the console.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SentRequest {
    method: String,
    url: String,
    headers: Vec<KeyValue>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Redirect {
    status: u16,
    from: String,
    to: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SendResponse {
    status: u16,
    status_text: String,
    headers: Vec<KeyValue>,
    /// The body as text. Empty when the response is binary (see `body_base64`).
    body: String,
    /// Binary body (image, PDF, other non-text) as base64, for preview and saving. None for text,
    /// and for binary responses over `MAX_BINARY_VIEW_BYTES`.
    body_base64: Option<String>,
    binary: bool,
    duration_ms: u64,
    size_bytes: usize,
    sent: SentRequest,
    final_url: String,
    http_version: String,
    remote_addr: Option<String>,
    redirects: Vec<Redirect>,
    /// Certificate checks were skipped (host exception).
    tls_unverified: bool,
}

/// A failed send, with enough detail to debug it: the category, every underlying cause
/// (for example the TLS reason), a plain-language hint and what was sent.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SendFailure {
    message: String,
    kind: String,
    hint: Option<String>,
    causes: Vec<String>,
    sent: Option<SentRequest>,
    redirects: Vec<Redirect>,
    duration_ms: u64,
}

impl SendFailure {
    fn setup(message: impl Into<String>) -> Self {
        SendFailure {
            message: message.into(),
            kind: "Setup".to_string(),
            hint: None,
            causes: Vec::new(),
            sent: None,
            redirects: Vec::new(),
            duration_ms: 0,
        }
    }
}

/// Every message in an error's source chain, without repeats.
fn error_causes(err: &(dyn std::error::Error + 'static)) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut current = Some(err);
    while let Some(e) = current {
        let text = e.to_string();
        if !text.is_empty() && !out.iter().any(|seen| seen == &text) {
            out.push(text);
        }
        current = e.source();
    }
    out
}

/// Sorts a reqwest error into a category with a hint a developer can act on.
fn classify(err: &reqwest::Error, causes: &[String]) -> (String, Option<String>) {
    let all = causes.join(" | ").to_ascii_lowercase();
    let has = |needle: &str| all.contains(needle);
    let (kind, hint) = if err.is_timeout() && err.is_connect() {
        ("Timeout", format!("Could not connect within {} s. Is the host reachable from this network?", SEND_CONNECT_TIMEOUT.as_secs()))
    } else if err.is_timeout() {
        ("Timeout", format!("The server sent nothing for {} minutes.", SEND_IDLE_TIMEOUT.as_secs() / 60))
    } else if has("tls verification is disabled") {
        ("Redirect", "Blocked a redirect to another host because TLS certificate checks are disabled for the initial host. Send a request directly to that host instead.".to_string())
    } else if has("unknownissuer") || has("unknown issuer") || has("self signed") || has("self-signed") {
        ("TLS", "The server's certificate is not signed by a trusted authority (self-signed or a private CA). Install that CA in your OS trust store, or use http for local testing.".to_string())
    } else if has("notvalidforname") || has("not valid for name") || has("certificate is not valid for") {
        ("TLS", "The certificate does not cover this host name. Check the URL's host.".to_string())
    } else if has("expired") && (has("certificate") || has("cert")) {
        ("TLS", "The server's certificate has expired.".to_string())
    } else if has("certificate") || has("tls") || has("handshake") || has("ssl") || has("alert") {
        ("TLS", "The secure connection could not be set up. If the server speaks plain HTTP, use http://.".to_string())
    } else if has("dns error") || has("failed to lookup") || has("no such host") || has("name or service not known") {
        ("DNS", "The host name could not be found. Check for typos, or that you are on the right network or VPN.".to_string())
    } else if has("connection refused") || has("actively refused") || has("os error 10061") || has("os error 61") {
        ("Connection", "Nothing accepted the connection on that host and port. Is the server running?".to_string())
    } else if has("connection reset") || has("os error 10054") || has("os error 54") || has("connection closed") {
        ("Connection", "The server closed the connection. It may have crashed or rejected the request.".to_string())
    } else if err.is_redirect() {
        ("Redirect", format!("Stopped after {MAX_REDIRECTS} redirects. The server may redirect in a loop."))
    } else if err.is_connect() {
        ("Connection", "Could not connect to the server.".to_string())
    } else if err.is_body() || err.is_decode() {
        ("Response", "The response could not be read completely.".to_string())
    } else if err.is_builder() {
        ("Setup", "The request could not be built. Check the URL and headers.".to_string())
    } else {
        ("Network", String::new())
    };
    (kind.to_string(), (!hint.is_empty()).then_some(hint))
}

fn failure_from(
    err: &reqwest::Error,
    sent: &SentRequest,
    redirects: &Arc<Mutex<Vec<Redirect>>>,
    started: Instant,
) -> SendFailure {
    let causes = error_causes(err);
    let (kind, hint) = classify(err, &causes);
    // The last cause is usually the most specific one (for example "invalid peer certificate: UnknownIssuer").
    let detail = causes.last().cloned().unwrap_or_else(|| err.to_string());
    SendFailure {
        message: format!("{kind} error: {detail}"),
        kind,
        hint,
        causes,
        sent: Some(sent.clone()),
        redirects: redirects.lock().map(|r| r.clone()).unwrap_or_default(),
        duration_ms: started.elapsed().as_millis() as u64,
    }
}

fn header_list(headers: &reqwest::header::HeaderMap) -> Vec<KeyValue> {
    headers
        .iter()
        .map(|(name, value)| KeyValue {
            key: name.to_string(),
            value: value.to_str().unwrap_or("<non-text value>").to_string(),
        })
        .collect()
}

/// Sends one HTTP request from the desktop app and returns the response, or a detailed failure.
///
/// This uses a separate client with no Dakiya session cookies, so credentials for the
/// API under test never leak to Dakiya and the Dakiya session never leaks to other hosts.
/// Certificates are checked strictly unless `ignore_tls` is set for a user-approved host
/// exception, in which case redirects to any other host are blocked.
#[tauri::command]
async fn send_request(state: State<'_, AppState>, input: SendRequestInput) -> Result<SendResponse, SendFailure> {
    let method = input.method.trim().to_ascii_uppercase();
    if !ALLOWED_METHODS.contains(&method.as_str()) {
        return Err(SendFailure::setup(format!("Unsupported method: {method}")));
    }

    let url = reqwest::Url::parse(input.url.trim()).map_err(|e| SendFailure::setup(format!("Invalid URL: {e}")))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(SendFailure::setup("Only http and https URLs are supported."));
    }

    // When TLS verification is skipped for an excepted host, never follow redirects elsewhere.
    let initial_host = url.host_str().map(str::to_ascii_lowercase);
    let ignore_tls = input.ignore_tls;
    // Each redirect is recorded for the console.
    let redirects: Arc<Mutex<Vec<Redirect>>> = Arc::new(Mutex::new(Vec::new()));
    let seen = redirects.clone();
    let policy = reqwest::redirect::Policy::custom(move |attempt| {
        let from = attempt.previous().last().map(|u| u.to_string()).unwrap_or_default();
        if let Ok(mut list) = seen.lock() {
            list.push(Redirect { status: attempt.status().as_u16(), from, to: attempt.url().to_string() });
        }
        if ignore_tls && attempt.url().host_str().map(str::to_ascii_lowercase) != initial_host {
            return attempt.error("redirect to a different host blocked because TLS verification is disabled");
        }
        if attempt.previous().len() > MAX_REDIRECTS {
            attempt.error("too many redirects")
        } else {
            attempt.follow()
        }
    });

    let client = reqwest::Client::builder()
        .connect_timeout(SEND_CONNECT_TIMEOUT)
        .read_timeout(SEND_IDLE_TIMEOUT)
        .redirect(policy)
        .danger_accept_invalid_certs(input.ignore_tls)
        .build()
        .map_err(|e| SendFailure::setup(format!("Could not create HTTP client: {e}")))?;

    let method = reqwest::Method::from_bytes(method.as_bytes())
        .map_err(|e| SendFailure::setup(format!("Invalid method: {e}")))?;

    // Read files before anything is sent, so a missing file stops the request.
    let form = match input.form {
        Some(parts) => Some(build_form(&state, parts).await.map_err(SendFailure::setup)?),
        None => None,
    };

    let binary = match input.file.as_deref() {
        Some(src) => Some(read_body_file(&state, src).await.map_err(SendFailure::setup)?),
        None => None,
    };

    let mut builder = client.request(method, url);
    let has = |name: &str| input.headers.iter().any(|h| h.key.trim().eq_ignore_ascii_case(name));
    for header in input.headers.iter().filter(|h| !h.key.trim().is_empty()) {
        // A multipart body sets its own Content-Type with the boundary.
        if form.is_some() && header.key.trim().eq_ignore_ascii_case("content-type") {
            continue;
        }
        builder = builder.header(header.key.trim(), header.value.as_str());
    }
    // Defaults most clients send, unless the request sets its own.
    if !has("user-agent") {
        builder = builder.header(reqwest::header::USER_AGENT, USER_AGENT_VALUE);
    }
    if !has("accept") {
        builder = builder.header(reqwest::header::ACCEPT, "*/*");
    }
    if let Some((bytes, name)) = binary {
        if !has("content-type") {
            builder = builder.header(reqwest::header::CONTENT_TYPE, mime_for(&name));
        }
        builder = builder.body(bytes);
    } else if let Some(form) = form {
        builder = builder.multipart(form);
    } else if let Some(body) = input.body.filter(|b| !b.is_empty()) {
        builder = builder.body(body);
    }

    let request = builder.build().map_err(|e| {
        let causes = error_causes(&e);
        SendFailure { causes, ..SendFailure::setup(format!("The request could not be built: {e}")) }
    })?;
    let mut sent_headers = header_list(request.headers());
    if let Some(host) = request.url().host_str() {
        let host = match request.url().port() {
            Some(port) => format!("{host}:{port}"),
            None => host.to_string(),
        };
        sent_headers.insert(0, KeyValue { key: "host".to_string(), value: host });
    }
    if let Some(len) = request.body().and_then(|b| b.as_bytes()).map(<[u8]>::len) {
        sent_headers.push(KeyValue { key: "content-length".to_string(), value: len.to_string() });
    }
    let sent = SentRequest {
        method: request.method().to_string(),
        url: request.url().to_string(),
        headers: sent_headers,
    };

    enum ReadOutcome {
        Reqwest(reqwest::Error),
        TooLarge,
    }

    let started = Instant::now();
    let work = async {
        let mut response = client.execute(request).await.map_err(ReadOutcome::Reqwest)?;
        let status = response.status();
        let headers = header_list(response.headers());
        let final_url = response.url().to_string();
        let http_version = format!("{:?}", response.version());
        let remote_addr = response.remote_addr().map(|a| a.to_string());
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(ReadOutcome::Reqwest)? {
            if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
                return Err(ReadOutcome::TooLarge);
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok::<_, ReadOutcome>((status, headers, final_url, http_version, remote_addr, bytes))
    };

    // Cancel stops the request at any point, also while the body is still arriving.
    let cancel = Arc::new(tokio::sync::Notify::new());
    if let Ok(mut slot) = state.send_cancel.lock() {
        *slot = Some(cancel.clone());
    }
    let outcome = tokio::select! {
        result = work => Some(result),
        _ = cancel.notified() => None,
    };
    if let Ok(mut slot) = state.send_cancel.lock() {
        if slot.as_ref().is_some_and(|c| Arc::ptr_eq(c, &cancel)) {
            *slot = None;
        }
    }
    let Some(result) = outcome else {
        return Err(SendFailure {
            message: "Cancelled".to_string(),
            kind: "Cancelled".to_string(),
            hint: Some(format!("Stopped after {:.1} s.", started.elapsed().as_secs_f64())),
            causes: Vec::new(),
            sent: Some(sent),
            redirects: redirects.lock().map(|r| r.clone()).unwrap_or_default(),
            duration_ms: started.elapsed().as_millis() as u64,
        });
    };
    let (status, headers, final_url, http_version, remote_addr, bytes) = match result {
        Ok(parts) => parts,
        Err(ReadOutcome::Reqwest(e)) => return Err(failure_from(&e, &sent, &redirects, started)),
        Err(ReadOutcome::TooLarge) => {
            return Err(SendFailure {
                message: format!("Response exceeds the {} MB limit.", MAX_RESPONSE_BYTES / 1024 / 1024),
                kind: "Response".to_string(),
                hint: Some("Download large responses with curl or a dedicated tool.".to_string()),
                causes: Vec::new(),
                sent: Some(sent),
                redirects: redirects.lock().map(|r| r.clone()).unwrap_or_default(),
                duration_ms: started.elapsed().as_millis() as u64,
            });
        }
    };

    let content_type = headers
        .iter()
        .find(|h| h.key.eq_ignore_ascii_case("content-type"))
        .map(|h| h.value.as_str())
        .unwrap_or("");
    let binary = is_binary_body(content_type, &bytes);
    let (body, body_base64) = if binary {
        let encoded = (bytes.len() <= MAX_BINARY_VIEW_BYTES).then(|| BASE64.encode(&bytes));
        (String::new(), encoded)
    } else {
        (String::from_utf8_lossy(&bytes).into_owned(), None)
    };

    Ok(SendResponse {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or("").to_string(),
        headers,
        body,
        body_base64,
        binary,
        duration_ms: started.elapsed().as_millis() as u64,
        size_bytes: bytes.len(),
        sent,
        final_url,
        http_version,
        remote_addr,
        redirects: redirects.lock().map(|r| r.clone()).unwrap_or_default(),
        tls_unverified: input.ignore_tls,
    })
}

/// Stops the request `send_request` is waiting for, if any.
#[tauri::command]
fn cancel_request(state: State<'_, AppState>) {
    if let Some(cancel) = state.send_cancel.lock().ok().and_then(|slot| slot.clone()) {
        cancel.notify_one();
    }
}

// ---------- Files for form-data ----------
//
// A request is shared with the team, and it holds the file path of each form-data file. So that
// a shared request cannot make this computer upload a file its user never chose (for example a
// key file), the app only reads files picked in its own file dialog on this computer. Picked
// paths are kept in approved-files.json in the app's local data folder.

const APPROVED_FILES: &str = "approved-files.json";
const MAX_APPROVED_FILES: usize = 500;
/// Total size of the files in one request.
const MAX_UPLOAD_BYTES: u64 = 100 * 1024 * 1024;

#[derive(Serialize)]
struct PickedFile {
    path: String,
    name: String,
    size: u64,
}

fn approved_path(state: &AppState) -> Option<PathBuf> {
    state.data_dir.lock().ok()?.as_ref().map(|d| d.join(APPROVED_FILES))
}

fn read_approved(state: &AppState) -> Vec<String> {
    approved_path(state)
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// The path as the file system resolves it, so "..\\" or a different spelling cannot match
/// another file's approval.
fn canonical(path: &str) -> Option<String> {
    std::fs::canonicalize(path).ok().map(|p| p.to_string_lossy().into_owned())
}

/// Strips the Windows verbatim path prefix (`\\?\`, or `\\?\UNC\`) for display and snippets.
/// Leaves POSIX paths and normal Windows paths untouched.
fn strip_verbatim_prefix(path: &str) -> String {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = path.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        path.to_string()
    }
}

fn approve(state: &AppState, path: &str) -> Result<(), String> {
    let file = approved_path(state).ok_or("The app's data folder is not available.")?;
    let mut list = read_approved(state);
    list.retain(|p| p != path);
    list.push(path.to_string());
    if list.len() > MAX_APPROVED_FILES {
        list.drain(..list.len() - MAX_APPROVED_FILES);
    }
    let json = serde_json::to_vec_pretty(&list).map_err(|e| e.to_string())?;
    let tmp = file.with_file_name(format!("{APPROVED_FILES}.{}.tmp", std::process::id()));
    std::fs::write(&tmp, json).map_err(|e| format!("Could not remember the file: {e}"))?;
    if let Err(e) = std::fs::rename(&tmp, &file) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Could not remember the file: {e}"));
    }
    Ok(())
}

/// Opens the system file dialog. The chosen file may then be sent from this computer.
#[tauri::command]
async fn pick_file(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<Option<PickedFile>, String> {
    let chosen = tauri::async_runtime::spawn_blocking(move || app.dialog().file().blocking_pick_file())
        .await
        .map_err(|e| e.to_string())?;
    let Some(chosen) = chosen else { return Ok(None) };
    let path = chosen.into_path().map_err(|e| e.to_string())?;
    let path = canonical(&path.to_string_lossy()).ok_or("The chosen file cannot be opened.")?;
    let meta = std::fs::metadata(&path).map_err(|e| format!("The chosen file cannot be opened: {e}"))?;
    if !meta.is_file() {
        return Err("Choose a file, not a folder.".into());
    }
    approve(&state, &path)?;
    let name = Path::new(&path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(Some(PickedFile { path: strip_verbatim_prefix(&path), name, size: meta.len() }))
}

/// Saves text the app made (for example new users' passwords) where the user chooses in the
/// system dialog. Returns false when the dialog is cancelled.
#[tauri::command]
async fn save_text_file(
    app: tauri::AppHandle,
    name: String,
    contents: String,
    ext: Option<String>,
) -> Result<bool, String> {
    if contents.len() > 512 * 1024 * 1024 {
        return Err("The file is too large to save.".into());
    }
    let ext = match ext.as_deref() {
        Some(e @ ("json" | "xml" | "html" | "txt")) => e.to_string(),
        _ => "csv".to_string(),
    };
    let name: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' '))
        .take(80)
        .collect();
    let chosen = tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().set_file_name(&name).add_filter(ext.to_uppercase(), &[ext.as_str()]).blocking_save_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(chosen) = chosen else { return Ok(false) };
    let path = chosen.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, contents).map_err(|e| format!("Could not save the file: {e}"))?;
    Ok(true)
}

/// Saves a binary response body (base64 from the UI) where the user chooses.
#[tauri::command]
async fn save_binary_file(app: tauri::AppHandle, name: String, base64: String, ext: String) -> Result<bool, String> {
    if base64.len() > MAX_SAVE_BINARY_BASE64_BYTES {
        return Err(format!("The file is too large to save (max {} MB).", MAX_SAVE_BINARY_BYTES / 1024 / 1024));
    }
    let bytes = tokio::task::spawn_blocking(move || BASE64.decode(base64.as_bytes()))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| "The data could not be read.".to_string())?;
    if bytes.len() > MAX_SAVE_BINARY_BYTES {
        return Err(format!("The file is too large to save (max {} MB).", MAX_SAVE_BINARY_BYTES / 1024 / 1024));
    }
    let ext: String = ext.chars().filter(|c| c.is_ascii_alphanumeric()).take(8).collect();
    let ext = if ext.is_empty() { "bin".to_string() } else { ext };
    let name: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' '))
        .take(80)
        .collect();
    let chosen = tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().set_file_name(&name).add_filter(ext.to_uppercase(), &[ext.as_str()]).blocking_save_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(chosen) = chosen else { return Ok(false) };
    let path = chosen.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, bytes).map_err(|e| format!("Could not save the file: {e}"))?;
    Ok(true)
}

fn mime_for(name: &str) -> &'static str {
    let ext = Path::new(name).extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "json" => "application/json",
        "xml" => "application/xml",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "gz" => "application/gzip",
        "csv" => "text/csv",
        "txt" | "log" => "text/plain",
        "html" | "htm" => "text/html",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "mp4" => "video/mp4",
        "mp3" => "audio/mpeg",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        _ => "application/octet-stream",
    }
}

/// Reads the file for a binary body. Same rule as form-data: only files picked on this computer.
async fn read_body_file(state: &AppState, src: &str) -> Result<(Vec<u8>, String), String> {
    if src.trim().is_empty() {
        return Err("Choose a file for the binary body.".into());
    }
    let shown = Path::new(src).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let approved: BTreeSet<String> = read_approved(state).into_iter().collect();
    let path = match canonical(src) {
        Some(p) if approved.contains(&p) => p,
        Some(_) => return Err(format!("\"{shown}\" was not chosen on this computer. Choose the file again to send it.")),
        None => return Err(format!("File not found: {src}. Choose it again.")),
    };
    let size = std::fs::metadata(&path).map_err(|e| format!("Cannot read \"{shown}\": {e}"))?.len();
    if size > MAX_UPLOAD_BYTES {
        return Err(format!("The file can be at most {} MB.", MAX_UPLOAD_BYTES / 1024 / 1024));
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || std::fs::read(path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("Cannot read \"{shown}\": {e}"))?;
    Ok((bytes, shown))
}

async fn build_form(state: &AppState, parts: Vec<FormPart>) -> Result<reqwest::multipart::Form, String> {
    let approved: BTreeSet<String> = read_approved(state).into_iter().collect();
    let mut form = reqwest::multipart::Form::new();
    let mut total: u64 = 0;
    for part in parts.into_iter().filter(|p| !p.key.trim().is_empty()) {
        let key = part.key.trim().to_string();
        if part.kind != "file" {
            form = form.text(key, part.value);
            continue;
        }
        let shown = Path::new(&part.src).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(key.clone());
        if part.src.trim().is_empty() {
            return Err(format!("Choose a file for the form field \"{key}\"."));
        }
        let path = match canonical(&part.src) {
            Some(p) if approved.contains(&p) => p,
            Some(_) => {
                return Err(format!(
                    "\"{shown}\" (field \"{key}\") was not chosen on this computer. Choose the file again to send it."
                ))
            }
            None => return Err(format!("File not found for field \"{key}\": {}. Choose it again.", part.src)),
        };
        let size = std::fs::metadata(&path).map_err(|e| format!("Cannot read \"{shown}\": {e}"))?.len();
        total += size;
        if total > MAX_UPLOAD_BYTES {
            return Err(format!("Files in one request can be at most {} MB in total.", MAX_UPLOAD_BYTES / 1024 / 1024));
        }
        let reading = path.clone();
        let bytes = tauri::async_runtime::spawn_blocking(move || std::fs::read(reading))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| format!("Cannot read \"{shown}\": {e}"))?;
        let file_part = reqwest::multipart::Part::bytes(bytes)
            .file_name(shown.clone())
            .mime_str(mime_for(&shown))
            .map_err(|e| e.to_string())?;
        form = form.part(key, file_part);
    }
    Ok(form)
}

// ---------- Updates ----------
//
// The update feed (latest.json) and installers are published in the public dakiya
// repository. Every update is signed; the app only installs one that matches the public key in
// tauri.conf.json (plugins.updater.pubkey). Development builds never update.

const REPO_URL: &str = "https://github.com/aria-dev/dakiya";
const RELEASES_URL: &str = "https://github.com/aria-dev/dakiya/releases/latest";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateInfo {
    version: String,
    current_version: String,
    notes: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdaterStatus {
    configured: bool,
    debug_build: bool,
    current_version: String,
    releases_url: String,
}

fn updater_pubkey_configured(app: &tauri::AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(Value::as_str)
        .is_some_and(|k| !k.trim().is_empty())
}

fn validate_external_url(url: &str) -> Result<reqwest::Url, String> {
    const ERR: &str = "Only Dakiya GitHub links can be opened.";
    let trimmed = url.trim();
    if trimmed != REPO_URL && !trimmed.starts_with(&format!("{REPO_URL}/")) {
        return Err(ERR.to_string());
    }
    let parsed = reqwest::Url::parse(trimmed).map_err(|_| ERR.to_string())?;
    if parsed.scheme() != "https"
        || parsed.host_str() != Some("github.com")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || (parsed.path() != "/aria-dev/dakiya" && !parsed.path().starts_with("/aria-dev/dakiya/"))
    {
        return Err(ERR.to_string());
    }
    Ok(parsed)
}

#[tauri::command]
fn get_updater_status(app: tauri::AppHandle) -> UpdaterStatus {
    UpdaterStatus {
        configured: updater_pubkey_configured(&app),
        debug_build: cfg!(debug_assertions),
        current_version: app.package_info().version.to_string(),
        releases_url: RELEASES_URL.to_string(),
    }
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let parsed = validate_external_url(&url)?;
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(parsed.as_str());
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("rundll32");
        c.args(["url.dll,FileProtocolHandler", parsed.as_str()]);
        c
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(parsed.as_str());
        c
    };
    cmd.spawn().map(|_| ()).map_err(|e| format!("Could not open link: {e}"))
}

/// Looks for a newer version. Returns None when this build is current or the updater is not configured.
#[tauri::command]
async fn check_update(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<Option<UpdateInfo>, String> {
    if cfg!(debug_assertions) || !updater_pubkey_configured(&app) {
        return Ok(None);
    }
    let updater = app.updater().map_err(|e| format!("Updates are not set up: {e}"))?;
    let found = updater.check().await.map_err(|e| format!("Could not check for updates: {e}"))?;
    let info = found.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        notes: u.body.clone(),
    });
    *state.pending_update.lock().map_err(|_| "Update state is unavailable.")? = found;
    Ok(info)
}

/// Downloads and installs the update found by `check_update`, then restarts the app.
#[tauri::command]
async fn install_update(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let update = state
        .pending_update
        .lock()
        .map_err(|_| "Update state is unavailable.")?
        .take()
        .ok_or("No update is waiting. Check for updates first.")?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| format!("The update could not be installed: {e}"))?;
    app.restart()
}

const MCP_SECRET_MASK: &str = "********";
const MCP_MAX_DETAIL_STR: usize = 400;
static MCP_ACTIVITY_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn next_mcp_activity_id() -> u64 {
    MCP_ACTIVITY_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

fn unix_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn is_sensitive_key(key: &str) -> bool {
    let compact: String = key
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| *c != '-' && *c != '_')
        .collect();
    compact.contains("token")
        || compact.contains("secret")
        || compact.contains("password")
        || compact.contains("apikey")
        || compact.contains("authorization")
        || compact.contains("cookie")
}

fn truncate_mcp_str(s: &str) -> String {
    let mut chars = s.chars();
    let prefix: String = chars.by_ref().take(MCP_MAX_DETAIL_STR).collect();
    if chars.next().is_some() {
        format!("{prefix}…")
    } else {
        prefix
    }
}

fn sanitize_mcp_value(v: &Value) -> Value {
    match v {
        Value::String(s) => Value::String(truncate_mcp_str(s)),
        Value::Array(items) => Value::Array(items.iter().map(sanitize_mcp_value).collect()),
        Value::Object(map) => {
            let row_is_secret = map.get("is_secret").and_then(Value::as_bool).unwrap_or(false)
                || map.get("key").and_then(Value::as_str).is_some_and(is_sensitive_key);
            let mut out = serde_json::Map::with_capacity(map.len());
            for (k, val) in map {
                let mask_val = match val {
                    Value::String(s) => {
                        !s.is_empty() && (is_sensitive_key(k) || (row_is_secret && k.eq_ignore_ascii_case("value")))
                    }
                    _ => false,
                };
                if mask_val {
                    out.insert(k.clone(), Value::String(MCP_SECRET_MASK.to_string()));
                } else {
                    out.insert(k.clone(), sanitize_mcp_value(val));
                }
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn parse_mcp_api_target(path: &str) -> (&'static str, Option<u64>) {
    let clean = path.split('?').next().unwrap_or(path);
    let rest = clean.strip_prefix("/api/").unwrap_or(clean);
    let mut parts = rest.split('/').filter(|s| !s.is_empty());
    let resource = match parts.next() {
        Some("workspaces") => "workspaces",
        Some("collections") => "collections",
        Some("folders") => "folders",
        Some("requests") => "requests",
        Some("saved-responses") => "saved-responses",
        Some("environments") => "environments",
        Some("variables") => "variables",
        _ => "http",
    };
    let resource_id = parts.next().and_then(|s| s.parse::<u64>().ok());
    (resource, resource_id)
}

fn emit_mcp_activity(app: &tauri::AppHandle, event: Value) {
    use tauri::Emitter;
    let _ = app.emit("mcp-activity", event);
}

#[allow(clippy::too_many_arguments)]
fn build_mcp_activity_event(
    kind: &str,
    method: &str,
    target: &str,
    resource: &str,
    resource_id: Option<u64>,
    status: Option<u16>,
    ok: bool,
    duration_ms: u64,
    fields: Vec<String>,
    summary: String,
    detail: Option<Value>,
) -> Value {
    let mut obj = serde_json::Map::new();
    obj.insert("id".to_string(), Value::from(next_mcp_activity_id()));
    obj.insert("ts".to_string(), Value::from(unix_millis()));
    obj.insert("kind".to_string(), Value::from(kind));
    obj.insert("method".to_string(), Value::from(method));
    obj.insert("target".to_string(), Value::from(target));
    obj.insert("resource".to_string(), Value::from(resource));
    if let Some(id) = resource_id {
        obj.insert("resource_id".to_string(), Value::from(id));
    }
    if let Some(code) = status {
        obj.insert("status".to_string(), Value::from(code));
    }
    obj.insert("ok".to_string(), Value::from(ok));
    obj.insert("duration_ms".to_string(), Value::from(duration_ms));
    obj.insert(
        "fields".to_string(),
        Value::Array(fields.into_iter().map(Value::String).collect()),
    );
    obj.insert("summary".to_string(), Value::from(summary));
    if let Some(d) = detail {
        obj.insert("detail".to_string(), sanitize_mcp_value(&d));
    }
    Value::Object(obj)
}

struct AppMcpBackend {
    app: tauri::AppHandle,
}

impl mcp::McpBackend for AppMcpBackend {
    fn api(&self, method: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
        let started = std::time::Instant::now();
        let method_upper = method.trim().to_ascii_uppercase();
        let kind = if method_upper == "GET" { "read" } else { "write" };
        let (resource, path_resource_id) = parse_mcp_api_target(path);
        let is_write_body = matches!(method_upper.as_str(), "POST" | "PATCH" | "PUT");
        let fields: Vec<String> = if is_write_body {
            body.as_ref()
                .and_then(Value::as_object)
                .map(|m| m.keys().cloned().collect())
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let sanitized_body = if is_write_body {
            body.as_ref().map(sanitize_mcp_value)
        } else {
            None
        };

        let mut status_code: Option<u16> = None;
        let result: Result<Value, String> = (|| {
            if !ALLOWED_METHODS.contains(&method_upper.as_str()) {
                return Err(format!("Unsupported method: {method_upper}"));
            }
            let state = self.app.state::<AppState>();
            if *state.local_mode.lock().map_err(|_| "State lock failed.".to_string())? {
                let mut guard = ensure_local_store(&state)?;
                let store = guard.as_mut().expect("local store initialized");
                let (res, dirty) = store.handle(&method_upper, path, body);
                if dirty {
                    let dir = state.data_dir.lock().map_err(|_| "Data dir lock failed.".to_string())?.clone();
                    store.save(dir.as_deref())?;
                }
                return res;
            }
            let server = current_server(&state)?;
            let url = validate_api_url(&server.api_url, path)?;
            let req_method =
                reqwest::Method::from_bytes(method_upper.as_bytes()).map_err(|e| format!("Invalid method: {e}"))?;
            let client = current_client(&state)?;
            let (status, resp_text) = tauri::async_runtime::block_on(async move {
                let mut req = client.request(req_method, url);
                if let Some(b) = body {
                    req = req.json(&b);
                }
                let resp = req.send().await.map_err(|e| format!("Could not reach the API: {e}"))?;
                let status = resp.status().as_u16();
                let text = resp.text().await.map_err(|e| format!("Could not read API response: {e}"))?;
                Ok::<(u16, String), String>((status, text))
            })?;
            status_code = Some(status);
            if status == 401 {
                return Err("Your session has expired. Sign in again.".to_string());
            }
            if status >= 400 {
                return Err(error_message(status, &resp_text));
            }
            if resp_text.trim().is_empty() {
                Ok(Value::Null)
            } else {
                serde_json::from_str(&resp_text).map_err(|e| format!("Invalid JSON from API: {e}"))
            }
        })();

        let duration_ms = started.elapsed().as_millis() as u64;
        let ok = result.is_ok();
        let resource_id = path_resource_id
            .or_else(|| result.as_ref().ok().and_then(|v| v.get("id")).and_then(Value::as_u64));
        let (summary, detail) = match &result {
            Ok(_) => {
                let s = if fields.is_empty() {
                    format!("{method_upper} {path}")
                } else {
                    format!("{method_upper} {path} [{}]", fields.join(", "))
                };
                (s, sanitized_body)
            }
            Err(err) => {
                let short = truncate_mcp_str(err);
                (format!("{method_upper} {path} — {short}"), Some(Value::String(short)))
            }
        };
        emit_mcp_activity(
            &self.app,
            build_mcp_activity_event(
                kind,
                &method_upper,
                path,
                resource,
                resource_id,
                status_code,
                ok,
                duration_ms,
                fields,
                summary,
                detail,
            ),
        );
        result
    }

    fn send_http(&self, method: &str, url: &str, headers: Vec<(String, String)>, body: Option<String>) -> Result<Value, String> {
        let method_upper = method.trim().to_ascii_uppercase();
        let started = std::time::Instant::now();
        let result: Result<(u16, Value), String> = (|| {
            let req_method = reqwest::Method::from_bytes(method_upper.as_bytes())
                .map_err(|e| format!("Invalid HTTP method: {e}"))?;
            let parsed = reqwest::Url::parse(url).map_err(|e| format!("Invalid URL: {e}"))?;
            if parsed.scheme() != "http" && parsed.scheme() != "https" {
                return Err("Only http:// and https:// URLs are allowed.".to_string());
            }
            let client = reqwest::Client::builder()
                .connect_timeout(SEND_CONNECT_TIMEOUT)
                .redirect(reqwest::redirect::Policy::limited(MAX_REDIRECTS))
                .build()
                .map_err(|e| format!("Could not create HTTP client: {e}"))?;
            tauri::async_runtime::block_on(async move {
                let mut req = client.request(req_method, parsed);
                for (k, v) in headers {
                    if let (Ok(name), Ok(val)) = (
                        reqwest::header::HeaderName::from_bytes(k.as_bytes()),
                        reqwest::header::HeaderValue::from_str(&v),
                    ) {
                        req = req.header(name, val);
                    }
                }
                if let Some(b) = body {
                    req = req.body(b);
                }
                let mut resp = req.send().await.map_err(|e| format!("Request failed: {e}"))?;
                let status = resp.status().as_u16();
                let status_text = resp.status().canonical_reason().unwrap_or("").to_string();
                let resp_headers: Vec<Value> = resp
                    .headers()
                    .iter()
                    .map(|(k, v)| serde_json::json!({ "key": k.as_str(), "value": v.to_str().unwrap_or("") }))
                    .collect();
                let mut buf = Vec::new();
                while let Some(chunk) = resp.chunk().await.map_err(|e| format!("Failed reading body: {e}"))? {
                    if buf.len() + chunk.len() > MAX_RESPONSE_BYTES {
                        return Err(format!("Response exceeded {} MB limit.", MAX_RESPONSE_BYTES / (1024 * 1024)));
                    }
                    buf.extend_from_slice(&chunk);
                }
                let duration_ms = started.elapsed().as_millis() as u64;
                let text = String::from_utf8_lossy(&buf).into_owned();
                Ok((
                    status,
                    serde_json::json!({
                        "status": status,
                        "status_text": status_text,
                        "headers": resp_headers,
                        "body": text,
                        "size_bytes": buf.len(),
                        "duration_ms": duration_ms,
                    }),
                ))
            })
        })();

        let duration_ms = started.elapsed().as_millis() as u64;
        match result {
            Ok((status, payload)) => {
                let ok = status < 400;
                let summary = format!("{method_upper} {url} → {status} ({duration_ms} ms)");
                emit_mcp_activity(
                    &self.app,
                    build_mcp_activity_event(
                        "send",
                        &method_upper,
                        url,
                        "http",
                        None,
                        Some(status),
                        ok,
                        duration_ms,
                        Vec::new(),
                        summary,
                        None,
                    ),
                );
                Ok(payload)
            }
            Err(err) => {
                let short = truncate_mcp_str(&err);
                let summary = format!("{method_upper} {url} — {short}");
                emit_mcp_activity(
                    &self.app,
                    build_mcp_activity_event(
                        "send",
                        &method_upper,
                        url,
                        "http",
                        None,
                        None,
                        false,
                        duration_ms,
                        Vec::new(),
                        summary,
                        Some(Value::String(short)),
                    ),
                );
                Err(err)
            }
        }
    }

    fn log_console(&self, method: &str, url: &str, status: Option<u16>, note: &str) {
        eprintln!("[MCP] {method} {url} status={status:?} {note}");
    }
}

fn sync_mcp_server(app: &tauri::AppHandle, state: &AppState, cfg: &mcp::McpConfig) {
    if cfg.enabled {
        let backend: Arc<dyn mcp::McpBackend> = Arc::new(AppMcpBackend { app: app.clone() });
        let _ = state.mcp_server.start(cfg.clone(), backend);
    } else {
        state.mcp_server.stop();
    }
}

#[tauri::command]
fn mcp_status(state: State<'_, AppState>) -> Result<mcp::McpStatus, String> {
    let cfg = state.mcp_config.lock().map_err(|_| "MCP config lock failed.".to_string())?.clone();
    Ok(state.mcp_server.status(&cfg))
}

#[tauri::command]
fn mcp_update_config(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
    port: u16,
    allow_write: bool,
    allow_send: bool,
) -> Result<mcp::McpStatus, String> {
    if port < 1024 {
        return Err("Choose a port between 1024 and 65535.".to_string());
    }
    let dir = state.data_dir.lock().map_err(|_| "Data dir lock failed.".to_string())?.clone();
    let cfg = {
        let mut guard = state.mcp_config.lock().map_err(|_| "MCP config lock failed.".to_string())?;
        guard.enabled = enabled;
        guard.port = port;
        guard.allow_write = allow_write;
        guard.allow_send = allow_send;
        if guard.token.trim().is_empty() {
            guard.token = mcp::generate_token();
        }
        mcp::save_config(dir.as_deref(), &guard)?;
        guard.clone()
    };
    sync_mcp_server(&app, &state, &cfg);
    Ok(state.mcp_server.status(&cfg))
}

#[tauri::command]
fn mcp_rotate_token(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<mcp::McpStatus, String> {
    let dir = state.data_dir.lock().map_err(|_| "Data dir lock failed.".to_string())?.clone();
    let cfg = {
        let mut guard = state.mcp_config.lock().map_err(|_| "MCP config lock failed.".to_string())?;
        guard.token = mcp::generate_token();
        mcp::save_config(dir.as_deref(), &guard)?;
        guard.clone()
    };
    if cfg.enabled {
        sync_mcp_server(&app, &state, &cfg);
    }
    Ok(state.mcp_server.status(&cfg))
}

#[tauri::command]
fn mcp_stop(state: State<'_, AppState>) -> Result<mcp::McpStatus, String> {
    let dir = state.data_dir.lock().map_err(|_| "Data dir lock failed.".to_string())?.clone();
    let (save_res, cfg) = {
        let mut guard = state.mcp_config.lock().map_err(|_| "MCP config lock failed.".to_string())?;
        guard.enabled = false;
        let save_res = mcp::save_config(dir.as_deref(), &guard);
        (save_res, guard.clone())
    };
    state.mcp_server.stop();
    save_res?;
    Ok(state.mcp_server.status(&cfg))
}

// ---------- Server management ----------

const SERVER_PROBE_TIMEOUT: Duration = Duration::from_secs(10);

fn build_servers_state(
    state: &AppState,
    cfg: servers::ServersConfig,
    session_reset: bool,
) -> Result<servers::ServersState, String> {
    let active = current_server(state)?;
    let env_override = active.env_override;
    Ok(servers::ServersState {
        active,
        default_api_url: state.default_api_url.clone(),
        default_auth_url: state.default_auth_url.clone(),
        env_override,
        servers: cfg.servers,
        session_reset,
    })
}

fn build_probe_client(origin_url: &str, allow_invalid: bool) -> Result<reqwest::Client, String> {
    let initial_host = reqwest::Url::parse(origin_url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_ascii_lowercase));
    let policy = reqwest::redirect::Policy::custom(move |attempt| {
        if allow_invalid && attempt.url().host_str().map(str::to_ascii_lowercase) != initial_host {
            return attempt.stop();
        }
        if attempt.previous().len() > MAX_REDIRECTS {
            attempt.error("too many redirects")
        } else {
            attempt.follow()
        }
    });
    reqwest::Client::builder()
        .connect_timeout(SERVER_PROBE_TIMEOUT)
        .timeout(SERVER_PROBE_TIMEOUT)
        .redirect(policy)
        .danger_accept_invalid_certs(allow_invalid)
        .build()
        .map_err(|e| format!("Could not create HTTP client: {e}"))
}

async fn probe_url(client: &reqwest::Client, url: &str) -> Result<(u16, u64), (u64, String, Option<String>)> {
    let started = Instant::now();
    match client.get(url).send().await {
        Ok(resp) => Ok((resp.status().as_u16(), started.elapsed().as_millis() as u64)),
        Err(err) => {
            let causes = error_causes(&err);
            let (kind, hint) = classify(&err, &causes);
            let detail = causes.last().cloned().unwrap_or_else(|| err.to_string());
            Err((started.elapsed().as_millis() as u64, format!("{kind} error: {detail}"), hint))
        }
    }
}

#[tauri::command]
fn list_servers(state: State<'_, AppState>) -> Result<servers::ServersState, String> {
    let dir = state.data_dir.lock().map_err(|_| "Data dir lock failed.".to_string())?.clone();
    let cfg = servers::load_config(dir.as_deref());
    build_servers_state(&state, cfg, false)
}

#[tauri::command]
fn save_server(
    state: State<'_, AppState>,
    input: servers::SaveServerInput,
    activate: Option<bool>,
) -> Result<servers::ServersState, String> {
    let dir = state.data_dir.lock().map_err(|_| "Data dir lock failed.".to_string())?.clone();
    let mut cfg = servers::load_config(dir.as_deref());
    let profile = servers::upsert_server(&mut cfg, input)?;
    let should_activate = activate.unwrap_or(false);
    let active_before = current_server(&state)?;
    let is_current = active_before.id.as_deref() == Some(profile.id.as_str());
    let endpoint_changed = is_current
        && (active_before.api_url != profile.api_url
            || active_before.auth_url != profile.auth_url
            || active_before.allow_invalid_certs != profile.allow_invalid_certs);

    if should_activate {
        cfg.active_id = Some(profile.id.clone());
    }
    let session_reset = should_activate || endpoint_changed;
    let fresh = if session_reset {
        Some(build_session_for(&servers::ActiveServer::from_profile(&profile))?)
    } else {
        None
    };

    servers::save_config(dir.as_deref(), &cfg)?;

    if let Some(session) = fresh {
        let next = servers::ActiveServer::from_profile(&profile);
        *state
            .server
            .lock()
            .map_err(|_| "Internal error: server lock poisoned.".to_string())? = next;
        replace_session(&state, session)?;
        set_user(&state, None)?;
        *state
            .local_mode
            .lock()
            .map_err(|_| "State lock failed.".to_string())? = false;
        set_slot_local(&state, false);
    } else if is_current && active_before.name.as_deref() != Some(profile.name.as_str()) {
        state
            .server
            .lock()
            .map_err(|_| "Internal error: server lock poisoned.".to_string())?
            .name = Some(profile.name);
    }

    build_servers_state(&state, cfg, session_reset)
}

#[tauri::command]
fn delete_server(state: State<'_, AppState>, id: String) -> Result<servers::ServersState, String> {
    let dir = state.data_dir.lock().map_err(|_| "Data dir lock failed.".to_string())?.clone();
    let mut cfg = servers::load_config(dir.as_deref());
    let was_active = servers::remove_server(&mut cfg, &id)?;
    let active_before = current_server(&state)?;
    let reset_active = was_active || active_before.id.as_deref() == Some(id.as_str());

    servers::save_config(dir.as_deref(), &cfg)?;

    if reset_active {
        let next = servers::ActiveServer::from_defaults(&state.default_api_url, &state.default_auth_url);
        reset_session_for(&state, next)?;
    }

    build_servers_state(&state, cfg, reset_active)
}

#[tauri::command]
fn select_server(state: State<'_, AppState>, id: Option<String>) -> Result<servers::ServersState, String> {
    let dir = state.data_dir.lock().map_err(|_| "Data dir lock failed.".to_string())?.clone();
    let mut cfg = servers::load_config(dir.as_deref());
    let next = match id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(target_id) => {
            let Some(profile) = cfg.servers.iter().find(|s| s.id == target_id) else {
                return Err("Server not found.".to_string());
            };
            cfg.active_id = Some(profile.id.clone());
            servers::ActiveServer::from_profile(profile)
        }
        None => {
            cfg.active_id = None;
            servers::ActiveServer::from_defaults(&state.default_api_url, &state.default_auth_url)
        }
    };

    let fresh = build_session_for(&next)?;
    servers::save_config(dir.as_deref(), &cfg)?;
    *state
        .server
        .lock()
        .map_err(|_| "Internal error: server lock poisoned.".to_string())? = next;
    replace_session(&state, fresh)?;
    set_user(&state, None)?;
    *state
        .local_mode
        .lock()
        .map_err(|_| "State lock failed.".to_string())? = false;
    set_slot_local(&state, false);

    build_servers_state(&state, cfg, true)
}

#[tauri::command]
async fn test_server_connection(
    api_url: String,
    auth_url: Option<String>,
    allow_invalid_certs: Option<bool>,
) -> Result<servers::ServerTestResult, String> {
    let norm_api = servers::normalize_server_url(&api_url)?;
    let norm_auth = match auth_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => servers::normalize_server_url(raw)?,
        None => norm_api.clone(),
    };
    let allow_invalid = allow_invalid_certs.unwrap_or(false);

    let api_client = build_probe_client(&norm_api, allow_invalid)?;
    let health_url = format!("{norm_api}/healthz/");
    let (api_probe_url, api_outcome) = match probe_url(&api_client, &health_url).await {
        Ok((code @ (404 | 405), latency_ms)) => {
            let me_url = format!("{norm_api}/api/me/");
            match probe_url(&api_client, &me_url).await {
                Ok(res) => (me_url, Ok(res)),
                Err(_) => (health_url.clone(), Ok((code, latency_ms))),
            }
        }
        other => (health_url, other),
    };
    let api = match api_outcome {
        Ok((code, latency_ms)) => {
            let (reachable, message) = match code {
                200..=299 => (true, format!("API reachable (HTTP {code})")),
                300..=399 => (true, format!("API reachable (redirect HTTP {code})")),
                401 | 403 => (true, format!("API reachable (auth required, HTTP {code})")),
                _ => (false, format!("API responded with HTTP {code}")),
            };
            servers::ProbeResult {
                url: api_probe_url,
                reachable,
                status: Some(code),
                latency_ms,
                message,
                hint: None,
            }
        }
        Err((latency_ms, message, hint)) => servers::ProbeResult {
            url: api_probe_url,
            reachable: false,
            status: None,
            latency_ms,
            message,
            hint,
        },
    };

    let auth = if norm_auth != norm_api {
        let auth_client = build_probe_client(&norm_auth, allow_invalid)?;
        let auth_probe_url = format!("{norm_auth}/api/state");
        let probe = match probe_url(&auth_client, &auth_probe_url).await {
            Ok((code, latency_ms)) => {
                let (reachable, message) = match code {
                    200..=299 => (true, format!("Auth service reachable (HTTP {code})")),
                    300..=399 => (true, format!("Auth service reachable (redirect HTTP {code})")),
                    400..=499 => (true, format!("Auth service reachable (HTTP {code})")),
                    _ => (false, format!("Auth service returned server error (HTTP {code})")),
                };
                servers::ProbeResult {
                    url: auth_probe_url,
                    reachable,
                    status: Some(code),
                    latency_ms,
                    message,
                    hint: None,
                }
            }
            Err((latency_ms, message, hint)) => servers::ProbeResult {
                url: auth_probe_url,
                reachable: false,
                status: None,
                latency_ms,
                message,
                hint,
            },
        };
        Some(probe)
    } else {
        None
    };

    let ok = api.reachable && auth.as_ref().map(|a| a.reachable).unwrap_or(true);
    let error = if ok {
        None
    } else if !api.reachable {
        Some(api.message.clone())
    } else {
        auth.as_ref().filter(|a| !a.reachable).map(|a| a.message.clone())
    };
    Ok(servers::ServerTestResult { ok, api, auth, error })
}

#[cfg(target_os = "macos")]
fn setup_macos_chrome(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};

    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_decorations(true);
        let _ = win.set_title_bar_style(tauri::TitleBarStyle::Overlay);
        let _ = win.set_title("");
    }

    let settings_item = MenuItemBuilder::with_id("app.settings", "Settings…").accelerator("CmdOrCtrl+,").build(app)?;
    let servers_item = MenuItemBuilder::with_id("app.servers", "Servers…").build(app)?;
    let mcp_item = MenuItemBuilder::with_id("app.mcp", "MCP Server…").build(app)?;
    let check_updates = MenuItemBuilder::with_id("app.check_updates", "Check for Updates…").build(app)?;
    let cert_exc = MenuItemBuilder::with_id("app.tls_exceptions", "Certificate Exceptions…").build(app)?;
    let sign_out = MenuItemBuilder::with_id("app.sign_out", "Sign Out").build(app)?;
    let app_menu = SubmenuBuilder::new(app, "Dakiya")
        .item(&PredefinedMenuItem::about(app, Some("About Dakiya"), None)?)
        .separator()
        .item(&settings_item)
        .item(&servers_item)
        .item(&mcp_item)
        .item(&check_updates)
        .item(&cert_exc)
        .separator()
        .item(&sign_out)
        .separator()
        .item(&PredefinedMenuItem::hide(app, None)?)
        .item(&PredefinedMenuItem::hide_others(app, None)?)
        .item(&PredefinedMenuItem::show_all(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::quit(app, None)?)
        .build()?;

    let file_menu = SubmenuBuilder::new(app, "File")
        .item(&MenuItemBuilder::with_id("file.new_request", "New Request").accelerator("CmdOrCtrl+N").build(app)?)
        .item(&MenuItemBuilder::with_id("file.new_folder", "New Folder").build(app)?)
        .item(&MenuItemBuilder::with_id("file.new_collection", "New Collection").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("file.new_environment", "New Environment").build(app)?)
        .item(&MenuItemBuilder::with_id("file.new_workspace", "New Workspace…").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("file.all_workspaces", "All Workspaces").build(app)?)
        .item(&MenuItemBuilder::with_id("file.environments", "Environments and Variables").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("file.close_tab", "Close Tab").accelerator("CmdOrCtrl+W").build(app)?)
        .item(&PredefinedMenuItem::close_window(app, None)?)
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .item(&PredefinedMenuItem::undo(app, None)?)
        .item(&PredefinedMenuItem::redo(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, None)?)
        .item(&PredefinedMenuItem::copy(app, None)?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&PredefinedMenuItem::select_all(app, None)?)
        .build()?;

    let view_menu = SubmenuBuilder::new(app, "View")
        .item(&MenuItemBuilder::with_id("view.sidebar", "Toggle Sidebar").accelerator("CmdOrCtrl+B").build(app)?)
        .item(&MenuItemBuilder::with_id("view.snippets", "Toggle Code Snippets").build(app)?)
        .item(&MenuItemBuilder::with_id("view.console", "Toggle Console").accelerator("CmdOrCtrl+Alt+C").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("theme.light", "Light Theme").build(app)?)
        .item(&MenuItemBuilder::with_id("theme.dark", "Dark Theme").build(app)?)
        .item(&MenuItemBuilder::with_id("theme.system", "Use System Theme").build(app)?)
        .item(&MenuItemBuilder::with_id("theme.picker", "Colour Themes…").build(app)?)
        .separator()
        .item(&PredefinedMenuItem::fullscreen(app, None)?)
        .build()?;

    let window_menu = SubmenuBuilder::new(app, "Window")
        .item(&PredefinedMenuItem::minimize(app, None)?)
        .item(&PredefinedMenuItem::maximize(app, Some("Zoom"))?)
        .separator()
        .item(&PredefinedMenuItem::bring_all_to_front(app, None)?)
        .build()?;

    let menu = MenuBuilder::new(app)
        .item(&app_menu)
        .item(&file_menu)
        .item(&edit_menu)
        .item(&view_menu)
        .item(&window_menu)
        .build()?;
    app.set_menu(menu)?;
    Ok(())
}

fn main() {
    let default_api_raw = option_env!("DAKIYA_API_URL").unwrap_or("https://api.dakiya.localhost");
    let default_auth_raw = option_env!("DAKIYA_AUTH_URL").unwrap_or("https://auth.dakiya.localhost");
    let default_api_url = servers::normalize_or_trim(default_api_raw);
    let default_auth_url = servers::normalize_or_trim(default_auth_raw);
    let env_api = std::env::var("DAKIYA_API_URL").ok();
    let env_auth = std::env::var("DAKIYA_AUTH_URL").ok();
    let (initial_server, _cfg, env_override) = servers::resolve_initial_server(
        None,
        &default_api_url,
        &default_auth_url,
        env_api.as_deref(),
        env_auth.as_deref(),
    );
    let state = AppState {
        session: Mutex::new(build_session_for(&initial_server).expect("could not create the HTTP client")),
        server: Mutex::new(initial_server),
        default_api_url,
        default_auth_url,
        env_override,
        user: Mutex::new(None),
        instance: Mutex::new(None),
        data_dir: Mutex::new(None),
        send_cancel: Mutex::new(None),
        pending_update: Mutex::new(None),
        previews: Mutex::new(PreviewStore::default()),
        local_mode: Mutex::new(std::env::var("DAKIYA_LOCAL").is_ok_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))),
        local_store: Mutex::new(None),
        mcp_server: Arc::new(mcp::McpServer::new()),
        mcp_config: Mutex::new(mcp::McpConfig::default()),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(state)
        .register_uri_scheme_protocol("dkpreview", |ctx, request| preview_response(ctx.app_handle(), request.uri().path()))
        .setup(|app| {
            if let Ok(dir) = app.path().app_local_data_dir() {
                let instance = claim_slot(&dir);
                let state = app.state::<AppState>();
                *state.data_dir.lock().expect("data dir lock") = Some(dir.clone());
                if !state.env_override {
                    let (resolved, _, _) = servers::resolve_initial_server(
                        Some(&dir),
                        &state.default_api_url,
                        &state.default_auth_url,
                        None,
                        None,
                    );
                    if resolved.id.is_some() {
                        if let Ok(fresh) = build_session_for(&resolved) {
                            *state.server.lock().expect("server lock") = resolved;
                            *state.session.lock().expect("session lock") = fresh;
                        }
                    }
                }
                let cfg = mcp::load_config(Some(&dir));
                *state.mcp_config.lock().expect("mcp config lock") = cfg.clone();
                if cfg.enabled {
                    let backend: Arc<dyn mcp::McpBackend> = Arc::new(AppMcpBackend { app: app.handle().clone() });
                    let _ = state.mcp_server.start(cfg, backend);
                }
                let mut guard = state.instance.lock().expect("instance lock");
                *guard = instance;
                drop(guard);
            }
            #[cfg(target_os = "macos")]
            setup_macos_chrome(app)?;
            Ok(())
        })
        .on_menu_event(|app, event| {
            #[cfg(target_os = "macos")]
            {
                use tauri::Emitter;
                let _ = app.emit("menu-action", event.id().as_ref());
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        })
        .invoke_handler(tauri::generate_handler![
            enter_local_mode,
            login,
            logout,
            restore_session,
            remembered_accounts,
            use_account,
            forget_remembered,
            api_call,
            send_request,
            cancel_request,
            pick_file,
            save_text_file,
            save_binary_file,
            preview_store,
            check_update,
            install_update,
            get_updater_status,
            open_external_url,
            mcp_status,
            mcp_update_config,
            mcp_rotate_token,
            mcp_stop,
            list_servers,
            save_server,
            delete_server,
            select_server,
            test_server_connection
        ])
        .run(tauri::generate_context!())
        .expect("error while running Dakiya");
}

#[cfg(test)]
mod binary_body_tests {
    use super::{
        classify, is_binary_body, preview_mime, restore_cookies, strip_verbatim_prefix, validate_api_url, with_base,
    };
    use reqwest::cookie::{CookieStore, Jar};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::time::Duration;

    #[test]
    fn preview_types_and_base() {
        assert_eq!(preview_mime("text/html; charset=utf-8"), Some("text/html; charset=utf-8"));
        assert_eq!(preview_mime("IMAGE/PNG"), Some("image/png"));
        assert_eq!(preview_mime("application/javascript"), None);
        assert_eq!(preview_mime("text/xml"), None);
        let page = with_base("<html><HEAD><title>x</title></HEAD></html>", "https://a.test/p/");
        assert!(page.contains("<HEAD><base href=\"https://a.test/p/\"><title>"));
        assert_eq!(with_base("<p>hi</p>", "https://a.test/"), "<base href=\"https://a.test/\"><p>hi</p>");
        assert_eq!(with_base("<p>hi</p>", "file:///c:/x"), "<p>hi</p>");
        assert_eq!(with_base("<base href=\"/z/\"><p/>", "https://a.test/"), "<base href=\"/z/\"><p/>");
    }

    #[test]
    fn with_base_handles_prefix_tags_whitespace_and_ampersands() {
        assert_eq!(
            with_base("<header><p>nav</p></header>", "https://a.test/"),
            "<base href=\"https://a.test/\"><header><p>nav</p></header>"
        );
        assert_eq!(
            with_base("<header><h1>x</h1></header><head><title>t</title></head>", "https://a.test/"),
            "<header><h1>x</h1></header><head><base href=\"https://a.test/\"><title>t</title></head>"
        );
        assert_eq!(
            with_base("<heading>h</heading>", "https://a.test/"),
            "<base href=\"https://a.test/\"><heading>h</heading>"
        );
        assert_eq!(
            with_base("<base\nhref=\"/z/\"><p/>", "https://a.test/"),
            "<base\nhref=\"/z/\"><p/>"
        );
        assert_eq!(
            with_base("<base\thref=\"/z/\"><p/>", "https://a.test/"),
            "<base\thref=\"/z/\"><p/>"
        );
        assert_eq!(
            with_base("<p>hi</p>", "https://a.test/?a=1&b=2\"<>"),
            "<base href=\"https://a.test/?a=1&amp;b=2%22%3C%3E\"><p>hi</p>"
        );
    }

    #[test]
    fn validate_api_url_restricts_origin_and_prefix() {
        let base = "https://api.dakiya.test";
        let ok = validate_api_url(base, "/api/workspaces/?a=1").unwrap();
        assert_eq!(ok.as_str(), "https://api.dakiya.test/api/workspaces/?a=1");
        assert!(validate_api_url(base, "//evil.com/api/me/").is_err());
        assert!(validate_api_url(base, "/api/../admin/").is_err());
        assert!(validate_api_url(base, "/api/x?next=https://evil.com").is_err());
        assert!(validate_api_url(base, "/other/path").is_err());
        assert!(validate_api_url("https://api.dakiya.test:8443", "/api/me/").is_ok());
        assert!(validate_api_url("not-a-url", "/api/me/").is_err());
        // Host/scheme/port mismatch check via malformed base/path combinations.
        assert!(validate_api_url(base, "/api@evil.com/").is_err());
        assert!(validate_api_url(base, "/api\\@evil.com/").is_err());
    }

    #[test]
    fn strip_verbatim_prefix_handles_windows_and_posix() {
        assert_eq!(strip_verbatim_prefix(r"\\?\C:\foo\bar.txt"), r"C:\foo\bar.txt");
        assert_eq!(strip_verbatim_prefix(r"\\?\UNC\server\share\file.txt"), r"\\server\share\file.txt");
        assert_eq!(strip_verbatim_prefix("/Users/alice/file.txt"), "/Users/alice/file.txt");
        assert_eq!(strip_verbatim_prefix(r"C:\normal\path.txt"), r"C:\normal\path.txt");
    }

    #[test]
    fn restore_cookies_respects_scheme_for_secure_flag() {
        let jar = Jar::default();
        restore_cookies(&jar, "https://api.test", "sid=abc");
        let https_url = reqwest::Url::parse("https://api.test/api/me/").unwrap();
        let downgraded = reqwest::Url::parse("http://api.test/api/me/").unwrap();
        assert_eq!(jar.cookies(&https_url).and_then(|v| v.to_str().ok().map(str::to_string)).as_deref(), Some("sid=abc"));
        assert!(jar.cookies(&downgraded).is_none());

        let http_jar = Jar::default();
        restore_cookies(&http_jar, "http://127.0.0.1:8080", "sid=xyz");
        let http_url = reqwest::Url::parse("http://127.0.0.1:8080/api/me/").unwrap();
        assert_eq!(http_jar.cookies(&http_url).and_then(|v| v.to_str().ok().map(str::to_string)).as_deref(), Some("sid=xyz"));
    }

    #[test]
    fn classify_maps_constructible_errors() {
        let builder_err = reqwest::Client::new().get("http://[invalid").build().unwrap_err();
        let (kind, hint) = classify(&builder_err, &[builder_err.to_string()]);
        assert_eq!(kind, "Setup");
        assert!(hint.is_some());

        // TLS cause string classification.
        let (kind, hint) = classify(&builder_err, &["invalid peer certificate: UnknownIssuer".to_string()]);
        assert_eq!(kind, "TLS");
        assert!(hint.unwrap().contains("not signed by a trusted authority"));

        // Redirect blocked due to ignore_tls.
        let (kind, hint) = classify(
            &builder_err,
            &["redirect to a different host blocked because TLS verification is disabled".to_string()],
        );
        assert_eq!(kind, "Redirect");
        assert!(hint.unwrap().contains("TLS certificate checks are disabled"));

        // DNS cause string classification.
        let (kind, _) = classify(&builder_err, &["dns error: failed to lookup address information".to_string()]);
        assert_eq!(kind, "DNS");

        // Actual timeout error against a silent local listener.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 256];
                let _ = stream.read(&mut buf);
                std::thread::sleep(Duration::from_millis(500));
            }
        });
        let timeout_err = tauri::async_runtime::block_on(async {
            reqwest::Client::builder()
                .timeout(Duration::from_millis(100))
                .build()
                .unwrap()
                .get(format!("http://{addr}/"))
                .send()
                .await
                .unwrap_err()
        });
        let (kind, hint) = classify(&timeout_err, &[timeout_err.to_string()]);
        assert_eq!(kind, "Timeout");
        assert!(hint.is_some());

        // Actual redirect-limit error against a self-redirecting listener.
        let rlistener = TcpListener::bind("127.0.0.1:0").unwrap();
        let raddr = rlistener.local_addr().unwrap();
        std::thread::spawn(move || {
            for _ in 0..3 {
                if let Ok((mut stream, _)) = rlistener.accept() {
                    let mut buf = [0u8; 256];
                    let _ = stream.read(&mut buf);
                    let _ = write!(stream, "HTTP/1.1 302 Found\r\nLocation: http://{raddr}/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                }
            }
        });
        let redir_err = tauri::async_runtime::block_on(async {
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::limited(1))
                .build()
                .unwrap()
                .get(format!("http://{raddr}/"))
                .send()
                .await
                .unwrap_err()
        });
        let (kind, hint) = classify(&redir_err, &[redir_err.to_string()]);
        assert_eq!(kind, "Redirect");
        assert!(hint.is_some());
    }

    #[test]
    fn detects_binary() {
        assert!(is_binary_body("image/png", b"\x89PNG"));
        assert!(is_binary_body("application/pdf; charset=binary", b"%PDF-1.7"));
        assert!(is_binary_body("application/octet-stream", &[0xff, 0xfe, 0x00]));
        assert!(!is_binary_body("image/svg+xml", b"<svg/>"));
        assert!(!is_binary_body("application/json", b"{}"));
        assert!(!is_binary_body("text/html; charset=utf-8", "<p>नमस्ते</p>".as_bytes()));
    }
}

#[cfg(test)]
mod send_timeout_tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::time::Duration;

    /// A server that answers at once, then sends the body in pieces with pauses between them.
    fn trickle_server(pieces: usize, pause: Duration) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf);
            let body_len = pieces * 2;
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {body_len}\r\nConnection: close\r\n\r\n").unwrap();
            for _ in 0..pieces {
                std::thread::sleep(pause);
                stream.write_all(b"ok").unwrap();
                stream.flush().unwrap();
            }
        });
        format!("http://{addr}/")
    }

    fn client(idle: Duration) -> reqwest::Client {
        reqwest::Client::builder().connect_timeout(Duration::from_secs(5)).read_timeout(idle).build().unwrap()
    }

    #[test]
    fn slow_body_longer_than_idle_limit_still_arrives() {
        // 4 pauses of 700 ms = 2.8 s in total, with an idle limit of 1.5 s.
        let url = trickle_server(4, Duration::from_millis(700));
        let body = tauri::async_runtime::block_on(async { client(Duration::from_millis(1500)).get(url).send().await?.text().await });
        assert_eq!(body.unwrap(), "okokokok");
    }

    #[test]
    fn silence_longer_than_idle_limit_times_out() {
        let url = trickle_server(2, Duration::from_millis(1500));
        let result = tauri::async_runtime::block_on(async { client(Duration::from_millis(500)).get(url).send().await?.text().await });
        assert!(result.unwrap_err().is_timeout());
    }
}

#[cfg(test)]
mod mcp_activity_tests {
    use super::{parse_mcp_api_target, sanitize_mcp_value, MCP_MAX_DETAIL_STR, MCP_SECRET_MASK};
    use serde_json::json;

    #[test]
    fn sanitize_mcp_value_masks_secrets_and_preserves_non_secrets() {
        let long_text = "a".repeat(MCP_MAX_DETAIL_STR + 50);
        let input = json!({
            "name": "Get users",
            "auth_config": {
                "type": "bearer",
                "token": "eyJhbGciOiJIUzI1NiJ9.secret"
            },
            "password": "hunter2",
            "api_key": "k-123",
            "apikey": "k-456",
            "headers": [
                { "key": "X-Api-Key", "value": "sk-live-secret" },
                { "key": "Authorization", "value": "Bearer abc" },
                { "key": "Cookie", "value": "session=xyz" },
                { "key": "Accept", "value": "application/json" }
            ],
            "variables": [
                { "key": "CUSTOM_VAL", "value": "top-secret", "is_secret": true },
                { "key": "EMPTY_SECRET", "value": "", "is_secret": true },
                { "key": "baseUrl", "value": "https://api.example.com", "is_secret": false }
            ],
            "notes": long_text
        });

        let out = sanitize_mcp_value(&input);
        assert_eq!(out["name"], "Get users");
        assert_eq!(out["auth_config"]["type"], "bearer");
        assert_eq!(out["auth_config"]["token"], MCP_SECRET_MASK);
        assert_eq!(out["password"], MCP_SECRET_MASK);
        assert_eq!(out["api_key"], MCP_SECRET_MASK);
        assert_eq!(out["apikey"], MCP_SECRET_MASK);

        assert_eq!(out["headers"][0]["key"], "X-Api-Key");
        assert_eq!(out["headers"][0]["value"], MCP_SECRET_MASK);
        assert_eq!(out["headers"][1]["value"], MCP_SECRET_MASK);
        assert_eq!(out["headers"][2]["value"], MCP_SECRET_MASK);
        assert_eq!(out["headers"][3]["key"], "Accept");
        assert_eq!(out["headers"][3]["value"], "application/json");

        assert_eq!(out["variables"][0]["key"], "CUSTOM_VAL");
        assert_eq!(out["variables"][0]["value"], MCP_SECRET_MASK);
        assert_eq!(out["variables"][0]["is_secret"], true);
        assert_eq!(out["variables"][1]["value"], "");
        assert_eq!(out["variables"][2]["key"], "baseUrl");
        assert_eq!(out["variables"][2]["value"], "https://api.example.com");

        let notes = out["notes"].as_str().unwrap();
        assert!(notes.ends_with('…'));
        assert_eq!(notes.chars().count(), MCP_MAX_DETAIL_STR + 1);
    }

    #[test]
    fn parse_mcp_api_target_extracts_resource_and_id() {
        assert_eq!(parse_mcp_api_target("/api/requests/2/"), ("requests", Some(2)));
        assert_eq!(parse_mcp_api_target("/api/saved-responses/?collection=1"), ("saved-responses", None));
        assert_eq!(parse_mcp_api_target("/api/workspaces/"), ("workspaces", None));
        assert_eq!(parse_mcp_api_target("/api/variables/42/"), ("variables", Some(42)));
        assert_eq!(parse_mcp_api_target("/api/environments/7/"), ("environments", Some(7)));
    }
}

#[cfg(test)]
mod external_url_tests {
    use super::{validate_external_url, RELEASES_URL, REPO_URL};

    #[test]
    fn validate_external_url_allowlists_repo_and_releases() {
        assert_eq!(validate_external_url(REPO_URL).unwrap().as_str(), REPO_URL);
        assert_eq!(validate_external_url(RELEASES_URL).unwrap().as_str(), RELEASES_URL);
        assert!(validate_external_url("https://github.com/aria-dev/dakiya/releases/tag/v1.0.0").is_ok());
        assert!(validate_external_url("https://github.com/aria-dev/dakiya/issues/45").is_ok());

        for bad in [
            "https://github.com/aria-dev/dakiya-evil",
            "https://github.com/aria-dev/dakiya-evil/releases/latest",
            "https://evil.com/aria-dev/dakiya",
            "https://evil.com/aria-dev/dakiya/releases/latest",
            "javascript:alert(1)",
            "http://github.com/aria-dev/dakiya",
            "http://github.com/aria-dev/dakiya/releases/latest",
            "https://user:pass@github.com/aria-dev/dakiya",
            "https://github.com/aria-dev/dakiya/../other",
            "https://github.com/aria-dev/dakiya/%2e%2e/other",
            "not-a-url",
            "",
        ] {
            assert_eq!(
                validate_external_url(bad).unwrap_err(),
                "Only Dakiya GitHub links can be opened.",
                "expected rejection for {bad}"
            );
        }
    }
}

#[cfg(test)]
mod local_slot_tests {
    use super::{slot_prefers_local, update_slot_local, AccountsFile};

    #[test]
    fn persists_local_mode_per_slot_without_username_collision() {
        let mut file = AccountsFile::default();
        file.slots.insert("0".to_string(), "alice".to_string());
        file.slots.insert("1".to_string(), "local".to_string());

        assert!(!slot_prefers_local(&file, Some("0")));
        assert!(!slot_prefers_local(&file, Some("1")));
        assert!(!slot_prefers_local(&file, None));

        // Entering local mode on slot 0 sets local_slots["0"] and clears slots["0"], leaving slot 1 untouched.
        update_slot_local(&mut file, "0", true);
        assert!(slot_prefers_local(&file, Some("0")));
        assert!(!file.slots.contains_key("0"));
        assert!(!slot_prefers_local(&file, Some("1")));
        assert_eq!(file.slots.get("1").map(String::as_str), Some("local"));

        // Roundtrip serialization keeps existing schema compatible.
        let json = serde_json::to_string(&file).unwrap();
        let parsed: AccountsFile = serde_json::from_str(&json).unwrap();
        assert!(slot_prefers_local(&parsed, Some("0")));
        assert!(!slot_prefers_local(&parsed, Some("1")));

        // Leaving local mode clears only slot 0.
        update_slot_local(&mut file, "0", false);
        assert!(!slot_prefers_local(&file, Some("0")));

        // Older accounts.json files without local_slots deserialize cleanly.
        let legacy: AccountsFile = serde_json::from_str(r#"{"accounts":["alice"],"slots":{"0":"alice"}}"#).unwrap();
        assert!(!slot_prefers_local(&legacy, Some("0")));
    }
}
