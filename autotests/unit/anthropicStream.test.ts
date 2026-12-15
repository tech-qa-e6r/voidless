import { describe, it, expect, vi } from "vitest";
import {
  parseSse, emptyStream, applyStreamEvent, finishStream, replyFromMessage,
} from "../../alt-text-editor/src/ai/anthropicStream";
import { AiError, isPartialReply } from "../../alt-text-editor/src/ai/provider";
import { supportsEffort } from "../../alt-text-editor/src/ai/models";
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
      frame("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Hel" } }) +
      frame("content_block_delta", { index: 0, delta: { type: "text_delta", text: "lo" } }) +
      frame("message_delta", { delta: { stop_reason: "end_turn" } }),
      onText,
    );
    expect(finishStream(state)).toEqual({ text: "Hello", toolUses: [], stopReason: "end_turn" });
    expect(onText.mock.calls.map((c) => c[0])).toEqual(["Hel", "lo"]);
  });

  it("reassembles a tool call from its JSON deltas", () => {
    const state = feed(
      frame("content_block_start", { index: 1, content_block: { type: "tool_use", id: "t1", name: "read_note" } }) +
      frame("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: '{"path":' } }) +
      frame("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: '"a.md"}' } }) +
      frame("content_block_stop", { index: 1 }) +
      frame("message_delta", { delta: { stop_reason: "tool_use" } }),
    );
    expect(finishStream(state)).toEqual({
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
    expect(state.toolUses[0].input).toEqual({});
  });

  it("raises on arguments that are not JSON, and on a stream error", () => {
    expect(() => feed(
      frame("content_block_start", { index: 0, content_block: { type: "tool_use", id: "t3", name: "x" } }) +
      frame("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: "{oops" } }) +
      frame("content_block_stop", { index: 0 }),
    )).toThrow(AiError);
    expect(() => feed(frame("error", { error: { message: "overloaded" } }))).toThrow(/overloaded/);
  });

  it("reads the same answer out of a whole message body", () => {
    expect(replyFromMessage({
      content: [
        { type: "text", text: "answer" },
        { type: "tool_use", id: "t9", name: "search_vault", input: { query: "x" } },
      ],
      stop_reason: "tool_use",
    })).toEqual({
      text: "answer",
      toolUses: [{ id: "t9", name: "search_vault", input: { query: "x" } }],
      stopReason: "tool_use",
    });
  });
});

describe("request shape", () => {
  it("sends effort only to models that have it", () => {
    expect(supportsEffort("claude-opus-5")).toBe(true);
    expect(supportsEffort("claude-sonnet-5")).toBe(true);
    expect(supportsEffort("claude-opus-4-8")).toBe(true);
    expect(supportsEffort("claude-haiku-4-5")).toBe(false);

    const base = { system: "s", messages: [{ role: "user" as const, text: "hi" }], maxTokens: 100, effort: "low" as const };
    expect(buildRequestBody({ ...base, model: "claude-opus-5" }).output_config).toEqual({ effort: "low" });
    expect(buildRequestBody({ ...base, model: "claude-haiku-4-5" }).output_config).toBeUndefined();
  });

  it("puts tool results before the text and tool calls after it", () => {
    expect(toAnthropicMessages([
      { role: "assistant", text: "looking", toolUses: [{ id: "t1", name: "read_note", input: { path: "a.md" } }] },
      { role: "user", toolResults: [{ id: "t1", content: "body", isError: true }] },
    ])).toEqual([
      {
        role: "assistant",
        content: [
          { type: "text", text: "looking" },
          { type: "tool_use", id: "t1", name: "read_note", input: { path: "a.md" } },
        ],
      },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "t1", content: "body", is_error: true }],
      },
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
    expect(isPartialReply(replyFromMessage({ content: [{ type: "text", text: "half" }] }).stopReason)).toBe(true);
  });

  it("lets a finished answer through", () => {
    expect(isPartialReply("end_turn")).toBe(false);
    expect(isPartialReply(replyFromMessage({ content: [], stop_reason: "end_turn" }).stopReason)).toBe(false);
    expect(isPartialReply("tool_use")).toBe(false);
  });
});
