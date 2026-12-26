// ── The OpenAI side of LlmProvider ──
// The Responses API: the only one its models call tools through. Nothing is kept there
// (`store: false`), so every step of a search sends the whole turn again, the model's
// reasoning included — it comes encrypted, and goes back untouched like Claude's.

import { errorIn, inItsWords, declined, keyRejected, overloaded, requireKey, streamRequest, tooManyRequests } from "./http";
import { OPENAI, applyStreamEvent, emptyStream, finishStream, outOfMoney } from "./openaiStream";
import type { AiError, AiMessage, AiRequest, AiToolDef, LlmProvider } from "./provider";

const API_URL = "https://api.openai.com/v1/responses";

type Item = Record<string, unknown>;

/** Our neutral messages as the items the Responses API wants. */
export function toOpenAiInput(messages: AiMessage[]): Item[] {
  return messages.flatMap((m): Item[] => {
    if (m.raw) return m.raw as Item[];
    const results = (m.toolResults ?? []).map((result) => ({
      type: "function_call_output",
      call_id: result.id,
      // No field for a failure here: it's said in the text.
      output: result.isError ? `Error: ${result.content}` : result.content,
    }));
    return m.text ? [...results, { role: m.role, content: m.text }] : results;
  });
}

export function toOpenAiTools(tools: AiToolDef[]): Item[] {
  return tools.map((tool) => ({
    type: "function",
    name: tool.name,
    description: tool.description,
    parameters: tool.schema,
    // Left out, the API makes the schema strict by itself: what may be omitted becomes
    // required-or-null, and the tools were given nulls.
    strict: false,
  }));
}

/** OpenAI's own advice for reasoning and answer together. A ceiling, not a price: with less
 *  a turn can end in the middle of the thinking, paid for and empty. */
const ROOM = 25_000;
const roomFor = (req: AiRequest) => Math.max(ROOM, req.maxTokens);

export function buildRequestBody(req: AiRequest): Item {
  // A conversation with tools sends all of it again at every step. The API marks the last
  // message for the cache by itself; the mark here keeps the fixed beginning (tools, system)
  // for the next question too. A one-shot edit isn't repeated: writing it to the cache would
  // only cost ("explicit" without a mark — no cache).
  const steps = !!req.tools?.length;
  // The system text is the first message, not `instructions`: those are put after the
  // conversation, out of the cache's reach, and are paid in full every time.
  const system = {
    role: "developer",
    content: [{ type: "input_text", text: req.system, ...(steps ? { prompt_cache_breakpoint: { mode: "explicit" } } : {}) }],
  };
  return {
    model: req.model,
    input: [...(req.system ? [system] : []), ...toOpenAiInput(req.messages)],
    stream: true,
    store: false,
    max_output_tokens: roomFor(req),
    reasoning: { effort: req.effort },
    ...(steps ? { tools: toOpenAiTools(req.tools!) } : { prompt_cache_options: { mode: "explicit" } }),
    ...(steps && req.answerNow ? { tool_choice: "none" } : {}),
  };
}

function failure(status: number, body: string): AiError {
  if (status === 401) return keyRejected(OPENAI, status);
  // 403 in its own words: a country it doesn't serve, or a key limited to other things.
  return outOfMoney(errorIn(body))
    ?? (status === 429 ? tooManyRequests(OPENAI)
      : status >= 500 ? overloaded(OPENAI, status)
      : inItsWords(OPENAI, status, body));
}

export function createOpenAiProvider(getKey: () => string): LlmProvider {
  return {
    id: "openai",
    async send(req, onText, onTool) {
      const state = emptyStream();
      await streamRequest({
        name: OPENAI,
        url: API_URL,
        headers: { authorization: `Bearer ${requireKey(getKey())}` },
        body: buildRequestBody(req),
        maxTokens: roomFor(req),
        signal: req.signal,
        onEvent: (event) => applyStreamEvent(state, event, onText, onTool),
        failure,
      });
      const reply = finishStream(state);
      if (reply.stopReason === "refusal") throw declined(OPENAI);
      return reply;
    },
  };
}
