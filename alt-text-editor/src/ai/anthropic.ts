// ── The Anthropic side of LlmProvider ──
// Our neutral request as the Messages API wants it, and its answer back as an AiReply.
// The way there is http.ts; the Anki translator asks the same API with the same key.

import { applyStreamEvent, emptyStream, finishStream } from "./anthropicStream";
import { declined, inItsWords, keyRejected, overloaded, requireKey, streamRequest, tooManyRequests } from "./http";
import type { AiError, AiMessage, AiRequest, AiToolDef, LlmProvider } from "./provider";

const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";
const NAME = "Claude";

type Block = Record<string, unknown>;

/** Our neutral messages in the shape the Messages API wants. */
export function toAnthropicMessages(messages: AiMessage[]): { role: string; content: Block[] }[] {
  return messages.map((m) => {
    if (m.raw) return { role: m.role, content: m.raw as Block[] };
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
    return { role: m.role, content };
  });
}

export function toAnthropicTools(tools: AiToolDef[]): Block[] {
  return tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.schema }));
}

/** Marks where the request's beginning ends: the next one that starts the same reads it
 *  from the cache, at a fraction of the price and sooner. */
const CACHE = { cache_control: { type: "ephemeral" } };

/** The mark on the last block of our last two turns: the one before last is where the
 *  request before this one had it, so its cache is found however much came in between. */
function withCacheMarks(messages: { role: string; content: Block[] }[]): { role: string; content: Block[] }[] {
  const ours = messages.flatMap((m, i) => (m.role === "user" ? [i] : [])).slice(-2);
  return messages.map((m, i) => !ours.includes(i) ? m
    : { ...m, content: m.content.map((b, j) => (j < m.content.length - 1 ? b : { ...b, ...CACHE })) });
}

export function buildRequestBody(req: AiRequest): Block {
  const messages = toAnthropicMessages(req.messages);
  // A conversation with tools sends all of it again at every step: its fixed beginning
  // (tools, system) and what was said so far are marked. A one-shot edit isn't repeated.
  const steps = !!req.tools?.length;
  return {
    model: req.model,
    max_tokens: req.maxTokens,
    system: steps && req.system ? [{ type: "text", text: req.system, ...CACHE }] : req.system,
    messages: steps ? withCacheMarks(messages) : messages,
    stream: true,
    ...(req.tools?.length ? { tools: toAnthropicTools(req.tools) } : {}),
    ...(req.tools?.length && req.answerNow ? { tool_choice: { type: "none" } } : {}),
    // Thinking is left at the models' default (they decide when to), and effort is how
    // this app asks for less of it.
    output_config: { effort: req.effort },
  };
}

function failure(status: number, body: string): AiError {
  if (status === 401 || status === 403) return keyRejected(NAME, status);
  if (status === 429) return tooManyRequests(NAME);
  if (status >= 500) return overloaded(NAME, status);
  // An empty balance comes this way too.
  return inItsWords(NAME, status, body);
}

export function createAnthropicProvider(getKey: () => string): LlmProvider {
  return {
    id: "anthropic",
    async send(req, onText, onTool) {
      const state = emptyStream();
      await streamRequest({
        name: NAME,
        url: API_URL,
        headers: {
          "x-api-key": requireKey(getKey()),
          "anthropic-version": API_VERSION,
          "anthropic-dangerous-direct-browser-access": "true",
        },
        body: buildRequestBody(req),
        maxTokens: req.maxTokens,
        signal: req.signal,
        onEvent: (event) => applyStreamEvent(state, event, onText, onTool),
        failure,
      });
      const reply = finishStream(state);
      if (reply.stopReason === "refusal") throw declined(NAME);
      return reply;
    },
  };
}
