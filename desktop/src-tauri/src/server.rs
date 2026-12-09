//! The server the window shows: the bundled Node running Shoutfetti's own code, on this computer only.
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::{http, App};

/// The port people register as their sign-in return address, so it stays the same from one launch to the next.
pub const DEFAULT_PORT: u16 = 47821;

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub port: Option<u16>,
    pub redirect_base: Option<String>,
    pub told_about_background: bool,
}

impl Settings {
    pub fn load(dir: &Path) -> Self {
        fs::read_to_string(dir.join("desktop.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
    }
    pub fn save(&self, dir: &Path) {
        let _ = fs::create_dir_all(dir);
        if let Ok(text) = serde_json::to_string_pretty(self) {
            let _ = fs::write(dir.join("desktop.json"), text);
        }
    }
}

fn free(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

/// The saved port if it is free, else the usual one, else any free one. A new port is saved, but note that it changes the
/// sign-in return address people registered, which the app says (see docs/DESKTOP.md).
pub fn choose_port(dir: &Path, settings: &Settings) -> u16 {
    let mut candidates = vec![settings.port.unwrap_or(DEFAULT_PORT), DEFAULT_PORT];
    candidates.dedup();
    let port = candidates.into_iter().find(|p| free(*p)).unwrap_or_else(|| {
        TcpListener::bind(("127.0.0.1", 0)).and_then(|l| l.local_addr()).map(|a| a.port()).unwrap_or(DEFAULT_PORT)
    });
    if settings.port != Some(port) {
        let mut saved = settings.clone();
        saved.port = Some(port);
        saved.save(dir);
    }
    port
}

static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();

fn append(file: &str, line: &str) {
    if let Some(dir) = LOG_DIR.get() {
        if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(dir.join(file)) {
            let _ = writeln!(f, "{line}");
        }
    }
}

pub fn log(_state: &App, line: &str) {
    append("shell.log", &format!("{} {line}", stamp()));
}

fn stamp() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    format!("[{secs}]")
}

/// A crash leaves a note in the log folder. Nothing is sent anywhere.
pub fn install_crash_log(dir: &Path) {
    let _ = LOG_DIR.set(dir.to_path_buf());
    for name in ["server.log", "shell.log"] {
        let file = dir.join(name);
        if fs::metadata(&file).map(|m| m.len() > 2_000_000).unwrap_or(false) {
            let _ = fs::rename(&file, dir.join(format!("{name}.1")));
        }
    }
    std::panic::set_hook(Box::new(|info| append("crash.log", &format!("{} {info}", stamp()))));
}

pub fn tell_once_about_background(app: &AppHandle, state: &Arc<App>) {
    let first = {
        let Ok(mut s) = state.settings.lock() else { return };
        let first = !s.told_about_background;
        s.told_about_background = true;
        if first {
            s.save(&state.data_dir);
        }
        first
    };
    if first {
        use tauri_plugin_notification::NotificationExt;
        let _ = app.notification().builder().title(state.words.get("background_title", &[])).body(state.words.get("background_body", &[])).show();
    }
}

fn node_path() -> PathBuf {
    let exe = std::env::current_exe().unwrap_or_default();
    exe.parent().unwrap_or(Path::new(".")).join(if cfg!(windows) { "shoutfetti-node.exe" } else { "shoutfetti-node" })
}

/// A line such as "First-time setup code: ABCD-EFGH-JKMN" holds the code that lets the first person create their sign-in.
pub fn find_setup_code(line: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    if !lower.contains("code") {
        return None;
    }
    line.split(|c: char| c.is_whitespace()).map(|w| w.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '-')).find(|w| {
        let parts: Vec<&str> = w.split('-').collect();
        let grouped = parts.len() >= 3 && parts.iter().all(|p| p.len() == 4 && p.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit()));
        // The passphrase page's code is eight digits. A line that merely holds digits (a date, a port) has no "code" in it.
        let digits = (6..=12).contains(&w.len()) && w.chars().all(|c| c.is_ascii_digit()) && lower.contains("code:");
        grouped || digits
    }).map(str::to_string)
}

