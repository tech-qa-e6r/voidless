// Everything that writes to disk goes through here, confined to the open vault.
//
// The webview has no fs *write* permission at all (see capabilities/default.json):
// capability scopes are fixed at build time and a vault can live anywhere under
// $HOME, so a static write grant had to cover all of $HOME — and anything running
// in the page (an approved plugin, a bug) could then erase or overwrite any file
// the user owns. These commands check every path against the vault root instead.
//
// The root itself is only accepted for a folder the user picked in the native
// dialog (`pick_vault`) — remembered in a plain-text file the webview cannot
// write — so page code can't widen it with `set_vault_root("/Users/me")`.
//
// Reads are granted here too: plugin-fs has no static read scope at all, and the
// open vault (plus a templates folder picked outside it) is allowed at runtime, so
// page code can't read the rest of $HOME (browser profiles, cloud tokens, history).

use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::ensure_main;

/// The currently open vault root (canonicalized), and a count of the times one was asked
/// for (`set_vault_root`) or picked: the latest wins.
#[derive(Default)]
pub struct VaultRoot(Mutex<Option<PathBuf>>, AtomicU64);

/// What `set_vault_root` answers when a newer pick or reopen of another vault came in while
/// it waited: its vault isn't opened, and the page doesn't say it couldn't be.
const SUPERSEDED: &str = "superseded: another vault was opened meanwhile";

const TRUSTED_FILE: &str = "trusted_vaults.txt";
/// Folders outside the vault page code may read: a templates folder picked in the
/// backend's dialog. Same format as TRUSTED_FILE.
const TRUSTED_READS_FILE: &str = "trusted_read_dirs.txt";
/// Folders whose files other programs run (git and husky hooks, Obsidian and VS Code
/// plugins, our own community plugins, Claude Code hooks, IDE run configurations and
/// tasks, dev containers): nothing writes into them, so a write "inside the vault"
/// can't plant code. A denylist: other hidden names (the app's temp files, a
/// `.templates` folder, `.anki-*.json`) stay writable. Compared without case (macOS and
/// Windows file systems).
const CODE_DIRS: [&str; 10] = [
    ".git", ".obsidian", ".plugins", ".vscode", ".claude", ".idea", ".zed", ".cursor", ".husky", ".devcontainer",
];

fn app_file(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(dir.join(name))
}

fn read_trusted(app: &AppHandle) -> Result<Option<Vec<PathBuf>>, String> {
    read_list(app, TRUSTED_FILE)
}

