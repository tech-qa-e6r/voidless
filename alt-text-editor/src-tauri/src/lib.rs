use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use tauri::{Emitter, Manager};

mod focus;
mod nav_guard;
mod oauth;
mod settings;
mod trust;
#[cfg(desktop)]
mod update_guard;
mod vault;

// Privileged commands must only be reachable from the trusted "main" window: any
// other webview must not be able to invoke file deletion, the OAuth server or
// window/devtools commands. (Note: plugins run inside `main` itself, so this does
// NOT constrain plugins — vault-path confinement in vault.rs does.)
pub(crate) fn ensure_main(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("forbidden: command not allowed from this window".to_string())
    }
}

// Quitting (⌘Q, Quit in the Dock, a logout, the window's close button, Alt+F4) waits for
// the page to land what it still holds: typing inside the 800 ms autosave, a table cell
// being edited, a canvas's write. The process used to go at once and took those with it.
static EXIT_READY: AtomicBool = AtomicBool::new(false);
static EXIT_ASKED: AtomicBool = AtomicBool::new(false);
/// Bumped when the page stops a quit (exit_cancelled): that quit's 3 s fallback doesn't fire.
static EXIT_GEN: AtomicUsize = AtomicUsize::new(0);

/// The page asked to save first; it quits for real if the page never answers.
fn ask_page_to_flush(app: &tauri::AppHandle) {
    if EXIT_ASKED.swap(true, Ordering::SeqCst) {
        return;
    }
    let gen = EXIT_GEN.load(Ordering::SeqCst);
    let _ = app.emit_to("main", "flush-before-exit", ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(3));
        if EXIT_GEN.load(Ordering::SeqCst) == gen {
            quit_now(&app);
        }
    });
}