fn spawn(app: &AppHandle, state: &Arc<App>) -> Result<Child, String> {
    let resources = app.path().resource_dir().map_err(|e| e.to_string())?.join("app");
    let origin = format!("http://localhost:{}", state.port);
    let mut command = Command::new(node_path());
    command
        .args(["--disable-warning=ExperimentalWarning", "src/server/index.ts"])
        .current_dir(&resources)
        .env_clear()
        .env("PATH", std::env::var("PATH").unwrap_or_default())
        .env("HOME", std::env::var("HOME").unwrap_or_default())
        .env("USERPROFILE", std::env::var("USERPROFILE").unwrap_or_default())
        .env("SystemRoot", std::env::var("SystemRoot").unwrap_or_default())
        .env("TEMP", std::env::var("TEMP").unwrap_or_default())
        .env("TMPDIR", std::env::var("TMPDIR").unwrap_or_default())
        .env("NODE_ENV", "production")
        .env("SHOUTFETTI_DATA", &state.data_dir)
        .env("SHOUTFETTI_PORT", state.port.to_string())
        .env("SHOUTFETTI_ORIGIN", &origin)
        .env("SHOUTFETTI_HOST", "127.0.0.1")
        .env("SHOUTFETTI_DESKTOP_TOKEN", &state.token)
        .env("SHOUTFETTI_DESKTOP_VERSION", &state.version)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(base) = state.settings.lock().ok().and_then(|s| s.redirect_base.clone()) {
        command.env("SHOUTFETTI_REDIRECT_BASE", base);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // no console window
    }
    let mut child = command.spawn().map_err(|e| format!("{}: {e}", node_path().display()))?;
    for (reader, is_err) in [(child.stdout.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>), false), (child.stderr.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>), true)] {
        let Some(reader) = reader else { continue };
        let state = state.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(reader).lines().map_while(Result::ok) {
                if let Some(code) = find_setup_code(&line) {
                    if let Ok(mut slot) = state.setup_code.lock() {
                        *slot = Some(code);
                    }
                    // The code is for the first sign-in only and is not written to the log.
                    append("server.log", &format!("{} {}", stamp(), "[setup code hidden]"));
                } else {
                    append("server.log", &format!("{} {}{line}", stamp(), if is_err { "! " } else { "" }));
                }
            }
        });
    }
    Ok(child)
}

fn wait_ready(state: &App, within: Duration) -> bool {
    let start = Instant::now();
    while start.elapsed() < within {
        if http::request("GET", state.port, "/healthz", &state.token, Duration::from_secs(2)).map(|r| r.status == 200).unwrap_or(false) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    false
}

fn show(app: &AppHandle, state: &App) {
    let Some(window) = app.get_webview_window("main") else { return };
    let mut address = format!("http://localhost:{}/__desktop/enter?t={}", state.port, state.token);
    // The first sign-in: the code goes after "#", which is never sent to the server.
    std::thread::sleep(Duration::from_millis(300));
    if let Some(code) = state.setup_code.lock().ok().and_then(|c| c.clone()) {
        address.push_str(&format!("#setup={code}"));
    }
    if let Ok(url) = address.parse() {
        let _ = window.navigate(url);
    }
}

/// Starts the server, shows it, and starts it again if it stops by itself.
pub fn supervise(app: AppHandle, state: Arc<App>) {
    std::thread::spawn(move || {
        if take_over_earlier_install(&app, &state) {
            // Starting now would make an empty copy and hide the earlier data, so it waits for the next launch.
            fail(&app);
            return;
        }
        let child_slot: Arc<Mutex<Option<u32>>> = Arc::new(Mutex::new(None));
        let mut quick_failures = 0;
        let mut first = true;
        loop {
            if state.quitting.load(Ordering::SeqCst) {
                return;
            }
            let started = Instant::now();
            let child = match spawn(&app, &state) {
                Ok(c) => c,
                Err(e) => {
                    crate::server::log(&state, &format!("could not start the server: {e}"));
                    fail(&app);
                    return;
                }
            };
            *child_slot.lock().unwrap() = Some(child.id());
            *CHILD.lock().unwrap() = Some(child);
            if wait_ready(&state, Duration::from_secs(60)) {
                state.ready.store(true, Ordering::SeqCst);
                if first {
                    show(&app, &state);
                    first = false;
                }
            } else {
                crate::server::log(&state, "the server did not answer in time");
            }
            // Wait for it to end.
            loop {
                std::thread::sleep(Duration::from_millis(300));
                let done = {
                    let mut slot = CHILD.lock().unwrap();
                    match slot.as_mut() {
                        Some(c) => c.try_wait().ok().flatten().is_some() || false,
                        None => true,
                    }
                };
                if done {
                    break;
                }
            }
            state.ready.store(false, Ordering::SeqCst);
            *CHILD.lock().unwrap() = None;
            if state.quitting.load(Ordering::SeqCst) {
                return;
            }
            quick_failures = if started.elapsed() < Duration::from_secs(20) { quick_failures + 1 } else { 0 };
            crate::server::log(&state, "the server stopped; starting it again");
            if quick_failures >= 4 {
                fail(&app);
                return;
            }
            use tauri_plugin_notification::NotificationExt;
            if quick_failures == 0 {
                let _ = app.notification().builder().title(state.words.get("crashed_title", &[])).body(state.words.get("crashed_body", &[])).show();
            }
            std::thread::sleep(Duration::from_secs(1 + quick_failures as u64 * 2));
        }
    });
}

/// If a Terminal install of Shoutfetti left data behind, it is copied in (and its background service switched off) before the first start.
fn take_over_earlier_install(app: &AppHandle, state: &Arc<App>) -> bool {
    let Ok(resources) = app.path().resource_dir().map(|r| r.join("app")) else { return false };
    let output = Command::new(node_path())
        .args(["--disable-warning=ExperimentalWarning", "src/server/desktop-import.ts"])
        .current_dir(&resources)
        .env("PATH", std::env::var("PATH").unwrap_or_default())
        .env("HOME", std::env::var("HOME").unwrap_or_default())
        .env("USERPROFILE", std::env::var("USERPROFILE").unwrap_or_default())
        .env("SystemRoot", std::env::var("SystemRoot").unwrap_or_default())
        .env("SHOUTFETTI_DATA", &state.data_dir)
        .stdin(Stdio::null())
        .output();
    let Ok(output) = output else { return false };
    for line in String::from_utf8_lossy(&output.stderr).lines() {
        append("shell.log", &format!("{} import: {line}", stamp()));
    }
    let last = String::from_utf8_lossy(&output.stdout).lines().last().unwrap_or("").to_string();
    let Ok(result) = serde_json::from_str::<serde_json::Value>(&last) else { return false };
    use tauri_plugin_notification::NotificationExt;
    let w = &state.words;
    match result["state"].as_str() {
        Some("imported") => {
            let passkey = w.get(if result["passkeysReset"].as_bool() == Some(true) { "passkey_reset" } else { "passkey_kept" }, &[]);
            let _ = app.notification().builder().title(w.get("imported_title", &[])).body(w.get("imported_body", &[("passkey", &passkey)])).show();
        }
        Some("blocked") => {
            let _ = app.notification().builder().title(w.get("import_blocked_title", &[])).body(w.get("import_blocked_body", &[])).show();
            return true;
        }
        _ => {}
    }
    false
}

static CHILD: Mutex<Option<Child>> = Mutex::new(None);

fn fail(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval("location.hash = '#failed'");
        let _ = window.show();
    }
}

