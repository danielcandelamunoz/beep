//! The desktop app: its log, login `PATH`, installed editors, updates and system notifications.

pub(crate) mod editors;

#[cfg(target_os = "ios")]
pub mod ios_keyboard;
#[cfg(target_os = "ios")]
pub(crate) mod ios_share;
mod open;
pub(crate) use open::{open, reveal, saves_dir};

pub(crate) mod logfile;

/// Keeps a background tool such as `gh` or `git` from opening a console
/// window on Windows, where a GUI app's console child gets one unless told
/// otherwise. Interactive terminals use their PTY instead.
pub(crate) fn no_console(command: &mut tokio::process::Command) -> &mut tokio::process::Command {
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    command
}

/// `CREATE_NO_WINDOW` from `winbase.h`.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(all(unix, desktop))]
pub(crate) mod login_path;
pub(crate) mod metrics;
pub(crate) mod notify;
pub(crate) mod startup;
#[cfg(all(desktop, not(target_os = "macos")))]
pub(crate) mod update;
#[cfg(target_os = "macos")]
#[path = "update_macos.rs"]
pub(crate) mod update;
#[cfg(mobile)]
#[path = "update_mobile.rs"]
pub(crate) mod update;
