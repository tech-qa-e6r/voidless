// ── The Anthropic side of LlmProvider ──
// Goes through Rust (plugin-http) so the webview's CORS rules don't apply — the
// same route the Anki translator already uses, with its key and its capability
// entry. The response is read as a stream where the platform gives us one and in
// a single piece where it doesn't; both end in the same AiReply.

import { fetch } from "@tauri-apps/plugin-http";
import { supportsEffort } from "./models";
import { t } from "../i18n";
import {
  AiAuthError, AiError,
  type AiMessage, type AiReply, type AiRequest, type AiToolDef, type LlmProvider,
} from "./provider";
import {
  applyStreamEvent, emptyStream, finishStream, parseSse, replyFromMessage,
} from "./anthropicStream";

const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";
const DEFAULT_TIMEOUT_MS = 120_000;

type Block = Record<string, unknown>;

/** Our neutral messages in the shape the Messages API wants. */
export function toAnthropicMessages(messages: AiMessage[]): { role: string; content: Block[] }[] {
  return messages.map((m) => {
    const content: Block[] = [];
    for (const result of m.toolResults ?? []) {
      content.push({
        type: "tool_result",
        tool_use_id: result.id,
        content: result.content,
        ...(result.isError ? { is_error: true } : {}),
      });
    }
    if (m.text) content.push({ type: "text", text: m.text });
    for (const use of m.toolUses ?? []) {
      content.push({ type: "tool_use", id: use.id, name: use.name, input: use.input });
    }
    return { role: m.role, content };
  });
}

export function toAnthropicTools(tools: AiToolDef[]): Block[] {
  return tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema }));
}

export function buildRequestBody(req: AiRequest): Block {
  return {
    model: req.model,
    max_tokens: req.maxTokens,
    system: req.system,
    messages: toAnthropicMessages(req.messages),
    stream: true,
    ...(req.tools?.length ? { tools: toAnthropicTools(req.tools) } : {}),
    // Thinking is left at the model's default (adaptive on the 5 family); effort is
    // how this app asks for less of it, and older models reject the field outright.
    ...(req.effort && supportsEffort(req.model) ? { output_config: { effort: req.effort } } : {}),
  };
}

/** Reads the body as it arrives, or in one piece if this platform can't stream it. */
async function readReply(res: Response, onText?: (delta: string) => void): Promise<AiReply> {
  const state = emptyStream();
  const reader = res.body?.getReader?.();
  if (!reader) {
    const { events } = parseSse(`${await res.text()}\n\n`);
    for (const event of events) applyStreamEvent(state, event, onText);
    return finishStream(state);
  }
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const { events, rest } = parseSse(buffer);
    buffer = rest;
    for (const event of events) applyStreamEvent(state, event, onText);
  }
  return finishStream(state);
}

/**
 * Anthropic answers a non-streaming error with a JSON body even when `stream` was
 * asked for, so a failure is reported by status, not by frame.
 */
async function failureFor(res: Response): Promise<AiError> {
  const body = (await res.text()).slice(0, 300);
  if (res.status === 401 || res.status === 403) {
    return new AiAuthError(t("Claude rejected the API key ({status}). Check it in Settings.", { status: res.status }));
  }
  if (res.status === 429) return new AiError(t("Claude is rate-limiting this key — try again shortly."));
  return new AiError(`Claude API ${res.status}: ${body}`);
}

export function createAnthropicProvider(getKey: () => string): LlmProvider {
  return {
    id: "anthropic",
    async send(req, onText) {
      const key = getKey().trim();
      if (!key) throw new AiAuthError(t("No Claude API key — add one in Settings."));

      // Its own controller so a timeout can cancel the read, chained to the
      // caller's signal so the panel's Stop button still works.
      const controller = new AbortController();
      const abort = () => controller.abort();
      req.signal?.addEventListener("abort", abort);
      const timer = setTimeout(abort, req.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      try {
        const res = await fetch(API_URL, {
          method: "POST",
          headers: {
            "x-api-key": key,
            "anthropic-version": API_VERSION,
            "content-type": "application/json",
            "anthropic-dangerous-direct-browser-access": "true",
          },
          body: JSON.stringify(buildRequestBody(req)),
          signal: controller.signal,
        });
        if (!res.ok) throw await failureFor(res);
        const reply = await readReply(res, onText);
        if (reply.stopReason === "refusal") throw new AiError(t("Claude declined this request."));
        return reply;
      } catch (e) {
        if (controller.signal.aborted) {
          throw req.signal?.aborted
            ? new AiError(t("Stopped."))
            : new AiError(t("Claude did not answer within {s}s.", { s: Math.round((req.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000) }));
        }
        throw e instanceof AiError ? e : new AiError(String(e));
      } finally {
        clearTimeout(timer);
        req.signal?.removeEventListener("abort", abort);
      }
    },
  };
}

/** Whole-body parse, exported for the caller that has a response and no stream. */
export { replyFromMessage };
