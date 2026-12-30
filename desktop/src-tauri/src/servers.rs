//! In-app server profile management and persistence (`servers.json`).
//!
//! Stores user-defined API/Auth server origins atomically with mode `0o600` on Unix.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::Path;

use serde::{Deserialize, Serialize};

const CONFIG_FILE: &str = "servers.json";
const MAX_NAME_LEN: usize = 80;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct ServerProfile {
    pub id: String,
    pub name: String,
    pub api_url: String,
    pub auth_url: String,
    #[serde(default)]
    pub allow_invalid_certs: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct ServersConfig {
    #[serde(default)]
    pub active_id: Option<String>,
    #[serde(default)]
    pub servers: Vec<ServerProfile>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct ActiveServer {
    pub id: Option<String>,
    pub name: Option<String>,
    pub api_url: String,
    pub auth_url: String,
    pub allow_invalid_certs: bool,
    pub env_override: bool,
}

impl ActiveServer {
    pub fn from_profile(profile: &ServerProfile) -> Self {
        Self {
            id: Some(profile.id.clone()),
            name: Some(profile.name.clone()),
            api_url: profile.api_url.clone(),
            auth_url: profile.auth_url.clone(),
            allow_invalid_certs: profile.allow_invalid_certs,
            env_override: false,
        }
    }

    pub fn from_defaults(default_api_url: &str, default_auth_url: &str) -> Self {
        Self {
            id: None,
            name: None,
            api_url: default_api_url.to_string(),
            auth_url: default_auth_url.to_string(),
            allow_invalid_certs: false,
            env_override: false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct ServersState {
    pub active: ActiveServer,
    pub default_api_url: String,
    pub default_auth_url: String,
    pub env_override: bool,
    pub servers: Vec<ServerProfile>,
    pub session_reset: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SaveServerInput {
    pub id: Option<String>,
    pub name: String,
    pub api_url: String,
    pub auth_url: Option<String>,
    pub allow_invalid_certs: Option<bool>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ProbeResult {
    pub url: String,
    pub reachable: bool,
    pub status: Option<u16>,
    pub latency_ms: u64,
    pub message: String,
    pub hint: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ServerTestResult {
    pub ok: bool,
    pub api: ProbeResult,
    pub auth: Option<ProbeResult>,
    pub error: Option<String>,
}

// ---------- Validation & normalization ----------

/// Validates and normalizes a server origin URL (`scheme://host[:port]`, no trailing slash).
pub fn normalize_server_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Enter a server URL, e.g. https://api.example.com.".to_string());
    }
    let url = reqwest::Url::parse(trimmed)
        .map_err(|e| format!("Invalid server URL: {e}"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Only http:// and https:// server URLs are supported.".to_string());
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err("Server URL must include a valid host name or IP address.".to_string());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Server URL must not include a username or password.".to_string());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("Server URL must not include a query string or fragment.".to_string());
    }
    let path = url.path();
    if !path.is_empty() && path != "/" {
        return Err(
            "Enter only the server origin (no path), e.g. https://api.example.com or http://127.0.0.1:8000."
                .to_string(),
        );
    }
    Ok(url.origin().ascii_serialization())
}

pub fn normalize_or_trim(raw: &str) -> String {
    normalize_server_url(raw).unwrap_or_else(|_| raw.trim().trim_end_matches('/').to_string())
}

fn validate_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Enter a name for this server.".to_string());
    }
    if trimmed.chars().count() > MAX_NAME_LEN {
        return Err(format!("Server name must be at most {MAX_NAME_LEN} characters."));
    }
    Ok(trimmed.to_string())
}

// ---------- ID generation ----------

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        s.push(HEX[(b >> 4) as usize] as char);
        s.push(HEX[(b & 0x0f) as usize] as char);
    }
    s
}

fn fill_random_bytes(bytes: &mut [u8; 8]) {
    #[cfg(unix)]
    {
        use std::fs::File;
        use std::io::Read;
        if let Ok(mut f) = File::open("/dev/urandom") {
            if f.read_exact(bytes).is_ok() {
                return;
            }
        }
    }
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};

    let pid = std::process::id();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let addr = bytes.as_ptr() as usize;

    let mut hasher = RandomState::new().build_hasher();
    hasher.write_u32(pid);
    hasher.write_u128(nanos);
    hasher.write_usize(addr);
    bytes.copy_from_slice(&hasher.finish().to_le_bytes());
}

fn generate_id(existing: &[ServerProfile]) -> String {
    loop {
        let mut bytes = [0u8; 8];
        fill_random_bytes(&mut bytes);
        let candidate = hex_encode(&bytes);
        if !existing.iter().any(|s| s.id == candidate) {
            return candidate;
        }
    }
}

// ---------- Persistence ----------

pub fn load_config(dir: Option<&Path>) -> ServersConfig {
    let Some(d) = dir else {
        return ServersConfig::default();
    };
    let path = d.join(CONFIG_FILE);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return ServersConfig::default();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

/// Atomically writes `servers.json` via a PID-scoped temp file with mode `0o600` on Unix.
pub fn save_config(dir: Option<&Path>, cfg: &ServersConfig) -> Result<(), String> {
    let Some(d) = dir else {
        return Ok(());
    };
    std::fs::create_dir_all(d).map_err(|e| format!("Could not create config directory: {e}"))?;
    let data = serde_json::to_string_pretty(cfg)
        .map_err(|e| format!("Could not serialize servers config: {e}"))?;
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
        return Err(format!("Could not write servers config: {e}"));
    }
    if let Err(e) = std::fs::rename(&tmp, &dest) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Could not save servers config: {e}"));
    }
    Ok(())
}

// ---------- Resolution & CRUD ----------

/// Resolves the active server on startup.
///
/// Precedence:
/// 1. Non-empty `env_api` / `env_auth` environment overrides.
/// 2. Matching `active_id` entry in `servers.json`.
/// 3. Compile-time defaults (`default_api` / `default_auth`).
pub fn resolve_initial_server(
    dir: Option<&Path>,
    default_api: &str,
    default_auth: &str,
    env_api: Option<&str>,
    env_auth: Option<&str>,
) -> (ActiveServer, ServersConfig, bool) {
    let cfg = load_config(dir);
    let clean_env_api = env_api.map(str::trim).filter(|s| !s.is_empty());
    let clean_env_auth = env_auth.map(str::trim).filter(|s| !s.is_empty());

    if clean_env_api.is_some() || clean_env_auth.is_some() {
        let active = ActiveServer {
            id: None,
            name: None,
            api_url: normalize_or_trim(clean_env_api.unwrap_or(default_api)),
            auth_url: normalize_or_trim(clean_env_auth.unwrap_or(default_auth)),
            allow_invalid_certs: false,
            env_override: true,
        };
        return (active, cfg, true);
    }

    if let Some(active_id) = cfg.active_id.as_deref() {
        if let Some(profile) = cfg.servers.iter().find(|s| s.id == active_id) {
            let active = ActiveServer {
                id: Some(profile.id.clone()),
                name: Some(profile.name.clone()),
                api_url: normalize_or_trim(&profile.api_url),
                auth_url: normalize_or_trim(&profile.auth_url),
                allow_invalid_certs: profile.allow_invalid_certs,
                env_override: false,
            };
            return (active, cfg, false);
        }
    }

    let active = ActiveServer::from_defaults(
        &normalize_or_trim(default_api),
        &normalize_or_trim(default_auth),
    );
    (active, cfg, false)
}

pub fn upsert_server(
    cfg: &mut ServersConfig,
    input: SaveServerInput,
) -> Result<ServerProfile, String> {
    let name = validate_name(&input.name)?;
    let api_url = normalize_server_url(&input.api_url)?;
    let auth_url = match input.auth_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => normalize_server_url(raw)?,
        None => api_url.clone(),
    };

    if let Some(id) = input.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let Some(existing) = cfg.servers.iter_mut().find(|s| s.id == id) else {
            return Err("Server not found.".to_string());
        };
        existing.name = name;
        existing.api_url = api_url;
        existing.auth_url = auth_url;
        if let Some(allow) = input.allow_invalid_certs {
            existing.allow_invalid_certs = allow;
        }
        return Ok(existing.clone());
    }

    let profile = ServerProfile {
        id: generate_id(&cfg.servers),
        name,
        api_url,
        auth_url,
        allow_invalid_certs: input.allow_invalid_certs.unwrap_or(false),
    };
    cfg.servers.push(profile.clone());
    Ok(profile)
}

