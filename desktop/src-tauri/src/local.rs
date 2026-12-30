//! Local (no-account / offline-capable) store backed by `<app_local_data_dir>/local-data.json`.
//! Lets users run Dakiya immediately without a Django backend or Authelia sign-in.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

const STORE_FILE: &str = "local-data.json";

#[derive(Serialize, Deserialize, Clone)]
pub struct LocalStore {
    pub next_id: u64,
    pub workspaces: Vec<Value>,
    pub collections: Vec<Value>,
    pub folders: Vec<Value>,
    pub requests: Vec<Value>,
    pub saved_responses: Vec<Value>,
    pub environments: Vec<Value>,
    pub variables: Vec<Value>,
}

pub fn local_me() -> Value {
    json!({
        "username": "local",
        "display_name": "Local User",
        "email": "",
        "groups": ["dakiya-editors"],
        "is_admin": false,
        "is_beta": false,
        "must_change_password": false,
    })
}

fn now_iso() -> String {
    // Simple monotonically increasing RFC3339-compatible timestamp without pulling chrono.
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Format as unix-based UTC pseudo-ISO is fine for updated_at comparisons; keep valid ISO shape.
    let days = secs / 86400;
    let rem = secs % 86400;
    let h = rem / 3600;
    let m = (rem % 3600) / 60;
    let s = rem % 60;
    let (y, mo, d) = civil_from_days(days as i64);
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{m:02}:{s:02}Z")
}

// Howard Hinnant's civil_from_days algorithm (exact Gregorian conversion from Unix days).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (y + if m <= 2 { 1 } else { 0 }, m as u32, d as u32)
}

impl LocalStore {
    pub fn seeded() -> Self {
        let ts = now_iso();
        Self {
            next_id: 20,
            workspaces: vec![json!({
                "id": 1,
                "name": "Local",
                "role": "admin",
                "visibility": "private",
                "shared_only": false,
            })],
            collections: vec![json!({
                "id": 1,
                "workspace": 1,
                "name": "Sample API",
                "role": "admin",
            })],
            folders: vec![json!({
                "id": 1,
                "collection": 1,
                "parent": null,
                "name": "Posts",
                "position": 0,
            })],
            requests: vec![
                json!({
                    "id": 1,
                    "collection": 1,
                    "folder": 1,
                    "name": "Get post",
                    "method": "GET",
                    "url": "{{baseUrl}}/posts/1",
                    "params": [],
                    "headers": [{ "key": "Accept", "value": "application/json", "enabled": true }],
                    "body_type": "none",
                    "body_raw": "",
                    "body_fields": [],
                    "auth_type": "none",
                    "auth_config": {},
                    "position": 0,
                    "updated_at": ts,
                }),
                json!({
                    "id": 2,
                    "collection": 1,
                    "folder": 1,
                    "name": "Create post",
                    "method": "POST",
                    "url": "{{baseUrl}}/posts",
                    "params": [],
                    "headers": [{ "key": "Content-Type", "value": "application/json", "enabled": true }],
                    "body_type": "raw",
                    "body_raw": "{\n  \"title\": \"Hello from Dakiya\",\n  \"body\": \"Running locally without an account.\",\n  \"userId\": 1\n}",
                    "body_fields": [],
                    "auth_type": "none",
                    "auth_config": {},
                    "position": 1,
                    "updated_at": ts,
                }),
                json!({
                    "id": 3,
                    "collection": 1,
                    "folder": null,
                    "name": "List users",
                    "method": "GET",
                    "url": "{{baseUrl}}/users",
                    "params": [],
                    "headers": [],
                    "body_type": "none",
                    "body_raw": "",
                    "body_fields": [],
                    "auth_type": "none",
                    "auth_config": {},
                    "position": 2,
                    "updated_at": ts,
                }),
            ],
            saved_responses: vec![],
            environments: vec![json!({
                "id": 1,
                "workspace": 1,
                "name": "Demo",
            })],
            variables: vec![json!({
                "id": 1,
                "environment": 1,
                "collection": null,
                "key": "baseUrl",
                "value": "https://jsonplaceholder.typicode.com",
                "is_secret": false,
            })],
        }
    }

