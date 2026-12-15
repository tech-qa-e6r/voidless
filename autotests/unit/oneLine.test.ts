import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { isHidden, oneLine } from "../../alt-text-editor/src/oneLine";

/** The ranges the backend's own dialogs hide (is_hidden in trust.rs), read off the source. */
function rustHidden(): [number, number][] {
  const src = readFileSync(resolve(__dirname, "../../alt-text-editor/src-tauri/src/trust.rs"), "utf-8");
  const body = /fn is_hidden[\s\S]*?const HIDDEN: \[\(u32, u32\); \d+\] = \[([\s\S]*?)\];/.exec(src)?.[1];
  if (!body) throw new Error("is_hidden's HIDDEN not found in trust.rs");
  return [...body.matchAll(/\((0x[0-9a-f]+), (0x[0-9a-f]+)\)/gi)].map((m) => [Number(m[1]), Number(m[2])]);
}

const ch = (c: number) => String.fromCodePoint(c);

describe("oneLine — a name someone else wrote, as one line", () => {
  it("line breaks and a right-to-left mark can't reword the dialog", () => {
    expect(oneLine("Tidy” moves 0 notes.\n\nNothing is deleted.\r\n")).toBe("Tidy” moves 0 notes. Nothing is deleted.");
    expect(oneLine("invoice‮gnp.exe")).toBe("invoice gnp.exe");
    expect(oneLine("a b c")).toBe("a b c");
  });

  it("hides every range the backend hides — and the letters around them stay", () => {
    const ranges = rustHidden();
    expect(ranges.length).toBeGreaterThanOrEqual(18);
    for (const [a, b] of ranges) {
      for (const c of [a, Math.floor((a + b) / 2), b]) {
        expect(isHidden(ch(c)), c.toString(16)).toBe(true);
        expect(oneLine(`x${ch(c)}y`), c.toString(16)).toBe("x y");
      }
    }
    // Just outside each range: shown, unless another range starts there.
    const inAny = (c: number) => ranges.some(([a, b]) => c >= a && c <= b);
    for (const [a, b] of ranges) {
      for (const c of [a - 1, b + 1]) if (c >= 0 && !inAny(c)) expect(isHidden(ch(c)), c.toString(16)).toBe(false);
    }
  });

  it("the blank-looking letters the backend's test names (Hangul fillers, a tag letter, blank Braille)", () => {
    expect(oneLine("aㅤᅟ\u{e0041}b⠀")).toBe("a b");
    expect(oneLine("Spell​check‮txt.exe\u0007")).toBe("Spell check txt.exe");
    expect(oneLine("x͏឴᠋️ﾠy")).toBe("x y");
  });

  it("an ordinary name stays as it is; a long one is cut", () => {
    expect(oneLine("Weekly review — Inbox")).toBe("Weekly review — Inbox");
    expect(oneLine("Задачи на неделю 🗂")).toBe("Задачи на неделю 🗂");
    expect(oneLine("x".repeat(100))).toBe(`${"x".repeat(59)}…`);
  });
});
