import { describe, it, expect } from "vitest";
import { RED_RE, HIGHLIGHT_RE, markedSpans, cellInlineMatches } from "../../alt-text-editor/src/livePreview";

const spans = (text: string, re: RegExp, mark = 2) => markedSpans(text, 0, re, () => false, undefined, mark).map((s) => text.slice(s.start, s.end));

describe("===red=== highlight", () => {
  it("is found as one span with its three-= markers", () => {
    expect(spans("a ===hot=== b", RED_RE, 3)).toEqual(["===hot==="]);
    expect(spans("===one=== and ===two===", RED_RE, 3)).toEqual(["===one===", "===two==="]);
  });
  it("needs text that doesn't start or end with a space, like ==yellow==", () => {
    expect(spans("=== x ===", RED_RE, 3)).toEqual([]);
    expect(spans("a === b", RED_RE, 3)).toEqual([]);
  });
  it("leaves ==yellow== to the yellow rule (the editor drops yellow spans inside red ones)", () => {
    expect(spans("a ==sun== b", RED_RE, 3)).toEqual([]);
    expect(spans("a ==sun== b", HIGHLIGHT_RE)).toEqual(["==sun=="]);
  });
  it("renders in a table cell as red, ==x== still yellow", () => {
    const red = cellInlineMatches("===hot===")[0];
    expect(red[13]).toBe("hot");
    expect(red[12]).toBeUndefined();
    const yellow = cellInlineMatches("==sun==")[0];
    expect(yellow[12]).toBe("sun");
  });
});