    pub fn load_or_seed(dir: Option<&Path>) -> Self {
        if let Some(d) = dir {
            let path = d.join(STORE_FILE);
            if let Ok(text) = std::fs::read_to_string(&path) {
                if let Ok(store) = serde_json::from_str::<LocalStore>(&text) {
                    return store;
                }
            }
            let store = Self::seeded();
            let _ = store.save(Some(d));
            return store;
        }
        Self::seeded()
    }

    pub fn save(&self, dir: Option<&Path>) -> Result<(), String> {
        let Some(d) = dir else { return Ok(()) };
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
        let data = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        let tmp = d.join(format!("{STORE_FILE}.{}.tmp", std::process::id()));
        std::fs::write(&tmp, data).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, d.join(STORE_FILE)).map_err(|e| e.to_string())
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    fn query_u64(query: &str, key: &str) -> Option<u64> {
        query
            .split('&')
            .find_map(|kv| kv.strip_prefix(&format!("{key}=")))
            .and_then(|v| v.parse::<u64>().ok())
    }

    fn match_u64(v: &Value, key: &str, expected: u64) -> bool {
        v.get(key).and_then(Value::as_u64) == Some(expected)
    }

    fn patch_obj(item: &mut Value, body: &Value, fields: &[&str]) {
        if let (Some(dst), Some(src)) = (item.as_object_mut(), body.as_object()) {
            for k in fields {
                if let Some(val) = src.get(*k) {
                    dst.insert((*k).to_string(), val.clone());
                }
            }
        }
    }

