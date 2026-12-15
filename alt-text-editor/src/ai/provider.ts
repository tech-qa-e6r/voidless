// ── What the AI features talk to ──
// One interface, so the panel, the editor commands and the research loop never
// name a vendor. Anthropic is the only implementation today (its key and its
// endpoint were already wired for the Anki translator); OpenAI and Gemini fit
// behind the same three types when they're worth adding.

export interface AiToolDef {
  name: string;
  description: string;
  /** JSON Schema for the arguments. */
  schema: Record<string, unknown>;
}

export interface AiToolUse {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface AiToolResult {
  id: string;
  content: string;
  isError?: boolean;
}

export interface AiMessage {
  role: "user" | "assistant";
  /** The turn's prose. Empty on a turn that is only tool traffic. */
  text?: string;
  /** Assistant turns: the calls it asked for, echoed back so the model sees them. */
  toolUses?: AiToolUse[];
  /** User turns: what those calls returned. */
  toolResults?: AiToolResult[];
}

export interface AiRequest {
  model: string;
  system: string;
  messages: AiMessage[];
  tools?: AiToolDef[];
  maxTokens: number;
  /** "low" for a one-shot text edit, "high" for research. Dropped for models without it. */
  effort?: "low" | "medium" | "high";
  /** Cancels the request — the panel's Stop button. */
  signal?: AbortSignal;
  /** Milliseconds before the request is given up on. */
  timeoutMs?: number;
}

export interface AiReply {
  text: string;
  toolUses: AiToolUse[];
  /** "end_turn" | "tool_use" | "max_tokens" | "refusal" | … */
  stopReason: string;
}

/**
 * True when the answer stopped before its end: the token budget ran out, or the stream
 * never delivered a stop reason (a complete answer always carries one). Such a reply is
 * a fragment — safe to insert or copy, never a stand-in for the text it was rewriting.
 */
export function isPartialReply(stopReason: string): boolean {
  return stopReason === "max_tokens" || stopReason === "";
}

export interface LlmProvider {
  id: string;
  /** Streams the answer through `onText` and resolves with the whole of it. */
  send(req: AiRequest, onText?: (delta: string) => void): Promise<AiReply>;
}

/** Anything the provider refuses or fails at. */
export class AiError extends Error {}

/** The key is missing, wrong or revoked — the caller sends the user to Settings. */
export class AiAuthError extends AiError {}
