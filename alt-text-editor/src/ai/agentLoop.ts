// ── The assistant's loop ──
// Ask, let the model call its tools (reading the vault, proposing changes), feed the
// results back, stop.
// Bounded on purpose: a loop that can call tools forever is a loop that can spend
// the user's money forever, so the step count is capped and the last request allows
// no more calls — that way the answer is written from what was already read instead
// of being cut off mid-search.

import { isPartialReply, type AiMessage, type AiToolDef, type AiToolResult, type AiToolUse, type LlmProvider } from "./provider";

export interface AgentToolCall {
  name: string;
  input: Record<string, unknown>;
}

export interface AgentRun {
  provider: LlmProvider;
  model: string;
  system: string;
  question: string;
  /** Earlier question/answer pairs (`pastExchanges`). Tool traffic is deliberately not
   *  replayed — a follow-up shouldn't re-send every note body the first answer read. */
  history?: AiMessage[];
  tools: AiToolDef[];
  runTool(call: AgentToolCall): Promise<{ content: string; isError?: boolean }> | { content: string; isError?: boolean };
  /** Tool rounds before the model is asked to answer with what it has. */
  maxSteps?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  onText?: (delta: string) => void;
  /** The model begins to write a tool call — a board or a note can take it a while. */
  onToolStart?: (name: string) => void;
  /** Called as each tool call runs, for the "reading …" lines in the panel. */
  onToolCall?: (call: AgentToolCall) => void;
}

export interface AgentResult {
  text: string;
  calls: AgentToolCall[];
  /** True when the answer came at the cap, with no more calls allowed: there may be more
   *  to find. */
  hitStepLimit: boolean;
  /** The answer broke off before its end (the token budget, a lost connection). */
  cutOff: boolean;
}

/** What a follow-up question travels with: the finished exchanges — each question as it was
 *  sent, its context included — without their tool traffic. One stopped before its answer
 *  began is left out: an empty message is refused, and with it every question after. */
export function pastExchanges(turns: readonly { sent: string; answer: string; status: string }[]): AiMessage[] {
  return turns
    .filter((turn) => turn.status === "done" && turn.answer.trim())
    .flatMap((turn) => [
      { role: "user" as const, text: turn.sent },
      { role: "assistant" as const, text: turn.answer },
    ]);
}

/** Enough to look around, read a few notes, write a board with its notes and fix what a
 *  check refused. */
const DEFAULT_MAX_STEPS = 14;
const DEFAULT_MAX_TOKENS = 16_000;

export async function runAgentLoop(run: AgentRun): Promise<AgentResult> {
  const maxSteps = run.maxSteps ?? DEFAULT_MAX_STEPS;
  const messages: AiMessage[] = [...(run.history ?? []), { role: "user", text: run.question }];
  const calls: AgentToolCall[] = [];

  for (let step = 0; ; step++) {
    const last = step >= maxSteps;
    const reply = await run.provider.send(
      {
        model: run.model,
        system: run.system,
        messages,
        tools: run.tools,
        answerNow: last,
        maxTokens: run.maxTokens ?? DEFAULT_MAX_TOKENS,
        effort: "medium",
        signal: run.signal,
      },
      run.onText,
      run.onToolStart,
    );
    // Anything the final pass asks for has no round left to come back in — running it
    // would only spend a call.
    if (last || reply.toolUses.length === 0) {
      return { text: reply.text, calls, hitStepLimit: last, cutOff: isPartialReply(reply.stopReason) };
    }

    messages.push({ role: "assistant", raw: reply.raw });
    const results: AiToolResult[] = [];
    for (const use of reply.toolUses) {
      if (use.unreadable) { results.push({ id: use.id, content: use.unreadable, isError: true }); continue; }
      const call: AgentToolCall = { name: use.name, input: use.input };
      calls.push(call);
      run.onToolCall?.(call);
      results.push(await outcomeFor(run, use, call));
    }
    messages.push({ role: "user", toolResults: results });
  }
}

/** A tool that throws is reported to the model, not to the user — it can try another. */
async function outcomeFor(run: AgentRun, use: AiToolUse, call: AgentToolCall): Promise<AiToolResult> {
  try {
    const outcome = await run.runTool(call);
    return { id: use.id, content: outcome.content, isError: outcome.isError };
  } catch (e) {
    return { id: use.id, content: `The tool failed: ${e instanceof Error ? e.message : String(e)}`, isError: true };
  }
}
