import { describe, it, expect, vi } from "vitest";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { configLineAbove, livePreviewExtensions, splitDelimiterConfig } from "../../alt-text-editor/src/livePreview";
import { calloutExtension } from "../../alt-text-editor/src/callouts";
import { descartesExtension } from "../../alt-text-editor/src/descartesBlock";
import { fenceGuardExtension } from "../../alt-text-editor/src/fenceGuard";
import { planReplaceAll } from "../../alt-text-editor/src/searchOps";
import { emptyBodyPad, getFmEnd } from "../../alt-text-editor/src/editorUtils";
import { BISECT_TRIES, madeAsPlanned, passingChanges, tablePipesEscaped } from "../../alt-text-editor/src/guardedReplace";

const SQUARE = [
  "<!-- descartes -->",
  "**Decision:** learn python",
  "### What will happen if I do it?",
  "- a python job — 8",
  "### What will happen if I don't?",
  "### What won't happen if I do it?",
  "### What won't happen if I don't?",
  "",
  "**Result:** for 8 · against 0 — do it",
  "<!-- /descartes -->",
].join("\n");

// The editor's own guards, as EditorPane stacks them.
const guards = [markdown({ base: markdownLanguage }), livePreviewExtensions, calloutExtension, descartesExtension, fenceGuardExtension];
const state = (doc: string, more: Extension[] = []) => EditorState.create({ doc, extensions: [guards, more] });

/** As the editor has it once its parser went through the note: the whole of it parsed
 *  (a state made from a long note has only its start parsed). */
function parsed(doc: string) {
  const s = state(doc);
  ensureSyntaxTree(s, s.doc.length, 1e9);
  return s.update({}).state;
}

/** Replace all, as EditorPane does it: the passing changes in one transaction. */
function replaceAll(doc: string, query: string, by: string) {
  const s = state(doc);
  const all = tablePipesEscaped(s, planReplaceAll(doc, query, by));
  const kept = passingChanges(s, all, "input.replace");
  const tr = s.update({ changes: kept, userEvent: "input.replace" });
  return { all: all.length, kept: kept.length, ok: madeAsPlanned(tr, kept), text: tr.newDoc.toString() };
}

