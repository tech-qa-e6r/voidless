// An update is taken only forward: a bigger version AND a bundle signed after this
// build was made.
//
// The updater checks the minisign signature of the downloaded bytes, but the version
// it compares comes from latest.json, which nobody signs: whoever can edit a release
// could point it at an older, genuinely signed bundle under a big version number and
// roll everyone back to a build whose holes were fixed since. The signature's trusted
// comment ("timestamp:<unix>\tfile:<name>", written by Tauri's signer) is covered by
// the signature's global part, which the updater verifies with the bytes before it
// installs anything — so its timestamp is what ties the update to "made after me".
// An edited comment fails that check; a stripped or unreadable one is refused here.
//
// Limit: the release you already have (or another made after your build), offered
// again under a bigger number, still passes — that freezes updates, it doesn't roll
// back. Closing that too needs a signed latest.json. And the plugin swaps this
// comparator out when the page calls `check({ allowDowngrades: true })`: src/updater.ts
// never does, so only page code already running in the window could.

use semver::Version;
use tauri_plugin_updater::RemoteRelease;

/// Unix time this binary was built (build.rs).
fn built_at() -> Option<u64> {
    env!("VOIDLESS_BUILD_UNIX").parse().ok()
}

/// The `timestamp:` of a minisign trusted comment; `signature` as latest.json carries
/// it (the .sig file, base64). Read from the line minisign itself verifies — the third
/// (untrusted comment, signature, trusted comment, global signature) — never from the
/// first line that merely looks like one: the untrusted comment on line one isn't
/// signed, so "trusted comment: timestamp:<future>" written there would pass otherwise.
fn signed_at(signature: &str) -> Option<u64> {
    use base64::Engine;
    let text = base64::engine::general_purpose::STANDARD.decode(signature).ok()?;
    let text = String::from_utf8(text).ok()?;
    let comment = text.lines().nth(2)?.strip_prefix("trusted comment: ")?;
    comment.split('\t').find_map(|f| f.strip_prefix("timestamp:"))?.trim().parse().ok()
}

/// The keys the updater looks this platform up by, in its order: `{os}-{arch}-{installer}`,
/// then `{os}-{arch}` (tauri-plugin-updater `get_urls`).
fn targets() -> Vec<String> {
    use tauri::utils::{config::BundleType, platform::bundle_type};
    let Some(base) = tauri_plugin_updater::target() else { return Vec::new() };
    let installer = match bundle_type() {
        Some(BundleType::Deb) => Some("deb"),
        Some(BundleType::Rpm) => Some("rpm"),
        Some(BundleType::AppImage) => Some("appimage"),
        Some(BundleType::Msi) => Some("msi"),
        Some(BundleType::Nsis) => Some("nsis"),
        Some(BundleType::App) => Some("app"),
        _ => None,
    };
    let mut out: Vec<String> = installer.map(|i| format!("{base}-{i}")).into_iter().collect();
    out.push(base);
    out
}

fn accepts(current: &Version, release: &RemoteRelease, targets: &[String], built: Option<u64>) -> bool {
    if release.version <= *current {
        return false;
    }
    // The signature the updater will verify: the first target with both a URL and one.
    let signature = targets.iter().find_map(|t| match (release.download_url(t), release.signature(t)) {
        (Ok(_), Ok(signature)) => Some(signature),
        _ => None,
    });
    match (signature.and_then(|s| signed_at(s)), built) {
        (Some(signed), Some(built)) => signed > built,
        _ => false,
    }
}

/// The updater's version comparator (lib.rs).
pub fn accept(current: Version, release: RemoteRelease) -> bool {
    let ok = accepts(&current, &release, &targets(), built_at());
    if !ok && release.version > current {
        eprintln!("[updater] {} refused: its bundle is not signed after this build", release.version);
    }
    ok
}

#[cfg(test)]
mod tests {
    use super::*;

    // From the published v26.10.28.1 latest.json (public): mac and Windows signatures.
    const MAC_SIG: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTTHFRSWM2SjhObTNkQ1F1cmgzWmVJMVZyVWVwUWw1SEpzbGVwbTJTTFd5eURtTk1TTmlPeFZzSk9CcUlucFVGbTdYenp5anVpSUdtTXdudDFQVjZIZ2wxS041eXgzWVFzPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkzMjA1NjUxCWZpbGU6Vm9pZGxlc3MuYXBwLnRhci5negpMaitYdEVLb3RyeHRmWWVCNUE4UmlwQlFaTmlRT3RRMjh0YWcxRnNPUkxidFNOS2pGczhLRU5vWGtRbWFFWUR0djQrWkRWR0ZqemV5dUMwcFdFMmxCdz09Cg==";
    const WIN_SIG: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTTHFRSWM2SjhObXpkejErV0Irc0pTRXo3LzVvNXFZMjJtOGxBYVpHbXpjYjdTWWRNckF4YmkvNWNwUjJoMjl1UkhvL0N2eWJDTFhVZmwxVkc4OFNOQ3c4aFJ0ZXhaQkE4PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkzMjA1NTk0CWZpbGU6Vm9pZGxlc3NfMjYuMTAuMjgrMV94NjQtc2V0dXAuZXhlCi9RNGttK2ZEcUZyTVAyekJ2cFhNN2JyaFJybm5ScWF0WTF5eTVnZWI5TDRhaHBBWGVmbjA3UEEySk9QSlFiT0ZoN2JQRnVKZmV3a01HQWFZMG9qQUFBPT0K";
    const MAC_SIGNED: u64 = 1793205651;

