import { describe, it, expect } from "vitest";
import { findPageLinks } from "../../alt-text-editor/src/livePreview";

describe("findPageLinks", () => {
  it("finds [[Name]] with its position", () => {
    expect(findPageLinks("see [[Plan]] now")).toEqual([{ index: 4, raw: "[[Plan]]", target: "Plan", label: "Plan" }]);
  });
  it("shows the alias, links to the target", () => {
    expect(findPageLinks("[[Plan|the plan]]")[0]).toMatchObject({ target: "Plan", label: "the plan" });
  });
  it("a folder path shows just the note name", () => {
    expect(findPageLinks("[[Work/Plan]]")[0]).toMatchObject({ target: "Work/Plan", label: "Plan" });
  });
  it("skips image embeds, empty and multi-line brackets", () => {
    expect(findPageLinks("![[pic.png]] [[ ]] [[a\nb]]")).toEqual([]);
  });
  it("several on a line", () => {
    expect(findPageLinks("[[A]] and [[B]]").map((t) => t.target)).toEqual(["A", "B"]);
  });

  it("reads an escaped alias pipe — the form tables use — without the backslash in the name", () => {
    expect(findPageLinks("[[Note\\|Alias]]")[0]).toMatchObject({ target: "Note", label: "Alias" });
  });
});
