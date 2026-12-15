import { describe, it, expect } from "vitest";
import {
  WHATS_NEW_SEEN_KEY,
  isNewerVersion,
  readAnnounced,
  shouldAnnounce,
  buildWhatsNewContent,
  renderTemplate,
} from "../../alt-text-editor/src/whatsNew";
import { parseWhatsNew } from "../../alt-text-editor/src/whatsNewMarkdown";
import { applyLangSetting } from "../../alt-text-editor/src/i18n";

describe("version order", () => {
  it("compares the date core numerically, not as text", () => {
    expect(isNewerVersion("26.9.5+1", "26.8.31+1")).toBe(true);
    expect(isNewerVersion("26.8.31+1", "26.9.5+1")).toBe(false);
    expect(isNewerVersion("26.12.1+1", "26.9.9+1")).toBe(true);
  });

  it("counts the build number, so a second build of the same day is newer", () => {
    expect(isNewerVersion("26.9.5+2", "26.9.5+1")).toBe(true);
    expect(isNewerVersion("26.9.5+1", "26.9.5+2")).toBe(false);
    expect(isNewerVersion("26.9.5+1", "26.9.5+1")).toBe(false);
  });
});

describe("what's new gating", () => {
  it("shows on a fresh install (nothing announced yet)", () => {
    expect(shouldAnnounce(null, "26.9.5+1")).toBe(true);
  });

  it("stays quiet for the version already announced — the relaunch after an update", () => {
    expect(shouldAnnounce("26.9.5+1", "26.9.5+1")).toBe(false);
  });

  it("speaks up for a newer build", () => {
    expect(shouldAnnounce("26.9.5+1", "26.9.6+1")).toBe(true);
  });

  it("stays quiet for an older build — a dev run reports the unstamped version", () => {
    expect(shouldAnnounce("26.9.5+1", "26.6.21+2")).toBe(false);
  });

  it("does nothing when the version is unknown", () => {
    expect(shouldAnnounce(null, "")).toBe(false);
  });
});

describe("announced record", () => {
  it("reads the current one-version shape", () => {
    expect(readAnnounced("26.9.5+1")).toBe("26.9.5+1");
    expect(readAnnounced(undefined)).toBe(null);
    expect(readAnnounced("")).toBe(null);
  });

  it("takes the newest version out of the legacy per-vault record", () => {
    expect(readAnnounced({ "/a": "26.6.21+2", "/b": "26.9.5+1" })).toBe("26.9.5+1");
    expect(readAnnounced({})).toBe(null);
  });
});

describe("what's new content", () => {
  it("opens with the what's-inside header, the changelog and the support links on top", () => {
    const md = buildWhatsNewContent("26.8.22.1");
    expect(md.startsWith("# What's inside right now")).toBe(true);
    const top = md.split(/\r?\n/).slice(0, 6).join("\n");
    expect(top).toContain("https://github.com/tech-qa-e6r/voidless/releases");
    expect(top).toContain("https://github.com/tech-qa-e6r/voidless/issues");
  });

  it("leaves no unreplaced version placeholder", () => {
    // `{{date}}` and friends are template variables the tour explains, not placeholders.
    expect(buildWhatsNewContent("26.8.22.1")).not.toContain("{{version}}");
  });

  it("keeps the store key it had as a file, so nobody is shown the screen twice", () => {
    expect(WHATS_NEW_SEEN_KEY).toBe("demoFileVersion");
  });
});

describe("template placeholders", () => {
  it("replaces every occurrence of the version", () => {
    expect(renderTemplate("v{{version}} … v{{version}}", "26.8.22.1")).toBe("v26.8.22.1 … v26.8.22.1");
  });
});

describe("the Russian tour", () => {
  const tour = (lang: "en" | "ru") => {
    applyLangSetting(lang, undefined);
    try {
      return parseWhatsNew(buildWhatsNewContent("26.9.28.1"));
    } finally {
      applyLangSetting("en", undefined);
    }
  };

  it("is shown when the interface is in Russian", () => {
    expect(tour("ru")[0].spans.map((s) => s.text).join("")).toBe("Что есть прямо сейчас");
  });

  it("has the same entries as the English one, in the same order", () => {
    const markers = (lang: "en" | "ru") => tour(lang).filter((b) => b.kind === "item").map((b) => b.kind === "item" && b.marker);
    expect(markers("ru")).toEqual(markers("en"));
    expect(markers("en").length).toBeGreaterThan(10);
  });
});
