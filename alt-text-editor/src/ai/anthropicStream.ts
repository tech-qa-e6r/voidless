// ── Reading Anthropic's event stream ──
// Kept apart from the request itself: the part worth testing is how the deltas add back
// up into the turn the model wrote — it goes back to the model exactly like that.

import { AiError, type AiReply, type AiToolUse } from "./provider";
import type { SseEvent } from "./sse";

/** One block of an answer — text, thinking or a tool call — as Anthropic writes it. */
type Block = Record<string, unknown>;

export interface StreamState {
  /** The turn's blocks, in order. */
  content: Block[];
  stopReason: string;
  /** Tool calls still arriving, by block index: their arguments stream as JSON text. */
  open: Map<number, string>;
}

export function emptyStream(): StreamState {
  return { content: [], stopReason: "", open: new Map() };
}

/** Folds one event into the state, reporting text as it arrives and a tool call as it begins. */
export function applyStreamEvent(
  state: StreamState,
  event: SseEvent,
  onText?: (delta: string) => void,
  onTool?: (name: string) => void,
): void {
  const data = event.data as {
    index?: number;
    error?: { message?: string; type?: string };
    content_block?: Block;
    delta?: {
      type?: string; text?: string; thinking?: string; signature?: string;
      partial_json?: string; stop_reason?: string;
    };
  };
  const at = data.index ?? -1;
  switch (event.type) {
    case "error":
      throw new AiError(data.error?.message ?? "the model stream reported an error");
    case "content_block_start":
      if (!data.content_block) break;
      state.content[at] = { ...data.content_block };
      if (data.content_block.type === "tool_use") {
        state.open.set(at, "");
        onTool?.(String(data.content_block.name ?? ""));
      }
      break;
    case "content_block_delta": {
      const block = state.content[at];
      const delta = data.delta ?? {};
      if (!block) break;
      if (delta.type === "text_delta" && delta.text) {
        block.text = `${block.text ?? ""}${delta.text}`;
        onText?.(delta.text);
      } else if (delta.type === "thinking_delta") {
        block.thinking = `${block.thinking ?? ""}${delta.thinking ?? ""}`;
      } else if (delta.type === "signature_delta") {
        block.signature = delta.signature;
      } else if (delta.type === "input_json_delta") {
        state.open.set(at, (state.open.get(at) ?? "") + (delta.partial_json ?? ""));
      }
      break;
    }
    case "content_block_stop": {
      const json = state.open.get(at);
      if (json === undefined) break;
      state.open.delete(at);
      state.content[at].input = parseToolInput(json);
      break;
    }
    case "message_delta":
      if (data.delta?.stop_reason) state.stopReason = data.delta.stop_reason;
      break;
    default:
      break; // message_start, ping, message_stop — nothing to keep
  }
}

/** Tool arguments arrive as a JSON string; an empty one means "no arguments". */
function parseToolInput(json: string): Record<string, unknown> {
  const trimmed = json.trim();
  if (trimmed === "") return {};
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new AiError(`the model sent arguments that are not JSON: ${trimmed.slice(0, 120)}`);
  }
}

export function finishStream(state: StreamState): AiReply {
  // Left out: a call the stream broke off in (it never got its arguments), and an empty
  // text block — the model can send one, but a request that has one is refused.
  const raw = state.content.filter((b, i) => !state.open.has(i) && (b.type !== "text" || b.text));
  return {
    text: raw.filter((b) => b.type === "text").map((b) => String(b.text)).join(""),
    toolUses: raw.filter((b) => b.type === "tool_use").map((b): AiToolUse => ({
      id: String(b.id ?? ""),
      name: String(b.name ?? ""),
      input: b.input as Record<string, unknown>,
    })),
    stopReason: state.stopReason,
    raw,
  };
}
