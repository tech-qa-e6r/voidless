// The window stays on the app. A link clicked inside a PDF (App.tsx PdfPreview: the
// webview's own viewer in a blob: frame) navigates the whole window in Chromium, so in
// WebView2 a PDF could swap the app for any web page — CSP's frame-src only covers frames.
// Every navigation is checked here: the app's own pages, its blob: frames and about:blank
// go on; a web or mail link opens in the default browser instead; anything else (file:,
// smb:, custom schemes) is dropped.
//
// What is checked differs by engine: wry hands WebKit's every navigation (frames too) to
// this, WebView2's only the window's own (NavigationStarting). New windows never open —
// wry refuses them when no handler is set, and none is.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime, Url};
use tauri_plugin_opener::OpenerExt;

#[derive(Debug, PartialEq)]
pub enum Nav {
    Stay,
    OpenOutside,
    Drop,
}

/// Same scheme, host and port. `Url::origin` won't do: `tauri:` isn't a special scheme,
/// so its origin is opaque and never equal to anything.
fn same_place(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme() && a.host_str() == b.host_str() && a.port_or_known_default() == b.port_or_known_default()
}

/// Where the app's pages are served: `tauri://localhost` on macOS, `http://tauri.localhost`
/// on Windows, and `dev` — the dev server — under `tauri dev`.
fn is_app(url: &Url, dev: Option<&Url>) -> bool {
    ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]
        .iter()
        .filter_map(|s| Url::parse(s).ok())
        .chain(dev.cloned())
        .any(|own| same_place(url, &own))
}

pub fn decide(url: &Url, dev: Option<&Url>) -> Nav {
    match url.scheme() {
        "about" if matches!(url.path(), "blank" | "srcdoc") => Nav::Stay,
        // `blob:tauri://localhost/<uuid>`: made by the app's own page code.
        "blob" => match Url::parse(url.path()) {
            Ok(inner) if is_app(&inner, dev) => Nav::Stay,
            _ => Nav::Drop,
        },
        _ if is_app(url, dev) => Nav::Stay,
        "http" | "https" | "mailto" => Nav::OpenOutside,
        _ => Nav::Drop,
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("nav-guard")
        .on_navigation(|webview, url| {
            let dev = if tauri::is_dev() { webview.config().build.dev_url.clone() } else { None };
            match decide(url, dev.as_ref()) {
                Nav::Stay => true,
                Nav::OpenOutside => {
                    let _ = webview.opener().open_url(url.as_str(), None::<&str>);
                    false
                }
                Nav::Drop => false,
            }
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(s: &str, dev: Option<&str>) -> Nav {
        let dev = dev.map(|d| Url::parse(d).unwrap());
        decide(&Url::parse(s).unwrap(), dev.as_ref())
    }

    #[test]
    fn the_app_and_its_frames_stay() {
        for s in [
            "tauri://localhost",
            "tauri://localhost/index.html#x",
            "http://tauri.localhost/",
            "https://tauri.localhost/x",
            "blob:tauri://localhost/2f1c0d1e-0000-4000-8000-000000000000",
            "blob:http://tauri.localhost/2f1c0d1e-0000-4000-8000-000000000000",
            "about:blank",
            "about:srcdoc",
        ] {
            assert_eq!(at(s, None), Nav::Stay, "{s}");
        }
        assert_eq!(at("http://localhost:1420/", Some("http://localhost:1420")), Nav::Stay);
        assert_eq!(at("blob:http://localhost:1420/abc", Some("http://localhost:1420")), Nav::Stay);
    }

    #[test]
    fn a_link_from_a_pdf_opens_outside() {
        for s in ["https://example.com/", "http://example.com/a?b", "mailto:someone@example.com"] {
            assert_eq!(at(s, None), Nav::OpenOutside, "{s}");
        }
        // Look-alikes of the app's own place are the web.
        for s in [
            "https://tauri.localhost.example.com/",
            "http://tauri.localhost:8080/",
            "tauri://localhost.example.com/",
            "http://localhost:1420/",
        ] {
            assert_ne!(at(s, None), Nav::Stay, "{s}");
        }
        // The dev server counts only under `tauri dev`, and only on its own port.
        assert_eq!(at("http://localhost:1421/", Some("http://localhost:1420")), Nav::OpenOutside);
    }

    #[test]
    fn everything_else_is_dropped() {
        for s in [
            "file:///etc/passwd",
            "file://server/share/x.pdf",
            "smb://server/share",
            "javascript:alert(1)",
            "data:text/html,<p>x</p>",
            "blob:https://example.com/2f1c0d1e",
            "about:config",
            "ms-settings:privacy",
            "ipc://localhost/x",
        ] {
            assert_eq!(at(s, None), Nav::Drop, "{s}");
        }
    }
}
