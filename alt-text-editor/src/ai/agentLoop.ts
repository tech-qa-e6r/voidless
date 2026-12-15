// ── The research loop ──
// Ask, let the model call the read-only vault tools, feed the results back, stop.
// Bounded on purpose: a loop that can call tools forever is a loop that can spend
// the user's money forever, so the step count is capped and the last request goes
// out with no tools at all — that way the answer is written from what was already
// read instead of being cut off mid-search.

import type { AiMessage, AiToolDef, AiToolResult, AiToolUse, LlmProvider } from "./provider";

export interface AgentToolCall {
  name: string;
  input: Record<string, unknown>;
}

export interface AgentRun {
  provider: LlmProvider;
  model: string;
  system: string;
  question: string;
  /** Earlier question/answer pairs. Tool traffic is deliberately not replayed —
   *  a follow-up shouldn't re-send every note body the first answer read. */
  history?: AiMessage[];
  tools: AiToolDef[];
  runTool(call: AgentToolCall): Promise<{ content: string; isError?: boolean }> | { content: string; isError?: boolean };
  /** Tool rounds before the model is asked to answer with what it has. */
  maxSteps?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  onText?: (delta: string) => void;
  /** Called as each tool call starts, for the "reading …" lines in the panel. */
  onToolCall?: (call: AgentToolCall) => void;
}

export interface AgentResult {
  text: string;
  calls: AgentToolCall[];
  /** True when the cap stopped the search rather than the model finishing it. */
  hitStepLimit: boolean;
}

const DEFAULT_MAX_STEPS = 6;
const DEFAULT_MAX_TOKENS = 8000;

export async function runAgentLoop(run: AgentRun): Promise<AgentResult> {
  const maxSteps = run.maxSteps ?? DEFAULT_MAX_STEPS;
  const messages: AiMessage[] = [...(run.history ?? []), { role: "user", text: run.question }];
  const calls: AgentToolCall[] = [];
  let text = "";

  for (let step = 0; step <= maxSteps; step++) {
    const last = step === maxSteps;
    const reply = await run.provider.send(
      {
        model: run.model,
        system: run.system,
        messages,
        // The final pass goes out without tools, so the model has to answer.
        tools: last ? undefined : run.tools,
        maxTokens: run.maxTokens ?? DEFAULT_MAX_TOKENS,
        signal: run.signal,
      },
      run.onText,
    );
    text = reply.text;
    if (reply.toolUses.length === 0) return { text, calls, hitStepLimit: false };
    // The final pass was sent with no tools, so anything it asks for now has no
    // round left to come back in — running it would only spend a call.
    if (last) return { text, calls, hitStepLimit: true };

    messages.push({ role: "assistant", text: reply.text, toolUses: reply.toolUses });
    const results: AiToolResult[] = [];
    for (const use of reply.toolUses) {
      const call: AgentToolCall = { name: use.name, input: use.input };
      calls.push(call);
      run.onToolCall?.(call);
      results.push(await outcomeFor(run, use, call));
    }
    messages.push({ role: "user", toolResults: results });
  }

  return { text, calls, hitStepLimit: true };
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
