// Google sign-in (Calendar push) comes back to a loopback server on 127.0.0.1:1827 —
// the redirect URI the page sends to Google (REDIRECT_URI in the page's Google OAuth
// helpers); change both together.
//
// Only the redirect that carries this attempt's random `state` counts. Anything else
// on that port — a page in the user's browser, another program on the machine — gets
// a 404 and the wait goes on: it can neither plant its own code nor end the sign-in
// with `error=`. (PKCE already kept a planted code from turning into a token.) The
// browser opens only once the port is ours, so a program already listening there
// never receives the user's redirect.

use std::time::{Duration, Instant};
use tauri::{AppHandle, Url, WebviewWindow};
use tiny_http::{Header, Method, Response, Server};

use crate::ensure_main;

const ADDR: &str = "127.0.0.1:1827";
/// Time the loopback server waits for Google to hand back the auth code.
const TIMEOUT_SECS: u64 = 180;

#[derive(Debug, PartialEq)]
enum Callback {
    Code(String),
    Denied(String),
    /// Not our redirect: answer 404 and keep waiting.
    Ignore,
}

/// Compare without an early exit, so timing doesn't tell how much of the state matched.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// What one request to the loopback server means for the attempt with `state`.
fn read_callback(method: &Method, url: &str, state: &str) -> Callback {
    if *method != Method::Get || !url.starts_with('/') {
        return Callback::Ignore;
    }
    let Ok(parsed) = Url::parse(&format!("http://127.0.0.1{url}")) else { return Callback::Ignore };
    if parsed.path() != "/" {
        return Callback::Ignore;
    }
    let (mut got_state, mut code, mut error) = (Vec::new(), Vec::new(), Vec::new());
    for (key, value) in parsed.query_pairs() {
        match &*key {
            "state" => got_state.push(value.into_owned()),
            "code" => code.push(value.into_owned()),
            "error" => error.push(value.into_owned()),
            _ => {}
        }
    }
    // One of each at most: a repeated parameter is not something Google sends.
    let [got_state] = got_state.as_slice() else { return Callback::Ignore };
    if !same(got_state, state) {
        return Callback::Ignore;
    }
    match (code.as_slice(), error.as_slice()) {
        ([code], []) if !code.is_empty() => Callback::Code(code.clone()),
        ([], [error]) => Callback::Denied(error.clone()),
        _ => Callback::Ignore,
    }
}

/// The consent URL with this attempt's state. Only Google's own sign-in page is opened.
fn with_state(auth_url: &str, state: &str) -> Result<Url, String> {
    let mut url = Url::parse(auth_url).map_err(|e| e.to_string())?;
    if url.scheme() != "https" || url.host_str() != Some("accounts.google.com") {
        return Err("forbidden: not a Google sign-in URL".into());
    }
    let others: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(k, _)| k != "state")
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    url.query_pairs_mut().clear().extend_pairs(others).append_pair("state", state);
    Ok(url)
}

fn new_state() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn html(body: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    Response::from_string(format!("<html><body>{body}</body></html>"))
        .with_header(Header::from_bytes(&b"Content-Type"[..], &b"text/html; charset=utf-8"[..]).unwrap())
}

