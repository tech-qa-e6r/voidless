// ── What the AI features talk to ──
// One interface, so the AI window, the AI block of an automation and the tool loop
// never name a vendor: Anthropic and OpenAI stand behind it, chosen by the model
// (services.ts). Another one is a file like theirs and an entry in models.ts.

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
  /** What came as `input` can't be read. The model is told this instead of the tool being
   *  run, and calls it again. */
  unreadable?: string;
}

export interface AiToolResult {
  id: string;
  content: string;
  isError?: boolean;
}

export interface AiMessage {
  role: "user" | "assistant";
  text?: string;
  /** Assistant turns that called a tool: the reply's own `raw`, in place of `text`. */
  raw?: unknown[];
  /** User turns: what those calls returned. */
  toolResults?: AiToolResult[];
}

export interface AiRequest {
  model: string;
  system: string;
  messages: AiMessage[];
  tools?: AiToolDef[];
  /** No more calls: answer with what was read. The tools stay in the request — the model's
   *  reasoning is tied to them, and sending it back without them is refused. */
  answerNow?: boolean;
  /** The model's thinking comes out of this too. */
  maxTokens: number;
  /** How much the model thinks: "low" for a one-shot text edit, "medium" for the assistant. */
  effort: "low" | "medium" | "high";
  /** Cancels the request — the panel's Stop button. */
  signal?: AbortSignal;
}

export interface AiReply {
  text: string;
  toolUses: AiToolUse[];
  /** "end_turn" | "tool_use" | "max_tokens" | "refusal" | … */
  stopReason: string;
  /** The turn as the provider sent it, the model's reasoning included. It goes back with
   *  the tool results untouched: without it every step of a search starts from scratch,
   *  and a changed one is refused. */
  raw: unknown[];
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
  /** Streams the answer through `onText` and resolves with the whole of it. `onTool`: a
   *  tool call begins — its arguments can take a while to be written. */
  send(req: AiRequest, onText?: (delta: string) => void, onTool?: (name: string) => void): Promise<AiReply>;
}

/** Anything the provider refuses or fails at. */
export class AiError extends Error {}

/** The key is missing, wrong or revoked — the caller sends the user to Settings. */
export class AiAuthError extends AiError {}
