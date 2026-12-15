import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { findBareUrls, trimUrlTail, urlOwnedByMarkup } from "../../alt-text-editor/src/livePreview";
import { shortenUrl } from "../../alt-text-editor/src/urlDisplay";

const stateOf = (doc: string) => EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
/** Is the address at `at` one we'd turn into a shortened link? */
const owned = (doc: string, at: number) => urlOwnedByMarkup(stateOf(doc), at);

describe("trimUrlTail", () => {
  it("gives sentence punctuation back to the sentence", () => {
    expect(trimUrlTail("https://a.io/x.")).toBe("https://a.io/x");
    expect(trimUrlTail("https://a.io/x,")).toBe("https://a.io/x");
    expect(trimUrlTail("https://a.io/x?!")).toBe("https://a.io/x");
    expect(trimUrlTail('https://a.io/x"')).toBe("https://a.io/x");
  });

  it("keeps a bracket pair that belongs to the address", () => {
    expect(trimUrlTail("https://ru.wikipedia.org/wiki/Москва_(река)")).toBe("https://ru.wikipedia.org/wiki/Москва_(река)");
  });

  it("drops a closing bracket with no partner (a link inside a parenthesis)", () => {
    expect(trimUrlTail("https://a.io/x)")).toBe("https://a.io/x");
    expect(trimUrlTail("https://a.io/x]")).toBe("https://a.io/x");
  });

  it("leaves an ordinary address alone", () => {
    expect(trimUrlTail("https://a.io/x?q=1&y=2#z")).toBe("https://a.io/x?q=1&y=2#z");
  });

  it("gives closing bold, italic and strike back to the markup (GFM's rule)", () => {
    expect(trimUrlTail("https://a.io/x**")).toBe("https://a.io/x");
    expect(trimUrlTail("https://a.io/x_")).toBe("https://a.io/x");
    expect(trimUrlTail("https://a.io/x*")).toBe("https://a.io/x");
    expect(trimUrlTail("https://a.io/x~~")).toBe("https://a.io/x");
    expect(trimUrlTail("https://a.io/x…")).toBe("https://a.io/x");
    expect(trimUrlTail("https://a.io/snake_case/x")).toBe("https://a.io/snake_case/x");
    expect(trimUrlTail("https://a.io/?q=YQ==")).toBe("https://a.io/?q=YQ==");
  });
});

describe("findBareUrls", () => {
  const urls = (text: string, stops?: number[]) => findBareUrls(text, stops).map((u) => text.slice(u.index, u.index + u.url.length));

  it("finds an address in a sentence, without the sentence's punctuation", () => {
    expect(urls("see https://example.com/a/b, then https://x.io.")).toEqual(["https://example.com/a/b", "https://x.io"]);
  });

  it("stops at the closing marker of a highlight or strike around it", () => {
    const text = "==https://example.org==";
    expect(urls(text, [text.lastIndexOf("==")])).toEqual(["https://example.org"]);
    const struck = "~~old https://example.net/page~~";
    expect(urls(struck, [struck.lastIndexOf("~~")])).toEqual(["https://example.net/page"]);
    // A stop outside the address changes nothing.
    expect(urls("==hi== https://a.io/?q=YQ==", [4])).toEqual(["https://a.io/?q=YQ=="]);
  });

  it("ends at CJK punctuation and where a CJK sentence goes on", () => {
    expect(urls("官网：https://example.com。下一句")).toEqual(["https://example.com"]);
    expect(urls("访问https://example.com获取")).toEqual(["https://example.com"]);
    expect(urls("请看https://example.com/docs了解更多信息，谢谢。")).toEqual(["https://example.com/docs"]);
    expect(urls("公式サイトはhttps://example.com/jaです。次の文")).toEqual(["https://example.com/ja"]);
    expect(urls("링크https://example.kr입니다")).toEqual(["https://example.kr"]);
    expect(urls("见https://a.com（官方）")).toEqual(["https://a.com"]);
  });

  it("keeps CJK and Cyrillic that belong to the address", () => {
    expect(urls("https://zh.wikipedia.org/wiki/北京 是")).toEqual(["https://zh.wikipedia.org/wiki/北京"]);
    expect(urls("https://例子.测试/路径")).toEqual(["https://例子.测试/路径"]);
    expect(urls("https://a.jp/?q=東京")).toEqual(["https://a.jp/?q=東京"]);
    expect(urls("см. https://ru.wikipedia.org/wiki/Москва_(река).")).toEqual(["https://ru.wikipedia.org/wiki/Москва_(река)"]);
    expect(urls("https://президент.рф/news")).toEqual(["https://президент.рф/news"]);
  });

  it("finds an address that follows another with no space between", () => {
    expect(urls("https://a.com。https://b.com")).toEqual(["https://a.com", "https://b.com"]);
    expect(urls("https://a.com获取https://b.com")).toEqual(["https://a.com", "https://b.com"]);
  });
});

describe("urlOwnedByMarkup — what the scan must keep its hands off", () => {
  it("lets a bare address through", () => {
    const doc = "see https://example.com/a/b for more";
    expect(owned(doc, doc.indexOf("https"))).toBe(false);
  });

  it("lets an address with credentials through (the case that was cut in half)", () => {
    const doc = "https://user:pass@example.com/x";
    expect(owned(doc, 0)).toBe(false);
  });

  it("skips a [text](url) destination", () => {
    const doc = "[label](https://example.com/a)";
    expect(owned(doc, doc.indexOf("https"))).toBe(true);
  });

  it("skips an image source", () => {
    const doc = "![alt](https://example.com/a.png)";
    expect(owned(doc, doc.indexOf("https"))).toBe(true);
  });

  it("skips an <autolink>", () => {
    const doc = "<https://example.com/a>";
    expect(owned(doc, doc.indexOf("https"))).toBe(true);
  });

  it("skips an address inside a code span", () => {
    const doc = "run `curl https://example.com/a` now";
    expect(owned(doc, doc.indexOf("https"))).toBe(true);
  });

  it("skips an address inside a fenced block", () => {
    const doc = "```\ncurl https://example.com/a\n```\n";
    expect(owned(doc, doc.indexOf("https"))).toBe(true);
  });
});

describe("shortenUrl still labels what the scan now finds", () => {
  it("shortens an address the markdown tree used to cut short", () => {
    expect(shortenUrl("https://user:pass@example.com/reports")).toBe("example.com: reports");
  });
});
