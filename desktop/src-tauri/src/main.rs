// Hide the extra console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

const ALLOWED_METHODS: [&str; 7] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Serialize, Deserialize, Clone)]
struct KeyValue {
    key: String,
    value: String,
}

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
/// The webview only sends the request description. Validation happens here, in Rust.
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
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![send_request])
        .run(tauri::generate_context!())
        .expect("error while running Fiberline");
}
