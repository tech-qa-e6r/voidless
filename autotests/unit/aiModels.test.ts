import { describe, it, expect } from "vitest";
import { AI_SERVICES, CLAUDE_MODELS, DEFAULT_AI_MODEL, editTokenBudget, modelInUse, offeredModel, serviceOf, servicesWithKey } from "../../alt-text-editor/src/ai/models";
import { DEFAULT_CLAUDE_MODEL } from "../../alt-text-editor/src/plugins/anki/translate";

describe("editTokenBudget", () => {
  it("leaves a short edit room to think", () => {
    expect(editTokenBudget("")).toBe(4_000);
    expect(editTokenBudget("fix this")).toBeGreaterThan(4_000);
  });

  it("grows with the text, so a section is not cut off mid-rewrite", () => {
    // The answer to 30k characters of Cyrillic is about 20k tokens, and thinking comes on top.
    expect(editTokenBudget("x".repeat(30_000))).toBe(24_000);
  });

  it("stops growing at a ceiling", () => {
    expect(editTokenBudget("x".repeat(500_000))).toBe(32_000);
  });
});

describe("offeredModel", () => {
  const ids = AI_SERVICES.flatMap((s) => s.models.map((m) => m.id));

  it("starts on models that are in the list", () => {
    expect(ids).toContain(DEFAULT_AI_MODEL);
    expect(CLAUDE_MODELS.map((m) => m.id)).toContain(DEFAULT_CLAUDE_MODEL);
    for (const s of AI_SERVICES) expect(s.models.map((m) => m.id)).toContain(s.start);
  });

  it("has one model per family: a saved one couldn't be told from its neighbour", () => {
    for (const id of ids) expect(offeredModel(id, "fallback")).toBe(id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps a choice that is still offered", () => {
    for (const id of ids) expect(offeredModel(id, "fallback")).toBe(id);
  });

  it("moves a choice from an older build to the same family's current model", () => {
    expect(offeredModel("claude-opus-5", "fallback")).toBe("claude-opus-5-6");
    expect(offeredModel("claude-sonnet-5", "fallback")).toBe("claude-sonnet-5-6");
    expect(offeredModel("claude-haiku-4-5", "fallback")).toBe("claude-haiku-5-5");
    // The next version of ours, when it takes this one's place.
    expect(offeredModel("gpt-6.1-sol", "fallback")).toBe("gpt-6.2-sol");
    expect(offeredModel("gpt-6-astra", "fallback")).toBe("gpt-6.3-astra");
  });

  it("falls back when nothing usable was saved", () => {
    for (const saved of [undefined, null, "", 5, "gpt-5", "claude-fable-5"]) {
      expect(offeredModel(saved, "fallback")).toBe("fallback");
    }
  });
});

describe("modelInUse — whose key pays", () => {
  const ready = (claude: string, openai: string) => servicesWithKey({ claude, openai });

  it("nothing chosen: what the service with a key starts on", () => {
    expect(modelInUse("", ready("sk-ant", ""))).toBe("claude-opus-5-6");
    expect(modelInUse("", ready("", "sk-proj"))).toBe("gpt-6.2-sol");
    expect(modelInUse("", ready("sk-ant", "sk-proj"))).toBe("claude-opus-5-6");
  });

  it("the one chosen, while its service has a key", () => {
    expect(modelInUse("gpt-6-luna", ready("sk-ant", "sk-proj"))).toBe("gpt-6-luna");
    expect(modelInUse("claude-haiku-5-5", ready("sk-ant", "sk-proj"))).toBe("claude-haiku-5-5");
    // Its key taken out: the other service answers instead of an error about a missing key.
    expect(modelInUse("gpt-6-luna", ready("sk-ant", "  "))).toBe("claude-opus-5-6");
    expect(modelInUse("claude-haiku-5-5", ready("", "sk-proj"))).toBe("gpt-6.2-sol");
  });

  it("no key at all: still a model the list can show", () => {
    expect(modelInUse("", [])).toBe(DEFAULT_AI_MODEL);
    expect(modelInUse("gpt-6-luna", [])).toBe("gpt-6-luna");
  });

  it("every model belongs to its own service", () => {
    for (const s of AI_SERVICES) for (const m of s.models) expect(serviceOf(m.id)).toBe(s);
  });
});
