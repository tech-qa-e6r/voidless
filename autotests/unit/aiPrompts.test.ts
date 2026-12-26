import { describe, it, expect } from "vitest";
import { ASSISTANT_SYSTEM, EDIT_ACTIONS, askPrompt, editInstruction } from "../../alt-text-editor/src/ai/prompts";

const solo = (id: string) => EDIT_ACTIONS.find((a) => a.id === id)!.instruction;

describe("editInstruction", () => {
  it("keeps a single point's own wording", () => {
    for (const a of EDIT_ACTIONS) expect(editInstruction([a.id])).toBe(a.instruction);
  });

  it("adds the person's words to a single point", () => {
    expect(editInstruction(["improve"], "  make it formal ")).toBe(`${solo("improve")} Also: make it formal.`);
    expect(editInstruction(["improve"], "Be brief!")).toBe(`${solo("improve")} Also: Be brief!`);
  });

  it("is just the person's words when no point is ticked", () => {
    expect(editInstruction([], "translate to French")).toBe("translate to French");
    expect(editInstruction([], "   ")).toBe("");
  });

  it("merges several points into one edit without the solo restrictions", () => {
    const s = editInstruction(["grammar", "improve", "shorten"]);
    expect(s).toBe(
      "Edit this text: make it read better, keeping its meaning; say the same thing in noticeably " +
      "fewer words; correct spelling, grammar and punctuation.",
    );
    // Fix grammar alone forbids rewording, Improve alone keeps the length — together they can't.
    expect(s).not.toMatch(/change nothing else/i);
    expect(s).not.toMatch(/length roughly the same/i);
  });

  it("with Continue, asks for the edited text followed by the continuation", () => {
    const s = editInstruction(["continue", "grammar"], "keep it short");
    expect(s).toBe(
      "Edit this text: correct spelling, grammar and punctuation; then continue it in the same voice. " +
      "Also: keep it short. Reply with the edited text followed by the continuation.",
    );
    expect(s).not.toMatch(/continuation only/i);
  });

  it("ignores ids it does not know", () => {
    expect(editInstruction(["shorten", "nope"])).toBe(solo("shorten"));
  });
});

describe("askPrompt: what a question travels with", () => {
  const at = { now: new Date(2026, 11, 22, 9, 5), mac: true };

  it("says the day and the time, and what's open", () => {
    expect(askPrompt("What's next?", { ...at, open: "Work/Plan.md" })).toBe(
      "<context>\nNow: Tuesday 2026-12-22 09:05\nComputer: Mac\nOpen in the app: Work/Plan.md\n</context>\n\nWhat's next?",
    );
    expect(askPrompt("?", at)).toContain("Open in the app: nothing");
  });

  it("says which keys the person has: the guide names a Mac's", () => {
    expect(askPrompt("?", { ...at, mac: false })).toContain("\nComputer: Windows (Ctrl for ⌘, Alt for ⌥)\n");
  });

  it("tells a selected text from the paragraph the cursor is in, and where it is", () => {
    const picked = askPrompt("Shorter", { ...at, text: { text: "a\nb", path: "Plan.md", picked: true } });
    expect(picked).toContain("Attached: the text selected in Plan.md:\n<<<\na\nb\n>>>");
    expect(askPrompt("?", { ...at, text: { text: "a", picked: false } })).toContain("Attached: the paragraph with the cursor:\n<<<");
  });

  it("tells what became of the earlier cards", () => {
    const s = askPrompt("Add a column", { ...at, cards: ["board Trips/Lisbon.base — applied", "note A.md — not applied yet"] });
    expect(s).toContain("Your cards so far: board Trips/Lisbon.base — applied; note A.md — not applied yet");
  });

  it("keeps what changes out of the system prompt: it's read from the cache", () => {
    expect(ASSISTANT_SYSTEM).not.toMatch(/\b20\d\d-\d\d-\d\d \d\d:\d\d\b.*now/i);
    expect(ASSISTANT_SYSTEM).not.toContain(String(new Date().getFullYear() + 1));
  });
});
