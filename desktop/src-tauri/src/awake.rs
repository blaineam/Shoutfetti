//! Keeps the computer from sleeping on its own, but only while a post is about to go out.
//! Nothing here can wake a computer that is already asleep: a post due then shows as Missed, and one press moves it.
use std::sync::Mutex;

/// How long before something is due the computer is held awake, and how long after.
pub const BEFORE_MS: i64 = 10 * 60_000;
pub const AFTER_MS: i64 = 5 * 60_000;

/// Until when to hold the computer awake, given the next due time. `None` means let it sleep.
pub fn hold_until(now_ms: i64, next_due: Option<i64>) -> Option<i64> {
    let due = next_due?;
    if due - now_ms <= BEFORE_MS && now_ms - due <= AFTER_MS {
        Some(due + AFTER_MS)
    } else {
        None
    }
}

pub struct Awake {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    child: Option<std::process::Child>,
    holding: bool,
}

impl Awake {
    pub fn new() -> Self {
        Awake { inner: Mutex::new(Inner::default()) }
    }

    pub fn holding(&self) -> bool {
        self.inner.lock().map(|i| i.holding).unwrap_or(false)
    }

    pub fn hold(&self, seconds: u64) {
        let Ok(mut inner) = self.inner.lock() else { return };
        #[cfg(target_os = "macos")]
        {
            if let Some(mut old) = inner.child.take() {
                let _ = old.kill();
                let _ = old.wait();
            }
            // -i: do not let the computer fall asleep on its own. It ends by itself after the time given, even if this app is killed.
            inner.child = std::process::Command::new("/usr/bin/caffeinate").args(["-i", "-t", &seconds.to_string()]).spawn().ok();
        }
        #[cfg(target_os = "linux")]
        {
            if let Some(mut old) = inner.child.take() {
                let _ = old.kill();
                let _ = old.wait();
            }
            // systemd's own inhibitor: no idle sleep while it runs, and it ends by itself after the time given. Without systemd, nothing is held.
            inner.child = std::process::Command::new("systemd-inhibit")
                .args(["--what=idle:sleep", "--who=Shoutfetti", "--why=A scheduled post is about to go out", "--mode=block", "sleep", &seconds.to_string()])
                .spawn()
                .ok();
        }
        #[cfg(windows)]
        {
            let _ = seconds;
            windows_set(true);
        }
        let _ = seconds;
        inner.holding = true;
    }

    pub fn release(&self) {
        let Ok(mut inner) = self.inner.lock() else { return };
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if let Some(mut old) = inner.child.take() {
            let _ = old.kill();
            let _ = old.wait();
        }
        #[cfg(windows)]
        windows_set(false);
        inner.holding = false;
    }
}

#[cfg(windows)]
fn windows_set(on: bool) {
    use windows_sys::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED};
    // The setting belongs to the thread that made it, so every call comes from one thread.
    use std::sync::mpsc::{channel, Sender};
    use std::sync::OnceLock;
    static WORKER: OnceLock<Sender<bool>> = OnceLock::new();
    let tx = WORKER.get_or_init(|| {
        let (tx, rx) = channel::<bool>();
        std::thread::spawn(move || {
            while let Ok(on) = rx.recv() {
                unsafe {
                    SetThreadExecutionState(if on { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS });
                }
            }
        });
        tx
    });
    let _ = tx.send(on);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holds_only_around_the_due_time() {
        let now = 1_000_000_000;
        assert_eq!(hold_until(now, None), None);
        assert_eq!(hold_until(now, Some(now + 2 * 3600_000)), None, "far ahead: sleep is fine");
        assert_eq!(hold_until(now, Some(now + 9 * 60_000)), Some(now + 9 * 60_000 + AFTER_MS));
        assert_eq!(hold_until(now, Some(now - 3 * 60_000)), Some(now - 3 * 60_000 + AFTER_MS), "just passed: still sending");
        assert_eq!(hold_until(now, Some(now - 20 * 60_000)), None, "long past: it is missed, not sending");
    }
}
