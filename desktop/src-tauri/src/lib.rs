//! Shoutfetti's desktop shell. It does four jobs: run the server (a bundled Node, on 127.0.0.1 only), show it in a window,
//! keep it going in the background (tray, launch at login, awake while a post is due), and keep itself up to date.
//! It never loads anything but that local server, and the server only answers the window that has its secret (see src/server/desktop.ts).
mod awake;
mod http;
mod nav;
mod server;
mod strings;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as AutostartExt};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::UpdaterExt;

use crate::server::Settings;
use crate::strings::Words;

pub struct App {
    pub data_dir: PathBuf,
    pub log_dir: PathBuf,
    pub port: u16,
    pub token: String,
    pub version: String,
    pub quitting: AtomicBool,
    pub settings: Mutex<Settings>,
    pub awake: awake::Awake,
    pub words: Words,
    pub updater_on: bool,
    pub ready: AtomicBool,
    pub setup_code: Mutex<Option<String>>,
    pub last_missed: AtomicI64,
    /// False when the desktop has no tray (some Linux desktops). Closing the window then minimizes it instead of hiding it.
    pub tray: AtomicBool,
}

type Shared = Arc<App>;

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn notify(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

/// Stops the server (it closes the database cleanly), then leaves.
fn quit(app: &AppHandle, state: &Shared) {
    if state.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    let (app, state) = (app.clone(), state.clone());
    std::thread::spawn(move || {
        state.awake.release();
        server::stop(&state);
        app.exit(0);
    });
}

// ---- Commands the window may call (and only these: see build.rs and capabilities/main.json) ----

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Info {
    version: String,
    platform: &'static str,
    data_dir: String,
    log_dir: String,
    port: u16,
    launch_at_login: bool,
    redirect_base: Option<String>,
    updates: bool,
}

#[tauri::command]
fn desktop_info(app: AppHandle, state: tauri::State<Shared>) -> Info {
    Info {
        version: state.version.clone(),
        platform: if cfg!(target_os = "macos") { "macos" } else if cfg!(windows) { "windows" } else { "linux" },
        data_dir: state.data_dir.display().to_string(),
        log_dir: state.log_dir.display().to_string(),
        port: state.port,
        launch_at_login: app.autolaunch().is_enabled().unwrap_or(false),
        redirect_base: state.settings.lock().ok().and_then(|s| s.redirect_base.clone()),
        updates: state.updater_on,
    }
}

#[tauri::command]
fn set_launch_at_login(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let manager = app.autolaunch();
    if enabled { manager.enable() } else { manager.disable() }.map_err(|e| e.to_string())?;
    manager.is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    if !nav::external_ok(&url) {
        return Err("That kind of address is not opened.".into());
    }
    open::that(url).map_err(|e| e.to_string())
}

#[tauri::command]
fn reveal_data_folder(state: tauri::State<Shared>) -> Result<(), String> {
    open::that(&state.data_dir).map_err(|e| e.to_string())
}

#[tauri::command]
fn reveal_logs(state: tauri::State<Shared>) -> Result<(), String> {
    open::that(&state.log_dir).map_err(|e| e.to_string())
}

#[tauri::command]
async fn check_for_updates(app: AppHandle, state: tauri::State<'_, Shared>) -> Result<String, String> {
    update_check(&app, &state, true).await
}

/// An https page of the person's own that hands a network's sign-in on to this app (docs/DESKTOP.md). Restarts the server to use it.
#[tauri::command]
fn set_redirect_base(state: tauri::State<Shared>, url: Option<String>) -> Result<(), String> {
    let cleaned = match url.as_deref().map(str::trim).filter(|u| !u.is_empty()) {
        Some(u) => Some(nav::redirect_base(u)?),
        None => None,
    };
    {
        let mut s = state.settings.lock().map_err(|e| e.to_string())?;
        s.redirect_base = cleaned;
        s.save(&state.data_dir);
    }
    let state = state.inner().clone();
    std::thread::spawn(move || server::stop(&state));
    Ok(())
}

const KEYCHAIN_SERVICE: &str = "com.wemiller.shoutfetti";
fn keychain_entry(account: &str) -> Result<keyring::Entry, String> {
    // Only the names Shoutfetti itself uses, so the window cannot read anything else of the person's.
    if !nav::keychain_account_ok(account) {
        return Err("Not allowed.".into());
    }
    keyring::Entry::new(KEYCHAIN_SERVICE, account).map_err(|e| e.to_string())
}
#[tauri::command]
fn keychain_get(account: String) -> Result<Option<String>, String> {
    match keychain_entry(&account)?.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}
#[tauri::command]
fn keychain_set(account: String, value: String) -> Result<(), String> {
    keychain_entry(&account)?.set_password(&value).map_err(|e| e.to_string())
}
#[tauri::command]
fn keychain_delete(account: String) -> Result<(), String> {
    match keychain_entry(&account)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

// ---- Updates ----

async fn update_check(app: &AppHandle, state: &Shared, loud: bool) -> Result<String, String> {
    if !state.updater_on {
        if loud {
            notify(app, "Shoutfetti", &state.words.get("update_off", &[]));
        }
        return Ok("off".into());
    }
    let updater = app.updater().map_err(|e| e.to_string())?;
    match updater.check().await.map_err(|e| e.to_string())? {
        Some(update) => {
            let version = update.version.clone();
            update.download_and_install(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
            notify(app, &state.words.get("update_title", &[]), &state.words.get("update_body", &[("version", &version)]));
            Ok(format!("downloaded {version}"))
        }
        None => {
            if loud {
                notify(app, "Shoutfetti", &state.words.get("no_update", &[]));
            }
            Ok("current".into())
        }
    }
}

// ---- Watching the server ----

fn watch(app: AppHandle, state: Shared) {
    std::thread::spawn(move || {
        let mut told_locked_at = 0i64;
        loop {
            std::thread::sleep(Duration::from_secs(30));
            if state.quitting.load(Ordering::SeqCst) {
                return;
            }
            if !state.ready.load(Ordering::SeqCst) {
                continue;
            }
            let Ok(reply) = http::request("GET", state.port, "/__desktop/status", &state.token, Duration::from_secs(5)) else { continue };
            let Ok(status) = serde_json::from_str::<serde_json::Value>(&reply.body) else { continue };
            let now = now_ms();
            let next_due = status["nextDue"].as_i64();
            match awake::hold_until(now, next_due) {
                Some(until) => state.awake.hold(((until - now) / 1000).max(60) as u64),
                None if state.awake.holding() => state.awake.release(),
                None => {}
            }
            let missed = status["missed"].as_i64().unwrap_or(0);
            let before = state.last_missed.swap(missed, Ordering::SeqCst);
            if missed > before {
                notify(&app, &state.words.get("missed_title", &[]), &state.words.get("missed_body", &[("n", &missed.to_string())]));
            }
            if status["locked"].as_bool() == Some(true) && next_due.is_some_and(|d| d - now < 30 * 60_000) && now - told_locked_at > 3600_000 {
                told_locked_at = now;
                notify(&app, &state.words.get("locked_title", &[]), &state.words.get("locked_body", &[]));
            }
        }
    });
}

// ---- Window, menu, tray ----

fn build_window(app: &AppHandle, state: &Shared, background: bool) -> tauri::Result<()> {
    let port = state.port;
    let click_script = include_str!("links.js");
    WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Shoutfetti")
        .inner_size(1280.0, 860.0)
        .min_inner_size(900.0, 600.0)
        .visible(!background)
        .initialization_script(click_script)
        .on_navigation(move |url| {
            if nav::in_app(url.as_str(), port) {
                return true;
            }
            // Anything else opens in the person's own browser, never in this window.
            if nav::external_ok(url.as_str()) {
                let _ = open::that(url.as_str());
            }
            false
        })
        .build()?;
    Ok(())
}

fn build_menus(app: &AppHandle, state: &Shared) -> tauri::Result<CheckMenuItem<tauri::Wry>> {
    let w = &state.words;
    let login = CheckMenuItem::with_id(app, "autostart", w.get("launch_at_login", &[]), true, app.autolaunch().is_enabled().unwrap_or(false), None::<&str>)?;
    let note = MenuItem::with_id(app, "note", w.get("asleep_note", &[]), false, None::<&str>)?;
    let tray_menu = Menu::with_items(app, &[
        &MenuItem::with_id(app, "open", w.get("open", &[]), true, None::<&str>)?,
        &PredefinedMenuItem::separator(app)?,
        &note,
        &login,
        &MenuItem::with_id(app, "update", w.get("check_updates", &[]), true, None::<&str>)?,
        &MenuItem::with_id(app, "data", w.get("open_data", &[]), true, None::<&str>)?,
        &MenuItem::with_id(app, "logs", w.get("open_logs", &[]), true, None::<&str>)?,
        &PredefinedMenuItem::separator(app)?,
        &MenuItem::with_id(app, "quit", w.get("quit", &[]), true, Some("CmdOrCtrl+Q"))?,
    ])?;
    // Some Linux desktops have no tray (no AppIndicator host). The app then works without one, and says so in its log.
    let icon = app.default_window_icon().cloned();
    let handle = app.clone();
    let built = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        TrayIconBuilder::with_id("tray")
            .icon(icon.expect("icon"))
            .tooltip("Shoutfetti")
            .menu(&tray_menu)
            .show_menu_on_left_click(false)
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                    show_main(tray.app_handle());
                }
            })
            .build(&handle)
    }));
    if !matches!(built, Ok(Ok(_))) {
        state.tray.store(false, Ordering::SeqCst);
        server::log(state, "no tray icon is available on this desktop; closing the window will minimize it instead");
    }

    // The menu bar (macOS) needs Edit for copy and paste to work in the window.
    let app_menu = Submenu::with_items(app, "Shoutfetti", true, &[
        &PredefinedMenuItem::about(app, None, None)?,
        &MenuItem::with_id(app, "update", w.get("check_updates", &[]), true, None::<&str>)?,
        &PredefinedMenuItem::separator(app)?,
        &PredefinedMenuItem::hide(app, None)?,
        &PredefinedMenuItem::hide_others(app, None)?,
        &PredefinedMenuItem::separator(app)?,
        &MenuItem::with_id(app, "quit", w.get("quit", &[]), true, Some("CmdOrCtrl+Q"))?,
    ])?;
    let edit = Submenu::with_items(app, "Edit", true, &[
        &PredefinedMenuItem::undo(app, None)?,
        &PredefinedMenuItem::redo(app, None)?,
        &PredefinedMenuItem::separator(app)?,
        &PredefinedMenuItem::cut(app, None)?,
        &PredefinedMenuItem::copy(app, None)?,
        &PredefinedMenuItem::paste(app, None)?,
        &PredefinedMenuItem::select_all(app, None)?,
    ])?;
    let window = Submenu::with_items(app, "Window", true, &[
        &PredefinedMenuItem::minimize(app, None)?,
        &PredefinedMenuItem::close_window(app, None)?,
        &PredefinedMenuItem::fullscreen(app, None)?,
    ])?;
    let bar = if cfg!(target_os = "macos") { Menu::with_items(app, &[&app_menu, &edit, &window])? } else { Menu::with_items(app, &[&edit])? };
    app.set_menu(bar)?;
    Ok(login)
}

