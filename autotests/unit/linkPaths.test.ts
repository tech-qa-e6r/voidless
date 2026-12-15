import { describe, it, expect } from "vitest";
import {
  normalizePath,
  computeRelativePath,
  isExternalTarget,
  remapTarget,
  rewriteRelativeLinks,
  type MoveContext,
} from "../../alt-text-editor/src/linkPaths";

// Moving a note one level deeper: /vault/note.md -> /vault/sub/note.md
const fileMove = (from: string, to: string): MoveContext => ({
  oldDir: from.slice(0, from.lastIndexOf("/")),
  newDir: to.slice(0, to.lastIndexOf("/")),
  oldRoot: from,
  newRoot: to,
});

const folderMove = (oldRoot: string, newRoot: string, oldDir: string): MoveContext => ({
  oldDir,
  newDir: newRoot + oldDir.slice(oldRoot.length),
  oldRoot,
  newRoot,
});

describe("normalizePath", () => {
  it("collapses . and ..", () => {
    expect(normalizePath("/v/a/../_files/x.png")).toBe("/v/_files/x.png");
    expect(normalizePath("/v/./a/b")).toBe("/v/a/b");
  });
  it("keeps leading .. that escape the root", () => {
    expect(normalizePath("../../x.png")).toBe("../../x.png");
  });
  it("normalises backslashes", () => {
    expect(normalizePath("C:\\v\\a\\..\\b")).toBe("C:/v/b");
  });
});

describe("computeRelativePath", () => {
  it("walks up and back down", () => {
    expect(computeRelativePath("/v/a/b", "/v/_files/x.png")).toBe("../../_files/x.png");
  });
  it("stays flat inside the same dir", () => {
    expect(computeRelativePath("/v", "/v/_files/x.png")).toBe("_files/x.png");
  });
});

describe("isExternalTarget", () => {
  it.each([
    "http://example.com/x.png",
    "https://example.com/x.png",
    "mailto:a@b.c",
    "data:image/png;base64,AAA",
    "/absolute/x.png",
    "//cdn/x.png",
    "#anchor",
    "C:/Users/me/x.png",
  ])("leaves %s alone", (t) => expect(isExternalTarget(t)).toBe(true));

  it.each(["_files/x.png", "../_files/x.png", "./x.png", "sub/x.png"])(
    "treats %s as relative",
    (t) => expect(isExternalTarget(t)).toBe(false),
  );
});

describe("remapTarget — file move", () => {
  const ctx = fileMove("/v/note.md", "/v/sub/note.md");

  it("re-points a sibling attachment", () => {
    expect(remapTarget("_files/x.png", ctx)).toBe("../_files/x.png");
  });
  it("re-points an already-relative attachment", () => {
    const up = fileMove("/v/a/note.md", "/v/note.md");
    expect(remapTarget("../_files/x.png", up)).toBe("_files/x.png");
  });
  it("keeps external targets byte-for-byte", () => {
    expect(remapTarget("https://x.dev/a.png", ctx)).toBe("https://x.dev/a.png");
  });
  it("preserves a markdown title suffix", () => {
    expect(remapTarget('_files/x.png "Screenshot"', ctx)).toBe('../_files/x.png "Screenshot"');
  });
  it("re-encodes only when the source was encoded", () => {
    expect(remapTarget("_files/my%20shot.png", ctx)).toBe("../_files/my%20shot.png");
    expect(remapTarget("_files/my shot.png", ctx)).toBe("../_files/my shot.png");
  });
});

describe("remapTarget — folder move", () => {
  // /v/proj (containing note.md and _img/) dragged into /v/archive
  const ctx = folderMove("/v/proj", "/v/archive/proj", "/v/proj");

  it("keeps links that travelled with the folder pointing inside it", () => {
    expect(remapTarget("_img/x.png", ctx)).toBe("_img/x.png");
  });
  it("re-points links to attachments left behind outside the folder", () => {
    expect(remapTarget("../_files/x.png", ctx)).toBe("../../_files/x.png");
  });
  it("handles a nested note inside the moved folder", () => {
    const nested = folderMove("/v/proj", "/v/archive/proj", "/v/proj/deep");
    expect(remapTarget("../_img/x.png", nested)).toBe("../_img/x.png");
    expect(remapTarget("../../_files/x.png", nested)).toBe("../../../_files/x.png");
  });
});

describe("rewriteRelativeLinks", () => {
  const ctx = fileMove("/v/note.md", "/v/sub/note.md");

  it("rewrites images and links, leaves external ones", () => {
    const src = [
      "# Title",
      "![](_files/shot.png)",
      "![alt|300](_files/wide.png)",
      "[doc](other/readme.md)",
      "[web](https://example.com)",
    ].join("\n");
    expect(rewriteRelativeLinks(src, ctx)).toBe([
      "# Title",
      "![](../_files/shot.png)",
      "![alt|300](../_files/wide.png)",
      "[doc](../other/readme.md)",
      "[web](https://example.com)",
    ].join("\n"));
  });

  it("supports the <...> form for paths with spaces", () => {
    expect(rewriteRelativeLinks("![](<_files/my shot.png>)", ctx))
      .toBe("![](<../_files/my shot.png>)");
  });

  it("rewrites reference definitions", () => {
    expect(rewriteRelativeLinks('[ref]: _files/x.png "Title"', ctx))
      .toBe('[ref]: ../_files/x.png "Title"');
  });

  it("never touches fenced code blocks", () => {
    const src = [
      "![](_files/a.png)",
      "```md",
      "![](_files/example.png)",
      "```",
      "![](_files/b.png)",
    ].join("\n");
    expect(rewriteRelativeLinks(src, ctx)).toBe([
      "![](../_files/a.png)",
      "```md",
      "![](_files/example.png)",
      "```",
      "![](../_files/b.png)",
    ].join("\n"));
  });

  it("leaves an excalidraw payload byte-for-byte", () => {
    const src = ["```excalidraw", '{"elements":[],"files":{"a":"_files/x.png"}}', "```"].join("\n");
    expect(rewriteRelativeLinks(src, ctx)).toBe(src);
  });

  it("is a no-op when the note did not actually move", () => {
    const same = fileMove("/v/note.md", "/v/note.md");
    const src = "![](_files/shot.png)";
    expect(rewriteRelativeLinks(src, same)).toBe(src);
  });

  it("preserves CRLF-free content untouched when there are no links", () => {
    const src = "just text\n\nmore text";
    expect(rewriteRelativeLinks(src, ctx)).toBe(src);
  });

  it("CRLF (a Windows note the app never saved): a fence still closes, the links after it follow", () => {
    const deeper = fileMove("/v/A/note.md", "/v/B/C/note.md");
    const fence = "`".repeat(3);
    const src = [`${fence}js`, "![](img/in-code.png)", fence, "![](img/a.png)", ""].join("\r\n");
    expect(rewriteRelativeLinks(src, deeper)).toBe(
      [`${fence}js`, "![](img/in-code.png)", fence, "![](../../A/img/a.png)", ""].join("\r\n"),
    );
  });
});