describe("Replace all against the editor's guards", () => {
  it("one match on a code block's hidden fence line no longer takes the others down", () => {
    const doc = "python is fun\n```python\nprint('python')\n```\nend python";
    // As it was: all of them at once — the fence guard refused the lot.
    const s = state(doc);
    const all = planReplaceAll(doc, "python", "py");
    expect(s.update({ changes: all, userEvent: "input.replace" }).docChanged).toBe(false);
    const r = replaceAll(doc, "python", "py");
    expect(r).toMatchObject({ all: 4, kept: 3, ok: true });
    expect(r.text).toBe("py is fun\n```python\nprint('py')\n```\nend py");
  });

  it("a callout's hidden marks and a Descartes square are left, the rest replaced", () => {
    const doc = `the callout here\n<!-- callout #4c8dff --> Title\ncallout text\n<!-- /callout -->\n${SQUARE}\nend`;
    const c = replaceAll(doc, "callout", "box");
    expect(c).toMatchObject({ all: 4, kept: 2, ok: true });
    expect(c.text).toBe(`the box here\n<!-- callout #4c8dff --> Title\nbox text\n<!-- /callout -->\n${SQUARE}\nend`);
    const p = replaceAll(`python\n${SQUARE}\npython`, "python", "go");
    expect(p).toMatchObject({ all: 4, kept: 2, ok: true });
    expect(p.text).toBe(`go\n${SQUARE}\ngo`);
  });

  it("many matches, refused ones first, in the middle and last: exactly those are out, the rest in order", () => {
    const fence = "```cat\nx\n```";
    const lines = [fence, ...Array.from({ length: 40 }, (_, i) => `cat ${i}`), fence, ...Array.from({ length: 21 }, (_, i) => `a cat ${i}`), fence];
    const doc = lines.join("\n");
    const r = replaceAll(doc, "cat", "dog");
    expect(r).toMatchObject({ all: 64, kept: 61, ok: true });
    expect(r.text).toBe(doc.replace(/(?<!`)cat/g, "dog"));
  });

  it("only protected matches: none pass, nothing is dispatched", () => {
    const r = replaceAll("```python\nx\n```\n", "python", "js");
    expect(r).toMatchObject({ all: 1, kept: 0, ok: false });
  });

  it("a line a guard adds after the note's end isn't taken for a refusal", () => {
    // A callout ending the note gets a line under it on any input — the change went through.
    const doc = "cat\n<!-- callout #4c8dff --> Title\na cat\n<!-- /callout -->";
    const r = replaceAll(doc, "cat", "dog");
    expect(r).toMatchObject({ all: 2, kept: 2, ok: true });
    expect(r.text).toBe("dog\n<!-- callout #4c8dff --> Title\na dog\n<!-- /callout -->\n");
    // A square ending the note, and YAML left with no body (EditorPane's pad, as it stands
    // there): the same.
    expect(replaceAll(`cat\n${SQUARE}`, "cat", "")).toMatchObject({ kept: 1, ok: true, text: `\n${SQUARE}\n` });
    const bodyPad = EditorState.transactionFilter.of((tr) => {
      const pad = tr.docChanged ? emptyBodyPad(tr.newDoc.toString()) : "";
      return pad ? [tr, { changes: { from: tr.newDoc.length, insert: pad }, sequential: true }] : tr;
    });
    const yaml = "---\na: 1\n---\ncat";
    const s = state(yaml, [bodyPad]);
    const kept = passingChanges(s, planReplaceAll(yaml, "cat", "", getFmEnd(yaml)), "input.replace");
    const tr = s.update({ changes: kept, userEvent: "input.replace" });
    expect(madeAsPlanned(tr, kept)).toBe(true);
    expect(tr.newDoc.toString()).toBe("---\na: 1\n---\n\n");
  });

  it("a replacement shorter or longer than the match, and an empty one, are checked in place", () => {
    expect(replaceAll("a cat, a cat", "cat", "kitten")).toMatchObject({ kept: 2, ok: true, text: "a kitten, a kitten" });
    expect(replaceAll("a cat, a cat", "cat", "")).toMatchObject({ kept: 2, ok: true, text: "a , a " });
    expect(replaceAll("```cat\nx\n```\ncat", "cat", "")).toMatchObject({ all: 2, kept: 1, ok: true, text: "```cat\nx\n```\n" });
  });

  it("many refused matches spread through a note are left up front — the rest tried once, not by halves", () => {
    // Each block's "```js" line refused, its code not: by halves it took ~2 tries a match,
    // each running every filter over the whole note — 2000 blocks froze it for 30 s.
    const n = 200;
    const doc = Array.from({ length: n }, (_, i) => `para ${i}\n\`\`\`js\nconst js = ${i};\n\`\`\``).join("\n");
    const s = parsed(doc);
    const all = planReplaceAll(doc, "js", "ts");
    const update = vi.spyOn(s, "update");
    const kept = passingChanges(s, all, "input.replace");
    expect(update).toHaveBeenCalledTimes(1);
    expect(kept.length).toBe(n);
    const tr = s.update({ changes: kept, userEvent: "input.replace" });
    expect(madeAsPlanned(tr, kept)).toBe(true);
    expect(tr.newDoc.toString()).toBe(doc.replace(/const js/g, "const ts"));
  });

  it("with several carets, one over a square: the square's matches are left, every other one replaced", () => {
    // The square's guard took back all of a caret's edits when one was in the square — the
    // legit one beside it too — and a deletion taken back still read as made: the toast
    // said "Replaced 5" with one of them not.
    const doc = `python a\n${SQUARE}\npython b\npython c`;
    const over = EditorSelection.range(doc.indexOf("<!--") - 1, doc.indexOf("python b") + 8);
    const s = EditorState.create({
      doc,
      selection: EditorSelection.create([EditorSelection.range(0, 1), over]),
      extensions: [guards, EditorState.allowMultipleSelections.of(true)],
    });
    const all = planReplaceAll(doc, "python", "");
    expect(all.length).toBe(5);
    expect(madeAsPlanned(s.update({ changes: all, userEvent: "input.replace" }), all)).toBe(false);
    const kept = passingChanges(s, all, "input.replace");
    expect(kept.length).toBe(3);
    const tr = s.update({ changes: kept, userEvent: "input.replace" });
    expect(madeAsPlanned(tr, kept)).toBe(true);
    expect(tr.newDoc.toString()).toBe(` a\n${SQUARE}\n b\n c`);
  });

  it("a change made otherwise than planned, or only in part, isn't taken for made", () => {
    const s = state("a cat, a cat");
    const planned = planReplaceAll("a cat, a cat", "cat", "");
    // Only the first made: the second deletion's spot reads "" all the same.
    expect(madeAsPlanned(s.update({ changes: planned[0] }), planned)).toBe(false);
    expect(madeAsPlanned(s.update({ changes: { from: 2, to: 5, insert: "dog" } }), [{ from: 2, to: 5, insert: "kitten" }])).toBe(false);
    // Anything but line breaks after the end is no filter's line under the note.
    expect(madeAsPlanned(s.update({ changes: [...planned, { from: 12, insert: "x" }] }), planned)).toBe(false);
    expect(madeAsPlanned(s.update({ changes: [...planned, { from: 12, insert: "\n" }] }), planned)).toBe(true);
  });

  it("callout marks, squares, fence lines and the YAML are left without a try — matches beside them are not", () => {
    const square = SQUARE.replace("learn python", "a cat");
    const note = (title: string, word: string) => [
      "---", "tags: cat", "---", word,
      `<!-- callout #4c8dff --> ${title}`, word, "<!-- /callout -->",
      "```cat", word, "```", square, word,
    ].join("\n");
    const doc = note("cat", "cat");
    const s = parsed(doc);
    const all = planReplaceAll(doc, "cat", "dog");
    expect(all.length).toBe(8);
    const update = vi.spyOn(s, "update");
    const kept = passingChanges(s, all, "input.replace");
    expect(update).toHaveBeenCalledTimes(1);
    expect(kept.length).toBe(5);
    // The callout's title is text; the YAML, the fence line and the square stay.
    const tr = s.update({ changes: kept, userEvent: "input.replace" });
    expect(madeAsPlanned(tr, kept)).toBe(true);
    expect(tr.newDoc.toString()).toBe(note("dog", "dog"));
  });

  it("a guard it doesn't know is found by halves, the tries capped — what they didn't reach is left", () => {
    // Refuses any change on a line starting with "x": a stand-in for a guard not known here.
    const odd = EditorState.transactionFilter.of((tr) => {
      let bad = false;
      tr.changes.iterChanges((from) => { if (tr.startState.doc.lineAt(from).text.startsWith("x")) bad = true; });
      return bad ? [] : tr;
    });
    const few = "cat\nx cat\ncat";
    expect(passingChanges(state(few, [odd]), planReplaceAll(few, "cat", "dog"), "input.replace")).toHaveLength(2);
    const many = Array.from({ length: 400 }, (_, i) => (i % 2 ? "x cat" : "cat")).join("\n");
    const s = state(many, [odd]);
    const all = planReplaceAll(many, "cat", "dog");
    const update = vi.spyOn(s, "update");
    const kept = passingChanges(s, all, "input.replace");
    expect(update.mock.calls.length).toBeLessThanOrEqual(BISECT_TRIES);
    expect(kept.length).toBeLessThan(200);
    expect(kept.every((c) => !many.slice(0, c.from).endsWith("x "))).toBe(true);
    if (kept.length) expect(madeAsPlanned(s.update({ changes: kept, userEvent: "input.replace" }), kept)).toBe(true);
  });

  it("bare ``` fences taken off both ends of a block at once are replaced — the block unwrapped or switched to ~~~", () => {
    // The fence guard lets both of a block's fences go together (or be rewritten whole);
    // left out up front as guarded, "```" → "" said "4 matches left as is".
    const doc = "intro\n```\nconst a = 1;\n```\nmid\n```\nb\n```\nend";
    const s = parsed(doc);
    const update = vi.spyOn(s, "update");
    const off = passingChanges(s, planReplaceAll(doc, "```", ""), "input.replace");
    expect(update).toHaveBeenCalledTimes(1);
    expect(off.length).toBe(4);
    const tr = s.update({ changes: off, userEvent: "input.replace" });
    expect(madeAsPlanned(tr, off)).toBe(true);
    expect(tr.newDoc.toString()).toBe("intro\n\nconst a = 1;\n\nmid\n\nb\n\nend");
    expect(replaceAll(doc, "```", "~~~")).toMatchObject({ all: 4, kept: 4, ok: true, text: doc.replace(/```/g, "~~~") });
    // A fence with its language would be cut, not gone: that block's both stay, the other goes.
    const mixed = "```python\nx\n```\n```\ny\n```";
    expect(replaceAll(mixed, "```", "")).toMatchObject({ all: 4, kept: 2, ok: true, text: "```python\nx\n```\n\ny\n" });
    // A block's fences gone, code that looks like a fence inside it stays code.
    expect(replaceAll("~~~\n```\n~~~\nz", "~~~", "")).toMatchObject({ all: 2, kept: 2, ok: true, text: "\n```\n\nz" });
    expect(replaceAll("````\nx\n```\n````", "````", "")).toMatchObject({ all: 2, kept: 2, ok: true, text: "\nx\n```\n" });
  });

  it("a table's hidden column-config line is left as is, and counted so", () => {
    // Its tag colours and its very name were replaced unseen: "color" → "colour" lost the
    // colours, "table" → "chart" the config — and the toast counted them as replaced.
    const cfg = '<!-- table-columns: {"Status":[{"value":"todo","color":"#c77d48"}]} -->';
    const doc = `A table with a color\n${cfg}\n| Task | Status |\n| --- | --- |\n| a table | todo |\nthe color`;
    const c = replaceAll(doc, "color", "colour");
    expect(c).toMatchObject({ all: 3, kept: 2, ok: true });
    expect(c.text).toBe(`A table with a colour\n${cfg}\n| Task | Status |\n| --- | --- |\n| a table | todo |\nthe colour`);
    const t = replaceAll(doc, "table", "chart");
    expect(t).toMatchObject({ all: 3, kept: 2, ok: true });
    expect(t.text).toBe(`A chart with a color\n${cfg}\n| Task | Status |\n| --- | --- |\n| a chart | todo |\nthe color`);
    // The table's own cells, right under it, are text.
    expect(replaceAll(doc, "Task", "Job")).toMatchObject({ all: 1, kept: 1, ok: true });
    // The same comment not above a table, or shown as code, is a line like any other.
    expect(replaceAll(`${cfg}\nno table here`, "color", "colour")).toMatchObject({ all: 1, kept: 1, ok: true });
    expect(replaceAll(`\`\`\`\n${cfg}\n| a | b |\n| --- | --- |\n\`\`\``, "color", "colour")).toMatchObject({ all: 1, kept: 1, ok: true });
  });

  describe("a table's structure is left as is: its hidden delimiter row and the pipes between cells", () => {
    const table = "| Name | Note |\n| --- | --- |\n| a-b | c |";
    /** The cells of every row, as the table reads them — the count shows a split cell. */
    const cells = (text: string) => text.split("\n").filter((l) => l.startsWith("|")).map((l) => l.split(/(?<!\\)\|/).length - 2);

    it("'--' → '—' replaces the prose, not the '| --- |' row it can't show", () => {
      // The row became '| —- | —- |': no delimiter, the table fell apart into raw pipes,
      // and the toast said "Replaced 3 matches".
      const r = replaceAll(`Pros -- cons\n\n${table}`, "--", "—");
      expect(r).toMatchObject({ all: 3, kept: 1, ok: true });
      expect(r.text).toBe(`Pros — cons\n\n${table}`);
      // A dash in a cell is the cell's text; the delimiter's aren't.
      const d = replaceAll(`x-y\n\n${table}`, "-", "–");
      expect(d.text).toBe("x–y\n\n| Name | Note |\n| --- | --- |\n| a–b | c |");
      // Nor the delimiter rewritten into something else ("---" → "x" twice made '| x | x |').
      expect(replaceAll(table, "---", "x")).toMatchObject({ all: 2, kept: 0, ok: false, text: table });
    });

    it("the pipes between cells stay; one escaped in a cell is its text", () => {
      // Replaced with its backslash: 'x \/ y' showed the backslash in the cell.
      const r = replaceAll("a | b\n\n| Name | Note |\n| --- | --- |\n| x \\| y | c |", "|", "/");
      expect(r.text).toBe("a / b\n\n| Name | Note |\n| --- | --- |\n| x / y | c |");
      expect(cells(r.text)).toEqual([2, 2, 2]);
      // Written back as a pipe, it's escaped again — one backslash, not two.
      expect(replaceAll("| a | b |\n| - | - |\n| x \\| y | c |", "| y", "| z").text).toBe("| a | b |\n| - | - |\n| x \\| z | c |");
      // '-' → '|' took the delimiter and split cells: '| ||| | ||| |', '| a|b | c |'.
      expect(cells(replaceAll(table, "-", "|").text)).toEqual([2, 2, 2]);
    });

    it("a pipe written into a row is escaped, as a cell writes it — outside a table it's text", () => {
      // '| Beta | Planned | soon | 2026-09-15 |': four cells under a three-column header.
      const doc = "Planned work\n\n| Name | State | Due |\n| --- | --- | --- |\n| Beta | Planned | 2026-09-15 |";
      const r = replaceAll(doc, "Planned", "Planned | soon");
      expect(r).toMatchObject({ all: 2, kept: 2, ok: true });
      expect(r.text).toBe("Planned | soon work\n\n| Name | State | Due |\n| --- | --- | --- |\n| Beta | Planned \\| soon | 2026-09-15 |");
      expect(cells(r.text)).toEqual([3, 3, 3]);
      // Already escaped, it's left so; nothing to escape, the same changes come back.
      const s = state(doc);
      const planned = planReplaceAll(doc, "Planned", "a \\| b");
      expect(tablePipesEscaped(s, planned)).toEqual(planned);
      const plain = planReplaceAll(doc, "Planned", "Soon");
      expect(tablePipesEscaped(s, plain)).toEqual(plain);
    });

    it("a tag renamed to one with a pipe: escaped in its cells, as it is in the config line", () => {
      const cfg = (v: string) => `<!-- table-columns: {"State":[{"value":"${v}","color":"#c77d48"}]} -->`;
      const doc = `${cfg("todo")}\n| Task | State |\n| --- | --- |\n| a | todo |`;
      const r = replaceAll(doc, "todo", "to | do");
      expect(r).toMatchObject({ all: 2, kept: 2, ok: true });
      expect(r.text).toBe(`${cfg("to | do")}\n| Task | State |\n| --- | --- |\n| a | to \\| do |`);
    });

    it("a backslash beside a cell's wall can't move it: written before one, it's kept off by a space", () => {
      // '|a|X|', "a" → "C:\" gave '|C:\|X|' — the wall escaped, one cell under two columns.
      const compact = "|h|i|\n|-|-|\n|a|X|";
      const w = replaceAll(compact, "a", "C:\\");
      expect(w).toMatchObject({ all: 1, kept: 1, ok: true, text: "|h|i|\n|-|-|\n|C:\\ |X|" });
      expect(cells(w.text)).toEqual([2, 2, 2]);
      // Before an escaped pipe it's the cell's text, as it was: nothing added.
      expect(replaceAll("|h|i|\n|-|-|\n|a\\|b|X|", "a\\", "C:\\").text).toBe("|h|i|\n|-|-|\n|C:\\|b|X|");
    });

    it("a backslash taken off an escaped pipe, or left right before a wall, is refused and counted", () => {
      // "\" → "" on 'x \| y' made it two cells, and the toast said "Replaced 1".
      const esc = "| Name | Note |\n| --- | --- |\n| x \\| y | c |";
      expect(replaceAll(esc, "\\", "")).toMatchObject({ all: 1, kept: 0, ok: false, text: esc });
      // '|a\b|c|', "b" → "": '|a\|c|' — one cell of two.
      const mid = "|h|i|\n|-|-|\n|a\\b|c|";
      expect(replaceAll(mid, "b", "")).toMatchObject({ all: 1, kept: 0, ok: false, text: mid });
      // Two in a row: the first goes, the one that would leave the "\" at the wall stays.
      expect(replaceAll("|h|i|\n|-|-|\n|a\\bb|c|", "b", "")).toMatchObject({ all: 2, kept: 1, ok: true, text: mid });
      // A backslash elsewhere in a cell, or outside a table, is text like any other.
      expect(replaceAll("C:\\ x\n\n|h|i|\n|-|-|\n| C:\\ x | c |", "\\", "/")).toMatchObject({ all: 2, kept: 2, ok: true });
      // A single Replace the same.
      const at = esc.indexOf("\\");
      expect(passingChanges(state(esc), [{ from: at, to: at + 1, insert: "" }], "input.replace")).toEqual([]);
    });

    it("many tables: each match is told inside one or not as with one table — the cells' escaped or refused, the prose between replaced", () => {
      // A note of tables is looked up by halves now, not table by table for every match.
      const block = (i: number, x: string) => `p${i} c\\${x}\n\n| H | I |\n| --- | --- |\n| c\\x| ${x} |`;
      const doc = Array.from({ length: 50 }, (_, i) => block(i, "x")).join("\n\n") + "\n\nend x";
      // A pipe written in: escaped in every table's cells, raw in the prose around them.
      const p = replaceAll(doc, "x", "a|b");
      expect(p).toMatchObject({ all: 151, kept: 151, ok: true });
      expect(p.text).toBe(
        Array.from({ length: 50 }, (_, i) => `p${i} c\\a|b\n\n| H | I |\n| --- | --- |\n| c\\a\\|b| a\\|b |`).join("\n\n") + "\n\nend a|b",
      );
      // "x" → "": the "\" left at a wall is refused in each of them, the rest goes.
      const d = replaceAll(doc, "x", "");
      expect(d).toMatchObject({ all: 151, kept: 101, ok: true });
      expect(d.text).toBe(Array.from({ length: 50 }, (_, i) => block(i, "")).join("\n\n") + "\n\nend ");
    });

    it("a single Replace on the hidden row is refused too", () => {
      const doc = `x\n\n${table}`;
      const at = doc.indexOf("---");
      expect(passingChanges(state(doc), [{ from: at, to: at + 3, insert: "x" }], "input.replace")).toEqual([]);
      const cell = doc.indexOf("a-b");
      expect(passingChanges(state(doc), [{ from: cell, to: cell + 3, insert: "x" }], "input.replace")).toHaveLength(1);
    });
  });

  describe("inside a table's config line, a tag's or a column's name is renamed with its cells", () => {
    // Guarding the whole line, "todo" → "backlog" renamed the cells but not the tag (its
    // cells lost their chip, the tag list still offered "todo"), and "Status" → "State"
    // the header but not its key (the column stopped being a tag column).
    const cfg = (status: string, todo: string) =>
      `<!-- table-columns: {"${status}":[{"value":"${todo}","color":"#c77d48"},{"value":"done","color":"#529e72"}]} -->`;
    const doc = `To do: todo\n${cfg("Status", "todo")}\n| Task | Status |\n| --- | --- |\n| a | todo |\n| b | done |\nStatus: todo`;
    const configOf = (text: string) => splitDelimiterConfig(text.split("\n")[1]).config;

    it("a tag renamed keeps its colour, and the cells holding it", () => {
      const r = replaceAll(doc, "todo", "backlog");
      expect(r).toMatchObject({ all: 4, kept: 4, ok: true });
      expect(r.text).toBe(doc.replace(/todo/g, "backlog"));
      expect(configOf(r.text)).toEqual({ Status: [{ value: "backlog", color: "#c77d48" }, { value: "done", color: "#529e72" }] });
      // A part of a tag's name, too.
      expect(configOf(replaceAll(doc, "do", "DO").text)?.Status.map((o) => o.value)).toEqual(["toDO", "DOne"]);
    });

    it("a column renamed stays a tag column", () => {
      const r = replaceAll(doc, "Status", "State");
      expect(r).toMatchObject({ all: 3, kept: 3, ok: true });
      expect(r.text).toBe(doc.replace(/Status/g, "State"));
      expect(configOf(r.text)).toEqual({ State: [{ value: "todo", color: "#c77d48" }, { value: "done", color: "#529e72" }] });
      expect(configLineAbove(EditorState.create({ doc: r.text }).doc, 3)).toBe(2);
    });

    it("its keys, colours, marks and punctuation stay — the line reads the same", () => {
      for (const [q, by] of [["color", "colour"], ["value", "val"], ["table", "chart"], ["c77d48", "000000"], ["todo\"", "x"], ["\":[{\"", ""], ["-->", ""]]) {
        const r = replaceAll(doc, q, by);
        expect(r.all).toBeGreaterThan(0);
        expect(r).toMatchObject({ kept: 0, text: doc });
      }
    });

    it("a replacement with a quote, a backslash or a line break leaves the whole line", () => {
      for (const by of ['to"do', "to\\do", "to\ndo", "to\tdo"]) {
        const r = replaceAll(doc, "todo", by);
        expect(r).toMatchObject({ all: 4, kept: 3, ok: true });
        expect(r.text).toContain(`\n${cfg("Status", "todo")}\n`);
      }
    });

    it("an escape in a name is never cut — the text around it is renamed", () => {
      const quoted = '<!-- table-columns: {"Say \\"hi\\"":[{"value":"C:\\\\hi","color":"#c77d48"}]} -->';
      const d = `${quoted}\n| Say "hi" |\n| --- |\n| C:\\hi |`;
      expect(splitDelimiterConfig(quoted).config).toEqual({ 'Say "hi"': [{ value: "C:\\hi", color: "#c77d48" }] });
      const hi = replaceAll(d, "hi", "yo");
      expect(hi).toMatchObject({ all: 4, kept: 4, ok: true });
      expect(splitDelimiterConfig(hi.text.split("\n")[0]).config).toEqual({ 'Say "yo"': [{ value: "C:\\yo", color: "#c77d48" }] });
      // A backslash or a quote of an escape: only the table's own ones go.
      for (const q of ["\\", '"', ':\\']) {
        const r = replaceAll(d, q, "x");
        expect(r.ok).toBe(true);
        expect(r.text.split("\n")[0]).toBe(quoted);
      }
    });

    it("many configured tables are still tried at once", () => {
      const n = 200;
      const big = Array.from({ length: n }, (_, i) => `para ${i}\n${cfg("Status", "todo")}\n| Task | Status |\n| --- | --- |\n| t${i} | todo |`).join("\n\n");
      const s = parsed(big);
      const update = vi.spyOn(s, "update");
      const all = planReplaceAll(big, "todo", "backlog");
      const kept = passingChanges(s, all, "input.replace");
      expect(update).toHaveBeenCalledTimes(1);
      expect(kept.length).toBe(all.length);
      const colour = planReplaceAll(big, "color", "colour");
      expect(passingChanges(s, colour, "input.replace")).toEqual([]);
      expect(update).toHaveBeenCalledTimes(1);
    });
  });
});
