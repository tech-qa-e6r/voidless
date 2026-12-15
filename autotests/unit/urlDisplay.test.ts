import { describe, it, expect } from "vitest";
import { shortenUrl } from "../../alt-text-editor/src/urlDisplay";

describe("shortenUrl", () => {
  it('renders a general URL as "domain: last-segment", dropping query/hash', () => {
    expect(shortenUrl("https://www.linkedin.com/in/jane-doe/?skipRedirect=true")).toBe(
      "linkedin.com: jane-doe"
    );
    expect(shortenUrl("https://github.com/anthropics/claude-code")).toBe(
      "github.com: claude-code"
    );
    expect(shortenUrl("https://example.com/foo#frag")).toBe("example.com: foo");
  });

  it("shows just the domain when there is no path", () => {
    expect(shortenUrl("https://news.ycombinator.com")).toBe("news.ycombinator.com");
    expect(shortenUrl("https://example.com/")).toBe("example.com");
  });

  it("special-cases Jira issues and Habr articles", () => {
    expect(shortenUrl("https://jira.mycorp.com/browse/ABC-123")).toBe("Jira: ABC-123");
    expect(shortenUrl("https://habr.com/ru/articles/12345/")).toBe("Habr: 12345");
  });

  it("returns the input unchanged when it is not a valid URL", () => {
    expect(shortenUrl("not a url")).toBe("not a url");
  });

  it("reads a Cyrillic path as written, typed or copied percent-encoded", () => {
    expect(shortenUrl("https://ru.wikipedia.org/wiki/Москва")).toBe("ru.wikipedia.org: Москва");
    expect(shortenUrl("https://ru.wikipedia.org/wiki/%D0%9C%D0%BE%D1%81%D0%BA%D0%B2%D0%B0")).toBe("ru.wikipedia.org: Москва");
    expect(shortenUrl("https://ru.wikipedia.org/wiki/Москва_(река)")).toBe("ru.wikipedia.org: Москва_(река)");
    expect(shortenUrl("https://habr.com/ru/articles/%D0%BF%D1%80%D0%BE/")).toBe("Habr: про");
  });

  it("shows a Unicode host as the note spells it, not as punycode", () => {
    expect(shortenUrl("https://президент.рф/news")).toBe("президент.рф: news");
    expect(shortenUrl("https://www.Кто.рф/")).toBe("кто.рф");
    expect(shortenUrl("https://user@пример.рф:8080/a")).toBe("пример.рф: a");
    // Spelled in punycode in the note — shown so (nothing is decoded that the text doesn't show).
    expect(shortenUrl("https://xn--d1abbgf6aiiy.xn--p1ai/news")).toBe("xn--d1abbgf6aiiy.xn--p1ai: news");
  });

  it("leaves a segment encoded when it doesn't decode or would hide characters", () => {
    expect(shortenUrl("https://example.com/%E0%A4%A")).toBe("example.com: %E0%A4%A");
    expect(shortenUrl("https://example.com/abc%E2%80%AEgpj.exe")).toBe("example.com: abc%E2%80%AEgpj.exe");
    // A line separator, a tag character, a Hangul filler.
    expect(shortenUrl("https://example.com/a%E2%80%A8b")).toBe("example.com: a%E2%80%A8b");
    expect(shortenUrl("https://example.com/a%F3%A0%80%81b")).toBe("example.com: a%F3%A0%80%81b");
    expect(shortenUrl("https://example.com/a%E3%85%A4b")).toBe("example.com: a%E3%85%A4b");
  });

  it("names only the host the link opens", () => {
    // The URL parser reads "\" as "/": this opens evil.com, whatever the text after "@" says.
    expect(new URL("https://evil.com\\@пример.рф/login").hostname).toBe("evil.com");
    expect(shortenUrl("https://evil.com\\@пример.рф/login")).toMatch(/^evil\.com: /);
    // Nor the text after a "\": the host is пример.рф, the rest is its path.
    expect(new URL("https://пример.рф\\.google.com/").pathname).toBe("/.google.com/");
    expect(shortenUrl("https://пример.рф\\.google.com/")).toBe("пример.рф: .google.com");
  });

  it("keeps punycode for a host mixing Latin with Cyrillic or Greek letters", () => {
    expect(shortenUrl("https://аpple.com/login")).toBe("xn--pple-43d.com: login"); // a Cyrillic "а"
    expect(shortenUrl("https://gοogle.com/")).toMatch(/^xn--/); // a Greek "ο"
    // One script a label: as written.
    expect(shortenUrl("https://пример.com/a")).toBe("пример.com: a");
    expect(shortenUrl("https://café.fr/menu")).toBe("café.fr: menu");
  });

  it("keeps punycode for Latin mixed with any other script but the CJK ones", () => {
    expect(shortenUrl("https://gօogle.com/x")).toBe("xn--gogle-lkg.com: x"); // an Armenian "օ"
    expect(shortenUrl("https://ꮪhop.com/")).toMatch(/^xn--/); // a Cherokee "ꮪ"
    // Latin among kana (the length mark "ー" is any script's), Han or Hangul: as written.
    expect(shortenUrl("https://abcテーマ.jp/page")).toBe("abcテーマ.jp: page");
    expect(shortenUrl("https://abc中文.cn/")).toBe("abc中文.cn");
    expect(shortenUrl("https://abc한국.kr/")).toBe("abc한국.kr");
    // One script, not Latin: as written.
    expect(shortenUrl("https://հայ.am/")).toBe("հայ.am");
  });
});