    fn release(version: &str, platforms: &[(&str, &str)]) -> RemoteRelease {
        let platforms: serde_json::Map<String, serde_json::Value> = platforms
            .iter()
            .map(|(k, sig)| (k.to_string(), serde_json::json!({ "url": "https://example.com/a.tar.gz", "signature": sig })))
            .collect();
        serde_json::from_value(serde_json::json!({ "version": version, "platforms": platforms })).unwrap()
    }

    fn v(s: &str) -> Version {
        Version::parse(s).unwrap()
    }

    #[test]
    fn reads_the_signing_time_from_a_real_signature() {
        assert_eq!(signed_at(MAC_SIG), Some(MAC_SIGNED));
        assert_eq!(signed_at(WIN_SIG), Some(1793205594));
        assert_eq!(signed_at("not base64!"), None);
        assert_eq!(signed_at(""), None);
    }

    #[test]
    fn a_time_planted_in_the_unsigned_comment_is_not_read() {
        use base64::Engine;
        let b64 = base64::engine::general_purpose::STANDARD;
        let real = String::from_utf8(b64.decode(MAC_SIG).unwrap()).unwrap();
        let rest = real.split_once('\n').unwrap().1;
        // Line one is free text minisign doesn't sign: a "trusted comment" there is a lie.
        let forged = format!("trusted comment: timestamp:9999999999\tfile:Voidless.app.tar.gz\n{rest}");
        assert_eq!(signed_at(&b64.encode(forged)), Some(MAC_SIGNED));
        // Without the third line in its place, nothing is read.
        let shifted = format!("untrusted comment: x\n{}", real.lines().skip(2).collect::<Vec<_>>().join("\n"));
        assert_eq!(signed_at(&b64.encode(shifted)), None);
    }

    #[test]
    fn this_build_knows_when_it_was_made() {
        assert!(built_at().is_some_and(|t| t > 1_700_000_000));
    }

    #[test]
    fn takes_only_a_newer_version_signed_after_this_build() {
        let mac = ["darwin-aarch64-app".to_string(), "darwin-aarch64".to_string()];
        let r = release("26.10.28+1", &[("darwin-aarch64", MAC_SIG)]);
        // A real next release, built before it was signed.
        assert!(accepts(&v("26.10.27+3"), &r, &mac, Some(MAC_SIGNED - 600)));
        // Same day, next build: +N is ordered numerically.
        assert!(accepts(&v("26.10.28+0"), &release("26.10.28+10", &[("darwin-aarch64", MAC_SIG)]), &mac, Some(MAC_SIGNED - 1)));
        assert!(accepts(&v("26.10.28+9"), &release("26.10.28+10", &[("darwin-aarch64", MAC_SIG)]), &mac, Some(MAC_SIGNED - 1)));
        assert!(!accepts(&v("26.10.28+10"), &release("26.10.28+9", &[("darwin-aarch64", MAC_SIG)]), &mac, Some(MAC_SIGNED - 1)));
        // Not newer.
        assert!(!accepts(&v("26.10.28+1"), &r, &mac, Some(MAC_SIGNED - 600)));
        assert!(!accepts(&v("26.10.28+2"), &r, &mac, Some(MAC_SIGNED - 600)));
        // Rollback: an old signed bundle relabelled as a big version.
        let relabelled = release("99.0.0", &[("darwin-aarch64", MAC_SIG)]);
        assert!(!accepts(&v("26.10.30+1"), &relabelled, &mac, Some(MAC_SIGNED + 3600)));
        // No signature for this platform, or one without a readable time.
        assert!(!accepts(&v("26.10.27+3"), &release("26.10.28+1", &[("windows-x86_64", WIN_SIG)]), &mac, Some(1)));
        assert!(!accepts(&v("26.10.27+3"), &release("26.10.28+1", &[("darwin-aarch64", "eA==")]), &mac, Some(1)));
        assert!(!accepts(&v("26.10.27+3"), &r, &mac, None));
    }

    #[test]
    fn looks_at_the_signature_the_updater_will_use() {
        let win = ["windows-x86_64-nsis".to_string(), "windows-x86_64".to_string()];
        let both = release("26.10.28+1", &[("windows-x86_64-nsis", WIN_SIG), ("windows-x86_64", "eA==")]);
        assert!(accepts(&v("26.10.27+1"), &both, &win, Some(1793205000)));
        let plain = release("26.10.28+1", &[("windows-x86_64", WIN_SIG)]);
        assert!(accepts(&v("26.10.27+1"), &plain, &win, Some(1793205000)));
    }
}
