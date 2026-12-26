import { describe, it, expect, vi } from "vitest";
import {
  EMBED_RE,
  parseEmbed,
  serializeEmbed,
  resolveVaultImage,
  imageMime,
  unembeddableName,
} from "../../alt-text-editor/src/vaultImages";

const matchAll = (text: string) => Array.from(text.matchAll(new RegExp(EMBED_RE)));

describe("EMBED_RE", () => {
  it("matches a bare embed", () => {
    const m = matchAll("text ![[shot.png]] tail");
    expect(m).toHaveLength(1);
    expect(m[0][1]).toBe("shot.png");
    expect(m[0][2]).toBeUndefined();
  });

  it("captures the width hint", () => {
    const m = matchAll("![[shot.png|400]]");
    expect(m[0][1]).toBe("shot.png");
    expect(m[0][2]).toBe("400");
  });

  it("matches several embeds on one line", () => {
    expect(matchAll("![[a.png]] ![[b.png]]")).toHaveLength(2);
  });

  it("does not match a plain wiki link", () => {
    expect(matchAll("[[note]]")).toHaveLength(0);
  });

  it("does not span across lines", () => {
    expect(matchAll("![[a\nb]]")).toHaveLength(0);
  });

  it("takes Obsidian's width x height by its width", () => {
    const m = matchAll("![[shot.png|300x200]]");
    expect(m).toHaveLength(1);
    expect(m[0][1]).toBe("shot.png");
    expect(m[0][2]).toBe("300");
    expect(m[0][0]).toBe("![[shot.png|300x200]]");
  });
});

describe("unembeddableName", () => {
  // A picture dragged into a note is embedded unless this says no (App's linkDropped):
  // it must refuse exactly the names EMBED_RE can't take whole.
  it("refuses only what ends ![[…]] early", () => {
    for (const n of ["Issue #42.png", "x^2.png", "C# tips.png", "shot.png", "Фото 1.jpg"]) {
      expect(unembeddableName(n)).toBe(false);
      const m = matchAll(`![[${n}]]`);
      expect(m).toHaveLength(1);
      expect(m[0][0]).toBe(`![[${n}]]`);
      expect(m[0][1]).toBe(n);
    }
    for (const n of ["Plan [v2].png", "a]b.png", "a|b.png"]) {
      expect(unembeddableName(n)).toBe(true);
      expect(matchAll(`![[${n}]]`).find((x) => x[1] === n)).toBeUndefined();
    }
  });

  it("a name with # or ^ finds its picture by the whole name", () => {
    const paths = ["/v/_files/Issue #42.png", "/v/_files/x^2.png", "/v/_files/Issue .png"];
    expect(resolveVaultImage(paths, "Issue #42.png", "/v/Note.md")).toBe("/v/_files/Issue #42.png");
    expect(resolveVaultImage(paths, "x^2.png", "/v/Note.md")).toBe("/v/_files/x^2.png");
  });
});

describe("parseEmbed", () => {
  it("splits name and width", () => {
    expect(parseEmbed("shot.png|400")).toEqual({ name: "shot.png", width: 400 });
  });

  it("returns a null width when absent", () => {
    expect(parseEmbed("shot.png")).toEqual({ name: "shot.png", width: null });
  });

  it("keeps a non-numeric suffix as part of the name", () => {
    expect(parseEmbed("shot|thumb.png")).toEqual({ name: "shot|thumb.png", width: null });
  });

  it("tolerates surrounding whitespace", () => {
    expect(parseEmbed("  shot.png | 300 ")).toEqual({ name: "shot.png", width: 300 });
  });

  it("rejects an empty embed", () => {
    expect(parseEmbed("")).toBeNull();
    expect(parseEmbed("   ")).toBeNull();
    expect(parseEmbed("|400")).toBeNull();
  });
});

describe("serializeEmbed", () => {
  it("round-trips through parseEmbed", () => {
    for (const [name, width] of [["shot.png", null], ["a b.png", 400]] as [string, number | null][]) {
      expect(parseEmbed(serializeEmbed(name, width).slice(3, -2))).toEqual({ name, width });
    }
  });
});