fn on_menu(app: &AppHandle, state: &Shared, id: &str, login: &CheckMenuItem<tauri::Wry>) {
    match id {
        "open" => show_main(app),
        "autostart" => {
            let manager = app.autolaunch();
            let on = manager.is_enabled().unwrap_or(false);
            let _ = if on { manager.disable() } else { manager.enable() };
            let _ = login.set_checked(manager.is_enabled().unwrap_or(false));
        }
        "update" => {
            let (app, state) = (app.clone(), state.clone());
            tauri::async_runtime::spawn(async move {
                if let Err(e) = update_check(&app, &state, true).await {
                    server::log(&state, &format!("update check failed: {e}"));
                }
            });
        }
        "data" => {
            let _ = open::that(&state.data_dir);
        }
        "logs" => {
            let _ = open::that(&state.log_dir);
        }
        "quit" => quit(app, state),
        _ => {}
    }
}

pub fn run() {
    let background = std::env::args().any(|a| a == "--background");
    let context = tauri::generate_context!();
    let updater_key = context.config().plugins.0.get("updater").and_then(|u| u["pubkey"].as_str()).unwrap_or("UNSET").to_string();
    let updater_on = updater_key != "UNSET" && !updater_key.is_empty();

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--background"])))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init());
    if updater_on {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }

    let app = builder
        .invoke_handler(tauri::generate_handler![
            desktop_info, set_launch_at_login, open_external, reveal_data_folder, reveal_logs,
            check_for_updates, set_redirect_base, keychain_get, keychain_set, keychain_delete
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            let data_dir = app.path().app_data_dir()?;
            let log_dir = data_dir.join("logs");
            std::fs::create_dir_all(&log_dir)?;
            server::install_crash_log(&log_dir);
            let settings = Settings::load(&data_dir);
            let port = server::choose_port(&data_dir, &settings);
            let mut token = [0u8; 32];
            getrandom::fill(&mut token).map_err(|e| e.to_string())?;
            let state: Shared = Arc::new(App {
                data_dir, log_dir, port,
                token: token.iter().map(|b| format!("{b:02x}")).collect(),
                version: app.package_info().version.to_string(),
                quitting: AtomicBool::new(false),
                settings: Mutex::new(settings),
                awake: awake::Awake::new(),
                words: Words::system(),
                updater_on,
                ready: AtomicBool::new(false),
                setup_code: Mutex::new(None),
                last_missed: AtomicI64::new(0),
                tray: AtomicBool::new(true),
            });
            app.manage(state.clone());

            build_window(&handle, &state, background)?;
            let login = build_menus(&handle, &state)?;
            {
                let (h, s) = (handle.clone(), state.clone());
                app.on_menu_event(move |_, event| on_menu(&h, &s, event.id().as_ref(), &login));
            }
            // Any shoutfetti:// link just brings the window forward. It carries no command.
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let h = handle.clone();
                // An AppImage is not installed, so it registers its own shoutfetti:// link (the .deb and .rpm do it by their .desktop file).
                #[cfg(target_os = "linux")]
                let _ = app.deep_link().register_all();
                app.deep_link().on_open_url(move |_| show_main(&h));
            }

            server::supervise(handle.clone(), state.clone());
            watch(handle.clone(), state.clone());
            if updater_on {
                let (h, s) = (handle.clone(), state.clone());
                tauri::async_runtime::spawn(async move {
                    loop {
                        tokio_sleep(Duration::from_secs(5)).await;
                        if let Err(e) = update_check(&h, &s, false).await {
                            server::log(&s, &format!("update check failed: {e}"));
                        }
                        tokio_sleep(Duration::from_secs(24 * 3600)).await;
                    }
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window leaves Shoutfetti running, so scheduled posts still go out. Quit is in the menu.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let tray = window.app_handle().try_state::<Shared>().map(|s| s.tray.load(Ordering::SeqCst)).unwrap_or(true);
                if tray {
                    let _ = window.hide();
                    if let Some(state) = window.app_handle().try_state::<Shared>() {
                        server::tell_once_about_background(window.app_handle(), &state);
                    }
                } else {
                    // Without a tray there would be no way back to a hidden window, so it is minimized.
                    let _ = window.minimize();
                }
            }
        })
        .build(context)
        .expect("Shoutfetti could not start");

    app.run(|handle, event| match event {
        RunEvent::ExitRequested { api, code, .. } => {
            // Quit from the Dock, the menu bar or the system: stop the server cleanly first, then leave.
            if code.is_none() {
                api.prevent_exit();
                if let Some(state) = handle.try_state::<Shared>() {
                    quit(handle, &state);
                }
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_main(handle),
        RunEvent::Exit => {
            if let Some(state) = handle.try_state::<Shared>() {
                state.quitting.store(true, Ordering::SeqCst);
                server::stop(&state);
            }
        }
        _ => {
            let _ = handle;
        }
    });
}

async fn tokio_sleep(d: Duration) {
    // Tauri's async runtime is tokio; a blocking sleep on its worker is fine for these rare timers.
    tauri::async_runtime::spawn_blocking(move || std::thread::sleep(d)).await.ok();
}

#[allow(dead_code)]
fn notify_app(app: &AppHandle, title: &str, body: &str) {
    notify(app, title, body)
}
