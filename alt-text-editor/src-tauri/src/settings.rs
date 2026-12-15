// The app's settings file, <appData>/settings.json, behind commands that know that one
// file and nothing else.
//
// It used to be the store plugin's, but the plugin's `load` took any path — absolute or
// with `..` — and `save` wrote there, so page code (an approved plugin, a bug) could
// overwrite any file the user owns, ~/.zshrc included, around vault.rs. Same JSON object
// in the same place as the plugin kept, so there is nothing to migrate; the page reaches
// it through src/settingsStore.ts, which keeps the plugin's call shape.

use serde_json::{Map, Value};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::ensure_main;

const FILE: &str = "settings.json";

/// Keys no code reads any more: dropped on load and the file written at once (from
/// `setup`, before any page code), so an old secret doesn't stay on disk — `syncState`
/// held the Google Drive sync's refresh token in plain text (sync removed 31.10.2026),
/// `approvedPluginCode` the plugin approvals by id from before `enabledPlugins`.
const DEAD_KEYS: [&str; 4] = ["deeplApiKey", "syncState", "syncManifest", "approvedPluginCode"];

/// Drop DEAD_KEYS; whether there were any.
fn drop_dead(map: &mut Map<String, Value>) -> bool {
    DEAD_KEYS.iter().fold(false, |had, key| map.remove(*key).is_some() || had)
}

/// Page code writes any key but the ones that turn code on (plugins, automations): those
/// change only through trust.rs, which asks in a native dialog first — an approved
/// plugin could otherwise approve other code itself.
fn writable(key: &str) -> Result<(), String> {
    if crate::trust::TRUST_KEYS.contains(&key) {
        return Err(format!("forbidden: \"{key}\" changes only by turning a plugin or an automation on here"));
    }
    Ok(())
}

#[derive(Default)]
struct Inner {
    /// None until first use: then what was on disk.
    map: Option<Map<String, Value>>,
    dirty: bool,
    /// The file was there but couldn't be read, nor set aside (`load`): this session's
    /// settings stay in memory, and the file isn't written over.
    held: bool,
}

#[derive(Default)]
pub struct Settings {
    inner: Mutex<Inner>,
    /// One save at a time, so an older snapshot can't land after a newer one.
    writing: Mutex<()>,
}

fn file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join(FILE))
}

/// The settings as stored, if the bytes are a JSON object.
fn parse(bytes: &[u8]) -> Option<Map<String, Value>> {
    match serde_json::from_slice::<Value>(bytes).ok()? {
        Value::Object(map) => Some(map),
        _ => None,
    }
}

const READ_TRIES: u32 = 3;

/// Where an unusable settings file was set aside (`load`), for the page to tell.
const SET_ASIDE_KEY: &str = "settingsSetAside";
/// The settings file that could be neither used nor set aside (`load`), for the page to
/// tell: this session's changes aren't kept. Never written, as nothing is then.
const HELD_KEY: &str = "settingsHeld";

