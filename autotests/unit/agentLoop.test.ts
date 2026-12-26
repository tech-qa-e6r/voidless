import { describe, it, expect, vi } from "vitest";
import { runAgentLoop } from "../../alt-text-editor/src/ai/agentLoop";
import type { AiReply, AiRequest, LlmProvider } from "../../alt-text-editor/src/ai/provider";

const answer = (text: string): AiReply => ({ text, toolUses: [], stopReason: "end_turn", raw: [{ type: "text", text }] });
const asks = (id: string, name: string, input: Record<string, unknown>): AiReply => ({
  text: "", toolUses: [{ id, name, input }], stopReason: "tool_use",
  raw: [{ type: "thinking", signature: `sig-${id}` }, { type: "tool_use", id, name, input }],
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
  model: "claude-opus-5-6",
  system: "sys",
  question: "where are my alarms?",
  tools: [{ name: "read_note", description: "", schema: {} }],
};

describe("the assistant's loop", () => {
  it("returns the answer when no tool is asked for", async () => {
    const { provider, requests } = fakeProvider([answer("in plan.md")]);
    const out = await runAgentLoop({ ...base, provider, runTool: () => ({ content: "" }) });
    expect(out).toEqual({ text: "in plan.md", calls: [], hitStepLimit: false, cutOff: false });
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

  it("feeds a tool result back after the turn that asked for it, as it came", async () => {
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
      { role: "assistant", raw: asks("t1", "read_note", { path: "plan.md" }).raw },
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

  it("caps the search, asks for an answer with no more calls and says it was capped", async () => {
    const more = asks("t", "read_note", {});
    const { provider, requests } = fakeProvider([more, more, answer("what I have so far")]);
    const out = await runAgentLoop({
      ...base, provider, maxSteps: 2,
      runTool: () => ({ content: "more" }),
    });
    expect(requests.map((r) => r.answerNow)).toEqual([false, false, true]);
    // The tools stay: the model's reasoning is tied to them.
    for (const r of requests) expect(r.tools).toEqual(base.tools);
    expect(out).toMatchObject({ text: "what I have so far", hitStepLimit: true });
    expect(out.calls).toHaveLength(2);
  });

  it("says when the answer broke off before its end", async () => {
    const { provider } = fakeProvider([{ ...answer("half of"), stopReason: "max_tokens" }]);
    const out = await runAgentLoop({ ...base, provider, runTool: () => ({ content: "" }) });
    expect(out).toMatchObject({ text: "half of", cutOff: true });
  });

  it("doesn't run a call asked for past the cap", async () => {
    const { provider, requests } = fakeProvider([asks("t", "read_note", {})]);
    const runTool = vi.fn(() => ({ content: "more" }));
    const out = await runAgentLoop({ ...base, provider, maxSteps: 2, runTool });
    expect(requests).toHaveLength(3);
    expect(runTool).toHaveBeenCalledTimes(2);
    expect(out.hitStepLimit).toBe(true);
  });
});
