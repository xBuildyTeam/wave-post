// Plain prefs (follows cache, read state, settings) as one JSON file in the app config dir.
// Secrets never go here; they use the OS keyring.
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;

use serde_json::Value;
use tauri::{AppHandle, Manager};

static LOCK: Mutex<()> = Mutex::new(());

fn path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("store.json"))
}

fn read(p: &PathBuf) -> BTreeMap<String, Value> {
    std::fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

/// Big blobs (the feed cache) live in their own file so small prefs stay quick to rewrite.
fn blob_path(app: &AppHandle, key: &str) -> Result<Option<PathBuf>, String> {
    if !key.starts_with("cache") || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Ok(None);
    }
    let p = path(app)?;
    Ok(Some(p.with_file_name(format!("{key}.json"))))
}

pub fn get(app: &AppHandle, key: &str) -> Result<Option<Value>, String> {
    let _g = LOCK.lock().unwrap();
    if let Some(bp) = blob_path(app, key)? {
        return Ok(std::fs::read_to_string(&bp)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok()));
    }
    Ok(read(&path(app)?).get(key).cloned())
}

pub fn set(app: &AppHandle, key: &str, value: Value) -> Result<(), String> {
    let _g = LOCK.lock().unwrap();
    if let Some(bp) = blob_path(app, key)? {
        if value.is_null() {
            let _ = std::fs::remove_file(&bp);
            return Ok(());
        }
        let tmp = bp.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec(&value).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        return std::fs::rename(&tmp, &bp).map_err(|e| e.to_string());
    }
    let p = path(app)?;
    let mut map = read(&p);
    if value.is_null() {
        map.remove(key);
    } else {
        map.insert(key.to_string(), value);
    }
    // Write to a temp file and rename, so a crash mid-write can't leave a broken store.
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(&map).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &p).map_err(|e| e.to_string())
}