describe("resolveVaultImage", () => {
  const paths = [
    "/v/_files/shot.png",
    "/v/proj/_img/shot.png",
    "/v/proj/diagram.png",
    "/v/other/уник.png",
  ];

  it("resolves a unique basename from anywhere", () => {
    expect(resolveVaultImage(paths, "diagram.png", "/v/deep/note.md")).toBe("/v/proj/diagram.png");
  });

  it("prefers the copy sitting next to the note on a name clash", () => {
    expect(resolveVaultImage(paths, "shot.png", "/v/proj/_img/note.md")).toBe("/v/proj/_img/shot.png");
    expect(resolveVaultImage(paths, "shot.png", "/v/_files/note.md")).toBe("/v/_files/shot.png");
  });

  it("falls back to the first match when nothing is adjacent", () => {
    expect(resolveVaultImage(paths, "shot.png", "/v/elsewhere/note.md")).toBe("/v/_files/shot.png");
  });

  it("disambiguates via a path suffix", () => {
    expect(resolveVaultImage(paths, "_img/shot.png", "/v/note.md")).toBe("/v/proj/_img/shot.png");
  });

  it("handles non-ascii names", () => {
    expect(resolveVaultImage(paths, "уник.png", null)).toBe("/v/other/уник.png");
  });

  it("returns undefined for a missing file", () => {
    expect(resolveVaultImage(paths, "nope.png", "/v/note.md")).toBeUndefined();
    expect(resolveVaultImage(paths, "", "/v/note.md")).toBeUndefined();
  });

  it("normalises windows separators in the index", () => {
    expect(resolveVaultImage(["C:\\v\\_files\\shot.png"], "shot.png", null)).toBe("C:\\v\\_files\\shot.png");
  });

  it("finds a name spelled in another case, as Obsidian and both disks do", () => {
    expect(resolveVaultImage(["/v/_files/Shot.PNG"], "shot.png", null)).toBe("/v/_files/Shot.PNG");
    expect(resolveVaultImage(["/v/Proj/_img/Shot.png"], "proj/_img/shot.png", null)).toBe("/v/Proj/_img/Shot.png");
  });

  it("finds a decomposed (NFD) file name from a composed (NFC) embed, and back", () => {
    const nfd = "/v/_files/Схема й.png".normalize("NFD");
    expect(resolveVaultImage([nfd], "Схема й.png".normalize("NFC"), null)).toBe(nfd);
    const nfc = "/v/_files/Схема й.png".normalize("NFC");
    expect(resolveVaultImage([nfc], "Схема й.png".normalize("NFD"), null)).toBe(nfc);
  });

  it("prefers the exact spelling over a case-folded one", () => {
    expect(resolveVaultImage(["/v/a/Shot.png", "/v/b/shot.png"], "shot.png", "/v/a/note.md")).toBe("/v/b/shot.png");
  });

  it("keeps preferring the copy next to the note among case-folded matches", () => {
    expect(resolveVaultImage(["/v/a/SHOT.png", "/v/b/Shot.png"], "shot.png", "/v/b/note.md")).toBe("/v/b/Shot.png");
  });

  it("doesn't fold every picture's name again for a note's transclusion (no extension)", () => {
    // Resolved on every keystroke and caret move, for each ![[…]] in the note.
    const pictures = Array.from({ length: 200 }, (_, i) => `/v/_files/Shot ${i}.png`);
    const normalize = vi.spyOn(String.prototype, "normalize");
    try {
      expect(resolveVaultImage(pictures, "Meeting notes", "/v/note.md")).toBeUndefined();
      expect(resolveVaultImage(pictures, "Work/Meeting notes", "/v/note.md")).toBeUndefined();
      expect(normalize).not.toHaveBeenCalled();
      // A picture's name still matches in another case.
      expect(resolveVaultImage(pictures, "shot 7.PNG", "/v/note.md")).toBe("/v/_files/Shot 7.png");
    } finally { normalize.mockRestore(); }
  });
});

describe("imageMime", () => {
  it("gives an SVG its real type: a blob typed image/svg never decodes", () => {
    expect(imageMime("/v/_files/diagram.svg")).toBe("image/svg+xml");
    expect(imageMime("C:\\v\\_files\\Diagram.SVG")).toBe("image/svg+xml");
  });

  it("maps jpg to jpeg and keeps the other raster types", () => {
    expect(imageMime("/v/a.jpg")).toBe("image/jpeg");
    expect(imageMime("/v/a.JPEG")).toBe("image/jpeg");
    expect(imageMime("/v/a.png")).toBe("image/png");
    expect(imageMime("/v/a.webp")).toBe("image/webp");
    expect(imageMime("/v/a.gif")).toBe("image/gif");
  });

  it("reads the extension of the file, not of a folder", () => {
    expect(imageMime("/v/my.pics/shot")).toBe("image/png");
    expect(imageMime("C:\\me.name\\shot.svg")).toBe("image/svg+xml");
  });
});