/// Asks the server to close its database and stop; if it does not within ten seconds, ends it.
pub fn stop(state: &App) {
    let asked = http::request("POST", state.port, "/__desktop/stop", &state.token, Duration::from_secs(3)).is_ok();
    let start = Instant::now();
    loop {
        let done = {
            let mut slot = CHILD.lock().unwrap();
            match slot.as_mut() {
                Some(c) => c.try_wait().ok().flatten().is_some(),
                None => true,
            }
        };
        if done {
            return;
        }
        if !asked || start.elapsed() > Duration::from_secs(10) {
            if let Some(c) = CHILD.lock().unwrap().as_mut() {
                let _ = c.kill();
            }
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_setup_code_in_the_servers_words() {
        assert_eq!(find_setup_code("  First-time setup code: ABCD-EF23-JKMN").as_deref(), Some("ABCD-EF23-JKMN"));
        assert_eq!(find_setup_code("Passphrase page code: ABCD-EF23-JKMN").as_deref(), Some("ABCD-EF23-JKMN"));
        assert_eq!(find_setup_code("  Passphrase page code: 48291736").as_deref(), Some("48291736"));
        assert_eq!(find_setup_code("Backup saved: 2027-01-02-x"), None);
        assert_eq!(find_setup_code("Port 47821 code"), None);
        assert_eq!(find_setup_code("the code is not here"), None);
    }

    #[test]
    fn keeps_the_saved_port_when_it_is_free_and_moves_when_it_is_not() {
        let dir = std::env::temp_dir().join(format!("sf-port-{}", std::process::id()));
        let busy = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let taken = busy.local_addr().unwrap().port();
        let settings = Settings { port: Some(taken), ..Default::default() };
        let chosen = choose_port(&dir, &settings);
        assert_ne!(chosen, taken);
        assert_eq!(Settings::load(&dir).port, Some(chosen));
        let _ = fs::remove_dir_all(&dir);
    }
}
