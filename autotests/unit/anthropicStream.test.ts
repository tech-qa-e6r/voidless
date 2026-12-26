import { describe, it, expect, vi } from "vitest";
import { emptyStream, applyStreamEvent, finishStream } from "../../alt-text-editor/src/ai/anthropicStream";
import { parseSse } from "../../alt-text-editor/src/ai/sse";
import { AiError, isPartialReply } from "../../alt-text-editor/src/ai/provider";
import { buildRequestBody, toAnthropicMessages } from "../../alt-text-editor/src/ai/anthropic";

const frame = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;

describe("SSE framing", () => {
  it("cuts whole frames and keeps the unfinished tail", () => {
    const buffer = frame("ping", { type: "ping" }) + 'event: message_stop\ndata: {"type":"mes';
    const { events, rest } = parseSse(buffer);
    expect(events.map((e) => e.type)).toEqual(["ping"]);
    expect(rest).toBe('event: message_stop\ndata: {"type":"mes');
  });

  it("reads a frame that arrived in two chunks", () => {
    const whole = frame("content_block_delta", {
      type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" },
    });
    const split = whole.length - 6;
    const first = parseSse(whole.slice(0, split));
    expect(first.events).toEqual([]);
    const second = parseSse(first.rest + whole.slice(split));
    expect(second.events[0].data.index).toBe(0);
  });

  it("skips a frame it cannot parse rather than guessing", () => {
    const { events } = parseSse("event: bad\ndata: {oops\n\n" + frame("ping", { type: "ping" }));
    expect(events.map((e) => e.type)).toEqual(["ping"]);
  });
});

describe("folding the stream into a reply", () => {
  const feed = (raw: string, onText?: (d: string) => void) => {
    const state = emptyStream();
    for (const event of parseSse(raw).events) applyStreamEvent(state, event, onText);
    return state;
  };

  it("accumulates text and reports every delta", () => {
    const onText = vi.fn();
    const state = feed(
      frame("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) +
      frame("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Hel" } }) +
      frame("content_block_delta", { index: 0, delta: { type: "text_delta", text: "lo" } }) +
      frame("message_delta", { delta: { stop_reason: "end_turn" } }),
      onText,
    );
    expect(finishStream(state)).toEqual({
      text: "Hello", toolUses: [], stopReason: "end_turn", raw: [{ type: "text", text: "Hello" }],
    });
    expect(onText.mock.calls.map((c) => c[0])).toEqual(["Hel", "lo"]);
  });

  it("reassembles a tool call from its JSON deltas", () => {
    const state = feed(
      frame("content_block_start", { index: 0, content_block: { type: "tool_use", id: "t1", name: "read_note", input: {} } }) +
      frame("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: '{"path":' } }) +
      frame("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: '"a.md"}' } }) +
      frame("content_block_stop", { index: 0 }) +
      frame("message_delta", { delta: { stop_reason: "tool_use" } }),
    );
    expect(finishStream(state)).toMatchObject({
      text: "",
      toolUses: [{ id: "t1", name: "read_note", input: { path: "a.md" } }],
      stopReason: "tool_use",
    });
  });

  it("treats a tool call with no arguments as an empty object", () => {
    const state = feed(
      frame("content_block_start", { index: 0, content_block: { type: "tool_use", id: "t2", name: "list_notes" } }) +
      frame("content_block_stop", { index: 0 }),
    );
    expect(finishStream(state).toolUses[0].input).toEqual({});
  });

  it("keeps the model's reasoning, so the turn can go back as it came", () => {
    const state = feed(
      // Its text is left empty by default; the signature is what the API reads.
      frame("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }) +
      frame("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "" } }) +
      frame("content_block_delta", { index: 0, delta: { type: "signature_delta", signature: "sig==" } }) +
      frame("content_block_stop", { index: 0 }) +
      frame("content_block_start", { index: 1, content_block: { type: "text", text: "" } }) +
      frame("content_block_stop", { index: 1 }) +
      frame("content_block_start", { index: 2, content_block: { type: "tool_use", id: "t1", name: "read_note", input: {} } }) +
      frame("content_block_delta", { index: 2, delta: { type: "input_json_delta", partial_json: '{"path":"a.md"}' } }) +
      frame("content_block_stop", { index: 2 }),
    );
    expect(finishStream(state).raw).toEqual([
      { type: "thinking", thinking: "", signature: "sig==" },
      { type: "tool_use", id: "t1", name: "read_note", input: { path: "a.md" } },
    ]);
  });

  it("drops a tool call the stream broke off in", () => {
    const state = feed(
      frame("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) +
      frame("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Let me look" } }) +
      frame("content_block_stop", { index: 0 }) +
      frame("content_block_start", { index: 1, content_block: { type: "tool_use", id: "t1", name: "read_note", input: {} } }) +
      frame("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: '{"pa' } }),
    );
    expect(finishStream(state)).toEqual({
      text: "Let me look", toolUses: [], stopReason: "", raw: [{ type: "text", text: "Let me look" }],
    });
  });

  it("raises on arguments that are not JSON, and on a stream error", () => {
    expect(() => feed(
      frame("content_block_start", { index: 0, content_block: { type: "tool_use", id: "t3", name: "x" } }) +
      frame("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: "{oops" } }) +
      frame("content_block_stop", { index: 0 }),
    )).toThrow(AiError);
    expect(() => feed(frame("error", { error: { message: "overloaded" } }))).toThrow(/overloaded/);
  });
});

describe("request shape", () => {
  const base = {
    model: "claude-opus-5-6", system: "s", messages: [{ role: "user" as const, text: "hi" }],
    maxTokens: 100, effort: "low" as const,
  };
  const tools = [{ name: "read_note", description: "", schema: {} }];

  it("asks for the effort it was given", () => {
    expect(buildRequestBody(base).output_config).toEqual({ effort: "low" });
  });

  it("keeps the tools on the last step and forbids calling them", () => {
    expect(buildRequestBody({ ...base, tools })).not.toHaveProperty("tool_choice");
    const last = buildRequestBody({ ...base, tools, answerNow: true });
    expect(last.tools).toEqual(buildRequestBody({ ...base, tools }).tools);
    expect(last.tool_choice).toEqual({ type: "none" });
    // Without tools the field alone is refused.
    expect(buildRequestBody({ ...base, answerNow: true })).not.toHaveProperty("tool_choice");
  });

  it("sends the model's own turn as it came, then the tool results", () => {
    const raw = [
      { type: "thinking", thinking: "", signature: "sig==" },
      { type: "tool_use", id: "t1", name: "read_note", input: { path: "a.md" } },
    ];
    expect(toAnthropicMessages([
      { role: "user", text: "where?" },
      { role: "assistant", raw },
      { role: "user", toolResults: [{ id: "t1", content: "body", isError: true }] },
    ])).toEqual([
      { role: "user", content: [{ type: "text", text: "where?" }] },
      { role: "assistant", content: raw },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "body", is_error: true }] },
    ]);
  });
});

describe("isPartialReply", () => {
  // A rewrite that stopped early is not a rewrite of the whole selection: applying it
  // would delete the tail the model never reached, and the diff ticks every hunk by default.
  it("counts a budget-truncated answer as partial", () => {
    expect(isPartialReply("max_tokens")).toBe(true);
  });

  it("counts a stream that never reported a stop reason as partial", () => {
    expect(isPartialReply(finishStream(emptyStream()).stopReason)).toBe(true);
  });

  it("lets a finished answer through", () => {
    expect(isPartialReply("end_turn")).toBe(false);
    expect(isPartialReply("tool_use")).toBe(false);
  });
});