/// Bind the loopback port, open `auth_url` (with a fresh state) in the browser, and
/// wait for Google's redirect. Resolves to the authorization code.
#[tauri::command]
pub async fn start_oauth_server(window: WebviewWindow, app: AppHandle, auth_url: String) -> Result<String, String> {
    ensure_main(&window)?;
    let state = new_state()?;
    let url = with_state(&auth_url, &state)?;
    // A dedicated thread for the blocking wait, bounded by a deadline: if the user
    // cancels in the browser the redirect never comes, and the port must not stay
    // bound. The Server is dropped when the closure returns, which frees the port.
    tauri::async_runtime::spawn_blocking(move || {
        let server = Server::http(ADDR).map_err(|e| format!("the sign-in port {ADDR} is busy: {e}"))?;
        {
            use tauri_plugin_opener::OpenerExt;
            app.opener().open_url(url.as_str(), None::<&str>).map_err(|e| e.to_string())?;
        }
        let deadline = Instant::now() + Duration::from_secs(TIMEOUT_SECS);
        loop {
            let timed_out = || "OAuth timed out waiting for authorization".to_string();
            let remaining = deadline.checked_duration_since(Instant::now()).ok_or_else(timed_out)?;
            let Some(request) = server.recv_timeout(remaining).map_err(|e| e.to_string())? else {
                return Err(timed_out());
            };
            match read_callback(request.method(), request.url(), &state) {
                Callback::Code(code) => {
                    let _ = request.respond(html("<h1>Success!</h1><p>You can close this window now.</p>"));
                    return Ok(code);
                }
                // The user denied access (or Google reports an error): say so now
                // instead of waiting out the whole timeout.
                Callback::Denied(error) => {
                    let _ = request.respond(html("<h1>Authorization cancelled</h1><p>You can close this window.</p>"));
                    return Err(format!("OAuth authorization failed: {error}"));
                }
                Callback::Ignore => {
                    let _ = request.respond(Response::from_string("Not found").with_status_code(404));
                }
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: &str = "0f3a";

    #[test]
    fn only_the_redirect_with_our_state_counts() {
        let get = Method::Get;
        assert_eq!(read_callback(&get, "/?state=0f3a&code=4%2F0Ab-x&scope=email", S), Callback::Code("4/0Ab-x".into()));
        assert_eq!(read_callback(&get, "/?code=4%2F0Ab&state=0f3a", S), Callback::Code("4/0Ab".into()));
        assert_eq!(read_callback(&get, "/?error=access_denied&state=0f3a", S), Callback::Denied("access_denied".into()));
        // A code or an error planted without the state, or with a wrong one, is ignored.
        assert_eq!(read_callback(&get, "/?code=evil", S), Callback::Ignore);
        assert_eq!(read_callback(&get, "/?error=x", S), Callback::Ignore);
        assert_eq!(read_callback(&get, "/?code=evil&state=0f3b", S), Callback::Ignore);
        assert_eq!(read_callback(&get, "/?code=evil&state=0f3", S), Callback::Ignore);
        assert_eq!(read_callback(&get, "/?xcode=1&state=0f3a", S), Callback::Ignore);
        // Somewhere else on the port, another method, a repeated or empty parameter.
        assert_eq!(read_callback(&get, "/favicon.ico", S), Callback::Ignore);
        assert_eq!(read_callback(&get, "/cb?code=1&state=0f3a", S), Callback::Ignore);
        assert_eq!(read_callback(&Method::Post, "/?code=1&state=0f3a", S), Callback::Ignore);
        assert_eq!(read_callback(&get, "/?code=1&state=0f3a&state=0f3a", S), Callback::Ignore);
        assert_eq!(read_callback(&get, "/?code=1&code=2&state=0f3a", S), Callback::Ignore);
        assert_eq!(read_callback(&get, "/?code=&state=0f3a", S), Callback::Ignore);
        assert_eq!(read_callback(&get, "/?code=1&error=x&state=0f3a", S), Callback::Ignore);
        assert_eq!(read_callback(&get, "http://evil/?code=1&state=0f3a", S), Callback::Ignore);
    }

    #[test]
    fn the_state_goes_into_googles_url_only() {
        let url = with_state("https://accounts.google.com/o/oauth2/v2/auth?client_id=a&scope=x%20y&state=old", "abc").unwrap();
        let pairs: Vec<(String, String)> = url.query_pairs().map(|(k, v)| (k.into(), v.into())).collect();
        assert_eq!(pairs, [("client_id".into(), "a".into()), ("scope".into(), "x y".into()), ("state".into(), "abc".into())]);
        assert!(with_state("https://evil.example/o/oauth2/v2/auth", "abc").is_err());
        assert!(with_state("http://accounts.google.com/o/oauth2/v2/auth", "abc").is_err());
        assert!(with_state("file:///etc/passwd", "abc").is_err());
    }

    #[test]
    fn states_are_random_and_url_safe() {
        let (a, b) = (new_state().unwrap(), new_state().unwrap());
        assert_ne!(a, b);
        assert_eq!(a.len(), 64);
        assert!(a.bytes().all(|c| c.is_ascii_hexdigit()));
    }
}
