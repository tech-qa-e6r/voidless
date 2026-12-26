// Focus mode, the system side: the window edge to edge (on Windows over the taskbar),
// the sound off, and on macOS — through the "Voidless Focus On/Off" shortcuts — Do Not
// Disturb on, which reaches the iPhone when Focus is shared across devices.
// What the system had before is kept here, so leaving (or quitting mid-session) puts
// back only what Focus changed: sound muted by hand stays muted.

use std::process::Command;
use std::sync::Mutex;
use tauri::{Manager, State, WebviewWindow};

use crate::ensure_main;

/// The shortcuts (Shortcuts app) that turn Do Not Disturb on and off — Apple gives apps
/// no way to set a Focus themselves. They ship signed with the app (resources/: the
/// plists they're made from, and how to sign them again), are added with a click each
/// from the Focus window, and are found again by these names. Two, each one action:
/// one shortcut branching on its input came out with an empty "If" on macOS 26 — the
/// If's stored form changed, and it isn't documented.
pub const SHORTCUT_ON: &str = "Voidless Focus On";
pub const SHORTCUT_OFF: &str = "Voidless Focus Off";

#[cfg(target_os = "macos")]
fn shortcut_file(name: &str) -> Option<&'static [u8]> {
    match name {
        SHORTCUT_ON => Some(include_bytes!("../resources/Voidless Focus On.shortcut")),
        SHORTCUT_OFF => Some(include_bytes!("../resources/Voidless Focus Off.shortcut")),
        _ => None,
    }
}

#[derive(Default)]
pub struct FocusState(Mutex<Snapshot>);

#[derive(Default)]
struct Snapshot {
    /// A session is on — the window may outlive the page that started it (a reload).
    active: bool,
    /// Focus turned the sound off (it was on): leaving turns it back on.
    muted_by_us: bool,
    /// The "on" shortcut ran: leaving runs the "off" one.
    dnd_by_us: bool,
    /// Windows: the window was maximized — full screen from there missed the taskbar.
    was_maximized: bool,
}

#[derive(serde::Serialize)]
pub struct FocusEntered {
    /// The sound is off now.
    muted: bool,
    /// The system Focus is on now (macOS, the shortcut ran).
    dnd: bool,
}

/// Into Focus: full screen, and — as asked — the sound off and the system Focus on.
#[tauri::command]
pub async fn focus_enter(window: WebviewWindow, state: State<'_, FocusState>, mute: bool, dnd: bool) -> Result<FocusEntered, String> {
    ensure_main(&window)?;
    let was_maximized = cfg!(windows) && window.is_maximized().unwrap_or(false);
    set_full_screen(&window, true, was_maximized)?;
    *state.0.lock().map_err(|e| e.to_string())? = Snapshot { active: true, was_maximized, ..Snapshot::default() };
    // The sound and the shortcut are other processes or COM: off the main thread. Each
    // change is noted the moment it's made — quit while the shortcut still runs, and the
    // sound turned off a second before comes back all the same (restore_on_exit).
    let app = window.app_handle().clone();
    let note = move |f: &dyn Fn(&mut Snapshot)| {
        if let Ok(mut s) = app.state::<FocusState>().0.lock() {
            f(&mut s);
        }
    };
    let (muted, dnd_by_us) = tauri::async_runtime::spawn_blocking(move || {
        if mute && system_muted() == Some(false) && set_system_muted(true) {
            note(&|s| s.muted_by_us = true);
        }
        let muted = system_muted() == Some(true);
        let dnd_by_us = dnd && run_shortcut(SHORTCUT_ON);
        if dnd_by_us {
            note(&|s| s.dnd_by_us = true);
        }
        (muted, dnd_by_us)
    })
    .await
    .map_err(|e| e.to_string())?;
    take_focus_back(&window);
    Ok(FocusEntered { muted, dnd: dnd_by_us })
}

