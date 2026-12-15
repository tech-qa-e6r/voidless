import { describe, it, expect } from "vitest";
import { isWebUrl, normalizeUrl, makeMdLink, parseWebLink, MD_LINK_RE } from "../../alt-text-editor/src/webLinks";

describe("isWebUrl", () => {
  it("a lone http(s)/mailto address", () => {
    expect(isWebUrl("https://voidless.app/guide")).toBe(true);
    expect(isWebUrl("  mailto:a@b.co ")).toBe(true);
  });
  it("not text around it, not other schemes", () => {
    expect(isWebUrl("see https://x.io")).toBe(false);
    expect(isWebUrl("file:///etc/passwd")).toBe(false);
    expect(isWebUrl("voidless.app")).toBe(false);
  });
});

describe("normalizeUrl", () => {
  it("adds https:// to a bare host, mailto: to an address", () => {
    expect(normalizeUrl("voidless.app")).toBe("https://voidless.app");
    expect(normalizeUrl("me@voidless.app")).toBe("mailto:me@voidless.app");
  });
  it("keeps a scheme, trims, empty stays empty", () => {
    expect(normalizeUrl(" http://x.io ")).toBe("http://x.io");
    expect(normalizeUrl("   ")).toBe("");
    expect(normalizeUrl("mailto:me@voidless.app")).toBe("mailto:me@voidless.app");
    expect(normalizeUrl("tel:5551234")).toBe("tel:5551234");
    expect(normalizeUrl("http://localhost:3000/docs")).toBe("http://localhost:3000/docs");
  });
  it("takes a host with a port for a host, not a scheme", () => {
    expect(normalizeUrl("example.com:8080")).toBe("https://example.com:8080");
    expect(normalizeUrl("sub.example.com:8080/x?a=1")).toBe("https://sub.example.com:8080/x?a=1");
  });
  it("this computer's own address gets http://, as an address bar gives it", () => {
    expect(normalizeUrl("localhost:3000/docs")).toBe("http://localhost:3000/docs");
    expect(normalizeUrl("localhost")).toBe("http://localhost");
    expect(normalizeUrl("127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    expect(normalizeUrl("[::1]:5173/")).toBe("http://[::1]:5173/");
    expect(normalizeUrl("localhost.example.com")).toBe("https://localhost.example.com");
    expect(normalizeUrl("https://localhost:3000")).toBe("https://localhost:3000");
  });
  it("encodes what would end the Markdown link: spaces, unpaired brackets", () => {
    expect(normalizeUrl("example.com/my page")).toBe("https://example.com/my%20page");
    expect(normalizeUrl("https://en.wikipedia.org/wiki/Foo_(bar)")).toBe("https://en.wikipedia.org/wiki/Foo_(bar)");
    expect(normalizeUrl("x.io/a(b")).toBe("https://x.io/a%28b");
    expect(normalizeUrl("x.io/a)b(")).toBe("https://x.io/a%29b%28");
    for (const typed of ["example.com/my page", "x.io/a(b", "localhost:3000"]) {
      expect(parseWebLink(makeMdLink("word", normalizeUrl(typed)))).not.toBeNull();
    }
  });
});

describe("MD_LINK_RE", () => {
  const links = (line: string) => [...line.matchAll(MD_LINK_RE)].map((m) => m[0]);
  it("takes a pair of brackets in the address as part of it", () => {
    expect(links("wiki [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) end")).toEqual(["[Foo](https://en.wikipedia.org/wiki/Foo_(bar))"]);
    expect(links("[a](https://x.io) and [b \\] c](https://y.io/a_(b)_c)")).toEqual(["[a](https://x.io)", "[b \\] c](https://y.io/a_(b)_c)"]);
  });
  it("no link where Markdown sees none", () => {
    expect(links("[a](https://x.io/my page)")).toEqual([]);
    expect(links("[a](https://x.io/a(b)")).toEqual([]);
  });
});

describe("makeMdLink / parseWebLink", () => {
  it("round-trips, brackets in the text included", () => {
    const md = makeMdLink("see [this]", "https://x.io/a_(b)");
    expect(md).toBe("[see \\[this\\]](https://x.io/a_(b))");
    expect(parseWebLink(makeMdLink("word", "https://x.io"))).toEqual({ text: "word", url: "https://x.io" });
    expect(parseWebLink(makeMdLink("see [this]", "https://x.io"))).toEqual({ text: "see [this]", url: "https://x.io" });
  });
  it("only web links", () => {
    expect(parseWebLink("[note](other.md)")).toBeNull();
    expect(parseWebLink("not a link")).toBeNull();
  });
});
