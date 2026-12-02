//! The voice window: a small card that floats above every window and space, never takes focus,
//! and owns the whole voice session (microphone, playback, provider channel and the assistant
//! tools). The command center only asks it to open, close or switch chats.

use crate::{
    beep::state::Prefs,
    chat::voice::{self, Voices},
    error::Result,
};
#[cfg(target_os = "macos")]
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl,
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

/// The part of a screen a window may sit in, in physical pixels.
type Area = (PhysicalPosition<i32>, PhysicalSize<u32>);

/// The card's size in physical pixels for a page `height` tall, at the page zoom and the scale of
/// `window`'s screen.
fn physical_size(
    app: &AppHandle,
    window: &WebviewWindow,
    height: f64,
) -> Result<PhysicalSize<u32>> {
    let zoom = app.state::<Prefs>().zoom().factor();
    let size = LogicalSize::new(WIDTH * zoom, height.max(MIN_HEIGHT) * zoom);

    Ok(size.to_physical(window.scale_factor()?))
}

/// Shows the voice window, building it the first time. The page starts the session itself.
pub(crate) fn open(app: &AppHandle) -> Result<()> {
    if let Some(window) = app.get_webview_window(LABEL) {
        window.show()?;
        return Ok(());
    }

    let zoom = app.state::<Prefs>().zoom().factor();
    let builder = crate::navigation::guard(WebviewWindowBuilder::new(
        app,
        LABEL,
        WebviewUrl::App("voice.html".into()),
    ))
    .title("Voice")
    .inner_size(WIDTH * zoom, MIN_HEIGHT * zoom)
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
    voice::window_built();

    window.set_focusable(false)?;
    let wanted = app.state::<Prefs>().voice_window();
    let size = physical_size(app, &window, MIN_HEIGHT)?;
    place(app, &window, wanted, size, true)?;
    window.show()?;
    app.emit(EVENT, true)?;

    Ok(())
}

/// Puts `window`, of `size`, at `wanted`, or in the top right corner of the primary screen when
/// there is none, kept inside the work area of the screen that holds its centre.
fn place(
    app: &AppHandle,
    window: &WebviewWindow,
    wanted: Option<PhysicalPosition<i32>>,
    size: PhysicalSize<u32>,
    restoring: bool,
) -> Result<()> {
    let Some(start) = wanted else {
        let Some(monitor) = app.primary_monitor()? else {
            return Ok(());
        };
        let area = monitor.work_area();
        let x = area.position.x + px(area.size.width) - px(size.width);
        window.set_position(clamp(
            PhysicalPosition::new(x, area.position.y),
            size,
            (area.position, area.size),
        ))?;

        return Ok(());
    };
    // A window being restored has no screen yet, so the one holding its centre is found. Ranges
    // of different screens are built at different scales, so a window already placed asks its own.
    let monitor = if restoring {
        let centre =
            PhysicalPosition::new(start.x + px(size.width / 2), start.y + px(size.height / 2));
        app.available_monitors()?
            .into_iter()
            .find(|monitor| holds(monitor.position(), monitor.size(), centre))
    } else {
        window.current_monitor()?
    };
    let Some(monitor) = monitor.or(app.primary_monitor()?) else {
        return Ok(());
    };
    let area = monitor.work_area();
    window.set_position(clamp(start, size, (area.position, area.size)))?;

    Ok(())
}

/// A length in physical pixels as a coordinate offset; a screen is never wider than `i32::MAX`.
fn px(length: u32) -> i32 {
    i32::try_from(length).unwrap_or(i32::MAX)
}

/// Whether `point` is inside the rectangle at `origin` of `extent`.
fn holds(
    origin: &PhysicalPosition<i32>,
    extent: &PhysicalSize<u32>,
    point: PhysicalPosition<i32>,
) -> bool {
    let right = i64::from(origin.x) + i64::from(extent.width);
    let bottom = i64::from(origin.y) + i64::from(extent.height);

    point.x >= origin.x
        && point.y >= origin.y
        && i64::from(point.x) < right
        && i64::from(point.y) < bottom
}

/// Keeps a window of `size` at `pos` inside `area`, pinning it to the top left when it does not
/// fit. All in physical pixels.
fn clamp(pos: PhysicalPosition<i32>, size: PhysicalSize<u32>, area: Area) -> PhysicalPosition<i32> {
    let (origin, extent) = area;
    let right = i64::from(origin.x) + i64::from(extent.width) - i64::from(size.width);
    let bottom = i64::from(origin.y) + i64::from(extent.height) - i64::from(size.height);
    let x = i64::from(pos.x).min(right).max(i64::from(origin.x));
    let y = i64::from(pos.y).min(bottom).max(i64::from(origin.y));

    PhysicalPosition::new(
        i32::try_from(x).unwrap_or(origin.x),
        i32::try_from(y).unwrap_or(origin.y),
    )
}

/// Notes where the voice window was dragged to; `closed` writes it.
pub(crate) fn moved(window: &Window, pos: PhysicalPosition<i32>) {
    if window.label() != LABEL {
        return;
    }

    if let Some(prefs) = window.app_handle().try_state::<Prefs>() {
        prefs.note_voice_window(pos);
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

/// Sizes the window to the page's `height` at the page zoom, never under the minimum, and keeps
/// it on screen. A window that already has the size stays where it is.
#[tauri::command]
pub fn voice_orb_fit(app: AppHandle, height: f64) -> Result<()> {
    let Some(window) = app.get_webview_window(LABEL) else {
        return Ok(());
    };
    let size = physical_size(&app, &window, height)?;

    if window.inner_size()? == size {
        return Ok(());
    }

    let at = window.outer_position()?;
    window.set_size(size)?;

    place(&app, &window, Some(at), size, false)
}

#[cfg(test)]
#[path = "../tests/chat_voice_window.rs"]
mod tests;
