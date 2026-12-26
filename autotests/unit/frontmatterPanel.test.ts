import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FrontmatterPanel, blockListText, choiceValue, fieldView, hasComment, inputText, optionValue, typeaheadIndex, typedValue, type FmField } from "../../alt-text-editor/src/FrontmatterPanel";
import { parseFrontmatter } from "../../alt-text-editor/src/base/frontmatter";
import { parseFmFields, setFmField } from "../../alt-text-editor/src/editorUtils";
import { conformFrontmatter } from "../../alt-text-editor/src/folderYaml";
import { parseFieldOptions } from "../../alt-text-editor/src/templateFields";

// A list on lines of its own shows in the YAML panel as "[a, b]" and is written back
// that way on a keystroke: an item with a comma came back as two.
describe("blockListText — a block list as the panel's [a, b]", () => {
  it("plain items as they are", () => {
    expect(blockListText(["a", "b c", "it's", "x:y", "-1", "2026-10-28"])).toBe("[a, b c, it's, x:y, -1, 2026-10-28]");
  });

  it("items a flow list would read otherwise are quoted", () => {
    expect(blockListText(["Smith, John", "Ann"])).toBe('["Smith, John", Ann]');
    expect(blockListText(["[x]", "{y}", "a: b", "#tag", "a#b", "'90s", "- z", "& k"])).toBe(
      '["[x]", "{y}", "a: b", "#tag", "a#b", "\'90s", "- z", "& k"]',
    );
    expect(blockListText(['say "hi", ok', "back\\slash, x"])).toBe("['say \"hi\", ok', 'back\\slash, x']");
  });

  it("an item quoted as written stays as written; a comment isn't the item", () => {
    expect(blockListText(["'Doe, Jane'", '"x, y"', "a # note", "'p, q' # r", '"s # t"'])).toBe("['Doe, Jane', \"x, y\", a, 'p, q', \"s # t\"]");
  });

  it("written back, every item reads as it did", () => {
    const doc = "---\npeople:\n- Smith, John\n- 'it''s, ok'\n- Ann\n- \"say \\\"x\\\", y\"\n---\n";
    const before = parseFrontmatter(doc).people;
    const list = parseFmFields(doc).fields[0].list!;
    expect(parseFrontmatter(setFmField(doc, "people", blockListText(list))).people).toEqual(before);
    expect(before).toEqual(["Smith, John", "it's, ok", "Ann", 'say "x", y']);
  });
});

// The panel's own "[a, b]" choices: a note's inline list is picked from, as a template's.
// Typed into, a block list came back as one ('authors: ["Smith, John", Ann, B') and the
// field turned into buttons under the caret — '"Smith' | 'John"' — and a click wrote
// 'authors: "Smith'.
const field = (doc: string) => parseFmFields(doc).fields[0];

describe("fieldView — buttons or an input", () => {
  // As EditorPane's handleFmChange keeps a field on a keystroke.
  const typed = (f: FmField, value: string): FmField => ({ ...f, value, list: undefined });

  it("a block list stays an input when typed into, whatever it reads like", () => {
    const f = field("---\nauthors:\n- Smith, John\n- Ann\n---\n");
    expect(fieldView(f, "", false)).toEqual({ options: null, text: '["Smith, John", Ann]' });
    for (const v of ['["Smith, John", Ann,]', '["Smith, John", Ann, Bob]']) {
      expect(fieldView(typed(f, v), "", false)).toEqual({ options: null, text: v });
    }
  });

  it("\"[a, b]\" typed into a plain field stays an input", () => {
    expect(fieldView(typed(field("---\nx: a\n---\n"), "[a, b]"), "", false)).toEqual({ options: null, text: "[a, b]" });
  });

  it("a note's own [a, b] are choices, split as the list reads", () => {
    const f = field('---\nstatus: [open, "in progress, soon", \'it\'\'s\']\n---\n');
    expect(fieldView(f, "", false)).toEqual({ options: ["open", "in progress, soon", "it's"], picked: null });
    // …not under the caret, and not once one is picked (as before)
    expect(fieldView(f, "", true).options).toBeNull();
    expect(fieldView(typed(f, "open"), "", false)).toEqual({ options: null, text: "open" });
  });

  it("a template's choices win, a block list's too; the picked one is lit however it's quoted", () => {
    const tpl = '[open, "a: b", done]';
    expect(fieldView(field('---\ns: "a: b"\n---\n'), tpl, false)).toEqual({ options: ["open", "a: b", "done"], picked: "a: b" });
    expect(fieldView(field("---\ns: open # c\n---\n"), tpl, false)).toEqual({ options: ["open", "a: b", "done"], picked: "open" });
    expect(fieldView(field("---\ns:\n- open\n---\n"), tpl, false).options).toEqual(["open", "a: b", "done"]);
    expect(fieldView(field("---\ns: [open, done]\n---\n"), tpl, false)).toEqual({ options: ["open", "a: b", "done"], picked: null });
  });

  it("YAML's own list keys are never choices; empty brackets aren't either", () => {
    expect(fieldView(field("---\ntags: [a, b]\n---\n"), "", false)).toEqual({ options: null, text: "[a, b]" });
    expect(fieldView(field("---\nx: [ , ]\n---\n"), "", false)).toEqual({ options: null, text: "[ , ]" });
  });
});

