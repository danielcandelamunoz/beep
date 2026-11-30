//! The tray icon and its menu: what waits on the user.
//! Entry points: `install`, `refresh`.

mod follow;
#[cfg(desktop)]
pub(crate) mod menu;
#[cfg(mobile)]
pub(crate) mod menu {
    use tauri::AppHandle;
    pub(crate) fn install(_: &tauri::App) -> tauri::Result<()> {
        Ok(())
    }
    pub(crate) fn refresh(_: &AppHandle) {}
    #[tauri::command]
    pub(crate) fn set_option_taps(
        prefs: tauri::State<'_, crate::beep::state::Prefs>,
        enabled: bool,
    ) {
        prefs.set_option_taps(enabled);
    }
}
pub(crate) mod waiting;

#[cfg(desktop)]
pub(crate) use follow::follow_update;
pub(crate) use follow::follow_waiting;
pub(crate) use menu::{install, refresh};