/// The quit goes ahead: macOS's own `terminate:` waiting for its answer gets a yes (it then
/// quits as it would have), anything else exits.
fn quit_now(app: &tauri::AppHandle) {
    EXIT_READY.store(true, Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    if mac_quit::answer(true) {
        return;
    }
    app.exit(0);
}

/// Called by the page once everything is written.
#[tauri::command]
fn exit_after_flush(window: tauri::WebviewWindow, app: tauri::AppHandle) -> Result<(), String> {
    ensure_main(&window)?;
    quit_now(&app);
    Ok(())
}

/// The page couldn't write everything (a note's save failed) and asks the user first: this
/// quit stops — the 3 s fallback doesn't cut the question off, a logout is cancelled as for
/// any app with unsaved work. "Quit anyway" then calls exit_after_flush; a later quit asks
/// the page again.
#[tauri::command]
fn exit_cancelled(window: tauri::WebviewWindow) -> Result<(), String> {
    ensure_main(&window)?;
    EXIT_GEN.fetch_add(1, Ordering::SeqCst);
    EXIT_ASKED.store(false, Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    mac_quit::answer(false);
    Ok(())
}

/// macOS quits through NSApplication's `terminate:` — ⌘Q (the default menu's Quit), Quit in
/// the Dock, a logout or a shutdown — and tao's app delegate has no
/// `applicationShouldTerminate:`, so that went straight to exit: no ExitRequested, no
/// flush, the typing inside the autosave delay lost. Only the close button went through
/// ask_page_to_flush. The method is added to the delegate's class at start (std-only FFI,
/// as set_webkit_typing_defaults): it answers "later" while the page writes, and
/// quit_now answers yes. AppKit waits in NSModalPanelRunLoopMode then — a common mode, so
/// WebKit's IPC, tao's event source and the main dispatch queue keep running — and a
/// reply only ends that wait: the quit goes on (applicationWillTerminate:, then exit) once
/// the callout that replied has returned, not inside it. The reply goes through the main
/// dispatch queue, so it doesn't hang on tao's event loop, which takes no message inside
/// its own callbacks. (Checked with a bare NSApplication: the method added after
/// setDelegate: is asked, a "no" keeps the app running and the next quit asks again.)
#[cfg(target_os = "macos")]
mod mac_quit {
    use std::ffi::{c_char, c_void};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::OnceLock;

    static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
    /// `terminate:` was answered "later": AppKit waits for replyToApplicationShouldTerminate:.
    static PENDING: AtomicBool = AtomicBool::new(false);
    const TERMINATE_NOW: usize = 1;
    const TERMINATE_LATER: usize = 2;

    #[link(name = "objc")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn object_getClass(obj: *mut c_void) -> *mut c_void;
        fn class_addMethod(cls: *mut c_void, sel: *mut c_void, imp: *const c_void, types: *const c_char) -> bool;
        fn objc_msgSend();
    }
    /// libdispatch's main queue: `dispatch_get_main_queue()` is `&_dispatch_main_q`.
    #[repr(C)]
    struct DispatchQueue {
        _opaque: [u8; 0],
    }
    extern "C" {
        static _dispatch_main_q: DispatchQueue;
        fn dispatch_async_f(queue: *const DispatchQueue, context: *mut c_void, work: extern "C" fn(*mut c_void));
    }
    type SendId = unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void;
    type SendBool = unsafe extern "C" fn(*mut c_void, *mut c_void, bool);
    fn name(s: &'static [u8]) -> *const c_char {
        s.as_ptr() as *const c_char
    }

    /// `[NSApplication sharedApplication]` (null if AppKit isn't up).
    unsafe fn ns_app() -> *mut c_void {
        let send_id: SendId = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        let class = objc_getClass(name(b"NSApplication\0"));
        if class.is_null() {
            return std::ptr::null_mut();
        }
        send_id(class, sel_registerName(name(b"sharedApplication\0")))
    }

    /// `- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender`
    extern "C" fn should_terminate(_this: *mut c_void, _sel: *mut c_void, _sender: *mut c_void) -> usize {
        let Some(app) = APP.get() else { return TERMINATE_NOW };
        if super::EXIT_READY.load(Ordering::SeqCst) {
            return TERMINATE_NOW;
        }
        PENDING.store(true, Ordering::SeqCst);
        super::ask_page_to_flush(app);
        TERMINATE_LATER
    }

    /// Adds `applicationShouldTerminate:` to the app delegate's class. Main thread, after
    /// the event loop set the delegate (setup).
    pub fn install(app: &tauri::AppHandle) {
        let _ = APP.set(app.clone());
        unsafe {
            let send_id: SendId = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            let ns_app = ns_app();
            if ns_app.is_null() {
                return;
            }
            let delegate = send_id(ns_app, sel_registerName(name(b"delegate\0")));
            if delegate.is_null() {
                return;
            }
            let added = class_addMethod(
                object_getClass(delegate),
                sel_registerName(name(b"applicationShouldTerminate:\0")),
                should_terminate as *const c_void,
                name(b"Q@:@\0"),
            );
            // Already there: a newer tao answers it itself.
            if !added {
                eprintln!("quit: the app delegate already has applicationShouldTerminate:");
            }
        }
    }

    /// Answers a `terminate:` left waiting (`quit`: go or stay); false when none waits.
    pub fn answer(quit: bool) -> bool {
        if !PENDING.swap(false, Ordering::SeqCst) {
            return false;
        }
        /// On the main thread: `context` non-null = quit.
        extern "C" fn reply(context: *mut c_void) {
            unsafe {
                let send_bool: SendBool = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                let ns_app = ns_app();
                if !ns_app.is_null() {
                    send_bool(ns_app, sel_registerName(name(b"replyToApplicationShouldTerminate:\0")), !context.is_null());
                }
            }
        }
        let context = if quit { std::ptr::NonNull::<c_void>::dangling().as_ptr() } else { std::ptr::null_mut() };
        unsafe { dispatch_async_f(std::ptr::addr_of!(_dispatch_main_q), context, reply) };
        true
    }
}

// Async so it runs off the main thread: a sync command blocks the UI, and N parallel
// invokes serialize into a visible freeze. One batch call = one trash operation.
#[tauri::command]
async fn trash_paths(window: tauri::WebviewWindow, app: tauri::AppHandle, paths: Vec<String>) -> Result<(), String> {
    ensure_main(&window)?;
    // Fail closed if no vault is set.
    let targets = trash_targets(&vault::current_root(&app)?, &paths)?;
    if targets.is_empty() {
        return Ok(());
    }

    // Desktop: move to the OS recycle bin. iOS/Android have no trash and the
    // `trash` crate doesn't build there — fall back to a plain delete.
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        tauri::async_runtime::spawn_blocking(move || move_to_trash(&targets))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        for target in targets {
            std::fs::remove_file(&target)
                .or_else(|_| std::fs::remove_dir_all(&target))
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

/// What trash_paths moves. Confined to the open vault: the entry's folder is resolved
/// (symlinks too) and must be inside the vault root. This bounds the blast radius of a
/// buggy caller or a misbehaving plugin to the vault instead of all of $HOME. The entry
/// itself isn't followed: a deleted link goes, not the note it points at (canonicalizing
/// it sent the real note to the Trash). Nothing in .git, .obsidian or another code folder
/// goes either — the app's tree doesn't show them.
fn trash_targets(root: &std::path::Path, paths: &[String]) -> Result<Vec<std::path::PathBuf>, String> {
    let mut targets = Vec::with_capacity(paths.len());
    for path in paths {
        let target = vault::entry_in_vault(root, path)?;
        vault::refuse_code_dirs(root, &target)?;
        // A path that no longer exists has nothing to trash — skip, don't fail the batch.
        if std::fs::symlink_metadata(&target).is_err() {
            continue;
        }
        targets.push(target);
    }
    // A folder and things inside it, asked for together (a ⇧-click range in the tree):
    // the folder takes them along. Queued again on their own, they are already gone by
    // their turn, and the batch failed on them.
    let all = targets.clone();
    let mut seen = std::collections::HashSet::new();
    targets.retain(|t| seen.insert(t.clone()) && !all.iter().any(|o| o != t && t.starts_with(o)));
    Ok(targets)
}

/// macOS: Finder moves the items (so Put Back works), told by a fixed AppleScript that
/// takes the paths as its arguments. trash-rs pasted them into the script text unescaped:
/// a name with `"` or `\` couldn't be deleted (a syntax error), and a crafted one — a file
/// a shared folder or a sync brought in, or a Dropbox conflict copy of `_pdf-marks.json`,
/// which the app trashes by itself — ran its own AppleScript: `do shell script`, or
/// another folder (~/Documents) sent to the Trash past `trash_targets`.
#[cfg(target_os = "macos")]
const FINDER_TRASH: [&str; 7] = [
    "on run argv",
    "set targets to {}",
    "repeat with p in argv",
    "set end of targets to POSIX file (contents of p)",
    "end repeat",
    "tell application \"Finder\" to delete targets",
    "end run",
];

#[cfg(target_os = "macos")]
fn finder_trash_command(targets: &[std::path::PathBuf]) -> std::process::Command {
    let mut osascript = std::process::Command::new("/usr/bin/osascript");
    for line in FINDER_TRASH {
        osascript.args(["-e", line]);
    }
    // Absolute paths (entry_in_vault), so none reads as an option.
    osascript.args(targets);
    osascript
}

/// Finder refusing (its Automation permission denied once, Finder not running) isn't the
/// end: what's still there goes through NSFileManager (no Put Back) — otherwise nothing
/// could ever be deleted again until the permission was found in System Settings.
#[cfg(target_os = "macos")]
fn move_to_trash(targets: &[std::path::PathBuf]) -> Result<(), String> {
    use trash::macos::{DeleteMethod, TrashContextExtMacos};
    let refused = match finder_trash_command(targets).output() {
        Ok(out) if out.status.success() => return Ok(()),
        Ok(out) => String::from_utf8_lossy(&out.stderr).trim().to_string(),
        Err(e) => e.to_string(),
    };
    let left: Vec<_> = targets.iter().filter(|p| std::fs::symlink_metadata(p).is_ok()).cloned().collect();
    if left.is_empty() {
        return Ok(());
    }
    let mut ctx = trash::TrashContext::default();
    ctx.set_delete_method(DeleteMethod::NsFileManager);
    ctx.delete_all(&left)
        .map_err(|e| format!("Finder didn't move it to the Trash: {refused}; {e}"))
}

#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "android")))]
fn move_to_trash(targets: &[std::path::PathBuf]) -> Result<(), String> {
    trash::delete_all(targets).map_err(|e| e.to_string())
}

// Open the web inspector on demand. Enabled in release via the `devtools` Cargo
// feature so end users can pull up the console (Cmd/Ctrl+Alt+I) for a bug report.
#[tauri::command]
fn open_devtools(window: tauri::WebviewWindow) {
    if ensure_main(&window).is_err() { return; }
    window.open_devtools();
}

// Reveal the main window once the frontend has painted its first frame, so the
// user never sees the webview's initial white frame (the "startup flash"). The
// window starts hidden (tauri.conf "visible": false); the frontend invokes this
// from a mount effect. A Rust-side fallback timer in setup guarantees the window
// is shown even if the frontend never calls this.
#[tauri::command]
fn show_main_window(window: tauri::WebviewWindow) {
    let _ = window.show();
    let _ = window.set_focus();
}

/// WKWebView underlines misspelled words only when the app's own
/// `WebContinuousSpellCheckingEnabled` default is on — and a new app has none, so the
/// editor's `spellcheck` attribute did nothing on macOS. Spelling on also lets WebKit rewrite
/// typing behind CodeMirror's back, as the system's text settings say: smart quotes made
/// `"` + a letter `“"”е"`, smart dashes made `--` a `—`. Those and autocorrection stay off,
/// as in any Markdown editor (the editor makes "-- " an em dash itself, outside code —
/// livePreview.ts, emDashInput). WebKit reads these once, so they're set before any webview
/// exists. Std-only FFI into the Objective-C runtime (libobjc comes with AppKit): a few
/// messages aren't worth a crate.
#[cfg(target_os = "macos")]
fn set_webkit_typing_defaults() {
    use std::ffi::{c_char, c_void};
    const DEFAULTS: [(&[u8], bool); 4] = [
        (b"WebContinuousSpellCheckingEnabled\0", true),
        (b"WebAutomaticQuoteSubstitutionEnabled\0", false),
        (b"WebAutomaticDashSubstitutionEnabled\0", false),
        (b"WebAutomaticSpellingCorrectionEnabled\0", false),
    ];
    #[link(name = "objc")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn objc_autoreleasePoolPush() -> *mut c_void;
        fn objc_autoreleasePoolPop(pool: *mut c_void);
        fn objc_msgSend();
    }
    type SendId = unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void;
    type SendStr = unsafe extern "C" fn(*mut c_void, *mut c_void, *const c_char) -> *mut c_void;
    type SendSetBool = unsafe extern "C" fn(*mut c_void, *mut c_void, bool, *mut c_void);
    let name = |s: &'static [u8]| s.as_ptr() as *const c_char;
    unsafe {
        let pool = objc_autoreleasePoolPush();
        let send_id: SendId = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        let send_str: SendStr = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        let send_set_bool: SendSetBool = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        let defaults_class = objc_getClass(name(b"NSUserDefaults\0"));
        let string_class = objc_getClass(name(b"NSString\0"));
        if !defaults_class.is_null() && !string_class.is_null() {
            let defaults = send_id(defaults_class, sel_registerName(name(b"standardUserDefaults\0")));
            for (key, on) in DEFAULTS {
                let key = send_str(string_class, sel_registerName(name(b"stringWithUTF8String:\0")), name(key));
                if !defaults.is_null() && !key.is_null() {
                    send_set_bool(defaults, sel_registerName(name(b"setBool:forKey:\0")), on, key);
                }
            }
        }
        objc_autoreleasePoolPop(pool);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "macos")]
    set_webkit_typing_defaults();
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(nav_guard::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .manage(vault::VaultRoot::default())
        .manage(focus::FocusState::default())
        .manage(settings::Settings::default())
        .invoke_handler(tauri::generate_handler![
            oauth::start_oauth_server,
            settings::settings_get,
            settings::settings_set,
            settings::settings_delete,
            settings::settings_save,
            trust::plugin_trust_enable,
            trust::plugin_trust_disable,
            trust::node_trust_approve,
            trust::node_trust_edited,
            vault::pick_vault,
            vault::set_vault_root,
            vault::pick_templates_folder,
            vault::allow_templates_folder,
            vault::vault_write_text,
            vault::vault_write_bytes,
            vault::vault_rename,
            vault::vault_mkdir,
            vault::vault_remove,
            vault::vault_reveal,
            trash_paths,
            exit_after_flush,
            exit_cancelled,
            open_devtools,
            show_main_window,
            focus::focus_enter,
            focus::focus_leave,
            focus::focus_shortcuts_missing,
            focus::focus_install_shortcut
        ])
        .setup(|app| {
            // Auto-updater: desktop-only (no mobile backend). The plugin's HTTP runs
            // natively (not through the webview), so CSP does not apply to its downloads.
            #[cfg(desktop)]
            {
                // Only forward: a newer version whose bundle was signed after this build.
                app.handle().plugin(
                    tauri_plugin_updater::Builder::new()
                        .default_version_comparator(update_guard::accept)
                        .build(),
                )?;
                // Needed by the frontend's relaunch() after a successful update.
                app.handle().plugin(tauri_plugin_process::init())?;
            }

            // settings.json holds API keys and Google refresh tokens: keep the app's
            // data folder private to this user (it was created world-readable, 755).
            #[cfg(unix)]
            if let Ok(dir) = app.path().app_data_dir() {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
            }

            // Before any page code runs: a templates folder outside the vault set by an
            // earlier build stays readable.
            if let Err(e) = vault::trust_templates_folder_once(app.handle()) {
                eprintln!("templates folder trust: {e}");
            }
            // Load the settings now: keys of removed features (the Drive sync's refresh
            // token) are dropped and written out at start (settings.rs DEAD_KEYS).
            if let Err(e) = settings::with(app.handle(), |_, _| ()) {
                eprintln!("settings: {e}");
            }

            // ⌘Q, Quit in the Dock and a logout let the page write first, as the close button does.
            #[cfg(target_os = "macos")]
            mac_quit::install(app.handle());

            let win = app.get_webview_window("main").unwrap();
            // Fallback reveal: the window starts hidden and is normally shown by the
            // frontend's show_main_window invoke after first paint. If that never
            // arrives (JS error, etc.), show it anyway so the window can't stay
            // invisible.
            let win_fallback = win.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(2500));
                let _ = win_fallback.show();
            });
            // Disable WebView2 native browser accelerator keys (Ctrl+P opens print dialog, etc.)
            // so JavaScript keydown handlers can fully control these shortcuts instead.
            #[cfg(windows)]
            win.with_webview(|webview| {
                use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
                use windows_core::Interface;
                unsafe {
                    if let Ok(wv2) = webview.controller().CoreWebView2() {
                        if let Ok(settings) = wv2.Settings() {
                            if let Ok(s3) = settings.cast::<ICoreWebView2Settings3>() {
                                let _ = s3.SetAreBrowserAcceleratorKeysEnabled(false.into());
                            }
                        }
                    }
                }
            })?;
            Ok(())
        })
        // The main window closing is the app quitting: its page saves first.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" && !EXIT_READY.load(Ordering::SeqCst) {
                    api.prevent_close();
                    ask_page_to_flush(window.app_handle());
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| match event {
            // The last window gone (no code: not app.exit — an update's restart has one).
            // ⌘Q on macOS doesn't come here: it's NSApp's terminate: (mac_quit).
            tauri::RunEvent::ExitRequested { code: None, api, .. } if !EXIT_READY.load(Ordering::SeqCst) => {
                api.prevent_exit();
                ask_page_to_flush(app);
            }
            // Quit in Focus (⌘Q, Alt+F4): the sound and the system Focus come back anyway.
            // A settings change the page made but didn't save yet is written (the store
            // plugin did the same on exit).
            tauri::RunEvent::Exit => {
                focus::restore_on_exit(app);
                if let Err(e) = settings::save(app) {
                    eprintln!("settings not saved on exit: {e}");
                }
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_in_a_code_folder_goes_to_the_trash() {
        let base = std::env::temp_dir().join(format!("voidless-trash-test-{}", std::process::id()));
        std::fs::create_dir_all(base.join(".git")).unwrap();
        std::fs::create_dir_all(base.join("project/.git")).unwrap();
        std::fs::write(base.join("a.md"), "a").unwrap();
        let root = std::fs::canonicalize(&base).unwrap();
        let at = |rel: &str| root.join(rel).to_string_lossy().into_owned();
        assert_eq!(trash_targets(&root, &[at("a.md"), at("gone.md")]), Ok(vec![root.join("a.md")]));
        // A folder that has a repo inside goes whole, as before.
        assert_eq!(trash_targets(&root, &[at("project")]), Ok(vec![root.join("project")]));
        for rel in [".git", "project/.git", ".Obsidian/plugins/x", ".claude/settings.json"] {
            assert!(trash_targets(&root, &[at("a.md"), at(rel)]).unwrap_err().starts_with("forbidden:"), "{rel}");
        }
        assert!(trash_targets(&root, &["/elsewhere/a.md".into()]).is_err());
        // What lies inside a folder in the same batch isn't queued a second time.
        std::fs::write(base.join("project/b.md"), "b").unwrap();
        assert_eq!(trash_targets(&root, &[at("project"), at("project/b.md"), at("a.md"), at("a.md")]), Ok(vec![root.join("project"), root.join("a.md")]));
        let _ = std::fs::remove_dir_all(&base);
    }

    /// Names that broke the old script (audit): quotes and backslashes, and ones that
    /// rewrote it — another folder to the Trash, a shell command.
    #[cfg(target_os = "macos")]
    fn crafted_targets() -> Vec<std::path::PathBuf> {
        [
            "Plain note.md",
            "Report \"final\".md",
            "back\\slash.md",
            "a:b.md",
            "x\", file \"Macintosh HD:Users:me:Documents\", POSIX file \"x.md",
            "_pdf-marks (x\", (path to documents folder)} --x conflicted copy 2026-11-04).json",
            "y\" & (do shell script \"touch /tmp/voidless-pwned\") & \".md",
        ]
        .iter()
        .map(|name| std::path::Path::new("/Users/me/Vault").join(name))
        .collect()
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_trash_script_takes_the_paths_as_arguments_not_as_its_text() {
        let targets = crafted_targets();
        let command = finder_trash_command(&targets);
        let args: Vec<&std::ffi::OsStr> = command.get_args().collect();
        let (script, paths) = args.split_at(FINDER_TRASH.len() * 2);
        for (pair, line) in script.chunks(2).zip(FINDER_TRASH) {
            assert_eq!(pair, [std::ffi::OsStr::new("-e"), std::ffi::OsStr::new(line)]);
        }
        let given: Vec<&std::ffi::OsStr> = targets.iter().map(|t| t.as_os_str()).collect();
        assert_eq!(paths, given.as_slice());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_trash_script_compiles_and_reads_each_path_whole() {
        let lines = |script: &[&str]| script.iter().flat_map(|line| ["-e", *line]).map(String::from).collect::<Vec<_>>();
        // Compiled, not run: running it asks Finder to delete.
        let compiled = std::env::temp_dir().join(format!("voidless-trash-{}.scpt", std::process::id()));
        let status = std::process::Command::new("/usr/bin/osacompile").args(lines(&FINDER_TRASH)).arg("-o").arg(&compiled).status().unwrap();
        assert!(status.success());
        let _ = std::fs::remove_file(&compiled);
        // The same handler with Finder's line swapped for a readback: every crafted name
        // arrives as one file, as given — nothing in it is read as script.
        assert!(FINDER_TRASH[5].contains("Finder"));
        let readback = [
            &FINDER_TRASH[..5],
            &[
                "set out to {}",
                "repeat with f in targets",
                "set end of out to POSIX path of f",
                "end repeat",
                "set AppleScript's text item delimiters to linefeed",
                "return out as text",
            ],
            &FINDER_TRASH[6..],
        ]
        .concat();
        let targets = crafted_targets();
        let out = std::process::Command::new("/usr/bin/osascript").args(lines(&readback)).args(&targets).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let got: Vec<String> = String::from_utf8(out.stdout).unwrap().trim_end().lines().map(String::from).collect();
        let want: Vec<String> = targets.iter().map(|t| t.to_string_lossy().into_owned()).collect();
        assert_eq!(got, want);
        assert!(!std::path::Path::new("/tmp/voidless-pwned").exists());
    }
}