/// Removes a server profile by ID. Returns `Ok(was_active)` or `Err("Server not found.")`.
pub fn remove_server(cfg: &mut ServersConfig, id: &str) -> Result<bool, String> {
    let Some(idx) = cfg.servers.iter().position(|s| s.id == id) else {
        return Err("Server not found.".to_string());
    };
    cfg.servers.remove(idx);
    let was_active = cfg.active_id.as_deref() == Some(id);
    if was_active {
        cfg.active_id = None;
    }
    Ok(was_active)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let path = std::env::temp_dir().join(format!(
                "dakiya-servers-test-{label}-{}-{nanos}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn normalize_server_url_accepts_valid_origins() {
        assert_eq!(normalize_server_url("https://api.example.com").unwrap(), "https://api.example.com");
        assert_eq!(normalize_server_url("  https://api.example.com///  ").unwrap(), "https://api.example.com");
        assert_eq!(normalize_server_url("https://api.example.com:443/").unwrap(), "https://api.example.com");
        assert_eq!(normalize_server_url("http://api.example.com:80/").unwrap(), "http://api.example.com");
        assert_eq!(normalize_server_url("http://127.0.0.1:8000/").unwrap(), "http://127.0.0.1:8000");
        assert_eq!(normalize_server_url("https://api.example.com:8443").unwrap(), "https://api.example.com:8443");
        assert_eq!(normalize_server_url("http://[::1]:8000/").unwrap(), "http://[::1]:8000");
        assert_eq!(normalize_server_url("http://[::1]:80/").unwrap(), "http://[::1]");
    }

    #[test]
    fn normalize_server_url_rejects_invalid_inputs() {
        assert!(normalize_server_url("").is_err());
        assert!(normalize_server_url("   ").is_err());
        assert!(normalize_server_url("ftp://api.example.com").is_err());
        assert!(normalize_server_url("javascript:alert(1)").is_err());
        assert!(normalize_server_url("https://user:pass@api.example.com").is_err());
        assert!(normalize_server_url("https://user@api.example.com").is_err());
        assert!(normalize_server_url("https://api.example.com?foo=bar").is_err());
        assert!(normalize_server_url("https://api.example.com/?").is_err());
        assert!(normalize_server_url("https://api.example.com#section").is_err());
        assert!(normalize_server_url("https://api.example.com/#").is_err());
        let path_err = normalize_server_url("https://api.example.com/api").unwrap_err();
        assert!(path_err.contains("origin (no path)"));
    }

    #[test]
    fn upsert_server_creates_updates_and_validates() {
        let mut cfg = ServersConfig::default();

        // Create with omitted auth_url -> defaults to api_url.
        let created = upsert_server(
            &mut cfg,
            SaveServerInput {
                id: None,
                name: "  Staging  ".to_string(),
                api_url: "https://staging.example.com/".to_string(),
                auth_url: None,
                allow_invalid_certs: None,
            },
        )
        .unwrap();
        assert_eq!(created.id.len(), 16);
        assert!(created.id.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(created.name, "Staging");
        assert_eq!(created.api_url, "https://staging.example.com");
        assert_eq!(created.auth_url, "https://staging.example.com");
        assert!(!created.allow_invalid_certs);

        // Create with explicit auth_url and allow_invalid_certs.
        let second = upsert_server(
            &mut cfg,
            SaveServerInput {
                id: Some("   ".to_string()),
                name: "Local".to_string(),
                api_url: "https://api.dakiya.localhost/".to_string(),
                auth_url: Some("https://auth.dakiya.localhost/".to_string()),
                allow_invalid_certs: Some(true),
            },
        )
        .unwrap();
        assert_ne!(second.id, created.id);
        assert_eq!(second.auth_url, "https://auth.dakiya.localhost");
        assert!(second.allow_invalid_certs);

        // Update existing server, preserving allow_invalid_certs when None.
        let updated = upsert_server(
            &mut cfg,
            SaveServerInput {
                id: Some(second.id.clone()),
                name: "Local Renamed".to_string(),
                api_url: "https://api2.dakiya.localhost".to_string(),
                auth_url: Some("".to_string()),
                allow_invalid_certs: None,
            },
        )
        .unwrap();
        assert_eq!(updated.id, second.id);
        assert_eq!(updated.name, "Local Renamed");
        assert_eq!(updated.api_url, "https://api2.dakiya.localhost");
        assert_eq!(updated.auth_url, "https://api2.dakiya.localhost");
        assert!(updated.allow_invalid_certs);
        assert_eq!(cfg.servers.len(), 2);

        // Invalid names.
        assert!(upsert_server(
            &mut cfg,
            SaveServerInput {
                id: None,
                name: "   ".to_string(),
                api_url: "https://a.example.com".to_string(),
                auth_url: None,
                allow_invalid_certs: None,
            },
        )
        .is_err());
        assert!(upsert_server(
            &mut cfg,
            SaveServerInput {
                id: None,
                name: "x".repeat(MAX_NAME_LEN + 1),
                api_url: "https://a.example.com".to_string(),
                auth_url: None,
                allow_invalid_certs: None,
            },
        )
        .is_err());

        // Missing ID on update.
        assert!(upsert_server(
            &mut cfg,
            SaveServerInput {
                id: Some("nonexistent".to_string()),
                name: "Ghost".to_string(),
                api_url: "https://a.example.com".to_string(),
                auth_url: None,
                allow_invalid_certs: None,
            },
        )
        .is_err());
    }

    #[test]
    fn remove_server_handles_active_inactive_and_missing() {
        let mut cfg = ServersConfig::default();
        let a = upsert_server(
            &mut cfg,
            SaveServerInput {
                id: None,
                name: "A".to_string(),
                api_url: "https://a.example.com".to_string(),
                auth_url: None,
                allow_invalid_certs: None,
            },
        )
        .unwrap();
        let b = upsert_server(
            &mut cfg,
            SaveServerInput {
                id: None,
                name: "B".to_string(),
                api_url: "https://b.example.com".to_string(),
                auth_url: None,
                allow_invalid_certs: None,
            },
        )
        .unwrap();
        cfg.active_id = Some(a.id.clone());

        assert!(!remove_server(&mut cfg, &b.id).unwrap());
        assert_eq!(cfg.active_id.as_deref(), Some(a.id.as_str()));

        assert!(remove_server(&mut cfg, &a.id).unwrap());
        assert_eq!(cfg.active_id, None);
        assert!(cfg.servers.is_empty());

        assert_eq!(remove_server(&mut cfg, "missing").unwrap_err(), "Server not found.");
    }

    #[test]
    fn save_and_load_config_roundtrip_and_mode() {
        let tmp = TempDir::new("roundtrip");
        let mut cfg = ServersConfig::default();
        let s = upsert_server(
            &mut cfg,
            SaveServerInput {
                id: None,
                name: "Prod".to_string(),
                api_url: "https://api.prod.example.com".to_string(),
                auth_url: Some("https://auth.prod.example.com".to_string()),
                allow_invalid_certs: Some(false),
            },
        )
        .unwrap();
        cfg.active_id = Some(s.id.clone());

        save_config(Some(&tmp.0), &cfg).unwrap();
        let loaded = load_config(Some(&tmp.0));
        assert_eq!(loaded, cfg);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let meta = std::fs::metadata(tmp.0.join(CONFIG_FILE)).unwrap();
            assert_eq!(meta.permissions().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn resolve_initial_server_respects_precedence() {
        let tmp = TempDir::new("resolve");
        let mut cfg = ServersConfig::default();
        let s = upsert_server(
            &mut cfg,
            SaveServerInput {
                id: None,
                name: "Saved".to_string(),
                api_url: "https://saved-api.example.com".to_string(),
                auth_url: Some("https://saved-auth.example.com".to_string()),
                allow_invalid_certs: Some(true),
            },
        )
        .unwrap();
        cfg.active_id = Some(s.id.clone());
        save_config(Some(&tmp.0), &cfg).unwrap();

        // 1. Env override wins over saved active_id (and falls back per-field to defaults).
        let (active, loaded_cfg, env_override) = resolve_initial_server(
            Some(&tmp.0),
            "https://def-api.example.com/",
            "https://def-auth.example.com/",
            Some("https://env-api.example.com/"),
            None,
        );
        assert!(env_override);
        assert!(active.env_override);
        assert_eq!(active.id, None);
        assert_eq!(active.api_url, "https://env-api.example.com");
        assert_eq!(active.auth_url, "https://def-auth.example.com");
        assert!(!active.allow_invalid_certs);
        assert_eq!(loaded_cfg.servers.len(), 1);

        // 2. Active ID match when no env override.
        let (active, _, env_override) = resolve_initial_server(
            Some(&tmp.0),
            "https://def-api.example.com",
            "https://def-auth.example.com",
            Some("  "),
            None,
        );
        assert!(!env_override);
        assert!(!active.env_override);
        assert_eq!(active.id.as_deref(), Some(s.id.as_str()));
        assert_eq!(active.name.as_deref(), Some("Saved"));
        assert_eq!(active.api_url, "https://saved-api.example.com");
        assert_eq!(active.auth_url, "https://saved-auth.example.com");
        assert!(active.allow_invalid_certs);

        // 3. Stale active_id falls back to defaults.
        cfg.active_id = Some("does-not-exist".to_string());
        save_config(Some(&tmp.0), &cfg).unwrap();
        let (active, _, env_override) = resolve_initial_server(
            Some(&tmp.0),
            "https://def-api.example.com/",
            "https://def-auth.example.com/",
            None,
            None,
        );
        assert!(!env_override);
        assert!(!active.env_override);
        assert_eq!(active.id, None);
        assert_eq!(active.name, None);
        assert_eq!(active.api_url, "https://def-api.example.com");
        assert_eq!(active.auth_url, "https://def-auth.example.com");
        assert!(!active.allow_invalid_certs);
    }
}
