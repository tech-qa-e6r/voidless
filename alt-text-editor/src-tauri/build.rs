fn main() {
    // When this binary was built: the updater takes only bundles signed after it
    // (src/update_guard.rs). Re-stamped whenever the build script re-runs — always on a
    // release build, which stamps a new version into tauri.conf.json first.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    println!("cargo:rustc-env=VOIDLESS_BUILD_UNIX={now}");
    tauri_build::build()
}
