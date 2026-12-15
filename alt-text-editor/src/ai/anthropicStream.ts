// ── Reading Anthropic's event stream ──
// Kept apart from the request itself: the parts worth testing are how SSE frames
// are cut out of a byte stream that splits anywhere, and how the deltas add back
// up into an answer plus its tool calls.

import { AiError, type AiReply, type AiToolUse } from "./provider";

export interface SseEvent {
  type: string;
  data: Record<string, unknown>;
}

/**
 * Pulls whole `event:`/`data:` frames out of `buffer` and hands back what is left
 * over — a chunk boundary lands mid-frame often enough that dropping the tail
 * loses text.
 */
export function parseSse(buffer: string): { events: SseEvent[]; rest: string } {
  const events: SseEvent[] = [];
  let rest = buffer;
  for (;;) {
    const end = rest.indexOf("\n\n");
    if (end === -1) break;
    const frame = rest.slice(0, end);
    rest = rest.slice(end + 2);
    let type = "";
    const dataLines: string[] = [];
    for (const line of frame.split("\n")) {
      if (line.startsWith("event:")) type = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length === 0) continue;
    try {
      const data = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
      events.push({ type: type || String(data.type ?? ""), data });
    } catch {
      // A frame we cannot read is worse to guess at than to skip.
    }
  }
  return { events, rest };
}

export interface StreamState {
  text: string;
  toolUses: AiToolUse[];
  stopReason: string;
  /** Tool calls still arriving, by content-block index: their arguments stream as JSON text. */
  open: Map<number, { id: string; name: string; json: string }>;
}

export function emptyStream(): StreamState {
  return { text: "", toolUses: [], stopReason: "", open: new Map() };
}

/** Folds one event into the state, reporting text as it arrives. */
export function applyStreamEvent(
  state: StreamState,
  event: SseEvent,
  onText?: (delta: string) => void,
): void {
  const data = event.data as {
    index?: number;
    error?: { message?: string; type?: string };
    content_block?: { type?: string; id?: string; name?: string };
    delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string };
  };
  switch (event.type) {
    case "error":
      throw new AiError(data.error?.message ?? "the model stream reported an error");
    case "content_block_start":
      if (data.content_block?.type === "tool_use" && typeof data.index === "number") {
        state.open.set(data.index, {
          id: data.content_block.id ?? "",
          name: data.content_block.name ?? "",
          json: "",
        });
      }
      break;
    case "content_block_delta": {
      const delta = data.delta ?? {};
      if (delta.type === "text_delta" && delta.text) {
        state.text += delta.text;
        onText?.(delta.text);
      } else if (delta.type === "input_json_delta" && typeof data.index === "number") {
        const open = state.open.get(data.index);
        if (open) open.json += delta.partial_json ?? "";
      }
      break;
    }
    case "content_block_stop": {
      if (typeof data.index !== "number") break;
      const open = state.open.get(data.index);
      if (!open) break;
      state.open.delete(data.index);
      state.toolUses.push({ id: open.id, name: open.name, input: parseToolInput(open.json) });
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
  return { text: state.text, toolUses: state.toolUses, stopReason: state.stopReason };
}

/** The same answer out of a whole response body, for when the stream isn't available. */
export function replyFromMessage(json: unknown): AiReply {
  const message = (json ?? {}) as {
    content?: { type?: string; text?: string; id?: string; name?: string; input?: unknown }[];
    stop_reason?: string;
  };
  const blocks = message.content ?? [];
  const text = blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
  const toolUses: AiToolUse[] = blocks
    .filter((b) => b.type === "tool_use")
    .map((b) => ({
      id: b.id ?? "",
      name: b.name ?? "",
      input: (b.input && typeof b.input === "object" ? b.input : {}) as Record<string, unknown>,
    }));
  return { text, toolUses, stopReason: message.stop_reason ?? "" };
}