/// Out of Focus: the window as it was, the sound and the system Focus back. Nothing on
/// with no session — the page calls it on load too: a reload (the language changed in
/// Settings) forgot the session while the window stayed full screen and the sound off.
#[tauri::command]
pub async fn focus_leave(window: WebviewWindow, state: State<'_, FocusState>) -> Result<(), String> {
    ensure_main(&window)?;
    let snap = std::mem::take(&mut *state.0.lock().map_err(|e| e.to_string())?);
    if !snap.active {
        return Ok(());
    }
    // The sound and Do Not Disturb come back even if the window wouldn't: the state is
    // already taken, nothing would put them back later.
    let shown = set_full_screen(&window, false, snap.was_maximized);
    tauri::async_runtime::spawn_blocking(move || restore(&snap)).await.map_err(|e| e.to_string())?;
    take_focus_back(&window);
    shown
}

/// The window active again once the shortcut and the sound are done (running them can
/// leave it inactive for a moment), and the web view told where the pointer is.
fn take_focus_back(window: &WebviewWindow) {
    let _ = window.set_focus();
    #[cfg(target_os = "macos")]
    {
        refresh_mouse_tracking(window);
        // Once more when the frame has surely settled.
        let window = window.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(250));
            refresh_mouse_tracking(&window);
        });
    }
}

/// The window grew (or shrank) under a still pointer: AppKit kept WebKit's mouse tracking
/// area "outside", so the web view got no mouse moves — no hover, a cursor stuck as
/// whatever it was — until the pointer left the window, which full screen doesn't let
/// it. Clicks still went through. The area is made again, told the pointer is inside
/// when it is (NSTrackingAssumeInside), and the moves come back at once. Found with a
/// log of the page's mousemoves in a real window: refreshing the areas, mouse-moved
/// events or the window itself didn't help — only this did. Std-only FFI into the
/// Objective-C runtime, as in lib.rs.
#[cfg(target_os = "macos")]
fn refresh_mouse_tracking(window: &WebviewWindow) {
    let _ = window.with_webview(|webview| unsafe { remake_tracking_areas(webview.ns_window(), webview.inner()) });
}

#[cfg(target_os = "macos")]
#[repr(C)]
#[derive(Clone, Copy)]
struct NSPoint {
    x: f64,
    y: f64,
}

#[cfg(target_os = "macos")]
#[repr(C)]
#[derive(Clone, Copy)]
struct NSRect {
    origin: NSPoint,
    size: NSPoint,
}

