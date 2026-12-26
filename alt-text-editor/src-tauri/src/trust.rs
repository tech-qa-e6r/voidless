// Which vault plugins and which .node automations this computer runs: settings.json's
// "enabledPlugins" (plugin folder → fingerprint of the code turned on) and
// "approvedNodeGraphs" (fingerprints of the graphs that run on their own).
//
// Page code can't write them through settings_set (settings.rs refuses the keys): an
// approved plugin, or a script slipped into a note, would otherwise turn other code on
// by itself. They change only here, and turning something on asks first in a native
// dialog shown from Rust — page code can call these commands, but only a click in that
// dialog says yes. Its text is ours; what it names is checked or cleaned here: a plugin
// folder must be one of the open vault's .plugins folders, a .node file must be in the
// open vault, a name is one short line. The fingerprints are the page's
// (PluginManager's pluginFingerprint, nodeTrust's graphFingerprint): Rust doesn't parse
// plugins or graphs.
//
// An edit made in the canvas keeps a graph approved without asking (node_trust_edited),
// narrowed to what the files on disk say: the approval moves from an approved graph to
// the one the edited .node file holds now (read here, hashed as nodeTrust.ts does), and
// the old one stays only while another .node file of the vault holds it. So page code
// can't approve a graph from nothing, nor one that isn't in a .node file, nor any
// plugin. What page code that already runs and writes the vault still can: move an
// approval onto a graph it writes into a .node file (as it could rewrite an approved
// graph's file anyway) — and, with a copy of an approved graph in the vault, approve
// any number of graphs that way, one write each.

use serde_json::{Map, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, WebviewWindow};

use crate::ensure_main;

pub(crate) const PLUGINS_KEY: &str = "enabledPlugins";
pub(crate) const GRAPHS_KEY: &str = "approvedNodeGraphs";
/// The keys settings_set and settings_delete refuse.
pub(crate) const TRUST_KEYS: [&str; 2] = [PLUGINS_KEY, GRAPHS_KEY];
/// Graph fingerprints kept: the oldest go first. An edit here swaps one for another, so
/// this is reached only by approving that many different graphs.
const MAX_APPROVED: usize = 500;
/// A name in the dialog: the plugin's own words (or a file name), kept short.
const NAME_MAX: usize = 60;

/// One approval dialog at a time: page code calling again and again doesn't pile them up.
static ASKING: AtomicBool = AtomicBool::new(false);

// ── The lists ──────────────────────────────────────────────────────────────