/// The settings on disk, and whether the file may be written over. A missing (or empty)
/// file is a fresh start. One that can't be used — not JSON (hand-edited, cut short by an
/// old build's non-atomic store), or unreadable (an antivirus lock at start, the wrong
/// owner after a migration) — used to read as empty and be replaced 100 ms later, with
/// the API key, the Calendar sign-in, the folder templates and the alarms already fired
/// in it. It's set aside as `settings.broken-<time>.json` first (a rename: the bytes
/// needn't be readable); if even that fails, nothing is written over it this session.
fn load(path: &Path) -> (Map<String, Value>, bool) {
    let mut tries = 0;
    let bytes = loop {
        match std::fs::read(path) {
            Ok(bytes) => break Some(bytes),
            Err(e) if e.kind() == ErrorKind::NotFound => return (Map::new(), true),
            Err(e) => {
                tries += 1;
                if tries == READ_TRIES {
                    eprintln!("settings: can't read {}: {e}", path.display());
                    break None;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
        }
    };
    if let Some(bytes) = &bytes {
        if let Some(map) = parse(bytes) {
            return (map, true);
        }
        if bytes.iter().all(u8::is_ascii_whitespace) {
            return (Map::new(), true);
        }
    }
    let aside = path.with_file_name(broken_name(now_secs()));
    match std::fs::rename(path, &aside) {
        Ok(()) => {
            eprintln!("settings: {} couldn't be used, kept as {}", path.display(), aside.display());
            // The page says where the old file went, once (App.tsx), and deletes the key.
            let mut fresh = Map::new();
            fresh.insert(SET_ASIDE_KEY.into(), Value::from(aside.display().to_string()));
            (fresh, true)
        }
        Err(e) => {
            eprintln!("settings: {} couldn't be used nor set aside ({e}); not written this session", path.display());
            // Said like the set-aside one: without it every change made now went nowhere unsaid.
            let mut fresh = Map::new();
            fresh.insert(HELD_KEY.into(), Value::from(path.display().to_string()));
            (fresh, false)
        }
    }
}

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// "settings.broken-2026-11-05T10-00-00.json" (UTC), as `_pdf-marks.broken-…` is named.
fn broken_name(secs: u64) -> String {
    // Days to a civil date (Howard Hinnant's algorithm): no date crate for one name.
    let days = (secs / 86_400) as i64 + 719_468;
    let (era, doe) = (days.div_euclid(146_097), days.rem_euclid(146_097));
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    let time = secs % 86_400;
    format!("settings.broken-{year:04}-{month:02}-{day:02}T{:02}-{:02}-{:02}.json", time / 3_600, time % 3_600 / 60, time % 60)
}

/// Load on first use, drop dead keys (written out at once), then run `f` on the map (and
/// its dirty flag).
pub(crate) fn with<T>(app: &AppHandle, f: impl FnOnce(&mut Map<String, Value>, &mut bool) -> T) -> Result<T, String> {
    let path = file(app)?;
    let state = app.state::<Settings>();
    let mut dropped = false;
    let out = {
        let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
        let Inner { map, dirty, held } = &mut *inner;
        let map = map.get_or_insert_with(|| {
            let (mut loaded, writable) = load(&path);
            *held = !writable;
            dropped = drop_dead(&mut loaded);
            loaded
        });
        *dirty |= dropped;
        f(map, dirty)
    };
    if dropped {
        // Not left for the next save (which may be a while): a failed write stays dirty
        // and goes with it.
        if let Err(e) = save(app) {
            eprintln!("settings: couldn't write out the dropped keys: {e}");
        }
    }
    Ok(out)
}

/// A string setting as stored (Rust-side readers, e.g. the templates-folder migration).
pub(crate) fn get_str(app: &AppHandle, key: &str) -> Option<String> {
    with(app, |map, _| map.get(key).and_then(Value::as_str).map(str::to_owned)).ok().flatten()
}

/// Write the settings if anything changed since the last write: temp file + rename,
/// so a crash mid-write can't leave a truncated settings.json behind.
pub(crate) fn save(app: &AppHandle) -> Result<(), String> {
    let path = file(app)?;
    let state = app.state::<Settings>();
    let _writing = state.writing.lock().map_err(|e| e.to_string())?;
    let bytes = {
        let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
        // Held: the file on disk couldn't be read nor set aside — kept as it is (`load`).
        let Some(map) = inner.map.as_ref().filter(|_| inner.dirty && !inner.held) else { return Ok(()) };
        let bytes = serde_json::to_vec_pretty(map).map_err(|e| e.to_string())?;
        inner.dirty = false;
        bytes
    };
    let written = path
        .parent()
        .ok_or_else(|| "no app data folder".to_string())
        .and_then(|dir| std::fs::create_dir_all(dir).map_err(|e| e.to_string()))
        .and_then(|_| crate::vault::atomic_write(&path, &bytes));
    if written.is_err() {
        if let Ok(mut inner) = state.inner.lock() {
            inner.dirty = true;
        }
    }
    written
}

/// What `get` answers: the value and whether the key is there at all (a stored `null`
/// is not a missing key) — the store plugin's shape.
#[tauri::command]
pub async fn settings_get(window: WebviewWindow, app: AppHandle, key: String) -> Result<(Value, bool), String> {
    ensure_main(&window)?;
    with(&app, |map, _| match map.get(&key) {
        Some(value) => (value.clone(), true),
        None => (Value::Null, false),
    })
}

#[tauri::command]
pub async fn settings_set(window: WebviewWindow, app: AppHandle, key: String, value: Value) -> Result<(), String> {
    ensure_main(&window)?;
    writable(&key)?;
    with(&app, |map, dirty| {
        map.insert(key, value);
        *dirty = true;
    })
}

#[tauri::command]
pub async fn settings_delete(window: WebviewWindow, app: AppHandle, key: String) -> Result<bool, String> {
    ensure_main(&window)?;
    writable(&key)?;
    with(&app, |map, dirty| {
        let had = map.remove(&key).is_some();
        *dirty |= had;
        had
    })
}

#[tauri::command]
pub async fn settings_save(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_main(&window)?;
    // On the blocking pool, not an async worker: a settings.json held on Windows (Defender,
    // the indexer) keeps atomic_write retrying the rename for about a second (rename_over),
    // and the page saves after many a setting change.
    tauri::async_runtime::spawn_blocking(move || save(&app)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> PathBuf {
        static SEQ: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("voidless-settings-test-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn names_in(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    #[test]
    fn only_a_json_object_is_settings() {
        assert!(parse(b"{ not json").is_none());
        assert!(parse(b"[1, 2]").is_none());
        assert!(parse(b"").is_none());
        assert_eq!(parse(br#"{"uiZoom": 1}"#).map(|m| m.len()), Some(1));
    }

    #[test]
    fn a_missing_or_empty_file_is_a_fresh_start() {
        let dir = temp_dir();
        let path = dir.join(FILE);
        assert_eq!(load(&path), (Map::new(), true));
        std::fs::write(&path, " \n").unwrap();
        assert_eq!(load(&path), (Map::new(), true));
        std::fs::write(&path, br#"{"vaultPath": "/v"}"#).unwrap();
        assert_eq!(load(&path).0.get("vaultPath"), Some(&Value::from("/v")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_broken_file_is_set_aside_before_anything_writes_over_it() {
        // Audit: read as empty, then replaced 100 ms later — API key, sign-in, templates gone.
        let dir = temp_dir();
        let path = dir.join(FILE);
        let broken = br#"{"claudeApiKey": "sk-1", "fileTemplates": {"#;
        std::fs::write(&path, broken).unwrap();
        let (map, writable) = load(&path);
        let names = names_in(&dir);
        assert_eq!(names.len(), 1);
        assert!(names[0].starts_with("settings.broken-20") && names[0].ends_with(".json"), "{names:?}");
        assert_eq!(std::fs::read(dir.join(&names[0])).unwrap(), broken);
        // A fresh start that knows where the old file went, for the page to tell.
        assert!(writable);
        let told = dir.join(&names[0]).display().to_string();
        assert_eq!(map, Map::from_iter([(SET_ASIDE_KEY.to_string(), Value::from(told))]));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn an_unreadable_file_is_set_aside_too() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir();
        let path = dir.join(FILE);
        std::fs::write(&path, br#"{"vaultPath": "/v"}"#).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
        if std::fs::read(&path).is_ok() {
            return; // run as root: nothing is unreadable
        }
        let (map, writable) = load(&path);
        assert!(writable && map.contains_key(SET_ASIDE_KEY) && map.len() == 1, "{map:?}");
        let names = names_in(&dir);
        assert!(names.len() == 1 && names[0].starts_with("settings.broken-"), "{names:?}");
        let kept = dir.join(&names[0]);
        std::fs::set_permissions(&kept, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(std::fs::read(&kept).unwrap(), br#"{"vaultPath": "/v"}"#);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_file_that_cant_be_set_aside_isnt_written_over() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir();
        let path = dir.join(FILE);
        std::fs::write(&path, b"{ broken").unwrap();
        // A folder the app can't rename in.
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o500)).unwrap();
        let loaded = load(&path);
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
        if std::fs::metadata(&path).is_err() {
            return; // run as root: the rename went through
        }
        // Not written, and the page is told where the file is (review: it said nothing).
        let told = Map::from_iter([(HELD_KEY.to_string(), Value::from(path.display().to_string()))]);
        assert_eq!(loaded, (told, false));
        assert_eq!(std::fs::read(&path).unwrap(), b"{ broken");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_broken_copy_is_named_by_its_utc_time() {
        assert_eq!(broken_name(0), "settings.broken-1970-01-01T00-00-00.json");
        assert_eq!(broken_name(951_782_400 + 3_661), "settings.broken-2000-02-29T01-01-01.json");
        assert_eq!(broken_name(1_793_836_800 + 86_399), "settings.broken-2026-11-05T23-59-59.json");
        assert_eq!(broken_name(1_798_761_600), "settings.broken-2027-01-01T00-00-00.json");
    }

    #[test]
    fn page_code_cant_write_what_turns_code_on() {
        // audit #36: settings_set("enabledPlugins", …) let an approved plugin turn on others.
        for key in ["enabledPlugins", "approvedNodeGraphs"] {
            assert!(writable(key).is_err(), "{key}");
        }
        for key in ["uiZoom", "vaultPath", "templatesFolder", "pinnedTabs"] {
            assert!(writable(key).is_ok(), "{key}");
        }
    }

    #[test]
    fn keys_of_removed_features_are_dropped() {
        let mut map = parse(
            br#"{"syncState": {"refreshToken": "1//drive-grant"}, "syncManifest": {}, "approvedPluginCode": {"x": "fp"},
                "deeplApiKey": "k", "calendarAuth": {"email": "me@example.com"}, "vaultPath": "/v"}"#,
        )
        .unwrap();
        assert!(drop_dead(&mut map));
        let mut left: Vec<&str> = map.keys().map(String::as_str).collect();
        left.sort();
        assert_eq!(left, ["calendarAuth", "vaultPath"]);
        // The next start finds nothing to drop, so nothing is written for it.
        assert!(!drop_dead(&mut map));
    }

    #[test]
    fn the_stored_object_reads_back_as_written() {
        let map = parse(br#"{"vaultPath": "/v", "uiZoom": 1.1, "pinnedTabs": ["/v/a.md"], "x": null}"#).unwrap();
        assert_eq!(map.get("vaultPath"), Some(&Value::from("/v")));
        assert_eq!(map.get("x"), Some(&Value::Null));
        // Same shape as the store plugin wrote: one pretty-printed JSON object.
        let again = parse(&serde_json::to_vec_pretty(&map).unwrap());
        assert_eq!(again, Some(map));
    }
}
