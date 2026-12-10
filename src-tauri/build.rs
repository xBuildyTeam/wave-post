// Declares the app's own commands so Tauri generates an `allow-<command>` permission for each.
// capabilities/default.json then lists exactly these, so the webview can call nothing else.
const COMMANDS: &[&str] = &[
    "secrets_get",
    "secrets_set",
    "store_get",
    "store_set",
    "network_status",
    "network_set_mode",
    "network_start_private",
    "fetch_text",
    "save_file",
    "open_external",
    "theme_get",
    "chain_read_card",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
