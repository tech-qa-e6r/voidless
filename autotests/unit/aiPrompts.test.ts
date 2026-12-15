import { describe, it, expect } from "vitest";
import { EDIT_ACTIONS, editInstruction } from "../../alt-text-editor/src/ai/prompts";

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