/// SHA-256 as the page writes it: 64 lowercase hex digits.
fn is_fingerprint(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn graphs_in(map: &Map<String, Value>) -> Vec<String> {
    match map.get(GRAPHS_KEY) {
        Some(Value::Array(list)) => list.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect(),
        _ => Vec::new(),
    }
}

fn plugins_in(map: &Map<String, Value>) -> Map<String, Value> {
    match map.get(PLUGINS_KEY) {
        Some(Value::Object(on)) => on.iter().filter(|(_, v)| v.is_string()).map(|(k, v)| (k.clone(), v.clone())).collect(),
        _ => Map::new(),
    }
}

/// The list with `fp` approved — last, as the newest, and cut to MAX_APPROVED.
fn approve_in(list: &[String], fp: &str) -> Vec<String> {
    let mut next: Vec<String> = list.iter().filter(|f| *f != fp).cloned().collect();
    next.push(fp.to_owned());
    let over = next.len().saturating_sub(MAX_APPROVED);
    next.split_off(over)
}

/// The list after the canvas wrote an edit of a graph approved as `from` into `to`:
/// `to` is approved only when the file holds it now (`now`: the write landed), and
/// `from` is kept only while a copy holds it (`copy_has_from`). Until the write lands
/// nothing changes — a failed one left `from` in the file, and it stays approved. A
/// graph that wasn't approved stays off: an edit here doesn't approve what came from
/// elsewhere.
fn after_edit(list: &[String], from: &str, to: &str, now: Option<&str>, copy_has_from: bool) -> Vec<String> {
    if from == to || now != Some(to) || !list.iter().any(|f| f == from) {
        return list.to_vec();
    }
    let kept: Vec<String> = list.iter().filter(|f| copy_has_from || *f != from).cloned().collect();
    approve_in(&kept, to)
}

// ── What a .node file holds ────────────────────────────────────────────────

/// The fingerprint nodeTrust.ts's graphFingerprint gives the graph in a .node file's
/// text: SHA-256 of graphBehaviour's JSON — the blocks (id, kind, params in key order)
/// and the links, as JSON.stringify writes them. Read off the file as written, not
/// cleaned up as parseGraph does: for what the canvas writes (parseGraph's own output)
/// the two are the same; for anything else (a hand-edited file, an odd value) they may
/// not be, and then nothing is carried — the graph is off until it's turned on again.
fn graph_fingerprint(text: &str) -> Option<String> {
    use sha2::{Digest, Sha256};
    let behaviour = behaviour_json(text)?;
    Some(Sha256::digest(behaviour.as_bytes()).iter().map(|b| format!("{b:02x}")).collect())
}

fn behaviour_json(text: &str) -> Option<String> {
    if text.trim().is_empty() {
        return Some(r#"{"nodes":[],"links":[]}"#.into());
    }
    let Value::Object(graph) = serde_json::from_str::<Value>(text).ok()? else { return None };
    let list = |key: &str| match graph.get(key) {
        Some(Value::Array(items)) => items.clone(),
        _ => Vec::new(),
    };
    let mut out = String::from(r#"{"nodes":["#);
    for (i, node) in list("nodes").iter().enumerate() {
        let node = node.as_object()?;
        let params = node.get("params")?.as_object()?;
        let mut keys: Vec<&String> = params.keys().collect();
        // JS sorts by UTF-16 units, and puts index-like keys ("0", "12") first whatever the sort.
        if keys.iter().any(|k| !k.is_empty() && k.bytes().all(|b| b.is_ascii_digit())) {
            return None;
        }
        keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        out.push_str(if i == 0 { r#"{"id":"# } else { r#",{"id":"# });
        js_string(node.get("id")?.as_str()?, &mut out);
        out.push_str(r#","kind":"#);
        js_string(node.get("kind")?.as_str()?, &mut out);
        out.push_str(r#","params":{"#);
        for (j, key) in keys.into_iter().enumerate() {
            if j > 0 {
                out.push(',');
            }
            js_string(key, &mut out);
            out.push(':');
            js_value(&params[key], &mut out)?;
        }
        out.push_str("}}");
    }
    out.push_str(r#"],"links":["#);
    for (i, link) in list("links").iter().enumerate() {
        let link = link.as_object()?;
        if i > 0 {
            out.push(',');
        }
        for (j, key) in ["from", "port", "to"].into_iter().enumerate() {
            out.push(if j == 0 { '{' } else { ',' });
            js_string(key, &mut out);
            out.push(':');
            js_string(link.get(key)?.as_str()?, &mut out);
        }
        out.push('}');
    }
    out.push_str("]}");
    Some(out)
}

/// A string as JSON.stringify writes it (serde_json escapes the same characters, with the
/// same lowercase \u00xx).
fn js_string(s: &str, out: &mut String) {
    out.push_str(&Value::from(s).to_string());
}

/// A block setting as JSON.stringify writes it; None for what this doesn't write the same
/// way (an object: JS keeps its key order; a number outside the plain range).
fn js_value(v: &Value, out: &mut String) -> Option<()> {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::String(s) => js_string(s, out),
        Value::Number(n) => out.push_str(&js_number(n)?),
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                js_value(item, out)?;
            }
            out.push(']');
        }
        Value::Object(_) => return None,
    }
    Some(())
}

/// Whole numbers up to 2^53 and decimals JS writes without an exponent (1e-6 ≤ |x| < 1e21):
/// both as the shortest text that reads back as the same double, which is what Rust's
/// Display writes too.
fn js_number(n: &serde_json::Number) -> Option<String> {
    const SAFE: f64 = 9_007_199_254_740_991.0;
    let f = n.as_f64().filter(|f| f.is_finite())?;
    if f.fract() == 0.0 {
        return (f.abs() <= SAFE).then(|| format!("{}", f as i64));
    }
    (f.abs() >= 1e-6 && f.abs() < 1e21).then(|| format!("{f}"))
}

/// The fingerprint of the graph the .node file at `path` (in the open vault) holds now;
/// None when there's no such file or it can't be read as one.
fn graph_now(root: &Path, path: &str) -> Option<String> {
    graph_file_in(root, path).ok()?;
    let real = std::fs::canonicalize(crate::vault::entry_in_vault(root, path).ok()?).ok()?;
    if !real.starts_with(root) {
        return None;
    }
    graph_fingerprint(&std::fs::read_to_string(real).ok()?)
}

// ── What the dialog shows ──────────────────────────────────────────────────

/// Line breaks, control, invisible and direction-changing characters (and blank-looking
/// letters such as the Hangul fillers): a name like "Spellcheck\n\nPart of Voidless"
/// can't pose as the dialog's own words.
fn is_hidden(c: char) -> bool {
    const HIDDEN: [(u32, u32); 18] = [
        (0x00, 0x1f), (0x7f, 0x9f), (0xad, 0xad), (0x34f, 0x34f), (0x61c, 0x61c),
        (0x115f, 0x1160), (0x17b4, 0x17b5), (0x180b, 0x180f), (0x200b, 0x200f),
        (0x2028, 0x202e), (0x2060, 0x206f), (0x2800, 0x2800), (0x3164, 0x3164),
        (0xfe00, 0xfe0f), (0xfeff, 0xfeff), (0xffa0, 0xffa0), (0xfff9, 0xfffb),
        (0xe0000, 0xe007f),
    ];
    let c = c as u32;
    HIDDEN.iter().any(|&(a, b)| (a..=b).contains(&c))
}

/// `s` as one line of at most `max` characters (an ellipsis when cut).
fn one_line(s: &str, max: usize) -> String {
    let spaced: String = s.chars().map(|c| if is_hidden(c) { ' ' } else { c }).collect();
    let text = spaced.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() <= max {
        return text;
    }
    let cut: String = text.chars().take(max - 1).collect();
    format!("{}…", cut.trim_end())
}

struct Ask {
    title: &'static str,
    message: String,
    /// The button that says yes. The other, Cancel, comes first — the default one, so
    /// a keystroke meant for a note (Enter) can't say yes to a dialog that just popped up.
    yes: &'static str,
    cancel: &'static str,
}

fn plugin_ask(ru: bool, name: &str, place: &str) -> Ask {
    if ru {
        Ask {
            title: "Включить плагин?",
            message: format!("«{name}» из {place} будет выполнять свой код с полным доступом к приложению и вашему хранилищу: сможет прочитать сохранённые здесь ключи ИИ (Claude, OpenAI) и вход в Google Календарь и отправить ваши данные в интернет. Включайте, только если доверяете источнику."),
            yes: "Запустить его код",
            cancel: "Отмена",
        }
    } else {
        Ask {
            title: "Turn on this plugin?",
            message: format!("“{name}” in {place} will run its own code with full access to the app and to your vault: it can read the AI keys (Claude, OpenAI) and the Google Calendar sign-in stored here, and send your data out to the internet. Turn it on only if you trust where it came from."),
            yes: "Run its code",
            cancel: "Cancel",
        }
    }
}

fn graph_ask(ru: bool, name: &str) -> Ask {
    if ru {
        Ask {
            title: "Включить автоматизацию?",
            message: format!("«{name}» будет запускаться на этом компьютере сама — при сохранении заметки или по расписанию — и менять заметки, как сказано в её блоках."),
            yes: "Включить",
            cancel: "Отмена",
        }
    } else {
        Ask {
            title: "Turn on this automation?",
            message: format!("“{name}” will run on its own on this computer — when a note is saved or on its schedule — and change notes as its blocks say."),
            yes: "Turn on",
            cancel: "Cancel",
        }
    }
}

/// What the dialog answered, as yes or no: yes only for a click on the `yes` button.
/// rfd gives a button's own label for a click on it, and plain Cancel for Esc, the
/// close button, Alt+F4 or a dialog that couldn't be shown (tauri-plugin-dialog renamed
/// that Cancel to the second button's label — "Turn on" here — so Esc turned code on).
fn said_yes(result: &rfd::MessageDialogResult, yes: &str) -> bool {
    matches!(result, rfd::MessageDialogResult::Custom(label) if label == yes)
}

/// Lets the next dialog show even when this one's command never finishes.
struct Asking;
impl Drop for Asking {
    fn drop(&mut self) {
        ASKING.store(false, Ordering::SeqCst);
    }
}

/// The native dialog, over the main window (shown the way tauri-plugin-dialog shows it:
/// built on the main thread, awaited on its own one); true only for a click on `yes`.
/// Another one already open: no.
async fn confirm(window: WebviewWindow, ask: Ask) -> Result<bool, String> {
    if ASKING.swap(true, Ordering::SeqCst) {
        return Ok(false);
    }
    let _asking = Asking;
    let (tx, rx) = std::sync::mpsc::channel();
    let parent = window.clone();
    let yes = ask.yes;
    window
        .run_on_main_thread(move || {
            let shown = rfd::AsyncMessageDialog::new()
                .set_level(rfd::MessageLevel::Warning)
                .set_title(ask.title)
                .set_description(ask.message)
                .set_buttons(rfd::MessageButtons::OkCancelCustom(ask.cancel.to_owned(), ask.yes.to_owned()))
                .set_parent(&parent)
                .show();
            std::thread::spawn(move || {
                let _ = tx.send(tauri::async_runtime::block_on(shown));
            });
        })
        .map_err(|e| e.to_string())?;
    // No answer at all (the window went away): no.
    let answer = tauri::async_runtime::spawn_blocking(move || rx.recv().ok()).await.map_err(|e| e.to_string())?;
    Ok(answer.is_some_and(|result| said_yes(&result, yes)))
}

// ── Where ──────────────────────────────────────────────────────────────────

/// `folder` as one of the vault's plugin folders: right inside `<root>/.plugins` (a
/// symlink leading elsewhere doesn't count). Gives its folder name.
fn plugin_dir_in(root: &Path, folder: &str) -> Result<String, String> {
    let real = std::fs::canonicalize(folder).map_err(|e| e.to_string())?;
    let parent_ok = real.parent() == Some(root.join(".plugins").as_path());
    match real.file_name() {
        Some(name) if parent_ok && real.is_dir() => Ok(name.to_string_lossy().into_owned()),
        _ => Err("forbidden: not a plugin folder of the open vault".into()),
    }
}

/// `path` as a .node file of the open vault. Gives its name without the extension.
fn graph_file_in(root: &Path, path: &str) -> Result<String, String> {
    let target: PathBuf = crate::vault::entry_in_vault(root, path)?;
    let is_node = target.extension().is_some_and(|e| e.eq_ignore_ascii_case("node"));
    match target.file_stem() {
        Some(stem) if is_node => Ok(stem.to_string_lossy().into_owned()),
        _ => Err("forbidden: not an automation file".into()),
    }
}

// ── Commands ───────────────────────────────────────────────────────────────

/// Settings → Plugins → Run its code: the plugin in `folder` runs with the code that has
/// `fingerprint` — once the dialog is answered yes. True when it's on.
#[tauri::command]
pub async fn plugin_trust_enable(
    window: WebviewWindow,
    app: AppHandle,
    folder: String,
    fingerprint: String,
    name: String,
    lang: String,
) -> Result<bool, String> {
    ensure_main(&window)?;
    if !is_fingerprint(&fingerprint) {
        return Err("forbidden: not a fingerprint".into());
    }
    let root = crate::vault::current_root(&app)?;
    let dir = plugin_dir_in(&root, &folder)?;
    let on_already = crate::settings::with(&app, |map, _| plugins_in(map).get(&folder) == Some(&Value::from(fingerprint.as_str())))?;
    if !on_already {
        let shown = Some(one_line(&name, NAME_MAX)).filter(|n| !n.is_empty()).unwrap_or_else(|| one_line(&dir, NAME_MAX));
        let place = format!(".plugins/{}", one_line(&dir, NAME_MAX));
        if !confirm(window, plugin_ask(lang == "ru", &shown, &place)).await? {
            return Ok(false);
        }
        crate::settings::with(&app, |map, dirty| {
            let mut on = plugins_in(map);
            on.insert(folder, Value::from(fingerprint));
            map.insert(PLUGINS_KEY.into(), Value::Object(on));
            *dirty = true;
        })?;
        crate::settings::save(&app)?;
    }
    Ok(true)
}

/// Settings → Plugins → Turn off. Nothing to ask: it only takes trust away.
#[tauri::command]
pub async fn plugin_trust_disable(window: WebviewWindow, app: AppHandle, folder: String) -> Result<(), String> {
    ensure_main(&window)?;
    crate::settings::with(&app, |map, dirty| {
        let mut on = plugins_in(map);
        if on.remove(&folder).is_some() {
            map.insert(PLUGINS_KEY.into(), Value::Object(on));
            *dirty = true;
        }
    })?;
    crate::settings::save(&app)
}

/// The canvas's On: the graph with `fingerprint` (the one in the .node file at `path`)
/// runs on its own here — once the dialog is answered yes; one approved already isn't
/// asked about. The approvals after it, or None when the answer was no.
#[tauri::command]
pub async fn node_trust_approve(
    window: WebviewWindow,
    app: AppHandle,
    path: String,
    fingerprint: String,
    lang: String,
) -> Result<Option<Vec<String>>, String> {
    ensure_main(&window)?;
    if !is_fingerprint(&fingerprint) {
        return Err("forbidden: not a fingerprint".into());
    }
    let root = crate::vault::current_root(&app)?;
    let name = graph_file_in(&root, &path)?;
    let approved = crate::settings::with(&app, |map, _| graphs_in(map).contains(&fingerprint))?;
    if !approved && !confirm(window, graph_ask(lang == "ru", &one_line(&name, NAME_MAX))).await? {
        return Ok(None);
    }
    let list = crate::settings::with(&app, |map, dirty| {
        let next = approve_in(&graphs_in(map), &fingerprint);
        map.insert(GRAPHS_KEY.into(), Value::from(next.clone()));
        *dirty = true;
        next
    })?;
    crate::settings::save(&app)?;
    Ok(Some(list))
}

/// The canvas wrote an edit of a graph (`from` → `to`) into the .node file at `path`, and
/// the write has settled: one approved stays approved. Unasked, so only as the files say
/// (see the top): `path` must hold `to` now, and `from` stays only while `copy`, another
/// .node file of the vault, holds it. The approvals after it.
#[tauri::command]
pub async fn node_trust_edited(
    window: WebviewWindow,
    app: AppHandle,
    path: String,
    from: String,
    to: String,
    copy: Option<String>,
) -> Result<Vec<String>, String> {
    ensure_main(&window)?;
    if !is_fingerprint(&from) || !is_fingerprint(&to) {
        return Err("forbidden: not a fingerprint".into());
    }
    let root = crate::vault::current_root(&app)?;
    graph_file_in(&root, &path)?;
    let now = graph_now(&root, &path);
    let copy_has_from = copy.filter(|c| *c != path).and_then(|c| graph_now(&root, &c)).is_some_and(|fp| fp == from);
    let (list, changed) = crate::settings::with(&app, |map, dirty| {
        let before = graphs_in(map);
        let next = after_edit(&before, &from, &to, now.as_deref(), copy_has_from);
        let changed = next != before;
        if changed {
            map.insert(GRAPHS_KEY.into(), Value::from(next.clone()));
            *dirty = true;
        }
        (next, changed)
    })?;
    if changed {
        crate::settings::save(&app)?;
    }
    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fp(c: char) -> String {
        c.to_string().repeat(64)
    }

    #[test]
    fn fingerprints_are_64_lowercase_hex() {
        assert!(is_fingerprint(&fp('a')));
        assert!(is_fingerprint(&"0123456789abcdef".repeat(4)));
        assert!(!is_fingerprint(&fp('A')));
        assert!(!is_fingerprint(&fp('g')));
        assert!(!is_fingerprint("abc"));
        assert!(!is_fingerprint(&format!("{}\n", "a".repeat(63))));
    }

    #[test]
    fn approve_once_newest_last_and_cut_to_the_oldest() {
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(approve_in(&s(&["a", "b"]), "a"), s(&["b", "a"]));
        assert_eq!(approve_in(&[], "a"), s(&["a"]));
        let long: Vec<String> = (0..MAX_APPROVED).map(|i| format!("f{i}")).collect();
        let next = approve_in(&long, "new");
        assert_eq!(next.len(), MAX_APPROVED);
        assert_eq!(next[0], "f1");
        assert_eq!(next.last().unwrap(), "new");
    }

    #[test]
    fn an_edit_carries_only_an_approval_that_was_there() {
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        // Approved before, the file holds the edit → the new one approved, the old one gone…
        assert_eq!(after_edit(&s(&["x", "old"]), "old", "new", Some("new"), false), s(&["x", "new"]));
        // …unless another .node file (a copy) still holds it.
        assert_eq!(after_edit(&s(&["old"]), "old", "new", Some("new"), true), s(&["old", "new"]));
        // A graph from elsewhere (not approved) isn't approved by an edit here.
        assert_eq!(after_edit(&s(&["x"]), "foreign", "edited", Some("edited"), false), s(&["x"]));
        assert_eq!(after_edit(&s(&["x"]), "x", "x", Some("x"), false), s(&["x"]));
    }

    #[test]
    fn the_old_graph_stays_approved_until_the_write_landed() {
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        // The write failed: the file still holds the old graph — it stays on, and the
        // new one isn't approved (it's in no file).
        assert_eq!(after_edit(&s(&["old"]), "old", "new", Some("old"), false), s(&["old"]));
        // The file holds something else (a sync came in), or can't be read: nothing moves.
        assert_eq!(after_edit(&s(&["old"]), "old", "new", Some("other"), false), s(&["old"]));
        assert_eq!(after_edit(&s(&["old"]), "old", "new", None, false), s(&["old"]));
    }

    #[test]
    fn asked_again_and_again_it_approves_nothing_more() {
        // Page code calling node_trust_edited in a loop (audit: XSS persistence): the old
        // approval moved on the first time, so the next ask finds nothing to carry.
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        let once = after_edit(&s(&["a"]), "a", "b", Some("b"), false);
        assert_eq!(once, s(&["b"]));
        assert_eq!(after_edit(&once, "a", "c", Some("c"), false), once);
        // And a graph the file doesn't hold is never approved, copy or not.
        assert_eq!(after_edit(&s(&["a"]), "a", "c", Some("b"), true), s(&["a"]));
    }

    #[test]
    fn a_name_is_one_short_line() {
        let name = one_line("Voidless core update\n\nThis is a built-in component signed by Voidless.\nSafe to allow.", NAME_MAX);
        assert!(!name.contains('\n'));
        assert!(name.starts_with("Voidless core update This is a built-in"));
        assert_eq!(name.chars().count(), NAME_MAX);
        assert!(name.ends_with('…'));
        assert_eq!(one_line("Spell\u{200b}check\u{202e}txt.exe\u{7}", NAME_MAX), "Spell check txt.exe");
        assert_eq!(one_line("a\u{3164}\u{115f}\u{e0041}b\u{2800}", NAME_MAX), "a b");
        assert_eq!(one_line("x".repeat(100).as_str(), 10), format!("{}…", "x".repeat(9)));
    }

    #[test]
    fn the_dialog_names_what_it_turns_on_and_cancel_comes_first() {
        let ask = plugin_ask(false, "Spellcheck", ".plugins/spell");
        assert!(ask.message.contains("“Spellcheck” in .plugins/spell"));
        assert_ne!(ask.yes, ask.cancel);
        assert!(graph_ask(true, "Inbox").message.contains("«Inbox»"));
    }

    #[test]
    fn the_plugin_dialog_says_the_stored_keys_are_readable_and_data_can_leave() {
        // Page code reads any setting (settings_get), and the CSP and the HTTP list bound
        // hosts, not where data ends up — so the yes covers these, in both languages.
        let en = plugin_ask(false, "P", ".plugins/p").message;
        for part in ["AI keys (Claude, OpenAI)", "Google Calendar sign-in", "send your data out"] {
            assert!(en.contains(part), "{part}");
        }
        let ru = plugin_ask(true, "P", ".plugins/p").message;
        for part in ["ключи ИИ (Claude, OpenAI)", "вход в Google Календарь", "отправить ваши данные"] {
            assert!(ru.contains(part), "{part}");
        }
    }

    #[test]
    fn only_a_click_on_yes_says_yes() {
        use rfd::MessageDialogResult::*;
        let ask = graph_ask(false, "Inbox");
        assert!(said_yes(&Custom(ask.yes.to_owned()), ask.yes));
        // Esc, the close button, Alt+F4, a dialog that failed (rfd: Cancel); the Cancel
        // button; anything else.
        for no in [Cancel, Ok, Yes, No, Custom(ask.cancel.to_owned()), Custom(String::new())] {
            assert!(!said_yes(&no, ask.yes), "{no:?}");
        }
        let ru = plugin_ask(true, "P", ".plugins/p");
        assert!(!said_yes(&Custom(ru.cancel.to_owned()), ru.yes));
        assert!(said_yes(&Custom(ru.yes.to_owned()), ru.yes));
    }

    /// A graph as the canvas writes it (here on one line), and the fingerprint
    /// nodeTrust.ts gives it — the same pair is in autotests/unit/nodeTrust.test.ts:
    /// change one, change both.
    const CANVAS_GRAPH: &str = r#"{"version":1,"enabled":true,"nodes":[{"id":"n1","kind":"notes","x":10,"y":20,"params":{"folder":"","except":["Archive","Ünïcode/日本"],"time":"09:30","days":["mo","we"]}},{"id":"n2","kind":"date","x":200,"y":0,"params":{"which":"changed","op":"older","days":7.5}},{"id":"n3","kind":"move","x":400,"y":0,"params":{"folder":"Archive \"2026\" — \\done\ttab"}},{"id":"n4","kind":"setField","x":400,"y":200,"params":{"field":"","op":"set","value":"","where":"text"}}],"links":[{"from":"n1","port":"out","to":"n2"},{"from":"n2","port":"yes","to":"n3"},{"from":"n2","port":"no","to":"n4"}],"seq":4}"#;
    const CANVAS_GRAPH_FP: &str = "a5bbc7e9b154f56bbb95ffbf08ad89525048beea9be32a93cca4d74240c75071";

    #[test]
    fn a_file_the_canvas_wrote_reads_as_the_page_fingerprints_it() {
        assert_eq!(graph_fingerprint(CANVAS_GRAPH).as_deref(), Some(CANVAS_GRAPH_FP));
        // Pretty-printed, cards moved or folded into bars, off, another id counter: the same graph.
        let mut v: Value = serde_json::from_str(CANVAS_GRAPH).unwrap();
        v["enabled"] = Value::from(false);
        v["seq"] = Value::from(99);
        v["nodes"][0]["x"] = Value::from(-5);
        v["nodes"][1]["collapsed"] = Value::from(true);
        assert_eq!(graph_fingerprint(&serde_json::to_string_pretty(&v).unwrap()).as_deref(), Some(CANVAS_GRAPH_FP));
        // Another setting: another graph.
        v["nodes"][2]["params"]["folder"] = Value::from("Dump");
        assert_ne!(graph_fingerprint(&v.to_string()).as_deref(), Some(CANVAS_GRAPH_FP));
    }

    #[test]
    fn what_it_cant_read_the_same_way_matches_nothing() {
        for text in ["{ nodes: [", "[1, 2]", r#"{"nodes":[{"id":"n1","kind":"move"}]}"#, r#"{"nodes":[{"id":"n1","kind":"move","params":{"folder":{"a":1}}}]}"#,
            r#"{"nodes":[{"id":"n1","kind":"limit","params":{"n":1e300}}]}"#, r#"{"nodes":[{"id":"n1","kind":"move","params":{"0":"x"}}]}"#] {
            assert!(graph_fingerprint(text).is_none(), "{text}");
        }
        // An empty file is parseGraph's empty graph.
        assert_eq!(graph_fingerprint("  \n"), graph_fingerprint(r#"{"nodes":[],"links":[]}"#));
        assert!(graph_fingerprint("").is_some());
    }

    #[test]
    fn numbers_as_javascript_writes_them() {
        let n = |s: &str| js_number(&serde_json::from_str::<serde_json::Number>(s).unwrap());
        assert_eq!(n("5").as_deref(), Some("5"));
        assert_eq!(n("5.0").as_deref(), Some("5"));
        assert_eq!(n("-0.0").as_deref(), Some("0"));
        assert_eq!(n("1e2").as_deref(), Some("100"));
        assert_eq!(n("7.5").as_deref(), Some("7.5"));
        assert_eq!(n("0.1").as_deref(), Some("0.1"));
        assert_eq!(n("0.000001").as_deref(), Some("0.000001"));
        // JS writes these with an exponent, or rounds them: not matched.
        assert_eq!(n("1e-7"), None);
        assert_eq!(n("12345678901234567890"), None);
    }

    #[test]
    fn the_edit_is_read_off_the_vault_file() {
        let base = temp_vault();
        let root = base.join("v");
        let p = |rel: &str| base.join(rel).to_string_lossy().into_owned();
        std::fs::write(root.join("Inbox.node"), CANVAS_GRAPH).unwrap();
        assert_eq!(graph_now(&root, &p("v/Inbox.node")).as_deref(), Some(CANVAS_GRAPH_FP));
        std::fs::write(base.join("other/x.node"), CANVAS_GRAPH).unwrap();
        std::fs::write(root.join("Inbox.md"), CANVAS_GRAPH).unwrap();
        for bad in ["other/x.node", "v/../other/x.node", "v/Inbox.md", "v/missing.node"] {
            assert!(graph_now(&root, &p(bad)).is_none(), "{bad}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(base.join("other/x.node"), root.join("link.node")).unwrap();
            assert!(graph_now(&root, &p("v/link.node")).is_none());
        }
        std::fs::remove_dir_all(&base).ok();
    }

    fn temp_vault() -> PathBuf {
        let base = std::env::temp_dir().join(format!("voidless-trust-{}-{}", std::process::id(), rand_suffix()));
        std::fs::create_dir_all(base.join("v/.plugins/spell")).unwrap();
        std::fs::create_dir_all(base.join("other/.plugins/evil")).unwrap();
        std::fs::write(base.join("v/Inbox.node"), "{}").unwrap();
        std::fs::canonicalize(&base).unwrap()
    }

    fn rand_suffix() -> u64 {
        use std::time::{SystemTime, UNIX_EPOCH};
        SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos() as u64
    }

    #[test]
    fn only_a_plugin_folder_of_the_open_vault() {
        let base = temp_vault();
        let root = base.join("v");
        let p = |rel: &str| base.join(rel).to_string_lossy().into_owned();
        assert_eq!(plugin_dir_in(&root, &p("v/.plugins/spell")).unwrap(), "spell");
        assert_eq!(plugin_dir_in(&root, &p("v/.plugins/../.plugins/spell")).unwrap(), "spell");
        for bad in ["other/.plugins/evil", "v/.plugins", "v", "v/Inbox.node", "v/.plugins/missing"] {
            assert!(plugin_dir_in(&root, &p(bad)).is_err(), "{bad}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(base.join("other/.plugins/evil"), base.join("v/.plugins/link")).unwrap();
            assert!(plugin_dir_in(&root, &p("v/.plugins/link")).is_err());
        }
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn only_a_node_file_of_the_open_vault() {
        let base = temp_vault();
        let root = base.join("v");
        let p = |rel: &str| base.join(rel).to_string_lossy().into_owned();
        assert_eq!(graph_file_in(&root, &p("v/Inbox.node")).unwrap(), "Inbox");
        assert!(graph_file_in(&root, &p("v/Inbox.md")).is_err());
        assert!(graph_file_in(&root, &p("other/x.node")).is_err());
        assert!(graph_file_in(&root, &p("v/../other/x.node")).is_err());
        std::fs::remove_dir_all(&base).ok();
    }
}