    pub fn handle(&mut self, method: &str, raw_path: &str, body: Option<Value>) -> (Result<Value, String>, bool) {
        let (path, query) = raw_path.split_once('?').unwrap_or((raw_path, ""));
        let segs: Vec<&str> = path.trim_matches('/').split('/').collect();
        // Expected: ["api", resource, ...]
        if segs.first().copied() != Some("api") {
            return (Err("Invalid local API path.".into()), false);
        }
        let body_val = body.unwrap_or(Value::Null);
        let resource = segs.get(1).copied().unwrap_or("");
        let id = segs.get(2).and_then(|s| s.parse::<u64>().ok());
        let sub = segs.get(3).copied().unwrap_or("");

        match (resource, method, id, sub) {
            // --- User / stubs ---
            ("me", "GET", None, "") => (Ok(local_me()), false),
            ("me", "POST", _, _) => (Err("Password change is not available in Local Mode.".into()), false),
            ("people", "GET", None, "") => (Ok(json!([])), false),
            ("usage", "POST", _, _) => (Ok(Value::Null), false),
            ("analytics", "GET", None, "") => (Ok(json!({ "ready": false })), false),
            ("feedback", "GET", None, "") => (Ok(json!({ "results": [] })), false),
            ("feedback", _, _, _) => (Err("Feedback requires a server connection.".into()), false),
            ("admin", _, _, _) => (Ok(json!([])), false),

            // --- Workspaces ---
            ("workspaces", "GET", None, "") => (Ok(Value::Array(self.workspaces.clone())), false),
            ("workspaces", "POST", None, "") if segs.get(2).is_none() => {
                let wid = self.alloc_id();
                let name = body_val.get("name").and_then(Value::as_str).unwrap_or("Workspace").to_string();
                let obj = json!({ "id": wid, "name": name, "role": "admin", "visibility": "private", "shared_only": false });
                self.workspaces.push(obj.clone());
                (Ok(obj), true)
            }
            ("workspaces", "POST", _, _) if segs.get(2).copied() == Some("visibility") => {
                let ids = body_val.get("ids").and_then(Value::as_array).cloned().unwrap_or_default();
                let vis = body_val.get("visibility").and_then(Value::as_str).unwrap_or("private").to_string();
                let mut changed = 0u64;
                for w in &mut self.workspaces {
                    if let Some(wid) = w.get("id").and_then(Value::as_u64) {
                        if ids.iter().any(|x| x.as_u64() == Some(wid)) {
                            w["visibility"] = json!(vis);
                            changed += 1;
                        }
                    }
                }
                (Ok(json!({ "changed": changed })), true)
            }
            ("workspaces", "PATCH", Some(wid), "") => {
                if let Some(w) = self.workspaces.iter_mut().find(|x| Self::match_u64(x, "id", wid)) {
                    Self::patch_obj(w, &body_val, &["name", "visibility"]);
                    (Ok(w.clone()), true)
                } else {
                    (Err("Workspace not found.".into()), false)
                }
            }
            ("workspaces", "DELETE", Some(wid), "") => {
                let col_ids: Vec<u64> = self
                    .collections
                    .iter()
                    .filter(|c| Self::match_u64(c, "workspace", wid))
                    .filter_map(|c| c.get("id").and_then(Value::as_u64))
                    .collect();
                for cid in col_ids {
                    self.delete_collection(cid);
                }
                let env_ids: Vec<u64> = self
                    .environments
                    .iter()
                    .filter(|e| Self::match_u64(e, "workspace", wid))
                    .filter_map(|e| e.get("id").and_then(Value::as_u64))
                    .collect();
                self.variables.retain(|v| !env_ids.iter().any(|eid| Self::match_u64(v, "environment", *eid)));
                self.environments.retain(|e| !Self::match_u64(e, "workspace", wid));
                self.workspaces.retain(|w| !Self::match_u64(w, "id", wid));
                (Ok(Value::Null), true)
            }
            ("workspaces", "GET" | "POST", Some(_), "access") => (Ok(json!([])), false),
            ("workspaces", "POST", Some(_), "presence") => (Ok(json!([])), false),
            ("workspaces", "DELETE", Some(_), "presence") => (Ok(Value::Null), false),

            // --- Collections ---
            ("collections", "GET", None, "") => {
                let list: Vec<Value> = match Self::query_u64(query, "workspace") {
                    Some(wid) => self.collections.iter().filter(|c| Self::match_u64(c, "workspace", wid)).cloned().collect(),
                    None => self.collections.clone(),
                };
                (Ok(Value::Array(list)), false)
            }
            ("collections", "POST", None, "") => {
                let cid = self.alloc_id();
                let obj = json!({
                    "id": cid,
                    "workspace": body_val.get("workspace").cloned().unwrap_or(Value::Null),
                    "name": body_val.get("name").and_then(Value::as_str).unwrap_or("Collection"),
                    "role": "admin",
                });
                self.collections.push(obj.clone());
                (Ok(obj), true)
            }
            ("collections", "PATCH", Some(cid), "") => {
                if let Some(c) = self.collections.iter_mut().find(|x| Self::match_u64(x, "id", cid)) {
                    Self::patch_obj(c, &body_val, &["name"]);
                    (Ok(c.clone()), true)
                } else {
                    (Err("Collection not found.".into()), false)
                }
            }
            ("collections", "DELETE", Some(cid), "") => {
                self.delete_collection(cid);
                (Ok(Value::Null), true)
            }
            ("collections", "GET" | "POST", Some(_), "access") => (Ok(json!([])), false),

            // --- Folders ---
            ("folders", "GET", None, "") => {
                let list: Vec<Value> = match Self::query_u64(query, "collection") {
                    Some(cid) => self.folders.iter().filter(|f| Self::match_u64(f, "collection", cid)).cloned().collect(),
                    None => self.folders.clone(),
                };
                (Ok(Value::Array(list)), false)
            }
            ("folders", "POST", None, "") => {
                let fid = self.alloc_id();
                let obj = json!({
                    "id": fid,
                    "collection": body_val.get("collection").cloned().unwrap_or(Value::Null),
                    "parent": body_val.get("parent").cloned().unwrap_or(Value::Null),
                    "name": body_val.get("name").and_then(Value::as_str).unwrap_or("Folder"),
                    "position": body_val.get("position").cloned().unwrap_or(json!(0)),
                });
                self.folders.push(obj.clone());
                (Ok(obj), true)
            }
            ("folders", "PATCH", Some(fid), "") => {
                if let Some(f) = self.folders.iter_mut().find(|x| Self::match_u64(x, "id", fid)) {
                    Self::patch_obj(f, &body_val, &["name", "parent", "position"]);
                    (Ok(f.clone()), true)
                } else {
                    (Err("Folder not found.".into()), false)
                }
            }
            ("folders", "DELETE", Some(fid), "") => {
                self.delete_folder_tree(fid);
                (Ok(Value::Null), true)
            }

            // --- Requests ---
            ("requests", "GET", None, "") => {
                let list: Vec<Value> = match Self::query_u64(query, "collection") {
                    Some(cid) => self.requests.iter().filter(|r| Self::match_u64(r, "collection", cid)).cloned().collect(),
                    None => self.requests.clone(),
                };
                (Ok(Value::Array(list)), false)
            }
            ("requests", "GET", Some(rid), "") => match self.requests.iter().find(|r| Self::match_u64(r, "id", rid)) {
                Some(r) => (Ok(r.clone()), false),
                None => (Err("Request not found.".into()), false),
            },
            ("requests", "POST", None, "") => {
                let rid = self.alloc_id();
                let obj = json!({
                    "id": rid,
                    "collection": body_val.get("collection").cloned().unwrap_or(Value::Null),
                    "folder": body_val.get("folder").cloned().unwrap_or(Value::Null),
                    "name": body_val.get("name").and_then(Value::as_str).unwrap_or("Untitled request"),
                    "method": body_val.get("method").and_then(Value::as_str).unwrap_or("GET"),
                    "url": body_val.get("url").and_then(Value::as_str).unwrap_or(""),
                    "params": body_val.get("params").cloned().unwrap_or(json!([])),
                    "headers": body_val.get("headers").cloned().unwrap_or(json!([])),
                    "body_type": body_val.get("body_type").and_then(Value::as_str).unwrap_or("none"),
                    "body_raw": body_val.get("body_raw").and_then(Value::as_str).unwrap_or(""),
                    "body_fields": body_val.get("body_fields").cloned().unwrap_or(json!([])),
                    "auth_type": body_val.get("auth_type").and_then(Value::as_str).unwrap_or("none"),
                    "auth_config": body_val.get("auth_config").cloned().unwrap_or(json!({})),
                    "position": body_val.get("position").cloned().unwrap_or(json!(0)),
                    "updated_at": now_iso(),
                });
                self.requests.push(obj.clone());
                (Ok(obj), true)
            }
            ("requests", "PATCH", Some(rid), "") => {
                if let Some(r) = self.requests.iter_mut().find(|x| Self::match_u64(x, "id", rid)) {
                    Self::patch_obj(
                        r,
                        &body_val,
                        &[
                            "folder", "name", "method", "url", "params", "headers",
                            "body_type", "body_raw", "body_fields", "auth_type", "auth_config", "position",
                        ],
                    );
                    r["updated_at"] = json!(now_iso());
                    (Ok(r.clone()), true)
                } else {
                    (Err("Request not found.".into()), false)
                }
            }
            ("requests", "DELETE", Some(rid), "") => {
                self.saved_responses.retain(|sr| !Self::match_u64(sr, "request", rid));
                self.requests.retain(|r| !Self::match_u64(r, "id", rid));
                (Ok(Value::Null), true)
            }

            // --- Saved responses ---
            ("saved-responses", "GET", None, "") => {
                let req_ids: Option<Vec<u64>> = Self::query_u64(query, "collection").map(|cid| {
                    self.requests
                        .iter()
                        .filter(|r| Self::match_u64(r, "collection", cid))
                        .filter_map(|r| r.get("id").and_then(Value::as_u64))
                        .collect()
                });
                let list: Vec<Value> = self
                    .saved_responses
                    .iter()
                    .filter(|sr| match &req_ids {
                        Some(ids) => sr.get("request").and_then(Value::as_u64).is_some_and(|rid| ids.contains(&rid)),
                        None => true,
                    })
                    .map(|sr| {
                        json!({
                            "id": sr["id"],
                            "request": sr["request"],
                            "name": sr["name"],
                            "status": sr["status"],
                        })
                    })
                    .collect();
                (Ok(Value::Array(list)), false)
            }
            ("saved-responses", "GET", Some(srid), "") => match self.saved_responses.iter().find(|s| Self::match_u64(s, "id", srid)) {
                Some(s) => (Ok(s.clone()), false),
                None => (Err("Saved response not found.".into()), false),
            },
            ("saved-responses", "POST", None, "") => {
                let srid = self.alloc_id();
                let obj = json!({
                    "id": srid,
                    "request": body_val.get("request").cloned().unwrap_or(Value::Null),
                    "name": body_val.get("name").and_then(Value::as_str).unwrap_or("Saved response"),
                    "request_snapshot": body_val.get("request_snapshot").cloned().unwrap_or(json!({})),
                    "status": body_val.get("status").cloned().unwrap_or(json!(0)),
                    "status_text": body_val.get("status_text").and_then(Value::as_str).unwrap_or(""),
                    "headers": body_val.get("headers").cloned().unwrap_or(json!([])),
                    "body": body_val.get("body").and_then(Value::as_str).unwrap_or(""),
                    "duration_ms": body_val.get("duration_ms").cloned().unwrap_or(json!(0)),
                    "size_bytes": body_val.get("size_bytes").cloned().unwrap_or(json!(0)),
                    "created_by": "local",
                    "created_at": now_iso(),
                });
                self.saved_responses.push(obj.clone());
                (Ok(obj), true)
            }
            ("saved-responses", "PATCH", Some(srid), "") => {
                if let Some(s) = self.saved_responses.iter_mut().find(|x| Self::match_u64(x, "id", srid)) {
                    Self::patch_obj(s, &body_val, &["name"]);
                    (Ok(s.clone()), true)
                } else {
                    (Err("Saved response not found.".into()), false)
                }
            }
            ("saved-responses", "DELETE", Some(srid), "") => {
                self.saved_responses.retain(|s| !Self::match_u64(s, "id", srid));
                (Ok(Value::Null), true)
            }

            // --- Environments ---
            ("environments", "GET", None, "") => {
                let list: Vec<Value> = match Self::query_u64(query, "workspace") {
                    Some(wid) => self.environments.iter().filter(|e| Self::match_u64(e, "workspace", wid)).cloned().collect(),
                    None => self.environments.clone(),
                };
                (Ok(Value::Array(list)), false)
            }
            ("environments", "POST", None, "") => {
                let eid = self.alloc_id();
                let obj = json!({
                    "id": eid,
                    "workspace": body_val.get("workspace").cloned().unwrap_or(Value::Null),
                    "name": body_val.get("name").and_then(Value::as_str).unwrap_or("Environment"),
                });
                self.environments.push(obj.clone());
                (Ok(obj), true)
            }
            ("environments", "PATCH", Some(eid), "") => {
                if let Some(e) = self.environments.iter_mut().find(|x| Self::match_u64(x, "id", eid)) {
                    Self::patch_obj(e, &body_val, &["name"]);
                    (Ok(e.clone()), true)
                } else {
                    (Err("Environment not found.".into()), false)
                }
            }
            ("environments", "DELETE", Some(eid), "") => {
                self.variables.retain(|v| !Self::match_u64(v, "environment", eid));
                self.environments.retain(|e| !Self::match_u64(e, "id", eid));
                (Ok(Value::Null), true)
            }

            // --- Variables ---
            ("variables", "GET", None, "") => {
                let col = Self::query_u64(query, "collection");
                let env = Self::query_u64(query, "environment");
                let list: Vec<Value> = self
                    .variables
                    .iter()
                    .filter(|v| {
                        let ok_col = col.is_none_or(|cid| Self::match_u64(v, "collection", cid));
                        let ok_env = env.is_none_or(|eid| Self::match_u64(v, "environment", eid));
                        ok_col && ok_env
                    })
                    .cloned()
                    .collect();
                (Ok(Value::Array(list)), false)
            }
            ("variables", "POST", None, "") => {
                let vid = self.alloc_id();
                let obj = json!({
                    "id": vid,
                    "environment": body_val.get("environment").cloned().unwrap_or(Value::Null),
                    "collection": body_val.get("collection").cloned().unwrap_or(Value::Null),
                    "key": body_val.get("key").and_then(Value::as_str).unwrap_or(""),
                    "value": body_val.get("value").and_then(Value::as_str).unwrap_or(""),
                    "is_secret": body_val.get("is_secret").and_then(Value::as_bool).unwrap_or(false),
                });
                self.variables.push(obj.clone());
                (Ok(obj), true)
            }
            ("variables", "PATCH", Some(vid), "") => {
                if let Some(v) = self.variables.iter_mut().find(|x| Self::match_u64(x, "id", vid)) {
                    Self::patch_obj(v, &body_val, &["key", "value", "is_secret"]);
                    (Ok(v.clone()), true)
                } else {
                    (Err("Variable not found.".into()), false)
                }
            }
            ("variables", "DELETE", Some(vid), "") => {
                self.variables.retain(|v| !Self::match_u64(v, "id", vid));
                (Ok(Value::Null), true)
            }

            _ => (Err(format!("Not available in Local Mode: {method} {path}")), false),
        }
    }

