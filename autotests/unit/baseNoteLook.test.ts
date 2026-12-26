import { describe, it, expect } from "vitest";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BaseView, NoteName, type NoteLook } from "../../alt-text-editor/src/base/BaseView";
import type { BaseRecord } from "../../alt-text-editor/src/base/types";

// A note's colour and icon from the sidebar, shown on the board (cards and table).

describe("NoteName", () => {
  it("puts the icon before the name and the name in the note's colour", () => {
    const html = renderToStaticMarkup(createElement(NoteName, { name: "Plan", look: { color: "#77bb41", icon: "✅" } }));
    expect(html).toBe('<span class="base-note-icon" aria-hidden="true">✅</span><span style="color:#77bb41">Plan</span>');
  });

  it("is the bare name for a note with neither", () => {
    expect(renderToStaticMarkup(createElement(NoteName, { name: "Plan" }))).toBe("<span>Plan</span>");
    expect(renderToStaticMarkup(createElement(NoteName, { name: "Plan", look: {} }))).toBe("<span>Plan</span>");
  });

  it("takes either one alone", () => {
    expect(renderToStaticMarkup(createElement(NoteName, { name: "A", look: { icon: "🏋️" } }))).toBe('<span class="base-note-icon" aria-hidden="true">🏋️</span><span>A</span>');
    expect(renderToStaticMarkup(createElement(NoteName, { name: "A", look: { color: "#ff4013" } }))).toBe('<span style="color:#ff4013">A</span>');
  });
});

describe("BaseView: the sidebar's look on the board", () => {
  const vault = "/v";
  const records: BaseRecord[] = [
    { _path: `${vault}/Trip/Plan.md`, _name: "Plan", _folder: "", WEEK: "1st" },
    { _path: `${vault}/Trip/Workout.md`, _name: "Workout", _folder: "", WEEK: "2nd" },
  ];
  const looks: Record<string, NoteLook> = { [`${vault}/Trip/Plan.md`]: { color: "#77bb41", icon: "✅" } };
  const noop = () => {};
  const render = (view: "table" | "cards", lookOf?: (p: string) => NoteLook | undefined) => {
    const props: ComponentProps<typeof BaseView> = {
      config: { folder: "Trip" }, records, onOpenFile: noop,
      groupBy: "WEEK", onGroupByChange: noop, view, onViewChange: noop,
      filter: "", onFilterChange: noop, sortKey: "", sortDir: "asc", onSortChange: noop,
      folderFilterMode: "include", folderFilter: [], onFolderFilterChange: noop,
      activeFilePath: null, sortBy: "", onSortByChange: noop, sortByDir: "asc", onSortByDirChange: noop,
      cardOrder: [], lookOf,
    };
    return renderToStaticMarkup(createElement(BaseView, props));
  };

  it("a card's title has the note's icon and colour; a note without them is as before", () => {
    const html = render("cards", (p) => looks[p]);
    expect(html).toContain('<div class="base-card-title"><span class="base-note-icon" aria-hidden="true">✅</span><span style="color:#77bb41">Plan</span></div>');
    expect(html).toContain('<div class="base-card-title"><span>Workout</span></div>');
  });

  it("so does the table's name cell", () => {
    const html = render("table", (p) => looks[p]);
    expect(html).toContain('<span class="base-title-cell"><span class="base-note-icon" aria-hidden="true">✅</span><span style="color:#77bb41">Plan</span></span>');
    expect(html).toContain('<span class="base-title-cell"><span>Workout</span></span>');
  });

  it("without lookOf the names are plain", () => {
    const html = render("cards");
    expect(html).not.toContain("base-note-icon");
    expect(html).not.toContain("color:#77bb41");
  });
});
