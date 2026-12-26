import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { resolve } from "path";

// The webview's CSP is the second fence around note content: a note, a drawing or a
// table setting that gets past its own check still must not make the app fetch from
// the web on open (a read receipt), frame a page, or send a form anywhere.
const conf = JSON.parse(readFileSync(resolve(__dirname, "../../alt-text-editor/src-tauri/tauri.conf.json"), "utf-8"));
const csp: string = conf.app.security.csp;
const directives = new Map(
  csp.split(";").map((d) => d.trim()).filter(Boolean).map((d) => {
    const [name, ...sources] = d.split(/\s+/);
    return [name, sources] as const;
  }),
);
const sources = (name: string) => directives.get(name) ?? [];

describe("CSP for rendered content", () => {
  it("images only from the app and the vault (asset:, blob:, data:) — no web host", () => {
    expect(sources("img-src").sort()).toEqual(["'self'", "asset:", "blob:", "data:", "http://asset.localhost"].sort());
  });

  it("no plugins, form submissions or <base>", () => {
    for (const name of ["object-src", "form-action", "base-uri"]) {
      expect(sources(name), name).toEqual(["'none'"]);
    }
  });

  // The PDF reader's fallback, the webview's own viewer, frames the file's bytes as a blob
  // (src/pdf/PdfNativeView.tsx). Nothing else may load in a frame — no web page. (A link
  // clicked inside that PDF takes the whole window in Chromium, which CSP doesn't cover:
  // that's nav_guard.rs.)
  it("frames hold only blob: (a PDF from the vault)", () => {
    expect(sources("frame-src")).toEqual(["blob:"]);
  });

  it("webview requests go to listed hosts only, no wildcards", () => {
    for (const src of sources("connect-src")) {
      expect(src, src).not.toMatch(/\*/);
      expect(src, src).not.toMatch(/^(https?:|wss?:)$/);
    }
  });

  // www.googleapis.com also takes Drive and Cloud Storage uploads: as a bare host it would
  // let page code holding its own token post data out. So Google is listed by path —
  // CSP2 paths, a trailing "/" is a prefix (checked in WKWebView and Chromium).
  it("Google only at the paths the Calendar push calls", () => {
    const allows = (url: string) => sources("connect-src").some((src) => {
      if (!/^https:\/\/[^/]+\//.test(src)) return false;
      const u = new URL(url);
      const s = new URL(src);
      if (u.origin !== s.origin) return false;
      return s.pathname.endsWith("/") ? u.pathname.startsWith(s.pathname) : u.pathname === s.pathname;
    });
    // As googleAuth.ts and googleCalendar.ts build them.
    const fetched = [
      "https://oauth2.googleapis.com/token",
      "https://www.googleapis.com/oauth2/v2/userinfo",
      "https://www.googleapis.com/calendar/v3/calendars",
      "https://www.googleapis.com/calendar/v3/calendars/abc%40group.calendar.google.com/events?maxResults=5",
      "https://www.googleapis.com/calendar/v3/calendars/abc/events/e1",
    ];
    for (const url of fetched) expect(allows(url), url).toBe(true);
    for (const url of [
      "https://www.googleapis.com/upload/drive/v3/files",
      "https://www.googleapis.com/upload/storage/v1/b/bucket/o",
      "https://www.googleapis.com/drive/v3/files",
      "https://oauth2.googleapis.com/revoke",
    ]) expect(allows(url), url).toBe(false);
    expect(sources("connect-src").filter((s) => /googleapis\.com\/?$/.test(s))).toEqual([]);

    // A new Google endpoint in the code → add it here and to the CSP (scope ids aren't fetched).
    const srcDir = resolve(__dirname, "../../alt-text-editor/src");
    const literals = new Set<string>();
    for (const f of readdirSync(srcDir, { recursive: true }) as string[]) {
      if (!/\.tsx?$/.test(f)) continue;
      for (const m of readFileSync(resolve(srcDir, f), "utf-8").matchAll(/https:\/\/[\w.-]*googleapis\.com[^"'`\s]*/g)) {
        if (!m[0].includes("/auth/")) literals.add(m[0]);
      }
    }
    for (const lit of literals) expect(fetched.some((u) => u.startsWith(lit)), lit).toBe(true);
  });

  it("no inline scripts", () => {
    expect(sources("script-src")).not.toContain("'unsafe-inline'");
    expect(sources("default-src")).toEqual(["'self'"]);
  });
});