describe("optionValue — a picked choice as YAML holds it", () => {
  it("plain when it reads back as it is, quoted otherwise", () => {
    expect(["open", "Smith, John", "in progress", "it's", "x:y"].map(optionValue)).toEqual(["open", "Smith, John", "in progress", "it's", "x:y"]);
    expect(["a: b", "#x", "[x]", "- z", " pad ", "a # b", "'90s"].map(optionValue)).toEqual(['"a: b"', '"#x"', '"[x]"', '"- z"', '" pad "', '"a # b"', "\"'90s\""]);
    expect(['say "hi"', "C:\\new", '"x", y', "\\d: e", "a\nb"].map(optionValue)).toEqual(['say "hi"', "C:\\new", "'\"x\", y'", "'\\d: e'", '"a\\nb"']);
  });

  it("written and read back, every choice is itself", () => {
    const opts = ["open", "a: b", "#x", "Smith, John", 'say "hi"', "C:\\new\\x", " pad ", "it's", "a\tb", "[x]"];
    for (const o of opts) expect(parseFrontmatter(setFmField("---\ns: x\n---\n", "s", optionValue(o))).s).toBe(o);
    const f = field(`---\ns: ${optionValue("a: b")}\n---\n`);
    expect(fieldView(f, '[open, "a: b"]', false)).toMatchObject({ picked: "a: b" });
  });
});

