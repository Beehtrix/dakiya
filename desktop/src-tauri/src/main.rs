// Hide the extra console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

const ALLOWED_METHODS: [&str; 7] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

// ---------- Shared types ----------

#[derive(Serialize, Deserialize, Clone)]
struct KeyValue {
    key: String,
    value: String,
}

// ---------- App state and sessions ----------

struct AppState {
    api_base: String,
    auth_base: String,
    /// Cookie-enabled client that holds the Authelia session. Replaced on sign-out.
    session: Mutex<reqwest::Client>,
}

fn env_url(name: &str, default: &str) -> String {
    std::env::var(name)
        .unwrap_or_else(|_| default.to_string())
        .trim_end_matches('/')
        .to_string()
}

/// Builds the client used for Fiberline's own API and sign-in.
///
/// Only for local development: set FIBERLINE_ACCEPT_INVALID_CERTS=1 so the local Caddy CA is accepted.
/// Never set it on a real install. The client for arbitrary user requests (send_request) is always strict.
fn new_session_client() -> Result<reqwest::Client, String> {
    let accept_invalid = std::env::var("FIBERLINE_ACCEPT_INVALID_CERTS")
        .map(|v| v == "1")
        .unwrap_or(false);
    reqwest::Client::builder()
        .cookie_store(true)
        .timeout(REQUEST_TIMEOUT)
        .danger_accept_invalid_certs(accept_invalid)
        .build()
        .map_err(|e| format!("Could not create HTTP client: {e}"))
}

fn current_client(state: &AppState) -> Result<reqwest::Client, String> {
    state
        .session
        .lock()
        .map(|guard| guard.clone())
        .map_err(|_| "Internal error: session lock poisoned.".to_string())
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
#[tauri::command]
async fn login(state: State<'_, AppState>, username: String, password: String) -> Result<Value, String> {
    let client = current_client(&state)?;
    let body = FirstFactorBody {
        username: username.trim(),
        password: &password,
        keep_me_logged_in: false,
    };

    let response = client
        .post(format!("{}/api/firstfactor", state.auth_base))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Could not reach the sign-in service: {e}"))?;

    if !response.status().is_success() {
        return Err("Sign-in failed. Check your username and password.".to_string());
    }

    let me = client
        .get(format!("{}/api/me/", state.api_base))
        .send()
        .await
        .map_err(|e| format!("Signed in, but could not reach the API: {e}"))?;
    if !me.status().is_success() {
        return Err("Signed in, but the API did not accept the session.".to_string());
    }
    me.json::<Value>()
        .await
        .map_err(|e| format!("Unexpected response from the API: {e}"))
}

/// Drops the session cookies by replacing the client.
#[tauri::command]
fn logout(state: State<'_, AppState>) -> Result<(), String> {
    let fresh = new_session_client()?;
    let mut guard = state
        .session
        .lock()
        .map_err(|_| "Internal error: session lock poisoned.".to_string())?;
    *guard = fresh;
    Ok(())
}

// ---------- Fiberline API proxy ----------

#[derive(Deserialize)]
struct ApiCall {
    method: String,
    path: String,
    #[serde(default)]
    body: Option<Value>,
}

/// Calls the Fiberline backend. The path must start with /api/ so the webview cannot reach other hosts.
#[tauri::command]
async fn api_call(state: State<'_, AppState>, call: ApiCall) -> Result<Value, String> {
    if !call.path.starts_with("/api/") || call.path.contains("://") || call.path.contains("..") {
        return Err("Invalid API path.".to_string());
    }
    let method = call.method.trim().to_ascii_uppercase();
    if !ALLOWED_METHODS.contains(&method.as_str()) {
        return Err(format!("Unsupported method: {method}"));
    }
    let method = reqwest::Method::from_bytes(method.as_bytes())
        .map_err(|e| format!("Invalid method: {e}"))?;

    let client = current_client(&state)?;
    let mut request = client.request(method, format!("{}{}", state.api_base, call.path));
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
        if let Some(detail) = value.get("detail").and_then(Value::as_str) {
            return detail.to_string();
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendRequestInput {
    method: String,
    url: String,
    #[serde(default)]
    headers: Vec<KeyValue>,
    body: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SendResponse {
    status: u16,
    status_text: String,
    headers: Vec<KeyValue>,
    body: String,
    duration_ms: u64,
    size_bytes: usize,
}

/// Sends one HTTP request from the desktop app and returns the response.
///
/// This uses a separate client with no Fiberline session cookies, so credentials for the
/// API under test never leak to Fiberline and the Fiberline session never leaks to other hosts.
#[tauri::command]
async fn send_request(input: SendRequestInput) -> Result<SendResponse, String> {
    let method = input.method.trim().to_ascii_uppercase();
    if !ALLOWED_METHODS.contains(&method.as_str()) {
        return Err(format!("Unsupported method: {method}"));
    }

    let url = reqwest::Url::parse(input.url.trim()).map_err(|e| format!("Invalid URL: {e}"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Only http and https URLs are supported.".to_string());
    }

    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|e| format!("Could not create HTTP client: {e}"))?;

    let method = reqwest::Method::from_bytes(method.as_bytes())
        .map_err(|e| format!("Invalid method: {e}"))?;

    let mut request = client.request(method, url);
    for header in input.headers.iter().filter(|h| !h.key.trim().is_empty()) {
        request = request.header(header.key.trim(), header.value.as_str());
    }
    if let Some(body) = input.body.filter(|b| !b.is_empty()) {
        request = request.body(body);
    }

    let started = Instant::now();
    let response = request
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;

    let status = response.status();
    let headers = response
        .headers()
        .iter()
        .map(|(name, value)| KeyValue {
            key: name.to_string(),
            value: value.to_str().unwrap_or("<non-text value>").to_string(),
        })
        .collect();

    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("Could not read response body: {e}"))?;

    Ok(SendResponse {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or("").to_string(),
        headers,
        body: String::from_utf8_lossy(&bytes).into_owned(),
        duration_ms: started.elapsed().as_millis() as u64,
        size_bytes: bytes.len(),
    })
}

fn main() {
    let state = AppState {
        api_base: env_url("FIBERLINE_API_URL", "https://api.fiberline.localhost"),
        auth_base: env_url("FIBERLINE_AUTH_URL", "https://auth.fiberline.localhost"),
        session: Mutex::new(new_session_client().expect("could not create the HTTP client")),
    };

    tauri::Builder::default()
        .manage(state)
        .invoke_handler(tauri::generate_handler![login, logout, api_call, send_request])
        .run(tauri::generate_context!())
        .expect("error while running Fiberline");
}
