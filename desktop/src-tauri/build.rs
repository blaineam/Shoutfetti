fn main() {
    // The window may call only these, and nothing else of Tauri's.
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "desktop_info",
            "set_launch_at_login",
            "open_external",
            "reveal_data_folder",
            "reveal_logs",
            "check_for_updates",
            "set_redirect_base",
            "keychain_get",
            "keychain_set",
            "keychain_delete",
        ])),
    )
    .expect("tauri build");
}
