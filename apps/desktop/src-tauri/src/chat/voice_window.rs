//! The voice window: a small card that floats above every window and space, never takes focus,
//! and owns the whole voice session (microphone, playback, provider channel and the assistant
//! tools). The command center only asks it to open, close or switch chats.

use crate::{
    beep::state::Prefs,
    center::{self, Pending},
    chat::voice::Voices,
    error::Result,
    targets::CenterTarget,
};
#[cfg(target_os = "macos")]
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, State, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, Window,
};

pub(crate) const LABEL: &str = "voice";
/// The card is 320 px wide; 24 px each side carries its shadow.
const WIDTH: f64 = 368.0;
const MIN_HEIGHT: f64 = 200.0;
/// Told to every window with whether the voice window is open.
const EVENT: &str = "voice-orb";
/// Told to the voice window: the number of the recent chat to switch to, 1 to 5.
const PICK_EVENT: &str = "voice-pick";

/// The part of a screen a window may sit in, in logical pixels.
type Area = (LogicalPosition<f64>, LogicalSize<f64>);

/// Shows the voice window, building it the first time. The page starts the session itself.
pub(crate) fn open(app: &AppHandle) -> Result<()> {
    if let Some(window) = app.get_webview_window(LABEL) {
        window.show()?;
        return Ok(());
    }

    let builder = crate::navigation::guard(WebviewWindowBuilder::new(
        app,
        LABEL,
        WebviewUrl::App("voice.html".into()),
    ))
    .title("Voice")
    .inner_size(WIDTH, MIN_HEIGHT)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .resizable(false)
    .maximizable(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible_on_all_workspaces(true)
    .accept_first_mouse(true)
    .focused(false)
    .visible(false);
    #[cfg(target_os = "macos")]
    let builder = builder.background_throttling(BackgroundThrottlingPolicy::Disabled);
    let window = builder.build()?;

    window.set_focusable(false)?;
    let wanted = app.state::<Prefs>().voice_window();
    place(app, &window, wanted, LogicalSize::new(WIDTH, MIN_HEIGHT))?;
    window.show()?;
    app.emit(EVENT, true)?;

    Ok(())
}

/// Puts `window`, of `size`, at `wanted`, or in the top right corner of the screen when there
/// is none, kept inside that screen's work area.
fn place(
    app: &AppHandle,
    window: &WebviewWindow,
    wanted: Option<LogicalPosition<f64>>,
    size: LogicalSize<f64>,
) -> Result<()> {
    let Some(area) = screen_of(app, wanted)? else {
        return Ok(());
    };
    let start = wanted
        .unwrap_or_else(|| LogicalPosition::new(area.0.x + area.1.width - size.width, area.0.y));
    window.set_position(clamp(start, size, area))?;

    Ok(())
}

/// The work area of the screen holding `wanted`, else the primary screen's.
fn screen_of(app: &AppHandle, wanted: Option<LogicalPosition<f64>>) -> Result<Option<Area>> {
    let monitors = app.available_monitors()?;
    let holding = wanted.and_then(|point| {
        monitors.iter().find(|monitor| {
            let scale = monitor.scale_factor();
            let area = monitor.work_area();
            let (x, y) = (point.x * scale, point.y * scale);
            x >= f64::from(area.position.x)
                && y >= f64::from(area.position.y)
                && x < f64::from(area.position.x) + f64::from(area.size.width)
                && y < f64::from(area.position.y) + f64::from(area.size.height)
        })
    });
    let monitor = match holding {
        Some(monitor) => monitor.clone(),
        None => match app.primary_monitor()? {
            Some(monitor) => monitor,
            None => return Ok(None),
        },
    };
    let scale = monitor.scale_factor();
    let work = monitor.work_area();
    let area = (
        LogicalPosition::new(
            f64::from(work.position.x) / scale,
            f64::from(work.position.y) / scale,
        ),
        LogicalSize::new(
            f64::from(work.size.width) / scale,
            f64::from(work.size.height) / scale,
        ),
    );

    Ok(Some(area))
}

/// Keeps a window of `size` at `pos` inside `area`, pinning it to the top left when it does not
/// fit.
fn clamp(pos: LogicalPosition<f64>, size: LogicalSize<f64>, area: Area) -> LogicalPosition<f64> {
    let (origin, extent) = area;
    let x = pos
        .x
        .min(origin.x + extent.width - size.width)
        .max(origin.x);
    let y = pos
        .y
        .min(origin.y + extent.height - size.height)
        .max(origin.y);

    LogicalPosition::new(x, y)
}

/// Notes where the voice window was dragged to; `closed` writes it.
pub(crate) fn moved(window: &Window, pos: PhysicalPosition<i32>) {
    if window.label() != LABEL {
        return;
    }

    if let (Some(prefs), Ok(scale)) = (
        window.app_handle().try_state::<Prefs>(),
        window.scale_factor(),
    ) {
        prefs.note_voice_window(pos.to_logical(scale));
    }
}

/// The voice window is gone: its spot is written and every window hears it.
pub(crate) fn closed(app: &AppHandle, label: &str) {
    if label != LABEL {
        return;
    }

    if let Some(prefs) = app.try_state::<Prefs>() {
        prefs.save();
    }

    if let Err(e) = app.emit(EVENT, false) {
        log::warn!("telling the windows the voice window closed: {e}");
    }
}

// WebView2 must build the new webview outside the calling window's IPC handler.
#[cfg_attr(windows, tauri::command(async))]
#[cfg_attr(not(windows), tauri::command)]
pub fn voice_orb_open(app: AppHandle) -> Result<()> {
    open(&app)
}

/// Ends the voice session and closes the window.
#[tauri::command]
pub fn voice_orb_close(app: AppHandle, voices: State<'_, Voices>) -> Result<()> {
    voices.clear(LABEL);

    if let Some(window) = app.get_webview_window(LABEL) {
        window.close()?;
    }

    Ok(())
}

/// Whether the voice window is open.
#[tauri::command]
pub fn voice_orb_shown(app: AppHandle) -> bool {
    app.get_webview_window(LABEL).is_some()
}

/// Switches the voice window to its `n`th recent chat.
#[tauri::command]
pub fn voice_orb_pick(app: AppHandle, n: u8) -> Result<()> {
    Ok(app.emit_to(LABEL, PICK_EVENT, n)?)
}

/// Shows Settings in the command center, where the voice keys are.
#[tauri::command]
pub fn voice_orb_keys(app: AppHandle, pending: State<'_, Pending>) -> Result<()> {
    center::open_on(&app, &pending, CenterTarget::Settings)
}

/// Sizes the window to `height`, never under the minimum, and keeps it on screen.
#[tauri::command]
pub fn voice_orb_fit(app: AppHandle, height: f64) -> Result<()> {
    let Some(window) = app.get_webview_window(LABEL) else {
        return Ok(());
    };
    let scale = window.scale_factor()?;
    let at = window.outer_position()?.to_logical::<f64>(scale);
    let size = LogicalSize::new(WIDTH, height.max(MIN_HEIGHT));
    window.set_size(size)?;

    place(&app, &window, Some(at), size)
}

#[cfg(test)]
#[path = "../tests/chat_voice_window.rs"]
mod tests;
