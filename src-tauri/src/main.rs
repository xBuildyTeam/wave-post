// Wave Post standalone shell (Tauri 2). The UI in ../ui does everything; this file only gives it
// the OS pieces the Host interface needs (ui/src/host/types.ts, SPEC sec 2) and enforces the
// network rules from SPEC sec 7: in private mode every request from the webview and from Rust
// goes through a local SOCKS5 proxy (arti or Tor), and nothing on screen ever shows an IP.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod mcp;
mod chain;
mod fetch;
mod net;
mod store;
mod theme;

use std::collections::HashMap;

use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

use crate::net::{Mode, NetState, NetworkStatus};

const KEYRING_SERVICE: &str = "io.oswave.post";

type CmdResult<T> = Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

// ---- secrets (OS keyring through the Secret Service; gnome-keyring on Omarchy) ----------------

#[tauri::command]
async fn secrets_get(key: String) -> CmdResult<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = keyring::Entry::new(KEYRING_SERVICE, &key).map_err(err)?;
        match entry.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(err(e)),
        }
    })
    .await
    .map_err(err)?
}

#[tauri::command]
async fn secrets_set(key: String, value: Option<String>) -> CmdResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = keyring::Entry::new(KEYRING_SERVICE, &key).map_err(err)?;
        match value {
            Some(v) => entry.set_password(&v).map_err(err),
            None => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(e) => Err(err(e)),
            },
        }
    })
    .await
    .map_err(err)?
}

// ---- plain prefs --------------------------------------------------------------------------------

#[tauri::command]
fn store_get(app: AppHandle, key: String) -> CmdResult<Option<Value>> {
    store::get(&app, &key)
}

#[tauri::command]
fn store_set(app: AppHandle, key: String, value: Value) -> CmdResult<()> {
    store::set(&app, &key, value)
}

// ---- network --------------------------------------------------------------------------------

// Async so the end-to-end route check (up to ~10 s while Tor bootstraps) never blocks the UI thread.
#[tauri::command]
async fn network_status(net: State<'_, NetState>) -> CmdResult<NetworkStatus> {
    Ok(net.status())
}

#[tauri::command]
fn network_set_mode(app: AppHandle, net: State<'_, NetState>, mode: String) -> CmdResult<()> {
    let mode = Mode::parse(&mode);
    net.set_mode(&app, mode)?;
    net::open_main_window(&app, &net).map_err(err)
}

#[tauri::command]
async fn network_start_private(app: AppHandle, net: State<'_, NetState>) -> CmdResult<bool> {
    let recreate = net.start_private().await?;
    if recreate {
        // A Tor found on a different port than the window was built with: the webview proxy is
        // fixed at creation, so rebuild the window on the new port.
        net::open_main_window(&app, &net).map_err(err)?;
    }
    Ok(net.status().private_ready)
}

#[tauri::command]
async fn fetch_text(net: State<'_, NetState>, url: String) -> CmdResult<fetch::FetchTextResult> {
    let route = net.route();
    fetch::fetch_text(&url, route).await
}

// ---- files, links, theme, chain --------------------------------------------------------------

#[tauri::command]
async fn save_file(app: AppHandle, name: String, text: String) -> CmdResult<bool> {
    let picked = app.dialog().file().set_file_name(&name).blocking_save_file();
    let Some(path) = picked else { return Ok(false) };
    let path = path.into_path().map_err(err)?;
    std::fs::write(path, text).map_err(err)?;
    Ok(true)
}

#[tauri::command]
async fn open_external(app: AppHandle, url: String) -> CmdResult<()> {
    let parsed = url::Url::parse(&url).map_err(err)?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("only http and https links can be opened".into());
    }
    let ok = app
        .dialog()
        .message(format!("Open this link in your browser?\n\n{}", parsed.as_str()))
        .title("Wave | Post")
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::OkCancelCustom("Open".into(), "Cancel".into()))
        .blocking_show();
    if ok {
        app.opener().open_url(parsed.as_str(), None::<&str>).map_err(err)?;
    }
    Ok(())
}

#[tauri::command]
fn theme_get() -> Option<HashMap<String, String>> {
    theme::read_current()
}

#[tauri::command]
async fn chain_read_card(net: State<'_, NetState>, r#ref: String) -> CmdResult<Option<chain::CardInfo>> {
    let route = net.route();
    Ok(chain::read_card(&r#ref, route).await.ok())
}

fn main() {
    // `wave-post mcp`: local agent connection over stdio, no window.
    if std::env::args().nth(1).as_deref() == Some("mcp") {
        mcp::run();
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let net = NetState::load(&handle);
            app.manage(net);
            let net = app.state::<NetState>();
            net::open_main_window(&handle, &net)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            secrets_get,
            secrets_set,
            store_get,
            store_set,
            network_status,
            network_set_mode,
            network_start_private,
            fetch_text,
            save_file,
            open_external,
            theme_get,
            chain_read_card,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Wave Post")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<NetState>().shutdown();
            }
        });
}