// Typed into the panel: '#urgent' was written as "status: #urgent", a YAML comment (the
// board showed no status, Obsidian null), and 'Waiting: Bob' as a map Obsidian rejected
// with every other property of the note.
describe("typedValue / inputText — typed text as YAML holds it", () => {
  const typedRoundTrip = ["#urgent", "Waiting: Bob", "Issue #42", "@home", "- z", "'90s", '"Done"', 'say "hi": x', "C:\\a: b", "it's: ok", "a\tb", "{x}", "*", "#", '"', "'", "[[Note]]", "[[Folder/Note|alias]]", "[[Note]] x"];

  it("reads back from the file as the text typed", () => {
    for (const s of [...typedRoundTrip, "open", "in progress", "it's", "x:y", "https://ex.org/a", "C:\\new", "Привет"]) {
      expect(parseFrontmatter(setFmField("---\ns: x\n---\n", "s", typedValue(s))).s).toBe(s);
    }
  });

  it("shows in its input as typed, so the caret stays where it is", () => {
    for (const s of [...typedRoundTrip, "open", "#urgent ", " x", "[a, b", "[a, b]", ""]) expect(inputText(typedValue(s))).toBe(s);
  });

  it("plain text, a list and edge blanks are written as typed", () => {
    expect(["open", "it's", "x:y", "[a, b]", "[]", "Waiting ", " x", ""].map((v) => typedValue(v))).toEqual(["open", "it's", "x:y", "[a, b]", "[]", "Waiting ", " x", ""]);
    expect(typedValue("#urgent")).toBe('"#urgent"');
    expect(typedValue("#urgent ")).toBe('"#urgent "');
  });

  it("a value quoted in the file shows without its quotes; one with a comment as written", () => {
    expect(fieldView(field('---\ns: "a: b"\n---\n'), "", false)).toEqual({ options: null, text: "a: b" });
    expect(fieldView(field("---\ns: 'it''s'\n---\n"), "", false)).toEqual({ options: null, text: "it's" });
    expect(fieldView(field("---\ns: open # c\n---\n"), "", false)).toEqual({ options: null, text: "open # c" });
    expect(fieldView(field('---\ns: "a" # c\n---\n'), "", false)).toEqual({ options: null, text: '"a" # c' });
  });

  // As the panel does: the field's value as its edit began, then each keystroke's text
  // written over the last one's.
  const session = (raw: string, ...typed: string[]) => {
    let doc = `---\ns: ${raw}\n---\n`;
    const was = field(doc).value;
    for (const s of typed) doc = setFmField(doc, "s", typedValue(s, was));
    return { line: doc.split("\n")[1], read: parseFrontmatter(doc).s, view: fieldView(field(doc), "", false) };
  };

  // Obsidian quotes its link properties; edited, '[[Note2]]' went in bare, a list in a
  // list: read as ["[Note2]"], it turned into one button and Obsidian lost the link.
  it("a page link stays a quoted link, an input", () => {
    expect(fieldView(field('---\nrelated: "[[Note]]"\n---\n'), "", false)).toEqual({ options: null, text: "[[Note]]" });
    expect(session('"[[Note]]"', "[[Note2]]")).toEqual({ line: 's: "[[Note2]]"', read: "[[Note2]]", view: { options: null, text: "[[Note2]]" } });
    expect(session("x", "[[Folder/Note|alias]]")).toMatchObject({ line: 's: "[[Folder/Note|alias]]"', read: "[[Folder/Note|alias]]" });
    // A list of links is a list.
    expect(session("x", '["[[A]]", "[[B]]"]')).toMatchObject({ line: 's: ["[[A]]", "[[B]]"]', read: ["[[A]]", "[[B]]"] });
  });

  // Quoted, "01234" stays text; shown without its quotes, a keystroke wrote 012345, a
  // number Obsidian showed as 12345 — "2026", "1.10" and "true" changed type the same way.
  it("a value quoted in the file stays quoted while it's edited, cleared or not", () => {
    expect(session('"01234"', "012345").line).toBe('s: "012345"');
    expect(session('"2026"', "2027").line).toBe('s: "2027"');
    expect(session("'1.10'", "1.20").line).toBe('s: "1.20"');
    expect(session('"true"', "truex", "true").line).toBe('s: "true"');
    expect(session('"2026"', "", "2", "20").line).toBe('s: "20"');
    expect(session('"a: b"', "done", "done ")).toMatchObject({ line: 's: "done "', view: { options: null, text: "done " } });
    for (const s of ["#urgent", "it's", 'say "hi"', "C:\\x", " x", "a\tb", "[[N]]", "open"]) {
      expect(inputText(typedValue(s, '"was"'))).toBe(s);
      expect(parseFrontmatter(setFmField('---\ns: "was"\n---\n', "s", typedValue(s, '"was"'))).s).toBe(s);
    }
  });

  it("typed into a plain or empty value, a number or a date is written plain", () => {
    expect(session("3", "4").line).toBe("s: 4");
    expect(session("x", "2026-11-06").line).toBe("s: 2026-11-06");
    expect(session("", "true").line).toBe("s: true");
  });

  // Obsidian has to quote a text property in brackets; edited, '[final]' went in bare and
  // read as a list ["final"], one button on blur. Text that only starts and ends with a
  // bracket was taken for a list too: "[2027] Report [final]" isn't YAML for Obsidian.
  it("only a real list goes in bare; a quoted value stays quoted, brackets and all", () => {
    expect(session('"[draft]"', "[final]")).toEqual({ line: 's: "[final]"', read: "[final]", view: { options: null, text: "[final]" } });
    expect(session("x", "[2027] Report [final]")).toEqual({
      line: 's: "[2027] Report [final]"', read: "[2027] Report [final]", view: { options: null, text: "[2027] Report [final]" },
    });
    for (const s of ["[a] b [c]", "[a #b]", "[a: b]", "[@home]"]) {
      expect(typedValue(s)).not.toBe(s);
      expect(inputText(typedValue(s))).toBe(s);
      expect(parseFrontmatter(setFmField("---\ns: x\n---\n", "s", typedValue(s))).s).toBe(s);
    }
    for (const s of ["[a, b]", "[]", "[a, b,]", '["Smith, John", Ann]', "['it''s', x:y]", '["[[A]]", "[[B]]"]']) expect(typedValue(s, "x")).toBe(s);
  });

  // Typed into a value shown with its comment, everything went in as typed: '#urgent'
  // read as empty, 'Waiting: Bob' as a map (Obsidian dropped every property), '[[Note]]'
  // as a list in a list — the bugs typedValue fixes, back for a field with a comment.
  it("typed with a comment shown, the value is quoted as it would be without one", () => {
    expect(session("open # c", "#urgent")).toEqual({ line: 's: "#urgent"', read: "#urgent", view: { options: null, text: "#urgent" } });
    expect(session("open # c", "Waiting: Bob # c")).toMatchObject({ line: 's: "Waiting: Bob" # c', read: "Waiting: Bob" });
    expect(session("open # c", "[[Note]]")).toEqual({ line: 's: "[[Note]]"', read: "[[Note]]", view: { options: null, text: "[[Note]]" } });
    expect(session('"a" # c', "#x").line).toBe('s: "#x"');
    expect(session("open # c", "#urgent # c").line).toBe('s: "#urgent" # c');
    // Its quotes are on screen: one typed is YAML's, never text; a " #" in them is text.
    expect(session('"a" # c', '"b"')).toMatchObject({ line: 's: "b"', read: "b" });
    expect(session('"a" # c', '"a # b" # c').line).toBe('s: "a # b" # c');
    expect(session('"a" # c', '"a # b"')).toMatchObject({ line: 's: "a # b"', read: "a # b" });
    // A list, a plain value and an emptied one keep their comment as typed.
    expect(session("open # c", "[a, b] # c").line).toBe("s: [a, b] # c");
    expect(session("open # c", '["x #y"] # c').line).toBe('s: ["x #y"] # c');
    expect(session("open  # c", "done  # c").line).toBe("s: done  # c");
    expect(session("open # c", " # c")).toMatchObject({ line: "s:  # c", read: "" });
  });

  // Shown with its comment, it was quoted whole: '"a" # cX' made the comment the value.
  it("a value with a comment is written as typed, the comment kept one", () => {
    expect(session("open # c", "done # c")).toMatchObject({ line: "s: done # c", read: "done" });
    expect(session('"a" # c', '"b" # c')).toMatchObject({ line: 's: "b" # c', read: "b" });
    expect(session("'a' # c", "'a' # cX").line).toBe("s: 'a' # cX");
    expect(["open # c", '"a" # c', "'it''s'  # c", "Issue #42"].map((v) => hasComment(v))).toEqual([true, true, true, true]);
    expect(["open", "a#b", '"a # b"', "'x' y", "# only a comment", ""].map((v) => hasComment(v))).toEqual([false, false, false, false, false, false]);
  });
});

