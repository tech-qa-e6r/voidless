import { describe, it, expect, vi } from "vitest";
import { textStats, noteStats } from "../../alt-text-editor/src/textStats";

describe("word and character counts", () => {
  it("counts words in any alphabet, markup aside", () => {
    expect(textStats("**Bold** and *italic*, [a link](https://x.y/some/path)").words).toBe(5);
    expect(textStats("see [[Plan|the plan]] at https://ex.org/a/b").words).toBe(5);
    expect(textStats("Привет, мир! Как дела?").words).toBe(4);
    expect(textStats("- [ ] task one\n- [x] task two").words).toBe(4);
    expect(textStats("  1.2. [ ] task three").words).toBe(2);
  });
  it("keeps don't, e-mail and из-за one word each", () => {
    expect(textStats("don't e-mail из-за").words).toBe(3);
  });
  it("characters without line breaks", () => {
    expect(textStats("ab\ncd\r\nef").chars).toBe(6);
    expect(textStats("")).toEqual({ words: 0, chars: 0 });
  });
  it("a note's YAML doesn't count", () => {
    expect(noteStats("---\ntags: [a, b]\nstatus: todo\n---\nHello world")).toEqual({ words: 2, chars: 11 });
  });
});

describe("words in every script", () => {
  it("a vowel sign, a virama, harakat or niqqud stays inside its word", () => {
    expect(textStats("नमस्ते दुनिया").words).toBe(2);
    expect(textStats("كَتَبَ الوَلَدُ").words).toBe(2);
    expect(textStats("שָׁלוֹם עוֹלָם").words).toBe(2);
    expect(textStats("Tiếng Việt".normalize("NFD")).words).toBe(2);
    expect(textStats("می\u200Cخواهم بروم").words).toBe(2);
    expect(textStats("צה״ל").words).toBe(1);
  });
  it("each Chinese or Japanese character is a word, as Word counts them", () => {
    expect(textStats("我们今天去公园。").words).toBe(7);
    expect(textStats("東京タワーに行く").words).toBe(8);
    expect(textStats("用Python编程").words).toBe(4);
    expect(textStats("한국어 문장입니다").words).toBe(2);
  });
  it("Thai is split by the system's word breaker", () => {
    expect(textStats("สวัสดีครับ วันนี้อากาศดีมาก").words).toBeGreaterThan(4);
  });
  it("a number with a point, a comma or a colon is one word; list numbers aren't words", () => {
    expect(textStats("3.14 and 1,000 at 10:00").words).toBe(5);
    expect(textStats("1. First\n2. Second\n  1.1. Inner").words).toBe(3);
  });
});

