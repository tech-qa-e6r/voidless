import { describe, it, expect } from "vitest";
import {
  isVaultMetaPath, vaultMetaPath, serializeVaultMeta, parseVaultMeta, mergeVaultMeta,
  markVaultMetaKnown, isVaultMetaKnown, withoutTwins,
} from "../../alt-text-editor/src/vaultMeta";

// Colours and icons travel with the vault in _vault-meta.json. With the Drive sync gone,
// the user's own cloud brings in the other computer's file and the watcher takes it in.

describe("vault meta file", () => {
  it("is recognised in watcher paths, Windows backslashes too", () => {
    expect(isVaultMetaPath("/Users/me/Vault", "/Users/me/Vault/_vault-meta.json")).toBe(true);
    expect(isVaultMetaPath("C:\\Users\\me\\Vault", "C:\\Users\\me\\Vault\\_vault-meta.json")).toBe(true);
    expect(isVaultMetaPath("C:\\Users\\me\\Vault", "C:/Users/me/Vault/_vault-meta.json")).toBe(true);
    // Not a note of that name in a folder, the atomic write's temp file, or another vault's.
    expect(isVaultMetaPath("/Users/me/Vault", "/Users/me/Vault/Notes/_vault-meta.json")).toBe(false);
    expect(isVaultMetaPath("/Users/me/Vault", "/Users/me/Vault/_vault-meta.json.tmp")).toBe(false);
    expect(isVaultMetaPath("/Users/me/Vault", "/Users/me/Vault2/_vault-meta.json")).toBe(false);
    expect(vaultMetaPath("C:\\V")).toBe("C:/V/_vault-meta.json");
  });

  it("outline icons go apart from the emoji, where an older version doesn't read them", () => {
    const icons = { "/v/a.md": "🔥", "/v/b.md": "lucide:star#c47e71" };
    const text = serializeVaultMeta("/v", {}, icons);
    expect(JSON.parse(text)).toEqual({ colors: {}, icons: { "a.md": "🔥" }, lineIcons: { "b.md": "lucide:star#c47e71" } });
    expect(parseVaultMeta("/v", text)).toEqual({ colors: {}, icons });
    // As a build between the two wrote them.
    expect(parseVaultMeta("/v", '{"icons":{"b.md":"lucide:star"}}').icons).toEqual({ "/v/b.md": "lucide:star" });
  });

  it("round-trips this vault's entries by relative path, other vaults' stay out", () => {
    const text = serializeVaultMeta(
      "/v",
      { "/v/Work": "#e06c75", "/other/X": "#000000", "C:\\nope": "#111111" },
      { "/v/Work/a.md": "🔥" },
    );
    expect(JSON.parse(text)).toEqual({ colors: { Work: "#e06c75" }, icons: { "Work/a.md": "🔥" } });
    expect(parseVaultMeta("/v", text)).toEqual({ colors: { "/v/Work": "#e06c75" }, icons: { "/v/Work/a.md": "🔥" } });
    // Read under a Windows root: keyed as the file tree keys it — the root as the app
    // holds it, then "/" (App.tsx: `${dirPath}/${entry.name}`), so the sidebar finds it.
    expect(parseVaultMeta("C:\\v", text).colors).toEqual({ "C:\\v/Work": "#e06c75" });
    expect(parseVaultMeta("C:\\Users\\me\\Vault", JSON.stringify({ colors: { "Work/Sub": "#111111" }, icons: {} })).colors)
      .toEqual({ "C:\\Users\\me\\Vault/Work/Sub": "#111111" });
  });

  it("on Windows: a colour picked there reaches the file, and the file's reaches the tree's key", () => {
    const root = "C:\\Users\\me\\Vault";
    // Picked in the sidebar on Windows: written with "/" for the mac.
    expect(JSON.parse(serializeVaultMeta(root, { [`${root}/Work`]: "#e06c75" }, {})).colors).toEqual({ Work: "#e06c75" });
    // The mac's file over a store an older build left with a "C:/…" twin: the twin goes,
    // the tree's key takes the file's colour, and the next write carries it.
    const stored = { colors: { [`${root}/Work`]: "#000000", "C:/Users/me/Vault/Work": "#000000" }, icons: {} };
    const merged = mergeVaultMeta(stored, parseVaultMeta(root, JSON.stringify({ colors: { Work: "#e06c75" }, icons: {} })))!;
    expect(merged.colors).toEqual({ [`${root}/Work`]: "#e06c75" });
    // A colour changed on Windows wins over a stale twin when the file is written.
    const stale = { [`${root}/Work`]: "#98c379", "C:/Users/me/Vault/Work": "#e06c75" };
    expect(JSON.parse(serializeVaultMeta(root, stale, {})).colors).toEqual({ Work: "#98c379" });
  });

  it("an old \"/\"-only twin goes, and that alone counts as a change", () => {
    expect(withoutTwins({ "C:\\v/A": "1", "C:/v/A": "2", "C:/v/B": "3", "/mac/A": "4" })).toEqual({ "C:\\v/A": "1", "C:/v/B": "3", "/mac/A": "4" });
    const stored = { colors: { "C:\\v/A": "#111111", "C:/v/A": "#111111" }, icons: {} };
    expect(mergeVaultMeta(stored, { colors: {}, icons: {} })).toEqual({ colors: { "C:\\v/A": "#111111" }, icons: {} });
    expect(mergeVaultMeta({ colors: { "C:\\v/A": "#111111" }, icons: {} }, { colors: {}, icons: {} })).toBeNull();
  });

  it("a broken or odd file gives nothing (a cloud client halfway through writing it)", () => {
    const empty = { colors: {}, icons: {} };
    expect(parseVaultMeta("/v", '{"colors": {"Wo')).toEqual(empty);
    expect(parseVaultMeta("/v", "null")).toEqual(empty);
    expect(parseVaultMeta("/v", "[1,2]")).toEqual(empty);
    expect(parseVaultMeta("/v", '{"colors": ["#fff"], "icons": {"a.md": 5, "b.md": "⭐"}}'))
      .toEqual({ colors: {}, icons: { "/v/b.md": "⭐" } });
  });

  it("merges the other computer's file over the stored maps; nothing new → null", () => {
    const stored = { colors: { "/v/A": "#111111", "/w/B": "#222222" }, icons: { "/v/n.md": "📌" } };
    const file = parseVaultMeta("/v", JSON.stringify({ colors: { A: "#333333", C: "#444444" }, icons: {} }));
    expect(mergeVaultMeta(stored, file)).toEqual({
      colors: { "/v/A": "#333333", "/w/B": "#222222", "/v/C": "#444444" },
      icons: { "/v/n.md": "📌" },
    });
    // The echo of our own write: the store already has all of it.
    const own = parseVaultMeta("/v", serializeVaultMeta("/v", stored.colors, stored.icons));
    expect(mergeVaultMeta(stored, own)).toBeNull();
  });

  it("skips the text this app last wrote or took in, per vault", () => {
    const older = serializeVaultMeta("/v", { "/v/A": "#111111" }, {});
    const newer = serializeVaultMeta("/v", {}, {}); // the colour was just removed
    markVaultMetaKnown("/v", older);
    // The removal's write is still on its way: the watcher reads the older own text and
    // must not take it, or the removed colour would come back.
    expect(isVaultMetaKnown("/v", older)).toBe(true);
    markVaultMetaKnown("/v", newer);
    expect(isVaultMetaKnown("/v", newer)).toBe(true);
    expect(isVaultMetaKnown("/v", older)).toBe(false);
    // The same text in another vault is that vault's business; "\" and "/" roots are one vault.
    expect(isVaultMetaKnown("/w", newer)).toBe(false);
    markVaultMetaKnown("C:\\x", older);
    expect(isVaultMetaKnown("C:/x", older)).toBe(true);
  });
});