#[cfg(target_os = "macos")]
unsafe fn remake_tracking_areas(win: *mut std::ffi::c_void, web: *mut std::ffi::c_void) {
    use std::ffi::{c_char, c_void};
    #[link(name = "objc")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn objc_msgSend();
        #[cfg(target_arch = "x86_64")]
        fn objc_msgSend_stret();
    }
    const MOUSE_MOVED: usize = 0x2; // NSTrackingMouseMoved
    const ASSUME_INSIDE: usize = 0x100; // NSTrackingAssumeInside
    type Id = *mut c_void;
    let sel = |s: &'static [u8]| sel_registerName(s.as_ptr() as *const c_char);
    let send_id: unsafe extern "C" fn(Id, Id) -> Id = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
    let send_void: unsafe extern "C" fn(Id, Id) = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
    let send_void_id: unsafe extern "C" fn(Id, Id, Id) = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
    let send_usize: unsafe extern "C" fn(Id, Id) -> usize = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
    let send_at: unsafe extern "C" fn(Id, Id, usize) -> Id = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
    let send_point: unsafe extern "C" fn(Id, Id) -> NSPoint = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
    let convert: unsafe extern "C" fn(Id, Id, NSPoint, Id) -> NSPoint = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
    let init: unsafe extern "C" fn(Id, Id, NSRect, usize, Id, Id) -> Id = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
    // An NSRect comes back in memory on Intel (objc_msgSend_stret), in registers on Apple silicon.
    let rect = |obj: Id, s: Id| -> NSRect {
        #[cfg(target_arch = "x86_64")]
        {
            let mut r = NSRect { origin: NSPoint { x: 0.0, y: 0.0 }, size: NSPoint { x: 0.0, y: 0.0 } };
            let f: unsafe extern "C" fn(*mut NSRect, Id, Id) = std::mem::transmute(objc_msgSend_stret as unsafe extern "C" fn());
            f(&mut r, obj, s);
            r
        }
        #[cfg(not(target_arch = "x86_64"))]
        {
            let f: unsafe extern "C" fn(Id, Id) -> NSRect = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            f(obj, s)
        }
    };
    if win.is_null() || web.is_null() {
        return;
    }
    // Is the pointer over the web view now? Only then "inside" — told so while it's out,
    // the area would wait for it to leave first.
    let at = convert(web, sel(b"convertPoint:fromView:\0"), send_point(win, sel(b"mouseLocationOutsideOfEventStream\0")), std::ptr::null_mut());
    let visible = rect(web, sel(b"visibleRect\0"));
    let inside = at.x >= visible.origin.x && at.x <= visible.origin.x + visible.size.x
        && at.y >= visible.origin.y && at.y <= visible.origin.y + visible.size.y;
    let areas = send_id(web, sel(b"trackingAreas\0"));
    if areas.is_null() {
        return;
    }
    let areas: Vec<Id> = (0..send_usize(areas, sel(b"count\0"))).map(|i| send_at(areas, sel(b"objectAtIndex:\0"), i)).collect();
    let area_class = objc_getClass(b"NSTrackingArea\0".as_ptr() as *const c_char);
    for area in areas {
        let options = send_usize(area, sel(b"options\0"));
        if options & MOUSE_MOVED == 0 {
            continue;
        }
        let options = if inside { options | ASSUME_INSIDE } else { options & !ASSUME_INSIDE };
        let fresh = init(send_id(area_class, sel(b"alloc\0")), sel(b"initWithRect:options:owner:userInfo:\0"),
            rect(area, sel(b"rect\0")), options, send_id(area, sel(b"owner\0")), send_id(area, sel(b"userInfo\0")));
        if fresh.is_null() {
            continue;
        }
        send_void_id(web, sel(b"removeTrackingArea:\0"), area);
        send_void_id(web, sel(b"addTrackingArea:\0"), fresh);
        send_void(fresh, sel(b"release\0")); // alloc's reference; the view keeps its own
    }
}

/// The shortcuts not added yet, in the order to add them (empty: ready). Off macOS there
/// are none to add — and nothing to turn on.
#[tauri::command]
pub async fn focus_shortcuts_missing(window: WebviewWindow) -> Vec<String> {
    if !cfg!(target_os = "macos") || ensure_main(&window).is_err() {
        return Vec::new();
    }
    tauri::async_runtime::spawn_blocking(|| {
        let listed = Command::new("/usr/bin/shortcuts")
            .arg("list")
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).lines().map(|l| l.trim().to_string()).collect::<Vec<_>>())
            .unwrap_or_default();
        [SHORTCUT_ON, SHORTCUT_OFF].into_iter().filter(|n| !listed.iter().any(|l| l == n)).map(String::from).collect()
    })
    .await
    .unwrap_or_default()
}

/// Opens a shipped shortcut: Shortcuts shows it with an "Add Shortcut" button — the click
/// the user makes. Written out first (the file has to be on disk to be opened), under
/// the name the shortcut takes.
#[tauri::command]
pub async fn focus_install_shortcut(window: WebviewWindow, name: String) -> Result<(), String> {
    ensure_main(&window)?;
    #[cfg(not(target_os = "macos"))]
    let _ = name;
    #[cfg(target_os = "macos")]
    {
        let bytes = shortcut_file(&name).ok_or("unknown shortcut")?;
        let dir = std::env::temp_dir().join("voidless-focus");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let file = dir.join(format!("{name}.shortcut"));
        std::fs::write(&file, bytes).map_err(|e| e.to_string())?;
        let ok = Command::new("/usr/bin/open").arg(&file).status().map_err(|e| e.to_string())?.success();
        if !ok {
            return Err("Shortcuts didn't open".into());
        }
    }
    Ok(())
}