// A template's choice picked in the panel: written re-quoted ("status: Done" for the
// template's "Done" in quotes, 'context: "@work"' for @work), Update metadata and folder
// moves didn't find it among the template's options and reset it to the first one, and an
// open board put '"@work"' into a column of its own.
describe("choiceValue — a template's choice, picked, stays picked", () => {
  // As the panel does: a button fieldView shows, its click → handleFmChange → setFmField.
  const pick = (doc: string, tpl: string, text: string) => {
    const f = parseFmFields(doc).fields[0];
    expect(fieldView(f, tpl, false).options).toContain(text);
    return setFmField(doc, f.key, choiceValue(text, tpl));
  };

  it.each([
    ['["To do", "In progress", "Done"]', "Done"],
    ["[@home, @work]", "@work"],
    ["[*, **]", "**"],
    ["[#1, #2]", "#2"],
    ["[Step 1: draft, Step 2: review]", "Step 2: review"],
  ])("%s → %s survives Update metadata, lit, as the board's column", (tpl, text) => {
    const fields = [{ key: "status", value: tpl }];
    const doc = pick("---\nstatus: x\n---\nbody\n", tpl, text);
    expect(conformFrontmatter(doc, [], fields)).toBe(doc);
    expect(conformFrontmatter(doc, fields, fields)).toBe(doc);
    expect(fieldView(field(doc), tpl, false)).toMatchObject({ picked: text });
    // What handlePaneFmChange puts into an open board's record: the column's own value.
    expect(parseFieldOptions(tpl)).toContain(choiceValue(text, tpl));
  });

  it("an item a comma would split in the template survives too", () => {
    const tpl = '["Smith, John", Doe]';
    const doc = pick("---\nwho: Doe\n---\n", tpl, "Smith, John");
    expect(conformFrontmatter(doc, [], [{ key: "who", value: tpl }])).toBe(doc);
    expect(parseFrontmatter(doc).who).toBe("Smith, John");
  });

  it("a note's own [a, b] choice is still written so YAML reads it back", () => {
    expect(choiceValue("a: b", "")).toBe('"a: b"');
    expect(choiceValue("@work", "")).toBe('"@work"');
  });

  // Inch marks and apostrophes: a lone quote was stripped — buttons "13/15/17", nothing
  // lit, a click wrote 15.
  it("an item with a lone quote shows, lights and writes as written", () => {
    const tpl = '[13", 15", 17"]';
    expect(fieldView(field('---\nsize: 15"\n---\n'), tpl, false)).toEqual({ options: ['13"', '15"', '17"'], picked: '15"' });
    const doc = pick('---\nsize: 13"\n---\n', tpl, '15"');
    expect(doc).toBe('---\nsize: 15"\n---\n');
    expect(conformFrontmatter(doc, [], [{ key: "size", value: tpl }])).toBe(doc);
    expect(fieldView(field("---\nwho: Jones'\n---\n"), "[Jones', 'til]", false)).toEqual({ options: ["Jones'", "'til"], picked: "Jones'" });
  });
});