/// One canonical absolute path per line. Anything else is ignored, so a file
/// forged in another format trusts nothing.
fn read_list(app: &AppHandle, name: &str) -> Result<Option<Vec<PathBuf>>, String> {
    let file = app_file(app, name)?;
    match std::fs::read_to_string(&file) {
        Ok(text) => Ok(Some(
            text.lines()
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
                .collect(),
        )),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn add_trusted(app: &AppHandle, canonical: &Path) -> Result<(), String> {
    add_to_list(app, TRUSTED_FILE, Some(canonical))
}

/// Append `canonical` (if any) to a trust list, creating the file when missing.
fn add_to_list(app: &AppHandle, name: &str, canonical: Option<&Path>) -> Result<(), String> {
    let mut list = read_list(app, name)?.unwrap_or_default();
    if let Some(canonical) = canonical {
        if list.iter().any(|p| p == canonical) {
            return Ok(());
        }
        list.push(canonical.to_path_buf());
    }
    let file = app_file(app, name)?;
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text: String = list.iter().map(|p| format!("{}\n", p.display())).collect();
    std::fs::write(&file, text).map_err(|e| e.to_string())
}

impl VaultRoot {
    /// A picked vault: open at once, over any reopen still on its way.
    fn set(&self, canonical: PathBuf) {
        let mut root = self.0.lock().unwrap();
        self.1.fetch_add(1, Ordering::SeqCst);
        *root = Some(canonical);
    }

    /// A reopen starting: its number, for `set_if_latest`.
    fn ask(&self) -> u64 {
        let _root = self.0.lock().unwrap();
        self.1.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// The root a reopen asked for as `asked`, unless a pick or another reopen came after
    /// it. set_vault_root waits on canonicalize (a share waking up) off the main thread, so
    /// the window works meanwhile: a vault picked then was overwritten by the old one when
    /// that landed, and the page went on to open the old one. Only another vault supersedes
    /// it: the same one picked again meanwhile is open as asked, and the page goes on (its
    /// plugins, the session's tabs) — told "superseded", it stopped, and nothing ran them.
    fn set_if_latest(&self, canonical: PathBuf, asked: u64) -> Result<(), String> {
        let mut root = self.0.lock().unwrap();
        if self.1.load(Ordering::SeqCst) != asked {
            return if root.as_ref() == Some(&canonical) { Ok(()) } else { Err(SUPERSEDED.into()) };
        }
        *root = Some(canonical);
        Ok(())
    }
}

fn set_root(app: &AppHandle, canonical: PathBuf) {
    app.state::<VaultRoot>().set(canonical);
}

/// `/`, a drive root, the home folder or a folder above it: as a vault, writes "inside
/// the vault" would reach ~/.zshrc and ~/Library/LaunchAgents. So would a vault that is,
/// or holds, one of `system_dirs` (~/Library, %APPDATA%).
fn too_wide(app: &AppHandle, canonical: &Path) -> bool {
    let path = app.path();
    let canon = |dir: tauri::Result<PathBuf>| dir.ok().and_then(|d| std::fs::canonicalize(d).ok());
    let home = canon(path.home_dir());
    let system = system_dirs(home.as_deref(), canon(path.app_data_dir()), canon(path.data_dir()), canon(path.local_data_dir()));
    too_wide_for(canonical, home.as_deref(), &system)
}

fn covers(dir: &Path, home: Option<&Path>) -> bool {
    dir.parent().is_none() || home.is_some_and(|home| home.starts_with(dir))
}

/// Too wide for a vault (or a templates folder): `covers`, or `dir` is, or holds, one of
/// `system` — a vault inside one (an iCloud vault in ~/Library/Mobile Documents) is fine.
fn too_wide_for(dir: &Path, home: Option<&Path>, system: &[PathBuf]) -> bool {
    covers(dir, home) || system.iter().any(|s| s.starts_with(dir))
}

/// Folders a vault must not be or hold, beside home and above (canonical inputs): the
/// app's own data folder — the trust lists live there, so page code writing into it would
/// trust a vault or a folder itself — and the ones whose files the system runs at login.
/// `roaming`/`local` are %APPDATA%/%LOCALAPPDATA%, used on Windows only.
fn system_dirs(home: Option<&Path>, app_data: Option<PathBuf>, roaming: Option<PathBuf>, local: Option<PathBuf>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = app_data.into_iter().collect();
    if let Some(home) = home {
        if cfg!(target_os = "macos") {
            // ~/Library itself, not what's in it: iCloud vaults live in ~/Library/Mobile Documents.
            dirs.push(home.join("Library"));
            dirs.push(home.join("Library").join("LaunchAgents"));
        } else if cfg!(target_os = "linux") {
            dirs.push(home.join(".config"));
            dirs.push(home.join(".config").join("autostart"));
        }
    }
    if cfg!(windows) {
        if let Some(roaming) = roaming {
            dirs.push(roaming.join("Microsoft").join("Windows").join("Start Menu").join("Programs").join("Startup"));
            dirs.push(roaming);
        }
        dirs.extend(local);
    }
    dirs
}

fn refuse_too_wide(app: &AppHandle, canonical: &Path) -> Result<(), String> {
    if too_wide(app, canonical) {
        return Err(format!("forbidden: {} is too wide — pick a folder inside it", shown(canonical)));
    }
    Ok(())
}

/// A canonical path as the user knows it, for a message: on Windows canonical paths start
/// with `\\?\` (`\\?\UNC\` on a share), which no dialog or Explorer shows.
fn shown(canonical: &Path) -> String {
    let text = canonical.display().to_string();
    if let Some(share) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{share}");
    }
    match text.strip_prefix(r"\\?\") {
        Some(local) => local.to_owned(),
        None => text,
    }
}

/// Let page code read `dir` and everything under it (plugin-fs runtime scope). The
/// path as the page names it is allowed beside the canonical one, so asking about a
/// file that isn't there yet (`exists`) answers instead of failing; existing paths are
/// always matched canonically, so a symlink inside can't lead a read out.
fn allow_reads(app: &AppHandle, canonical: &Path, as_named: Option<&Path>) -> Result<(), String> {
    use tauri_plugin_fs::FsExt;
    let scope = app.fs_scope();
    scope.allow_directory(canonical, true).map_err(|e| e.to_string())?;
    if let Some(named) = as_named.filter(|n| *n != canonical) {
        scope.allow_directory(named, true).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The vault, read by page code. On macOS `**` skips dot-entries (the runtime scope
/// wants a literal leading dot), so the one hidden folder the app reads — community
/// plugins — is granted by name, and only when it's really inside the vault (the grant
/// would follow a symlink). Another hidden folder read later needs the same.
/// A vault switched away from stays readable until the app restarts.
fn allow_vault_reads(app: &AppHandle, canonical: &Path, as_named: &str) -> Result<(), String> {
    allow_reads(app, canonical, plain_absolute(as_named).ok().as_deref())?;
    let plugins = canonical.join(".plugins");
    let inside = std::fs::canonicalize(&plugins).map_or(true, |real| real.starts_with(canonical));
    if inside {
        allow_reads(app, &plugins, None)?;
    }
    Ok(())
}

pub fn current_root(app: &AppHandle) -> Result<PathBuf, String> {
    app.state::<VaultRoot>()
        .0
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "vault root not set".to_string())
}

/// Native folder picker. The picked folder becomes trusted and the open vault.
/// Returns the path as picked (what the UI shows), or None if cancelled.
#[tauri::command]
pub async fn pick_vault(window: WebviewWindow, app: AppHandle) -> Result<Option<String>, String> {
    ensure_main(&window)?;
    use tauri_plugin_dialog::DialogExt;
    let dialog_app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        dialog_app.dialog().file().set_parent(&window).blocking_pick_folder()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(picked) = picked else { return Ok(None) };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    let canonical = std::fs::canonicalize(&path).map_err(|e| e.to_string())?;
    refuse_too_wide(&app, &canonical)?;
    add_trusted(&app, &canonical)?;
    let named = path.to_string_lossy().into_owned();
    allow_vault_reads(&app, &canonical, &named)?;
    set_root(&app, canonical);
    Ok(Some(named))
}

/// Re-open a vault picked earlier (app start). Only trusted folders are accepted.
/// Before the trust file exists (first run of a build that has it) the first
/// vault asked for is trusted — that is the one the app restores on start, before
/// any plugin has been loaded. Async, like the other vault commands: a sync one runs on
/// the main thread, and canonicalize on an asleep network share froze the window at start.
#[tauri::command]
pub async fn set_vault_root(window: WebviewWindow, app: AppHandle, path: String) -> Result<(), String> {
    ensure_main(&window)?;
    let asked = app.state::<VaultRoot>().ask();
    let canonical = std::fs::canonicalize(&path).map_err(|e| e.to_string())?;
    refuse_too_wide(&app, &canonical)?;
    match read_trusted(&app)? {
        Some(list) if list.iter().any(|p| p == &canonical) => {}
        Some(_) => return Err("forbidden: vault was not opened through the folder picker".into()),
        None => add_trusted(&app, &canonical)?,
    }
    allow_vault_reads(&app, &canonical, &path)?;
    app.state::<VaultRoot>().set_if_latest(canonical, asked)
}

// ── Templates folder outside the vault ──────────────────────────────────────

/// Browse for the templates folder (Settings). Picked in the backend's own dialog,
/// so a folder outside the vault becomes readable for good — page code can't name
/// one itself. Returns the path as picked, or None if cancelled.
#[tauri::command]
pub async fn pick_templates_folder(window: WebviewWindow, app: AppHandle) -> Result<Option<String>, String> {
    ensure_main(&window)?;
    use tauri_plugin_dialog::DialogExt;
    let dialog_app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        dialog_app.dialog().file().set_parent(&window).blocking_pick_folder()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(picked) = picked else { return Ok(None) };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    let canonical = std::fs::canonicalize(&path).map_err(|e| e.to_string())?;
    refuse_too_wide(&app, &canonical)?;
    add_to_list(&app, TRUSTED_READS_FILE, Some(&canonical))?;
    allow_reads(&app, &canonical, Some(&path))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// How a templates folder inside the vault (`rel`: its path below the root) is read.
#[derive(Debug, PartialEq)]
enum TemplatesInVault {
    /// The vault's own grant covers it.
    Covered,
    /// Below a hidden folder (".templates"): `**` skips dot-entries on macOS, so it's
    /// granted by name, like `.plugins`.
    ByName,
    /// Inside a code folder: .git keeps remote tokens in its config, .obsidian plugins
    /// their API keys — page code naming one doesn't open it; Browse does.
    CodeDir,
}

fn templates_in_vault(rel: &Path) -> TemplatesInVault {
    let names: Vec<String> = rel.components().map(|c| c.as_os_str().to_string_lossy().to_lowercase()).collect();
    if names.iter().any(|n| CODE_DIRS.contains(&n.as_str())) {
        TemplatesInVault::CodeDir
    } else if names.iter().any(|n| n.starts_with('.')) {
        TemplatesInVault::ByName
    } else {
        TemplatesInVault::Covered
    }
}

/// Does a folder picked with Browse (`picked`) let `dir` be read? `dir` must be it or
/// below it — but not below it through a code folder: with the vault (or a folder above
/// it) once picked, page code naming "<vault>/.git" or ".obsidian/…" doesn't get it by
/// name. Picking that code folder itself (or one inside it) does.
fn picked_covers(picked: &Path, dir: &Path) -> bool {
    dir.strip_prefix(picked).is_ok_and(|below| {
        !below.components().any(|c| CODE_DIRS.contains(&c.as_os_str().to_string_lossy().to_lowercase().as_str()))
    })
}

/// Make the templates folder readable (app start, setting changed). Inside the open
/// vault it mostly is already (see `templates_in_vault`); outside only if it is (inside)
/// a folder picked with `pick_templates_folder`, or the one kept from before this check
/// (`trust_templates_folder_once`). Only a folder: a grant by name of a file would make
/// that one file readable (a hidden one in the vault, say `.git-credentials`). Async for the
/// same reason as set_vault_root (a templates folder on a network share).
#[tauri::command]
pub async fn allow_templates_folder(window: WebviewWindow, app: AppHandle, path: String) -> Result<(), String> {
    ensure_main(&window)?;
    let named = plain_absolute(&path)?;
    let canonical = std::fs::canonicalize(&named).map_err(|e| e.to_string())?;
    if templates_grant(&canonical, current_root(&app).ok().as_deref(), || picked_with_browse(&app, &canonical))? {
        allow_reads(&app, &canonical, Some(&named))?;
    }
    Ok(())
}

/// Is `canonical` (in) a folder picked with `pick_templates_folder`?
fn picked_with_browse(app: &AppHandle, canonical: &Path) -> Result<bool, String> {
    let trusted = read_list(app, TRUSTED_READS_FILE)?.unwrap_or_default();
    Ok(trusted.iter().any(|t| picked_covers(t, canonical)) && !too_wide(app, canonical))
}

/// "Show in Finder / Explorer": only for what's in the open vault (the vault itself too)
/// or in a templates folder picked with Browse. The opener plugin's own reveal took any
/// path, so page code could learn whether ~/.ssh/id_ed25519 exists, or make Explorer
/// reach an SMB host on Windows.
#[tauri::command]
pub async fn vault_reveal(window: WebviewWindow, app: AppHandle, path: String) -> Result<(), String> {
    ensure_main(&window)?;
    let target = reveal_target(current_root(&app).ok().as_deref(), &path, |c| picked_with_browse(&app, c))?;
    tauri_plugin_opener::reveal_item_in_dir(target).map_err(|e| e.to_string())
}

/// What vault_reveal shows for `path`: an entry of the vault or the vault itself, else
/// something in a folder picked with Browse (`picked`, asked only then); else refused.
fn reveal_target(root: Option<&Path>, path: &str, picked: impl Fn(&Path) -> Result<bool, String>) -> Result<PathBuf, String> {
    let named = plain_absolute(path)?;
    let canonical = std::fs::canonicalize(&named).ok();
    if let Some(root) = root {
        if canonical.as_deref() == Some(root) {
            return Ok(root.to_path_buf());
        }
        if let Ok(entry) = entry_in_vault(root, path) {
            return Ok(entry);
        }
    }
    match canonical {
        Some(canonical) if picked(&canonical)? => Ok(canonical),
        _ => Err("forbidden: only what's in the vault or the templates folder is shown".into()),
    }
}

/// What allow_templates_folder does with the folder (`canonical`): true — grant it, false
/// — nothing to grant (the vault's own grant covers it), Err — refused. `picked` says
/// whether a folder picked with Browse covers it; asked only when that decides.
fn templates_grant(canonical: &Path, root: Option<&Path>, picked: impl Fn() -> Result<bool, String>) -> Result<bool, String> {
    if !canonical.is_dir() {
        return Err(format!("not a folder: {}", shown(canonical)));
    }
    match root.and_then(|root| canonical.strip_prefix(root).ok()).map(templates_in_vault) {
        Some(TemplatesInVault::Covered) => Ok(false),
        Some(TemplatesInVault::CodeDir) if !picked()? => {
            Err(format!("forbidden: a templates folder inside {} is picked with Browse", CODE_DIRS.join(", ")))
        }
        None if !picked()? => Err("forbidden: a templates folder outside the vault is picked with Browse".into()),
        _ => Ok(true),
    }
}

/// Once, on the first start of a build with this check (from `setup`, before any page
/// code runs): the templates folder set before it stays readable. Later only
/// `pick_templates_folder` adds one.
pub fn trust_templates_folder_once(app: &AppHandle) -> Result<(), String> {
    if read_list(app, TRUSTED_READS_FILE)?.is_some() {
        return Ok(());
    }
    let kept = crate::settings::get_str(app, "templatesFolder")
        .and_then(|s| plain_absolute(s.trim()).ok())
        .and_then(|p| std::fs::canonicalize(p).ok())
        .filter(|c| !too_wide(app, c));
    add_to_list(app, TRUSTED_READS_FILE, kept.as_deref())
}

// ── Path confinement ────────────────────────────────────────────────────────

fn plain_absolute(path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    if !p.is_absolute() || p.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(format!("forbidden: not a plain absolute path: {path}"));
    }
    Ok(p)
}

/// Resolve the nearest existing ancestor (symlinks included) and re-attach the
/// rest; the result must sit inside the vault root.
fn resolve_in_vault(root: &Path, p: &Path) -> Result<PathBuf, String> {
    let mut existing = p.to_path_buf();
    let mut rest: Vec<std::ffi::OsString> = Vec::new();
    while std::fs::symlink_metadata(&existing).is_err() {
        let name = existing
            .file_name()
            .ok_or_else(|| "forbidden: path is outside the vault".to_string())?
            .to_os_string();
        rest.push(name);
        if !existing.pop() {
            return Err("forbidden: path is outside the vault".into());
        }
    }
    let mut resolved = std::fs::canonicalize(&existing).map_err(|e| e.to_string())?;
    for name in rest.into_iter().rev() {
        resolved.push(name);
    }
    if !resolved.starts_with(root) {
        return Err("forbidden: path is outside the vault".into());
    }
    Ok(resolved)
}

/// The entry itself (not what a symlink points at): its parent must be in the
/// vault, and it must not be the vault root. Used for rename/remove, which act
/// on the link, never through it.
pub(crate) fn entry_in_vault(root: &Path, path: &str) -> Result<PathBuf, String> {
    let p = plain_absolute(path)?;
    let name = p.file_name().ok_or("forbidden: no file name")?.to_os_string();
    let parent = p.parent().ok_or("forbidden: no parent")?;
    let target = resolve_in_vault(root, parent)?.join(name);
    if target == root {
        return Err("forbidden: that is the vault itself".into());
    }
    Ok(target)
}

/// Refuse a path that is, or lies inside, one of CODE_DIRS below the vault root.
pub(crate) fn refuse_code_dirs(root: &Path, target: &Path) -> Result<(), String> {
    let inside = target.strip_prefix(root).map_err(|_| "forbidden: path is outside the vault".to_string())?;
    let hit = inside.components().any(|c| {
        let name = c.as_os_str().to_string_lossy().to_lowercase();
        CODE_DIRS.contains(&name.as_str())
    });
    if hit {
        return Err(format!("forbidden: the app doesn't write into {}", CODE_DIRS.join(", ")));
    }
    Ok(())
}

/// A name Windows can't hold as named: one ending in a dot or a space (Win32 drops them,
/// as Explorer does — "Misc." is read back as "Misc"), or a device name (CON, PRN, AUX,
/// NUL, COM0–9, LPT0–9; with any extension, "aux.md" too).
fn windows_cant_hold(name: &str) -> bool {
    if name.ends_with('.') || name.ends_with(' ') {
        return true;
    }
    let stem = name.split('.').next().unwrap_or("").trim_end_matches(' ').to_ascii_uppercase();
    let numbered = |prefix: &str| {
        stem.strip_prefix(prefix)
            .is_some_and(|n| matches!(n, "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"))
    };
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL") || numbered("COM") || numbered("LPT")
}

/// The first name Windows can't hold among the entries a call would make — `target` and the
/// missing folders above it (`windows_cant_hold`) — or the folders it goes through. A folder
/// "Work " or "aux" made on a Mac (a share, a sync) is reached fine on Windows in the middle
/// of a path — Win32 trims trailing spaces only off the end of a whole path, and takes only
/// the last name for a device — so its notes must keep saving, as must an "aux.md" that
/// already is. A trailing dot, though, Win32 drops from every name on the way: the page's
/// "C:\V\Misc.\a.md" is read as "C:\V\Misc\a.md", so a note saved or moved into an existing
/// "Misc." (or "и т.д.") would land where the page can't see it.
fn name_windows_cant_hold(root: &Path, target: &Path) -> Option<String> {
    let mut first = None;
    let mut entry = target;
    let mut made = true; // still below the first entry that exists; above it, all do
    while entry != root && entry.starts_with(root) {
        let name = entry.file_name()?.to_string_lossy();
        made = made && std::fs::symlink_metadata(entry).is_err();
        let cant = if made { windows_cant_hold(&name) } else { entry != target && name.ends_with('.') };
        if cant {
            first = Some(name.into_owned()); // walking up: the last found is the first on the way
        }
        entry = entry.parent()?;
    }
    first
}

/// On Windows, refuse to make an entry under such a name. Our paths are canonical, so they
/// start with `\\?\`, which skips Win32's name parsing: a folder "Misc." or "aux" was made
/// as named — and then plugin-fs, Explorer and the Recycle Bin, which go through that
/// parsing, couldn't reach it, and its readDir failing stopped the whole tree refreshing.
/// Renaming one away stays possible, and so does writing into one, except through a folder
/// whose name ends in a dot.
fn refuse_names_windows_cant_hold(root: &Path, target: &Path) -> Result<(), String> {
    match name_windows_cant_hold(root, target) {
        Some(name) if cfg!(windows) => Err(windows_name_refusal(&name)),
        _ => Ok(()),
    }
}

/// The page shows it translated (vaultFs.ts `vaultErrorText` matches it; a pair of tests
/// keeps the two in step).
fn windows_name_refusal(name: &str) -> String {
    format!("forbidden: Windows can't use the name \"{name}\"")
}

/// Where a write really lands: through a symlink to its target, which must be in
/// the vault too.
fn write_target(root: &Path, path: &str) -> Result<PathBuf, String> {
    let entry = entry_in_vault(root, path)?;
    let is_link = std::fs::symlink_metadata(&entry)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false);
    let target = if is_link {
        let real = std::fs::canonicalize(&entry).map_err(|e| e.to_string())?;
        if !real.starts_with(root) {
            return Err("forbidden: link points outside the vault".into());
        }
        real
    } else {
        entry
    };
    refuse_code_dirs(root, &target)?;
    refuse_names_windows_cant_hold(root, &target)?;
    Ok(target)
}

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// The hidden sibling atomic_write writes `name` to first. A long name goes in cut short
/// (`temp_base`): a file name holds 255 characters (APFS, NTFS), and with the ~25 the temp
/// adds, a note named with 230 could be made by a rename but never saved.
fn temp_name(name: &str) -> String {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    format!(".{}.tmp-{stamp:x}-{seq:x}{:x}", temp_base(name), std::process::id())
}

/// At most 100 bytes of `name`, whole characters — bytes, so the temp fits on any file
/// system. The stamp and counter after it keep temps apart; the sweep reads only the end.
fn temp_base(name: &str) -> &str {
    const MAX: usize = 100;
    let mut end = name.len().min(MAX);
    while !name.is_char_boundary(end) {
        end -= 1;
    }
    &name[..end]
}

/// A temp file's name as the sweep on vault open picks it (App.tsx sweepTempFiles):
/// a leading dot and `.tmp-<a>-<b>` at the end, any case.
fn is_temp_name(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    let Some((_, stamp)) = name.rsplit_once(".tmp-") else { return false };
    let alnum = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric());
    name.starts_with('.') && stamp.split_once('-').is_some_and(|(a, b)| alnum(a) && alnum(b))
}

/// Is `target` hidden below the vault root (a name on its way there starts with ".")?
fn is_hidden_in(root: &Path, target: &Path) -> bool {
    target
        .strip_prefix(root)
        .is_ok_and(|below| below.components().any(|c| c.as_os_str().to_string_lossy().starts_with('.')))
}

/// Does the entry's own name start with "."?
fn has_hidden_name(path: &Path) -> bool {
    path.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.'))
}

/// A rename page code may make: neither end in a code folder (moving `.git/config` out
/// made it readable, and breaks the repo), and nothing hidden gets a plain name — on macOS
/// the read grant skips dot-entries, so `.env` or `.git-credentials` renamed to `x.txt`
/// became readable (the `.env` deny too). That goes for the entry's own name as well: a
/// hidden folder is granted by name (`allow_templates_folder`), so `.env` moved to `.x/env`
/// would be readable there. The app renames only what its tree shows.
fn check_rename(root: &Path, from: &Path, to: &Path) -> Result<(), String> {
    refuse_code_dirs(root, from)?;
    refuse_code_dirs(root, to)?;
    let unhides = is_hidden_in(root, from) && !is_hidden_in(root, to);
    if unhides || (has_hidden_name(from) && !has_hidden_name(to)) {
        return Err("forbidden: a hidden file or folder doesn't get a plain name".into());
    }
    Ok(())
}

/// The temp, ready to take the target's place: its bytes, what the old file carried
/// (`keep_metadata`), all on disk before the rename (`flush_to_disk`).
fn write_temp(tmp: &Path, target: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut file = std::fs::File::create(tmp)?;
    file.write_all(data)?;
    keep_metadata(target, tmp);
    flush_to_disk(&file)
}

/// What a save must not take off a note: the rename puts a new file in its place, which
/// had none of the old one's Finder tags and comment, and the default mode — a note
/// `chmod 600`'d came back readable by every user of the Mac. Only these: the other
/// attributes describe the old bytes or the old file's place in a sync (iCloud, Dropbox),
/// and the new file gets those anew, as it always did. Best effort: a save doesn't fail
/// over them. (A hard link still splits, and on Windows an ACL set on the file itself
/// still goes: ReplaceFileW would keep it.)
fn keep_metadata(from: &Path, to: &Path) {
    let Ok(old) = std::fs::metadata(from) else { return }; // a new file: nothing to keep
    #[cfg(target_os = "macos")]
    for name in xattr::KEPT {
        if let Some(value) = xattr::get(from, name) {
            xattr::set(to, name, &value);
        }
    }
    // The mode last: attributes can't be set on a file made read-only.
    #[cfg(unix)]
    let _ = std::fs::set_permissions(to, old.permissions());
    #[cfg(not(unix))]
    let _ = (old, to);
}

/// The data on disk before the rename: after a power cut or a kernel panic the rename
/// could land first, and the note come back empty. On macOS a barrier is enough for that
/// order — `sync_data` there is F_FULLFSYNC, which empties the drive's cache and costs
/// many times more (a link rewrite saves dozens of notes in a row). Best effort: saves went
/// without a flush before, so one a file system can't do doesn't fail them (`flush_failed`).
fn flush_to_disk(file: &std::fs::File) -> std::io::Result<()> {
    sync_file(file).or_else(flush_failed)
}

#[cfg(target_os = "macos")]
fn sync_file(file: &std::fs::File) -> std::io::Result<()> {
    use std::ffi::c_int;
    use std::os::fd::AsRawFd;
    const F_BARRIERFSYNC: c_int = 85; // <sys/fcntl.h>
    extern "C" {
        fn fcntl(fd: c_int, cmd: c_int, ...) -> c_int;
        fn fsync(fd: c_int) -> c_int;
    }
    let fd = file.as_raw_fd();
    if unsafe { fcntl(fd, F_BARRIERFSYNC) } != -1 {
        return Ok(());
    }
    let barrier = std::io::Error::last_os_error();
    if bytes_lost(&barrier) {
        return Err(barrier);
    }
    // The barrier goes to the file system's ioctl, as F_FULLFSYNC does, which FUSE and
    // network ones may not have (ENOTTY, ENOTSUP); every one has fsync — SQLite's fallback.
    if unsafe { fsync(fd) } != -1 {
        return Ok(());
    }
    Err(std::io::Error::last_os_error())
}

#[cfg(not(target_os = "macos"))]
fn sync_file(file: &std::fs::File) -> std::io::Result<()> {
    file.sync_data()
}

/// A flush that failed: the save fails only if the bytes didn't land (`bytes_lost`), and
/// the old note stays. Anything else means the file system can't flush — ENOTTY or ENOTSUP
/// from a FUSE one on macOS, ERROR_INVALID_FUNCTION or ERROR_NOT_SUPPORTED from a virtual
/// drive on Windows, none of which std calls Unsupported — and the save goes on, as every
/// save did before flushing.
fn flush_failed(e: std::io::Error) -> std::io::Result<()> {
    if bytes_lost(&e) {
        return Err(e);
    }
    eprintln!("vault: saved without a flush: {e}");
    Ok(())
}

/// A full disk or quota, an I/O error, or a network share that dropped: what a flush reports
/// when written bytes didn't reach the disk (a share tells a full disk only then). A share
/// that comes back takes the rename after it ("Delayed Write Failed"), so the note would be
/// replaced by a temp whose bytes never got there.
fn bytes_lost(e: &std::io::Error) -> bool {
    use std::io::ErrorKind::*;
    const EIO: i32 = 5;
    // ERROR_DEV_NOT_EXIST, ERROR_UNEXP_NET_ERR, ERROR_NETNAME_DELETED, ERROR_IO_DEVICE: std
    // has no kind for them. ERROR_SEM_TIMEOUT comes as TimedOut.
    const WINDOWS_LOST: [i32; 4] = [55, 59, 64, 1117];
    let lost_kind = matches!(
        e.kind(),
        StorageFull | QuotaExceeded | TimedOut | NotConnected | NetworkDown | NetworkUnreachable | HostUnreachable
            | ConnectionReset | ConnectionAborted | StaleNetworkFileHandle
    );
    let lost_code = match e.raw_os_error() {
        Some(code) if cfg!(windows) => WINDOWS_LOST.contains(&code),
        Some(code) => cfg!(unix) && code == EIO,
        None => false,
    };
    lost_kind || lost_code
}

/// Extended attributes by name (libSystem's getxattr/setxattr; no crate for two calls).
#[cfg(target_os = "macos")]
mod xattr {
    use std::ffi::{c_char, c_int, c_void, CString};
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    /// Finder tags (their colours too) and the Finder comment.
    pub const KEPT: [&str; 2] = ["com.apple.metadata:_kMDItemUserTags", "com.apple.metadata:kMDItemFinderComment"];

    const XATTR_NOFOLLOW: c_int = 0x0001;

    extern "C" {
        fn getxattr(path: *const c_char, name: *const c_char, value: *mut c_void, size: usize, position: u32, options: c_int) -> isize;
        fn setxattr(path: *const c_char, name: *const c_char, value: *const c_void, size: usize, position: u32, options: c_int) -> c_int;
    }

    fn c_strings(path: &Path, name: &str) -> Option<(CString, CString)> {
        Some((CString::new(path.as_os_str().as_bytes()).ok()?, CString::new(name).ok()?))
    }

    pub fn get(path: &Path, name: &str) -> Option<Vec<u8>> {
        let (path, name) = c_strings(path, name)?;
        let size = unsafe { getxattr(path.as_ptr(), name.as_ptr(), std::ptr::null_mut(), 0, 0, XATTR_NOFOLLOW) };
        let mut value = vec![0u8; usize::try_from(size).ok()?];
        let read = unsafe { getxattr(path.as_ptr(), name.as_ptr(), value.as_mut_ptr().cast(), value.len(), 0, XATTR_NOFOLLOW) };
        value.truncate(usize::try_from(read).ok()?);
        Some(value)
    }

    pub fn set(path: &Path, name: &str, value: &[u8]) -> bool {
        let Some((path, name)) = c_strings(path, name) else { return false };
        unsafe { setxattr(path.as_ptr(), name.as_ptr(), value.as_ptr().cast(), value.len(), 0, XATTR_NOFOLLOW) == 0 }
    }
}

/// Write to a hidden sibling, then rename over the target: a crash mid-write can
/// only leave an orphan temp (swept on the next vault open), never a truncated
/// note. The temp name matches the sweep's `.<name>.tmp-<a>-<b>` pattern.
pub(crate) fn atomic_write(target: &Path, data: &[u8]) -> Result<(), String> {
    let dir = target.parent().ok_or("no parent directory")?;
    let name = target.file_name().ok_or("no file name")?.to_string_lossy();
    let tmp = dir.join(temp_name(&name));
    if let Err(e) = write_temp(&tmp, target, data) {
        let _ = std::fs::remove_file(&tmp); // a disk that filled up mid-write left it behind
        return Err(e.to_string());
    }
    if let Err(e) = rename_over(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    Ok(())
}

/// The rename of a write's temp over its note. On Windows, Defender, the search indexer or
/// OneDrive often hold a note open for a moment just after it changed, and the rename
/// fails with "Access is denied" (os error 5) or a sharing violation (32): tried again
/// over about a second, as graceful-fs and VS Code do, before the save is reported failed.
fn rename_over(tmp: &Path, target: &Path) -> std::io::Result<()> {
    let mut wait_ms = 20;
    loop {
        match std::fs::rename(tmp, target) {
            Err(e) if cfg!(windows) && wait_ms <= 640 && matches!(e.raw_os_error(), Some(5) | Some(32)) => {
                std::thread::sleep(std::time::Duration::from_millis(wait_ms));
                wait_ms *= 2;
            }
            done => return done,
        }
    }
}

fn guarded<T>(window: &WebviewWindow, app: &AppHandle, f: impl FnOnce(&Path) -> Result<T, String>) -> Result<T, String> {
    ensure_main(window)?;
    let root = current_root(app)?;
    f(&root)
}

/// A write on the blocking pool, not on an async worker: a locked note holds it for about a
/// second (rename_over's retries), and a few of those at once (panes, pasted images) held
/// every worker, so other commands waited for them.
async fn write_off_workers(window: WebviewWindow, app: AppHandle, path: String, data: Vec<u8>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || guarded(&window, &app, |root| atomic_write(&write_target(root, &path)?, &data)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn vault_write_text(window: WebviewWindow, app: AppHandle, path: String, contents: String) -> Result<(), String> {
    write_off_workers(window, app, path, contents.into_bytes()).await
}

/// Binary write (images). Raw IPC body, path in a percent-encoded header — the
/// same shape plugin-fs uses, so bytes don't go through JSON.
#[tauri::command]
pub async fn vault_write_bytes(window: WebviewWindow, app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("expected raw bytes".into());
    };
    let path = request
        .headers()
        .get("path")
        .and_then(|v| v.to_str().ok())
        .ok_or("missing path header")?;
    let path = percent_encoding::percent_decode_str(path)
        .decode_utf8()
        .map_err(|e| e.to_string())?
        .into_owned();
    write_off_workers(window, app, path, data.clone()).await
}

#[tauri::command]
pub async fn vault_rename(window: WebviewWindow, app: AppHandle, from: String, to: String) -> Result<(), String> {
    guarded(&window, &app, |root| {
        let from = entry_in_vault(root, &from)?;
        let to = entry_in_vault(root, &to)?;
        check_rename(root, &from, &to)?;
        refuse_names_windows_cant_hold(root, &to)?;
        refuse_existing_target(&from, &to)?;
        std::fs::rename(from, to).map_err(|e| e.to_string())
    })
}

/// rename(2) and MoveFileEx replace an existing target without a word: the page checks
/// first, but a file synced in meanwhile (or a case-sensitive volume's other "notes.md")
/// was lost. Only the entry itself under another spelling may be there — a case-only or
/// composition-only rename on a disk that doesn't tell those apart.
fn refuse_existing_target(from: &Path, to: &Path) -> Result<(), String> {
    let Ok(target) = std::fs::symlink_metadata(to) else { return Ok(()) };
    if same_entry(from, to, &target) {
        return Ok(());
    }
    Err(format!("“{}” already exists", to.file_name().map(|n| n.to_string_lossy()).unwrap_or_default()))
}

#[cfg(unix)]
fn same_entry(from: &Path, _to: &Path, target: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    std::fs::symlink_metadata(from).is_ok_and(|m| m.dev() == target.dev() && m.ino() == target.ino())
}

#[cfg(not(unix))]
fn same_entry(from: &Path, to: &Path, _target: &std::fs::Metadata) -> bool {
    // No stable file id in std here: one entry under two spellings resolves to one path.
    matches!((std::fs::canonicalize(from), std::fs::canonicalize(to)), (Ok(a), Ok(b)) if a == b)
}

#[tauri::command]
pub async fn vault_mkdir(window: WebviewWindow, app: AppHandle, path: String, recursive: bool) -> Result<(), String> {
    guarded(&window, &app, |root| {
        let target = resolve_in_vault(root, &plain_absolute(&path)?)?;
        refuse_code_dirs(root, &target)?;
        refuse_names_windows_cant_hold(root, &target)?;
        if recursive {
            std::fs::create_dir_all(target)
        } else {
            std::fs::create_dir(target)
        }
        .map_err(|e| e.to_string())
    })
}

/// Permanent delete of a single file — only the app's own temp files use it, so only
/// they go (page code could erase any note for good). Anything the user deletes goes to
/// the OS trash via `trash_paths`.
#[tauri::command]
pub async fn vault_remove(window: WebviewWindow, app: AppHandle, path: String) -> Result<(), String> {
    guarded(&window, &app, |root| std::fs::remove_file(removable(root, &path)?).map_err(|e| e.to_string()))
}

fn removable(root: &Path, path: &str) -> Result<PathBuf, String> {
    let target = entry_in_vault(root, path)?;
    refuse_code_dirs(root, &target)?;
    if !target.file_name().is_some_and(|n| is_temp_name(&n.to_string_lossy())) {
        return Err("forbidden: only the app's own temp files are deleted for good".into());
    }
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rename_never_replaces_another_entry() {
        let (_base, root) = temp_vault();
        let (a, b) = (root.join("notes/a.md"), root.join("notes/b.md"));
        std::fs::write(&a, "a").unwrap();
        std::fs::write(&b, "b").unwrap();
        assert!(refuse_existing_target(&a, &b).is_err());
        assert!(refuse_existing_target(&a, &root.join("notes/c.md")).is_ok());
        // The entry itself, by its own name or (on a case-insensitive disk) another case.
        assert!(refuse_existing_target(&a, &a).is_ok());
        let upper = root.join("notes/A.md");
        if std::fs::symlink_metadata(&upper).is_ok() {
            assert!(refuse_existing_target(&a, &upper).is_ok());
        }
    }

    fn temp_vault() -> (PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!(
            "voidless-vault-test-{}-{}",
            std::process::id(),
            TMP_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let vault = base.join("vault");
        std::fs::create_dir_all(vault.join("notes")).unwrap();
        (std::fs::canonicalize(&base).unwrap(), std::fs::canonicalize(&vault).unwrap())
    }

    #[test]
    fn inside_paths_resolve() {
        let (_base, root) = temp_vault();
        let p = root.join("notes/new/deeper/a.md");
        assert_eq!(write_target(&root, p.to_str().unwrap()).unwrap(), p);
    }

    #[test]
    fn traversal_and_outside_are_refused() {
        let (base, root) = temp_vault();
        let up = format!("{}/../outside.md", root.display());
        assert!(write_target(&root, &up).is_err());
        let outside = base.join("outside.md");
        assert!(write_target(&root, outside.to_str().unwrap()).is_err());
        assert!(write_target(&root, "relative.md").is_err());
        assert!(entry_in_vault(&root, root.to_str().unwrap()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_cannot_lead_out() {
        let (base, root) = temp_vault();
        std::fs::create_dir_all(base.join("secret")).unwrap();
        std::os::unix::fs::symlink(base.join("secret"), root.join("linkdir")).unwrap();
        std::fs::write(base.join("secret/x.txt"), "x").unwrap();
        std::os::unix::fs::symlink(base.join("secret/x.txt"), root.join("link.md")).unwrap();

        assert!(write_target(&root, root.join("linkdir/y.md").to_str().unwrap()).is_err());
        assert!(write_target(&root, root.join("link.md").to_str().unwrap()).is_err());
        // The link itself may be renamed or removed — that never touches the target.
        assert!(entry_in_vault(&root, root.join("link.md").to_str().unwrap()).is_ok());
    }

    #[test]
    fn code_folders_are_never_written() {
        let (_base, root) = temp_vault();
        for p in [
            ".git/hooks/pre-commit", ".obsidian/plugins/x/main.js", ".plugins/x/main.js", "notes/.vscode/tasks.json", ".GIT/config", ".git",
            // Tools that run what's there once the vault folder is opened in them (audit).
            ".claude/settings.json", ".idea/runConfigurations/x.xml", ".zed/tasks.json", ".cursor/rules/x.mdc",
            ".husky/pre-commit", ".devcontainer/devcontainer.json", "notes/.Claude/settings.local.json",
        ] {
            assert!(write_target(&root, root.join(p).to_str().unwrap()).is_err(), "{p}");
        }
        // Other hidden names stay writable: the app's own temp files, `.anki-*.json`.
        for p in ["notes/.a.md.tmp-1-2", "notes/.anki-schedules.json", ".gitignore", "git/x.md", ".templates/a.md", "claude/x.md", ".claude-notes/a.md"] {
            assert!(write_target(&root, root.join(p).to_str().unwrap()).is_ok(), "{p}");
        }
        // The vault itself may sit inside such a folder: only what's below the root counts.
        let nested = root.join(".git/vault");
        std::fs::create_dir_all(&nested).unwrap();
        assert!(write_target(&nested, nested.join("a.md").to_str().unwrap()).is_ok());
    }

    #[test]
    fn a_hidden_templates_folder_in_the_vault_is_granted_by_name() {
        use TemplatesInVault::*;
        for (rel, want) in [
            ("Templates", Covered),
            ("notes/tpl", Covered),
            ("", Covered),
            (".templates", ByName),
            ("notes/.hidden/tpl", ByName),
            (".git/templates", CodeDir),
            (".Obsidian/templates", CodeDir),
            ("notes/.vscode", CodeDir),
        ] {
            assert_eq!(templates_in_vault(Path::new(rel)), want, "{rel}");
        }
    }

    #[test]
    fn only_a_folder_is_granted_as_the_templates_folder() {
        let (base, root) = temp_vault();
        for dir in [".templates", ".git/tpl", "Templates"] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        std::fs::write(root.join(".git-credentials"), "https://me:token@host").unwrap();
        std::fs::create_dir_all(base.join("outside")).unwrap();
        let yes = || Ok(true);
        let no = || Ok(false);
        let grant = |rel: &str, picked: bool| templates_grant(&root.join(rel), Some(&root), || Ok(picked));
        // A hidden file named as the templates folder isn't granted by name (audit: it was).
        assert!(grant(".git-credentials", true).is_err());
        assert_eq!(grant(".templates", false), Ok(true));
        assert_eq!(grant("Templates", false), Ok(false));
        assert!(grant(".git/tpl", false).unwrap_err().starts_with("forbidden:"));
        assert_eq!(grant(".git/tpl", true), Ok(true));
        assert!(templates_grant(&base.join("outside"), Some(&root), no).unwrap_err().starts_with("forbidden:"));
        assert_eq!(templates_grant(&base.join("outside"), Some(&root), yes), Ok(true));
        assert!(templates_grant(&base.join("outside"), None, no).is_err());
    }

    #[test]
    fn a_picked_folder_doesnt_open_a_code_folder_below_it() {
        let v = Path::new("/Users/me/Vault");
        // The vault (or a folder above it) picked once: its plain folders, yes…
        assert!(picked_covers(v, Path::new("/Users/me/Vault/Templates")));
        assert!(picked_covers(Path::new("/Users/me"), Path::new("/Users/me/Vault/.templates")));
        assert!(picked_covers(v, v));
        // …a code folder below it, no — whatever the case.
        for dir in ["/Users/me/Vault/.git", "/Users/me/Vault/.git/hooks", "/Users/me/Vault/.Obsidian/plugins/x", "/Users/me/Vault/notes/.vscode"] {
            assert!(!picked_covers(v, Path::new(dir)), "{dir}");
        }
        assert!(!picked_covers(Path::new("/Users/me"), Path::new("/Users/me/Vault/.obsidian")));
        // The code folder itself picked: it and what's inside, yes.
        assert!(picked_covers(Path::new("/Users/me/Vault/.obsidian"), Path::new("/Users/me/Vault/.obsidian/templates")));
        assert!(picked_covers(Path::new("/Users/me/Vault/.git/tpl"), Path::new("/Users/me/Vault/.git/tpl")));
        // Not below it at all: no.
        assert!(!picked_covers(v, Path::new("/Users/me/Other")));
        assert!(!picked_covers(v, Path::new("/Users/me/Vault2")));
    }

    #[test]
    fn home_and_above_are_too_wide_for_a_vault() {
        let home = Path::new("/Users/me");
        assert!(covers(Path::new("/"), Some(home)));
        assert!(covers(Path::new("/Users"), Some(home)));
        assert!(covers(home, Some(home)));
        assert!(!covers(Path::new("/Users/me/Notes"), Some(home)));
        assert!(!covers(Path::new("/Users/meg"), Some(home)));
        assert!(!covers(Path::new("/Volumes/USB/Notes"), None));
    }

    #[test]
    fn a_folder_holding_the_trust_lists_or_login_items_is_too_wide() {
        let home = Path::new("/Users/me");
        let app_data = PathBuf::from("/Users/me/Library/Application Support/com.voidless.app");
        // macOS: the app's data, ~/Library itself and ~/Library/LaunchAgents.
        let mac = [app_data.clone(), home.join("Library"), home.join("Library/LaunchAgents")];
        for dir in [
            "/Users/me/Library",
            "/Users/me/Library/LaunchAgents",
            "/Users/me/Library/Application Support",
            "/Users/me/Library/Application Support/com.voidless.app",
            "/Users/me",
            "/",
        ] {
            assert!(too_wide_for(Path::new(dir), Some(home), &mac), "{dir}");
        }
        for dir in [
            // An Obsidian vault in iCloud: iCloud folders live in ~/Library/Mobile Documents.
            "/Users/me/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes",
            "/Users/me/Library/Mobile Documents",
            "/Users/me/Library/Application Support/com.voidless.app/notes",
            "/Users/me/Library/LaunchAgents/notes",
            "/Users/me/Notes",
            "/Users/me/Documents/Vault",
            "/Volumes/USB/Notes",
        ] {
            assert!(!too_wide_for(Path::new(dir), Some(home), &mac), "{dir}");
        }
        // Windows (here in / form): %APPDATA% with its Startup folder, %LOCALAPPDATA%.
        let roaming = PathBuf::from("/Users/me/AppData/Roaming");
        let win = [app_data, roaming.join("Microsoft/Windows/Start Menu/Programs/Startup"), roaming, PathBuf::from("/Users/me/AppData/Local")];
        for dir in ["/Users/me/AppData", "/Users/me/AppData/Roaming", "/Users/me/AppData/Local", "/Users/me/AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup"] {
            assert!(too_wide_for(Path::new(dir), Some(home), &win), "{dir}");
        }
        assert!(!too_wide_for(Path::new("/Users/me/AppData Notes"), Some(home), &win));
        assert!(!too_wide_for(Path::new("/D/Vault"), Some(home), &win));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn on_macos_the_system_folders_are_library_and_launch_agents() {
        let home = Path::new("/Users/me");
        let app_data = PathBuf::from("/Users/me/Library/Application Support/com.voidless.app");
        let dirs = system_dirs(Some(home), Some(app_data.clone()), Some(PathBuf::from("/x")), Some(PathBuf::from("/y")));
        assert_eq!(dirs, vec![app_data, home.join("Library"), home.join("Library/LaunchAgents")]);
        let icloud = home.join("Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes");
        assert!(!too_wide_for(&icloud, Some(home), &dirs));
        assert!(too_wide_for(&home.join("Library"), Some(home), &dirs));
    }

    #[test]
    fn a_rename_takes_nothing_out_of_a_code_folder_and_unhides_nothing() {
        let (_base, root) = temp_vault();
        std::fs::create_dir_all(root.join("project/.git")).unwrap();
        let rename = |from: &str, to: &str| -> Result<(), String> {
            let from = entry_in_vault(&root, root.join(from).to_str().unwrap())?;
            let to = entry_in_vault(&root, root.join(to).to_str().unwrap())?;
            check_rename(&root, &from, &to)
        };
        // Out of a code folder (audit: `.git/config` → `x.txt`, then read it).
        for (from, to) in [(".git/config", "x.txt"), (".git", "g"), (".Obsidian/plugins/p/data.json", "notes/d.json"), (".claude/settings.json", ".x/s.json")] {
            assert!(rename(from, to).unwrap_err().starts_with("forbidden:"), "{from}");
        }
        // Into one, as before.
        assert!(rename("notes/a.md", ".vscode/a.md").is_err());
        // Hidden to plain: `.env` and `.git-credentials` would become readable.
        for (from, to) in [(".env", "e.txt"), (".git-credentials", "notes/c.txt"), ("notes/.hidden/a.md", "notes/a.md"), (".templates", "Templates")] {
            assert!(rename(from, to).unwrap_err().starts_with("forbidden:"), "{from}");
        }
        // Nor into a hidden folder under a plain name: a hidden folder is granted by name
        // (allow_templates_folder), so `.x/env` would be readable there.
        for (from, to) in [(".env", ".x/env"), ("notes/.env", ".x/e.txt"), (".git-credentials", ".x/creds.txt"), (".x", ".y/plain")] {
            assert!(rename(from, to).unwrap_err().starts_with("forbidden:"), "{from} -> {to}");
        }
        // Hidden to hidden keeps its dot: still skipped by the grant.
        assert_eq!(rename(".env", ".x/.env"), Ok(()));
        // What the app does: plain names, a folder that has a repo inside, hiding a file.
        for (from, to) in [("notes/a.md", "b.md"), ("notes", "Archive/notes"), ("project", "Archive/project"), ("a.md", ".a.md"), (".templates/a.md", ".templates/b.md")] {
            assert_eq!(rename(from, to), Ok(()), "{from}");
        }
        // A vault inside a hidden folder: only what's below the root counts.
        let nested = root.join(".git/vault");
        std::fs::create_dir_all(&nested).unwrap();
        let (from, to) = (nested.join("a.md"), nested.join("b.md"));
        assert_eq!(check_rename(&nested, &from, &to), Ok(()));
    }

    #[test]
    fn only_the_apps_own_temp_files_are_removed_for_good() {
        let (base, root) = temp_vault();
        let ok = |rel: &str| removable(&root, root.join(rel).to_str().unwrap());
        // What atomic_write leaves, as the sweep (App.tsx) picks it.
        let temp = temp_name("a.md");
        assert!(is_temp_name(&temp), "{temp}");
        assert!(ok(&format!("notes/{temp}")).is_ok());
        for name in [".a.md.tmp-1-2", ".a.md.tmp-18f3a2b-0abc", ".A.MD.TMP-AB-CD", ".tmp-1-2"] {
            assert!(is_temp_name(name), "{name}");
        }
        for name in ["a.md", ".a.md", "a.md.tmp-1-2", ".a.tmp-1-", ".a.tmp--2", ".a.tmp-1-2-3", ".a.tmp-1-2.md", ".a.tmp-1_2-3"] {
            assert!(!is_temp_name(name), "{name}");
        }
        // A note, a hidden file that isn't ours, anything in a code folder or outside: no.
        for rel in ["notes/a.md", ".env", ".git/.config.tmp-1-2"] {
            assert!(ok(rel).unwrap_err().starts_with("forbidden:"), "{rel}");
        }
        assert!(removable(&root, base.join(".x.tmp-1-2").to_str().unwrap()).is_err());
    }

    #[test]
    fn reveal_shows_only_the_vault_and_a_picked_templates_folder() {
        let (base, root) = temp_vault();
        std::fs::create_dir_all(base.join("tpl")).unwrap();
        std::fs::create_dir_all(base.join("secret")).unwrap();
        let no = |_: &Path| Ok(false);
        let tpl = base.join("tpl");
        let picked = |c: &Path| Ok(c.starts_with(&tpl));
        let at = |p: &Path| p.to_str().unwrap().to_owned();
        assert_eq!(reveal_target(Some(&root), &at(&root), no), Ok(root.clone()));
        assert_eq!(reveal_target(Some(&root), &at(&root.join("notes")), no), Ok(root.join("notes")));
        assert_eq!(reveal_target(Some(&root), &at(&root.join("notes/a.md")), no), Ok(root.join("notes/a.md")));
        assert_eq!(reveal_target(Some(&root), &at(&tpl), picked), Ok(tpl.clone()));
        assert_eq!(reveal_target(None, &at(&tpl), picked), Ok(tpl.clone()));
        // Outside both (audit: an existence check for any path, ~/.ssh/id_ed25519): no.
        for p in [base.join("secret"), base.join("missing"), base.clone()] {
            assert!(reveal_target(Some(&root), &at(&p), picked).unwrap_err().starts_with("forbidden:"), "{}", p.display());
        }
        assert!(reveal_target(Some(&root), &format!("{}/../secret", root.display()), picked).is_err());
        assert!(reveal_target(Some(&root), "notes/a.md", picked).is_err());
    }

    #[test]
    fn atomic_write_replaces_and_leaves_no_temp() {
        let (_base, root) = temp_vault();
        let f = root.join("notes/a.md");
        atomic_write(&f, b"one").unwrap();
        atomic_write(&f, b"two").unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "two");
        let names: Vec<_> = std::fs::read_dir(root.join("notes")).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, vec![std::ffi::OsString::from("a.md")]);
    }

    #[test]
    fn a_note_with_a_long_name_saves() {
        // Audit: 'a'×230 + ".md" renamed fine, then every save failed ("File name too long").
        let (_base, root) = temp_vault();
        for name in [format!("{}.md", "a".repeat(250)), format!("{}.md", "я".repeat(120)), format!("{}.md", "🙂".repeat(60))] {
            let temp = temp_name(&name);
            assert!(temp.len() <= 140 && is_temp_name(&temp), "{temp}");
            let f = root.join("notes").join(&name);
            atomic_write(&f, b"text").unwrap();
            atomic_write(&f, b"more").unwrap();
            assert_eq!(std::fs::read_to_string(&f).unwrap(), "more");
        }
        // A short name goes in whole, as before.
        assert!(temp_name("a.md").starts_with(".a.md.tmp-"));
        assert_eq!(temp_base("я".repeat(60).as_str()).chars().count(), 50);
    }

    #[cfg(unix)]
    #[test]
    fn a_save_keeps_the_notes_mode_and_finder_tags() {
        use std::os::unix::fs::PermissionsExt;
        let (_base, root) = temp_vault();
        let f = root.join("notes/private.md");
        atomic_write(&f, b"one").unwrap();
        std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o600)).unwrap();
        #[cfg(target_os = "macos")]
        let tags: &[u8] = b"bplist00 Red\n6 (the bytes are kept as they are)";
        #[cfg(target_os = "macos")]
        {
            assert!(xattr::set(&f, xattr::KEPT[0], tags));
            assert!(xattr::set(&f, xattr::KEPT[1], b"a comment"));
            assert!(xattr::set(&f, "com.example.other", b"x"));
        }
        atomic_write(&f, b"two").unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "two");
        // Audit: the mode came back 0644 and the tags were gone after one save.
        assert_eq!(std::fs::metadata(&f).unwrap().permissions().mode() & 0o777, 0o600);
        #[cfg(target_os = "macos")]
        {
            assert_eq!(xattr::get(&f, xattr::KEPT[0]).as_deref(), Some(tags));
            assert_eq!(xattr::get(&f, xattr::KEPT[1]).as_deref(), Some(&b"a comment"[..]));
            // Only those: the rest describes the old file (sync ids, encodings) and starts anew.
            assert_eq!(xattr::get(&f, "com.example.other"), None);
        }
        // A new file gets the default, as before.
        let fresh = root.join("notes/new.md");
        atomic_write(&fresh, b"x").unwrap();
        assert_ne!(std::fs::metadata(&fresh).unwrap().permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn names_windows_cant_hold() {
        for name in ["Misc.", "Разное и т.д.", "trailing ", "aux", "AUX", "con.md", "Nul.tar.gz", "com1", "LPT9.txt", "COM¹", "lpt0", "prn .md"] {
            assert!(windows_cant_hold(name), "{name}");
        }
        for name in ["Misc", "т.д..md", "Misc..md", "auxiliary.md", "con amore.md", "com10", "lpt", "comX.md", ".aux", "Con-notes.md", "a.md"] {
            assert!(!windows_cant_hold(name), "{name}");
        }
        let root = Path::new("/v");
        assert_eq!(name_windows_cant_hold(root, Path::new("/v/Projects/Misc./a.md")), Some("Misc.".into()));
        assert_eq!(name_windows_cant_hold(root, Path::new("/v/Projects/aux")), Some("aux".into()));
        assert_eq!(name_windows_cant_hold(root, Path::new("/v/Projects/т.д..md")), None);
        // Only below the root: the vault's own path is what it is.
        assert_eq!(name_windows_cant_hold(Path::new("/con"), Path::new("/con/a.md")), None);
        // Refused only on Windows: elsewhere the folder is made and reads back as named.
        assert_eq!(refuse_names_windows_cant_hold(root, Path::new("/v/Misc.")).is_err(), cfg!(windows));
        // As vaultFs.test.ts expects it.
        assert_eq!(windows_name_refusal("con.md"), r#"forbidden: Windows can't use the name "con.md""#);
    }

    #[test]
    fn only_the_names_a_call_makes_are_checked() {
        // Review: a folder "Work " made on a Mac (a share, a sync) reads fine on Windows, but
        // every save, rename and move inside it was refused: all names below the root counted.
        let (_base, root) = temp_vault();
        let work = root.join("Work ");
        std::fs::create_dir_all(&work).unwrap();
        std::fs::write(root.join("notes").join("aux.md"), "x").unwrap();
        assert_eq!(name_windows_cant_hold(&root, &work.join("a.md")), None);
        assert_eq!(name_windows_cant_hold(&root, &root.join("notes").join("aux.md")), None); // there already
        assert_eq!(name_windows_cant_hold(&root, &work.join("con.md")), Some("con.md".into()));
        // A folder made with its parents: each missing one counts, the first made is named.
        assert_eq!(name_windows_cant_hold(&root, &work.join("Misc.").join("aux").join("x")), Some("Misc.".into()));
        assert_eq!(name_windows_cant_hold(&root, &root.join("New").join("Sub ")), Some("Sub ".into()));
        // As a save asks: into the folder it goes; a new device name is refused on Windows.
        let save = |p: &Path| write_target(&root, &p.to_string_lossy());
        assert!(save(&work.join("a.md")).is_ok());
        assert_eq!(save(&work.join("con.md")).is_err(), cfg!(windows));
    }

    #[test]
    fn a_folder_ending_in_a_dot_isnt_written_through() {
        // Review: Win32 drops a trailing dot from every name on the way, so the page's
        // "C:\V\Misc.\a.md" is "C:\V\Misc\a.md" — a note saved or moved into an existing
        // "Misc." went where the page couldn't read it. A trailing space or a device name
        // counts only at the end of a path: "Work /a.md" and "aux/a.md" are reached.
        let (_base, root) = temp_vault();
        let misc = root.join("Misc.");
        std::fs::create_dir_all(misc.join("Sub")).unwrap();
        std::fs::create_dir_all(root.join("Work ")).unwrap();
        std::fs::create_dir_all(root.join("aux")).unwrap();
        assert_eq!(name_windows_cant_hold(&root, &misc.join("a.md")), Some("Misc.".into()));
        assert_eq!(name_windows_cant_hold(&root, &misc.join("Sub").join("a.md")), Some("Misc.".into()));
        assert_eq!(name_windows_cant_hold(&root, &root.join("Work ").join("a.md")), None);
        assert_eq!(name_windows_cant_hold(&root, &root.join("aux").join("a.md")), None);
        // The folder itself, there already (mkdir -p of it, a case-only rename): nothing made.
        assert_eq!(name_windows_cant_hold(&root, &misc), None);
        // Moved away under a name Windows holds: fine.
        assert_eq!(name_windows_cant_hold(&root, &root.join("Misc")), None);
        assert_eq!(write_target(&root, &misc.join("a.md").to_string_lossy()).is_err(), cfg!(windows));
    }

    #[test]
    fn the_vault_opened_last_wins() {
        let open = |root: &VaultRoot| root.0.lock().unwrap().clone();
        // Review: the reopen at start waited on an asleep share; a vault picked meanwhile
        // was overwritten by the old one when it landed.
        let root = VaultRoot::default();
        let restore = root.ask();
        root.set(PathBuf::from("/picked"));
        assert_eq!(root.set_if_latest(PathBuf::from("/old"), restore), Err(SUPERSEDED.to_string()));
        assert_eq!(open(&root), Some(PathBuf::from("/picked")));
        // Two reopens: the later one asked for wins, whichever lands first.
        let (first, second) = (root.ask(), root.ask());
        assert!(root.set_if_latest(PathBuf::from("/b"), second).is_ok());
        assert!(root.set_if_latest(PathBuf::from("/a"), first).is_err());
        assert_eq!(open(&root), Some(PathBuf::from("/b")));
        // Alone, a reopen opens its vault.
        let again = root.ask();
        assert!(root.set_if_latest(PathBuf::from("/c"), again).is_ok());
        assert_eq!(open(&root), Some(PathBuf::from("/c")));
        // Review: the same vault picked again while a reopen waited is no other vault — the
        // reopen's page went on to load nothing (plugins, tabs) when told "superseded".
        let reopen = root.ask();
        root.set(PathBuf::from("/c"));
        assert!(root.set_if_latest(PathBuf::from("/c"), reopen).is_ok());
        assert_eq!(open(&root), Some(PathBuf::from("/c")));
    }

    #[test]
    fn a_flush_the_disk_cant_do_doesnt_fail_the_save() {
        use std::io::{Error, ErrorKind};
        // Review: ENOTTY and macOS's ENOTSUP come out of std as Uncategorized, so on a disk
        // without the barrier (FUSE, some network ones) every save failed.
        for e in [Error::from(ErrorKind::Unsupported), Error::from(ErrorKind::InvalidInput)] {
            assert!(flush_failed(e).is_ok());
        }
        #[cfg(unix)]
        for code in [25, 45] {
            assert!(flush_failed(Error::from_raw_os_error(code)).is_ok(), "{code}");
        }
        #[cfg(windows)]
        for code in [1, 50] {
            assert!(flush_failed(Error::from_raw_os_error(code)).is_ok(), "{code}");
        }
        // Bytes that didn't land fail it, before the rename: the old note stays.
        for e in [Error::from(ErrorKind::StorageFull), Error::from(ErrorKind::QuotaExceeded)] {
            assert!(flush_failed(e).is_err());
        }
        #[cfg(unix)]
        for code in [5, 28] {
            assert!(flush_failed(Error::from_raw_os_error(code)).is_err(), "{code}");
        }
        #[cfg(windows)]
        assert!(flush_failed(Error::from_raw_os_error(112)).is_err());
        // Review: so do a share's that dropped — the rename after it, once it's back, put a
        // temp whose bytes never got there in the note's place.
        for kind in [ErrorKind::TimedOut, ErrorKind::NotConnected, ErrorKind::NetworkDown, ErrorKind::ConnectionReset, ErrorKind::ConnectionAborted, ErrorKind::StaleNetworkFileHandle] {
            assert!(flush_failed(Error::from(kind)).is_err(), "{kind:?}");
        }
        #[cfg(target_os = "macos")]
        for code in [60, 57, 70] {
            // ETIMEDOUT, ENOTCONN, ESTALE
            assert!(flush_failed(Error::from_raw_os_error(code)).is_err(), "{code}");
        }
        #[cfg(windows)]
        for code in [55, 59, 64, 121, 1117] {
            assert!(flush_failed(Error::from_raw_os_error(code)).is_err(), "{code}");
        }
        // A real file flushes.
        let (_base, root) = temp_vault();
        let file = std::fs::File::create(root.join("notes").join("f.md")).unwrap();
        assert!(sync_file(&file).is_ok());
    }

    #[test]
    fn messages_show_paths_without_the_verbatim_prefix() {
        // Audit: "forbidden: \\?\C:\Users\me is too wide" on Windows.
        assert_eq!(shown(Path::new(r"\\?\C:\Users\me")), r"C:\Users\me");
        assert_eq!(shown(Path::new(r"\\?\UNC\nas\share\Vault")), r"\\nas\share\Vault");
        assert_eq!(shown(Path::new(r"\\nas\share\Vault")), r"\\nas\share\Vault");
        assert_eq!(shown(Path::new("/Users/me")), "/Users/me");
    }
}
