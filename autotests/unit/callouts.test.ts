import { describe, it, expect } from "vitest";
import { Text } from "@codemirror/state";
import {
  findCallouts, headMarkLength, planCalloutInsert, planCalloutRemove, changeKeepsCallouts, calloutCaretTarget,
  planCalloutExit, emptyCalloutAt, planCalloutDelete, calloutMet,
} from "../../alt-text-editor/src/callouts";

const doc = (lines: string[]) => Text.of(lines);
const find = (lines: string[]) => findCallouts((n) => lines[n - 1], lines.length);
const apply = (d: Text, changes: { from: number; to?: number; insert?: string }[]) => {
  let out = d.toString();
  for (const c of [...changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + (c.insert ?? "") + out.slice(c.to ?? c.from);
  return out;
};

const NOTE = ["before", "<!-- callout #4c8dff --> Title", "- [ ] task", "text", "<!-- /callout -->", "after"];

describe("findCallouts", () => {
  it("a head line, then the first foot line after it, with the colour", () => {
    expect(find(NOTE)).toEqual([{ head: 2, foot: 5, color: "#4c8dff" }]);
  });

  it("one left open isn't a callout; marks in a code block are code", () => {
    expect(find(["<!-- callout #4c8dff -->", "text"])).toEqual([]);
    expect(find(["```", "<!-- callout #4c8dff -->", "<!-- /callout -->", "```"])).toEqual([]);
  });

  it("a code block inside is part of the callout", () => {
    expect(find(["<!-- callout #e5534b -->", "```js", "x", "```", "<!-- /callout -->"])).toEqual([{ head: 1, foot: 5, color: "#e5534b" }]);
  });

  it("the title starts after the mark and its space", () => {
    expect(headMarkLength("<!-- callout #4c8dff --> Title")).toBe(25);
    expect(headMarkLength("<!-- callout #4c8dff -->")).toBe(24);
  });
});

describe("planCalloutInsert", () => {
  it("on an empty line: an empty callout, the caret inside", () => {
    const d = doc(["a", ""]);
    const p = planCalloutInsert(d, 2, 2, "#4c8dff");
    expect(apply(d, p.changes)).toBe("a\n<!-- callout #4c8dff --> \n\n<!-- /callout -->");
    expect(p.caret).toBe("a\n<!-- callout #4c8dff --> \n".length);
  });

  it("round lines that hold text: they go in as they are", () => {
    const d = doc(["one", "two", "three"]);
    expect(apply(d, planCalloutInsert(d, 1, 2, "#4caf50").changes)).toBe("<!-- callout #4caf50 --> \none\ntwo\n<!-- /callout -->\nthree");
  });
});

describe("calloutMet — callouts don't nest", () => {
  const callouts = find(NOTE); // head 2, foot 5
  it("lines inside a callout, on its marks or round it meet it", () => {
    for (const [first, last] of [[3, 3], [4, 4], [2, 2], [5, 5], [1, 2], [5, 6], [1, 6]]) {
      expect(calloutMet(callouts, first, last)).toEqual({ head: 2, foot: 5, color: "#4c8dff" });
    }
  });
  it("lines above or below it don't", () => {
    expect(calloutMet(callouts, 1, 1)).toBeNull();
    expect(calloutMet(callouts, 6, 6)).toBeNull();
    expect(calloutMet([], 1, 6)).toBeNull();
  });
});

describe("planCalloutRemove", () => {
  it("takes the marks out; a title stays as a line", () => {
    const d = doc(NOTE);
    expect(apply(d, planCalloutRemove(d, find(NOTE)[0]) as { from: number; to: number }[])).toBe("before\nTitle\n- [ ] task\ntext\nafter");
    const untitled = ["<!-- callout #4c8dff -->", "text", "<!-- /callout -->"];
    const u = doc(untitled);
    expect(apply(u, planCalloutRemove(u, find(untitled)[0]) as { from: number; to: number }[])).toBe("text");
  });
});

describe("changeKeepsCallouts — the marks stay whole", () => {
  const d = doc(NOTE);
  const c = find(NOTE);
  const head = d.line(2), foot = d.line(5), last = d.line(4);
  const ok = (ch: { from: number; to: number; inserted: boolean }) => changeKeepsCallouts(d, c, [ch]);

  it("typing and deleting in the title and the text is fine", () => {
    expect(ok({ from: head.to, to: head.to, inserted: true })).toBe(true);
    expect(ok({ from: last.from, to: last.to, inserted: false })).toBe(true);
    // Backspace at the first line's start joins it to the title.
    expect(ok({ from: d.line(3).from - 1, to: d.line(3).from, inserted: false })).toBe(true);
  });

  it("not into a mark, not joining a mark to a line, not typing before the head mark", () => {
    expect(ok({ from: head.from + 3, to: head.from + 5, inserted: false })).toBe(false);
    expect(ok({ from: last.to, to: last.to + 1, inserted: false })).toBe(false); // Delete at the end of the last line
    expect(ok({ from: foot.to, to: foot.to + 1, inserted: false })).toBe(false); // Backspace on the line after
    expect(ok({ from: head.from - 1, to: head.from, inserted: false })).toBe(false); // Delete at the end of the line before
    expect(ok({ from: head.from, to: head.from, inserted: true })).toBe(false);
    expect(ok({ from: foot.from + 2, to: foot.from + 2, inserted: true })).toBe(false);
  });

  it("the whole callout may go at once", () => {
    expect(ok({ from: head.from, to: foot.to, inserted: false })).toBe(true);
    expect(ok({ from: 0, to: d.length, inserted: true })).toBe(true);
  });
});

describe("calloutCaretTarget — the caret stays off the marks", () => {
  const d = doc(NOTE);
  const c = find(NOTE);
  const head = d.line(2), foot = d.line(5);
  const titleStart = head.from + headMarkLength(head.text);

  it("never on the foot line: down goes past it, up stays on the text above", () => {
    expect(calloutCaretTarget(d, c, foot.from, d.line(4).from)).toBe(d.line(6).from);
    expect(calloutCaretTarget(d, c, foot.from, d.line(6).from)).toBe(d.line(4).to);
  });

  it("never inside the head mark: to the title, or on up from the title's start", () => {
    expect(calloutCaretTarget(d, c, head.from, d.line(4).from)).toBe(titleStart);
    expect(calloutCaretTarget(d, c, titleStart - 1, titleStart)).toBe(d.line(1).to);
    expect(calloutCaretTarget(d, c, titleStart + 2, titleStart)).toBeNull();
    expect(calloutCaretTarget(d, c, d.line(3).from, 0)).toBeNull();
  });
});

describe("getting out of a callout at the end of the note", () => {
  it("going down past a callout that ends the note makes a line to go to", () => {
    const lines = ["<!-- callout #4c8dff --> T", "text", "<!-- /callout -->"];
    const d = doc(lines);
    expect(calloutCaretTarget(d, find(lines), d.line(3).from, d.line(2).to)).toBe("pad");
  });

  it("the third Enter after the text: the two empty lines go, the caret goes under the callout", () => {
    const lines = ["<!-- callout #4c8dff --> T", "text", "", "", "<!-- /callout -->"];
    const d = doc(lines);
    const plan = planCalloutExit(d, find(lines), d.line(4).from)!;
    const out = apply(d, plan.changes);
    expect(out).toBe("<!-- callout #4c8dff --> T\ntext\n<!-- /callout -->\n");
    expect(plan.caret).toBe(out.length);
  });

  it("only there: one empty line at the end, or two in the middle, is an ordinary Enter", () => {
    const one = ["<!-- callout #4c8dff -->", "text", "", "<!-- /callout -->"];
    expect(planCalloutExit(doc(one), find(one), doc(one).line(3).from)).toBeNull();
    const mid = ["<!-- callout #4c8dff -->", "", "", "text", "<!-- /callout -->"];
    expect(planCalloutExit(doc(mid), find(mid), doc(mid).line(3).from)).toBeNull();
  });
});

describe("deleting a callout", () => {
  it("Backspace at an empty callout's title start takes all of it", () => {
    const lines = ["a", "<!-- callout #4c8dff --> ", "", "<!-- /callout -->", "b"];
    const d = doc(lines);
    const c = emptyCalloutAt(d, find(lines), d.line(2).to)!;
    expect(c).not.toBeNull();
    const r = planCalloutDelete(d, c);
    expect(apply(d, [{ from: r.from, to: r.to, insert: "" }])).toBe("a\nb");
  });

  it("not when it has a title or text", () => {
    const titled = ["<!-- callout #4c8dff --> T", "", "<!-- /callout -->"];
    expect(emptyCalloutAt(doc(titled), find(titled), doc(titled).line(1).from + 25)).toBeNull();
    const filled = ["<!-- callout #4c8dff --> ", "text", "<!-- /callout -->"];
    expect(emptyCalloutAt(doc(filled), find(filled), doc(filled).line(1).to)).toBeNull();
  });

  it("the whole callout goes with one line break", () => {
    const d = doc(NOTE);
    const r = planCalloutDelete(d, find(NOTE)[0]);
    expect(apply(d, [{ from: r.from, to: r.to, insert: "" }])).toBe("before\nafter");
  });
});
