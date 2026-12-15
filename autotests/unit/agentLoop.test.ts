import { describe, it, expect, vi } from "vitest";
import { runAgentLoop } from "../../alt-text-editor/src/ai/agentLoop";
import type { AiReply, AiRequest, LlmProvider } from "../../alt-text-editor/src/ai/provider";

const answer = (text: string): AiReply => ({ text, toolUses: [], stopReason: "end_turn" });
const asks = (id: string, name: string, input: Record<string, unknown>): AiReply => ({
  text: "", toolUses: [{ id, name, input }], stopReason: "tool_use",
});

/** Plays a scripted list of replies and records what it was asked. */
function fakeProvider(script: AiReply[]) {
  const requests: AiRequest[] = [];
  const provider: LlmProvider = {
    id: "fake",
    send: async (req) => {
      requests.push(req);
      return script[Math.min(requests.length - 1, script.length - 1)];
    },
  };
  return { provider, requests };
}

const base = {
  model: "claude-opus-5",
  system: "sys",
  question: "where are my alarms?",
  tools: [{ name: "read_note", description: "", schema: {} }],
};

describe("research loop", () => {
  it("returns the answer when no tool is asked for", async () => {
    const { provider, requests } = fakeProvider([answer("in plan.md")]);
    const out = await runAgentLoop({ ...base, provider, runTool: () => ({ content: "" }) });
    expect(out).toEqual({ text: "in plan.md", calls: [], hitStepLimit: false });
    expect(requests).toHaveLength(1);
  });

  it("puts earlier turns in front of the new question", async () => {
    const { provider, requests } = fakeProvider([answer("still plan.md")]);
    await runAgentLoop({
      ...base, provider, runTool: () => ({ content: "" }),
      history: [{ role: "user", text: "first" }, { role: "assistant", text: "answer" }],
    });
    expect(requests[0].messages.map((m) => m.text)).toEqual(["first", "answer", "where are my alarms?"]);
  });

  it("feeds a tool result back and echoes the call that asked for it", async () => {
    const { provider, requests } = fakeProvider([asks("t1", "read_note", { path: "plan.md" }), answer("found it")]);
    const onToolCall = vi.fn();
    const out = await runAgentLoop({
      ...base, provider, onToolCall,
      runTool: (call) => ({ content: `body of ${String(call.input.path)}` }),
    });

    expect(out.text).toBe("found it");
    expect(out.calls).toEqual([{ name: "read_note", input: { path: "plan.md" } }]);
    expect(onToolCall).toHaveBeenCalledWith({ name: "read_note", input: { path: "plan.md" } });
    expect(requests[1].messages).toEqual([
      { role: "user", text: "where are my alarms?" },
      { role: "assistant", text: "", toolUses: [{ id: "t1", name: "read_note", input: { path: "plan.md" } }] },
      { role: "user", toolResults: [{ id: "t1", content: "body of plan.md", isError: undefined }] },
    ]);
  });

  it("hands a failing tool back to the model instead of throwing", async () => {
    const { provider, requests } = fakeProvider([asks("t1", "read_note", {}), answer("never mind")]);
    const out = await runAgentLoop({
      ...base, provider,
      runTool: () => { throw new Error("disk gone"); },
    });
    expect(out.text).toBe("never mind");
    expect(requests[1].messages[2]).toEqual({
      role: "user",
      toolResults: [{ id: "t1", content: "The tool failed: disk gone", isError: true }],
    });
  });

  it("caps the search and asks for an answer with no tools left", async () => {
    const { provider, requests } = fakeProvider([asks("t", "read_note", {})]);
    const out = await runAgentLoop({
      ...base, provider, maxSteps: 2,
      runTool: () => ({ content: "more" }),
    });
    expect(requests).toHaveLength(3);
    expect(requests[0].tools).toHaveLength(1);
    expect(requests[2].tools).toBeUndefined();
    expect(out.hitStepLimit).toBe(true);
    // Two rounds of tools; the third pass had none to offer, so none were run.
    expect(out.calls).toHaveLength(2);
  });
});