describe("typeaheadIndex — letters find a choice in the dropdown", () => {
  const opts = ["todo", "doing", "done", "Delegated"];
  it("the first choice after the current one that starts with the letters, case aside", () => {
    expect(typeaheadIndex(opts, "d")).toBe(1);
    expect(typeaheadIndex(opts, "d", 1)).toBe(2);
    expect(typeaheadIndex(opts, "d", 2)).toBe(3);
    expect(typeaheadIndex(opts, "d", 3)).toBe(1); // round again
    expect(typeaheadIndex(opts, "DE")).toBe(3);
  });
  it("none: -1, and an empty prefix finds nothing", () => {
    expect(typeaheadIndex(opts, "x")).toBe(-1);
    expect(typeaheadIndex(opts, "")).toBe(-1);
    expect(typeaheadIndex([], "a")).toBe(-1);
  });
});

describe("FrontmatterPanel — a choice field drops down, in its colours", () => {
  const render = (fields: FmField[], templateFields: { key: string; value: string; colors?: Record<string, string> }[]) =>
    renderToStaticMarkup(createElement(FrontmatterPanel, { fields, templateFields, onChange: () => {} }));

  it("the picked choice shows as a chip in the colour picked for it, with the list's ▾", () => {
    const html = render([{ key: "status", value: "doing" }], [{ key: "status", value: "[todo, doing, done]", colors: { doing: "#123456" } }]);
    expect(html).toContain("fm-select-value");
    expect(html).toMatch(/<span class="fm-chip" style="[^"]*color:#123456[^"]*">doing<\/span>/);
    expect(html).toContain("▾");
    // Closed: no list, and no choice buttons any more.
    expect(html).not.toContain("fm-select-popover");
    expect(html).not.toContain("fm-opt");
  });

  it("a value that isn't one of the choices shows as it is, uncoloured; an empty one as —", () => {
    expect(render([{ key: "status", value: "archived" }], [{ key: "status", value: "[todo, done]" }])).toMatch(/<span class="fm-chip">archived<\/span>/);
    expect(render([{ key: "status", value: "" }], [{ key: "status", value: "[todo, done]" }])).toContain('<span class="fm-select-empty">—</span>');
  });

  it("a note's key named as an Object method is just a field (the panel threw on it)", () => {
    for (const key of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      const html = render([{ key, value: "x" }], [{ key: "status", value: "[todo, done]" }]);
      expect(html).toContain(`<span class="fm-key">${key}</span>`);
      expect(html).toContain("fm-input");
    }
  });

  it("a rating of symbols: the picked one shows, and a pick writes it plain", () => {
    const tpl = "[–, ★, ★★, ★★★, ★★★★, ★★★★★]";
    expect(fieldView({ key: "Rating", value: "★★★" }, tpl, false)).toEqual({ options: ["–", "★", "★★", "★★★", "★★★★", "★★★★★"], picked: "★★★" });
    expect(choiceValue("★★★★", tpl)).toBe("★★★★");
    expect(choiceValue("–", tpl)).toBe("–");
    expect(parseFrontmatter(setFmField("---\nRating: –\n---\n", "Rating", choiceValue("★★", tpl))).Rating).toBe("★★");
  });

  it("a plain field stays an input", () => {
    const html = render([{ key: "due", value: "2026-10-03" }], [{ key: "due", value: "{{date}}" }]);
    expect(html).toContain("fm-input");
    expect(html).not.toContain("fm-select");
  });
});