/// The app quit (⌘Q, Alt+F4) in Focus: the sound and the system Focus come back anyway.
pub fn restore_on_exit(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<FocusState>() {
        if let Ok(mut s) = state.0.lock() {
            restore(&std::mem::take(&mut *s));
        }
    }
}

fn restore(snap: &Snapshot) {
    if snap.muted_by_us {
        set_system_muted(false);
    }
    if snap.dnd_by_us {
        run_shortcut(SHORTCUT_OFF);
    }
}

fn set_full_screen(window: &WebviewWindow, on: bool, was_maximized: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = was_maximized;
        // Not the native full screen: that one is a Space of its own, and AppKit leaves
        // it on the first Esc — Focus is left with two. This one fills the screen where
        // the window is and hides the menu bar and the Dock.
        window.set_simple_fullscreen(on).map_err(|e| e.to_string())?;
        // Coming back it may drop the see-through title bar the window is made with.
        if !on {
            let _ = window.set_title_bar_style(tauri::TitleBarStyle::Transparent);
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        // Full screen from a maximized window missed the taskbar on Windows, and came
        // back to wrong bounds: through the normal size, both ways.
        if on && was_maximized {
            let _ = window.unmaximize();
        }
        window.set_fullscreen(on).map_err(|e| e.to_string())?;
        if !on && was_maximized {
            let _ = window.maximize();
        }
        Ok(())
    }
}

/// Runs one of the shortcuts; false when it isn't there or failed.
fn run_shortcut(name: &str) -> bool {
    if !cfg!(target_os = "macos") {
        return false;
    }
    Command::new("/usr/bin/shortcuts")
        .args(["run", name])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

// ── The system sound: the whole output, as messengers play their sounds outside the
// system's alert channel. Read first, so only a sound Focus turned off comes back. ──

#[cfg(target_os = "macos")]
fn system_muted() -> Option<bool> {
    // Standard Additions talk to the audio server, not to another app: no permission prompt.
    let out = Command::new("/usr/bin/osascript").args(["-e", "output muted of (get volume settings)"]).output().ok()?;
    match String::from_utf8_lossy(&out.stdout).trim() {
        "true" => Some(true),
        "false" => Some(false),
        _ => None, // "missing value": no output device
    }
}

#[cfg(target_os = "macos")]
fn set_system_muted(muted: bool) -> bool {
    Command::new("/usr/bin/osascript")
        .args(["-e", &format!("set volume output muted {muted}")])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[cfg(windows)]
fn with_endpoint_volume<R>(f: impl FnOnce(&windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume) -> windows::core::Result<R>) -> Option<R> {
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED};
    unsafe {
        // A worker thread: COM may be set up already (S_FALSE, or another mode) — usable either way.
        let init = CoInitializeEx(None, COINIT_MULTITHREADED);
        let result = (|| {
            let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let speakers = devices.GetDefaultAudioEndpoint(eRender, eConsole)?;
            let volume: IAudioEndpointVolume = speakers.Activate(CLSCTX_ALL, None)?;
            f(&volume)
        })();
        if init.is_ok() {
            CoUninitialize();
        }
        result.ok()
    }
}

#[cfg(windows)]
fn system_muted() -> Option<bool> {
    with_endpoint_volume(|v| unsafe { v.GetMute() }).map(|m| m.as_bool())
}

#[cfg(windows)]
fn set_system_muted(muted: bool) -> bool {
    with_endpoint_volume(|v| unsafe { v.SetMute(muted, std::ptr::null()) }).is_some()
}

#[cfg(not(any(target_os = "macos", windows)))]
fn system_muted() -> Option<bool> {
    None
}

#[cfg(not(any(target_os = "macos", windows)))]
fn set_system_muted(_muted: bool) -> bool {
    false
}
