// ── Reading OpenAI's answers ──
// Its event stream and its errors. A turn is a list of items — reasoning, messages, tool
// calls — and each comes whole once it's done; the deltas are for showing it as it's written.

import { t } from "../i18n";
import { overloaded, tooManyRequests, type ApiError } from "./http";
import { AiError, type AiReply, type AiToolUse } from "./provider";
import type { SseEvent } from "./sse";

export const OPENAI = "OpenAI";
const SITE = "platform.openai.com";

type Item = Record<string, unknown>;

export interface StreamState {
  /** The turn's items by their place in it, each as it was when done. */
  items: Item[];
  /** What each message has said so far, by its item's place. */
  text: Map<number, string>;
  /** How the turn ended: "completed", "incomplete" and why; "" — it hasn't. */
  status: string;
  reason: string;
}

export function emptyStream(): StreamState {
  return { items: [], text: new Map(), status: "", reason: "" };
}

/** Folds one event into the state, reporting text as it arrives and a tool call as it begins. */
export function applyStreamEvent(
  state: StreamState,
  event: SseEvent,
  onText?: (delta: string) => void,
  onTool?: (name: string) => void,
): void {
  const data = event.data as {
    output_index?: number;
    delta?: string;
    item?: Item;
    error?: ApiError;
    response?: { status?: string; error?: ApiError | null; incomplete_details?: { reason?: string } | null };
  };
  const at = data.output_index ?? 0;
  switch (event.type) {
    case "error":
    case "response.failed":
      throw brokenOff(data.response?.error ?? data.error ?? (data as ApiError));
    case "response.output_item.added":
      if (data.item?.type === "function_call") onTool?.(String(data.item.name ?? ""));
      break;
    case "response.output_text.delta":
      if (!data.delta) break;
      // A remark, then the answer: two messages, not one paragraph.
      if (state.text.size && !state.text.has(at)) onText?.("\n\n");
      state.text.set(at, (state.text.get(at) ?? "") + data.delta);
      onText?.(data.delta);
      break;
    case "response.output_item.done":
      if (data.item) state.items[at] = data.item;
      break;
    case "response.completed":
    case "response.incomplete":
      state.status = event.type.slice("response.".length);
      state.reason = data.response?.incomplete_details?.reason ?? "";
      break;
    default:
      break; // response.created, …in_progress, the parts' own beginnings and ends
  }
}

export function finishStream(state: StreamState): AiReply {
  // Left out: a call it was cut off in, and the reasoning that led to it — sent back
  // without what followed it, reasoning is refused.
  const raw = state.items.filter((i) => !(i.type === "function_call" && i.status === "incomplete"));
  while (raw[raw.length - 1]?.type === "reasoning") raw.pop();
  const toolUses = raw.filter((i) => i.type === "function_call").map(readCall);
  // Remarks made on the way are marked apart from the answer, when there is one.
  const answer = new Set(state.items.flatMap((i, at) => (i.phase === "final_answer" ? [at] : [])));
  return {
    text: [...state.text].flatMap(([at, said]) => (!answer.size || answer.has(at) ? [said] : [])).join("\n\n"),
    toolUses,
    stopReason: refused(state) ? "refusal"
      : state.status === "incomplete" ? "max_tokens"
      : state.status && toolUses.length ? "tool_use"
      : state.status && "end_turn",
    raw,
  };
}

/** The model declined (it says so in a part of its own), or a filter stopped it. */
const refused = (state: StreamState) => state.reason === "content_filter"
  || state.items.some((i) => Array.isArray(i.content) && (i.content as Item[]).some((part) => part.type === "refusal"));

function readCall(item: Item): AiToolUse {
  const use = { id: String(item.call_id ?? ""), name: String(item.name ?? "") };
  try {
    // No arguments at all is a call without any.
    const input = JSON.parse(String(item.arguments || "{}")) as unknown;
    if (input && typeof input === "object") return { ...use, input: input as Record<string, unknown> };
    return { ...use, input: {}, unreadable: "The arguments must be a JSON object. Call the tool again." };
  } catch (e) {
    // Its arguments aren't held to the schema (see toOpenAiTools), nor to JSON.
    return { ...use, input: {}, unreadable: `The arguments are not valid JSON (${(e as Error).message}). Call the tool again.` };
  }
}

/** Nothing left to pay with: it comes as "too many requests", and waiting doesn't help. */
export function outOfMoney({ code, type }: ApiError): AiError | null {
  if (/_(spend|usage)_limit_exceeded$/.test(String(code))) {
    return new AiError(t("Your OpenAI account has reached its spending limit — see {site}.", { site: SITE }));
  }
  if (code === "credit_balance_exhausted" || code === "insufficient_quota" || type === "insufficient_quota") {
    return new AiError(t("Your OpenAI API balance is empty — top it up at {site}. A ChatGPT subscription is separate and doesn't cover it.", { site: SITE }));
  }
  return null;
}

/** An error that came in the middle of an answer: there's no status, only its code. */
function brokenOff(error: ApiError): AiError {
  const code = String(error.code ?? "");
  return outOfMoney(error)
    ?? (code === "rate_limit_exceeded" ? tooManyRequests(OPENAI)
      : code.startsWith("server_") ? overloaded(OPENAI, code)
      : new AiError(`${OPENAI}: ${typeof error.message === "string" ? error.message : code || "the answer broke off"}`));
}