    fn delete_collection(&mut self, cid: u64) {
        let req_ids: Vec<u64> = self
            .requests
            .iter()
            .filter(|r| Self::match_u64(r, "collection", cid))
            .filter_map(|r| r.get("id").and_then(Value::as_u64))
            .collect();
        self.saved_responses.retain(|sr| !req_ids.iter().any(|rid| Self::match_u64(sr, "request", *rid)));
        self.requests.retain(|r| !Self::match_u64(r, "collection", cid));
        self.folders.retain(|f| !Self::match_u64(f, "collection", cid));
        self.variables.retain(|v| !Self::match_u64(v, "collection", cid));
        self.collections.retain(|c| !Self::match_u64(c, "id", cid));
    }

    fn delete_folder_tree(&mut self, root_id: u64) {
        let mut to_remove = vec![root_id];
        let mut i = 0;
        while i < to_remove.len() {
            let pid = to_remove[i];
            for f in &self.folders {
                if Self::match_u64(f, "parent", pid) {
                    if let Some(child_id) = f.get("id").and_then(Value::as_u64) {
                        if !to_remove.contains(&child_id) {
                            to_remove.push(child_id);
                        }
                    }
                }
            }
            i += 1;
        }
        let req_ids: Vec<u64> = self
            .requests
            .iter()
            .filter(|r| r.get("folder").and_then(Value::as_u64).is_some_and(|fid| to_remove.contains(&fid)))
            .filter_map(|r| r.get("id").and_then(Value::as_u64))
            .collect();
        self.saved_responses.retain(|sr| !req_ids.iter().any(|rid| Self::match_u64(sr, "request", *rid)));
        self.requests.retain(|r| !r.get("folder").and_then(Value::as_u64).is_some_and(|fid| to_remove.contains(&fid)));
        self.folders.retain(|f| !f.get("id").and_then(Value::as_u64).is_some_and(|fid| to_remove.contains(&fid)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seeded_store_exposes_integer_ids_and_sample_requests() {
        let mut store = LocalStore::seeded();
        let (ws, dirty) = store.handle("GET", "/api/workspaces/", None);
        assert!(!dirty);
        let ws = ws.unwrap();
        assert_eq!(ws.as_array().unwrap()[0]["id"].as_u64(), Some(1));
        assert_eq!(ws.as_array().unwrap()[0]["role"].as_str(), Some("admin"));

        let (reqs, _) = store.handle("GET", "/api/requests/?collection=1", None);
        assert_eq!(reqs.unwrap().as_array().unwrap().len(), 3);
    }

    #[test]
    fn crud_and_cascade_delete_work() {
        let mut store = LocalStore::seeded();
        let (created, dirty) = store.handle("POST", "/api/workspaces/", Some(json!({ "name": "Scratch" })));
        assert!(dirty);
        let wid = created.unwrap()["id"].as_u64().unwrap();
        assert!(wid >= 20);

        let (patched, dirty) = store.handle("PATCH", &format!("/api/workspaces/{wid}/"), Some(json!({ "name": "Renamed" })));
        assert!(dirty);
        assert_eq!(patched.unwrap()["name"].as_str(), Some("Renamed"));

        let (col, _) = store.handle("POST", "/api/collections/", Some(json!({ "workspace": wid, "name": "C" })));
        let cid = col.unwrap()["id"].as_u64().unwrap();
        store.handle("POST", "/api/requests/", Some(json!({ "collection": cid, "name": "Ping", "method": "GET", "url": "https://example.com" }))).0.unwrap();

        let (_, dirty) = store.handle("DELETE", &format!("/api/workspaces/{wid}/"), None);
        assert!(dirty);
        let (left, _) = store.handle("GET", &format!("/api/collections/?workspace={wid}"), None);
        assert!(left.unwrap().as_array().unwrap().is_empty());
        let (left_reqs, _) = store.handle("GET", &format!("/api/requests/?collection={cid}"), None);
        assert!(left_reqs.unwrap().as_array().unwrap().is_empty());
    }
}