describe("characters as the eye counts them", () => {
  it("an emoji family, a flag or an accent typed apart is one character", () => {
    expect(textStats("😀👨‍👩‍👧🇷🇺").chars).toBe(3);
    expect(textStats("e\u0301").chars).toBe(1);
    expect(textStats("Привет, мир").chars).toBe(11);
  });

  // Only a line's non-ASCII runs and their neighbours go through the breaker now (a line
  // with one emoji went through whole): the count is still the breaker's for the line.
  it("as the system's breaker counts the whole line, ASCII around clusters or not", () => {
    const breaker = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    const lines = [
      "1\uFE0F\u20E3 done #\uFE0F\u20E3", "Cafe\u0301 au lait e\u0301\u0301", "a\u0600b \u0600", "Line 1 😀 and 👍🏽 ok",
      "🇷🇺🇫🇷 x 🇷", "नमस्ते दुनिया", "a 👨\u200D👩\u200D👧 b c 😀", "ab😀cd😀ef😀", "x\u200Dy", "😀", "ab 😀  c 😀   d", "क्षत्रिय and ok",
      "가각 \u1100\u1161\u11A8 x", "text\u0301", "\u0301start", "a\r😀", "😀\rab", "\u0600", "plain ascii",
    ];
    const count = (line: string) => [...breaker.segment(line)].length;
    for (const line of lines) expect(textStats(line).chars, line).toBe(count(line));
    // …and broken all at once, a line's last cluster doesn't join the next one's first.
    expect(textStats(lines.join("\n")).chars).toBe(lines.reduce((n, line) => n + count(line), 0));
    expect(textStats(lines.join("\r\n")).chars).toBe(lines.reduce((n, line) => n + count(line), 0));
  });

  // Each call has its own cost: a 400 KB note with an emoji on every line took 140 ms a
  // count, broken line by line, whole lines; 60 ms now.
  it("a long note with an emoji on every line goes to the breaker in one call, emoji only", () => {
    const note = Array.from({ length: 10_000 }, (_, i) => `Line ${i} with some words here 😀 and more`).join("\n");
    const spy = vi.spyOn(Intl.Segmenter.prototype, "segment");
    try {
      expect(textStats(note).chars).toBe(note.length - 9_999 - 10_000);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0].length).toBeLessThan(10_000 * 6);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("what the editor hides or draws doesn't count", () => {
  const fence = "`".repeat(3);
  const drawing = `${fence}excalidraw\n${JSON.stringify({ elements: [{ type: "rectangle", id: "a1", x: 10, y: 20 }], appState: {}, files: {} })}\n${fence}`;
  it("a drawing's or a sheet's JSON", () => {
    expect(textStats(`Before\n${drawing}\nafter`)).toEqual({ words: 2, chars: 11 });
    expect(textStats(`${fence}univer\n{"sheets":{"s1":{"name":"Sheet1"}}}\n${fence}`).words).toBe(0);
    // A vault plugin's block language counts as one when asked.
    expect(noteStats(`${fence}chart\n{"a": 1}\n${fence}`, new Set(["chart"])).words).toBe(0);
  });
  it("an unclosed drawing fence is shown as code, so it counts", () => {
    expect(textStats(`${fence}excalidraw\nhello`).words).toBe(2);
  });
  it("ordinary code counts, a ^id inside it too", () => {
    expect(textStats(`${fence}js\nlet a = b ^c\n${fence}`).words).toBe(5);
  });
  it("a 4 MB pasted picture inside a drawing costs nothing", () => {
    const big = `${fence}excalidraw\n${JSON.stringify({ files: { a: { dataURL: "data:image/png;base64," + "QUJD".repeat(1_000_000) } } })}\n${fence}\nHi`;
    expect(textStats(big)).toEqual({ words: 1, chars: 2 });
  });
  it("table options, block marks, link phrases, progress and alarms", () => {
    expect(textStats('<!-- table-columns: {"0":{"type":"tag"}} -->\n| a | b |\n| --- | --- |\n| c | d |').words).toBe(4);
    expect(textStats("Go hiking on Saturday. ^hike")).toEqual({ words: 4, chars: 22 });
    expect(textStats("see [[Plan#^hike|the hike]]%%hiking on Saturday%%").words).toBe(3);
    expect(textStats("- [ ] Pay rent @⏰[2026-10-05 10:00 daily]").words).toBe(2);
    expect(textStats("## Tasks %%progress%%").words).toBe(1);
  });
  it("[dos] one [[ on a long line of # finishes fast; a phrase after a # link still goes", () => {
    const t0 = performance.now();
    expect(textStats("[[" + "#".repeat(80_000)).chars).toBe(80_002);
    expect(performance.now() - t0).toBeLessThan(200);
    expect(textStats("[[Plan#^a|x]]%%gone words%% [[Plan#^b#c|y]]%%gone%% [[p]]%%kept%%").words).toBe(4);
  });
  it("a picture or an embed has no words; a page link counts its name, not its folder", () => {
    expect(textStats("![[shot.png|200]] ![a cat](cat.png) text").words).toBe(1);
    expect(textStats("[[Projects/Plan]]").words).toBe(1);
    expect(textStats("| one<br>two |").words).toBe(2);
  });
  it("CRLF text reads the same", () => {
    expect(textStats(`Before\r\n${drawing.replace(/\n/g, "\r\n")}\r\nafter ^id\r\n`)).toEqual({ words: 2, chars: 11 });
  });
});
