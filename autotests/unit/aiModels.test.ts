import { describe, it, expect } from "vitest";
import { CLAUDE_MODELS, DEFAULT_AI_MODEL, editTokenBudget, supportsEffort } from "../../alt-text-editor/src/ai/models";

describe("editTokenBudget", () => {
  it("gives a short edit the slack it always had", () => {
    expect(editTokenBudget("fix this")).toBe(4000);
    expect(editTokenBudget("")).toBe(4000);
  });

  it("grows with the text, so a section is not cut off mid-rewrite", () => {
    // A section of ~20k characters needs far more room than the old fixed cap.
    expect(editTokenBudget("x".repeat(20_000))).toBe(10_000);
  });

  it("stops growing at a ceiling", () => {
    expect(editTokenBudget("x".repeat(500_000))).toBe(16_000);
  });
});

describe("supportsEffort", () => {
  it("is on for the models the app offers", () => {
    expect(supportsEffort(DEFAULT_AI_MODEL)).toBe(true);
    expect(supportsEffort("claude-sonnet-5")).toBe(true);
    expect(supportsEffort("claude-opus-4-6")).toBe(true);
  });

  it("is off for 4.5 and older, which answer 400 to the field", () => {
    expect(supportsEffort("claude-haiku-4-5")).toBe(false);
    expect(supportsEffort("claude-sonnet-4-5")).toBe(false);
    expect(supportsEffort("claude-3-7-sonnet-latest")).toBe(false);
  });

  it("agrees with the list Settings shows", () => {
    // Haiku 4.5 is offered and must not get the field; the rest must.
    expect(CLAUDE_MODELS.map((m) => supportsEffort(m.id))).toEqual([false, true, true]);
  });
});
