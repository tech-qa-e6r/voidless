# Security policy

Please don't report security issues in public issues.

Report privately through GitHub's private vulnerability reporting: the repository's **Security** tab → **Report a vulnerability** ([direct link](https://github.com/tech-qa-e6r/voidless/security/advisories/new)). Add a description, steps to reproduce and the Voidless version (Settings → About).

You'll get a reply as soon as possible. Once a fix is released, you're welcome to publish the details; credit is given in the changelog if you'd like.

Security fixes go into the latest release only; the app updates itself.

## Design and its limits

- **Disk writes:** the webview can't write to disk on its own — every write goes through Rust (`src-tauri/src/vault.rs`), which only accepts paths inside the vault you picked.
- **Vault plugins are trusted code.** A plugin found in a vault stays off until you turn it on in Settings → Plugins. Once on, it runs inside the app with full access to the app and to your vault, including the stored AI keys (Claude, OpenAI) and the Google Calendar sign-in (both kept in plain text in the app's settings file). Turn on only plugins you trust; there is no sandbox between a plugin and the app.
- **Network allowlists limit hosts, not where data goes.** The CSP and the HTTP capability list (see "Critical gotchas" in `alt-text-editor/CLAUDE.md`) decide which hosts the app's page code can reach. They don't stop code running in the app from sending data out: an allowed host accepts anyone's credentials, plugin-http's `proxy` option isn't checked against the list, and links open in your browser for any http(s) address. They guard against mistakes, not against a plugin you turned on.
