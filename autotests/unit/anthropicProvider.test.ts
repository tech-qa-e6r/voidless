import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pastExchanges, runAgentLoop } from "../../alt-text-editor/src/ai/agentLoop";
import { createAnthropicProvider } from "../../alt-text-editor/src/ai/anthropic";
import { CLAUDE_MODELS } from "../../alt-text-editor/src/ai/models";
import { ASSISTANT_SYSTEM } from "../../alt-text-editor/src/ai/prompts";
import { DEFAULT_LIMITS, VAULT_TOOL_DEFS, runVaultTool } from "../../alt-text-editor/src/ai/vaultTools";

// The whole way of a question: panel's loop → request → stream → loop. Claude is played by
// `api`, which refuses what the models on offer refuse, and any change to an earlier turn,
// so a request they would answer 400 to fails here rather than in front of the user.

type Json = Record<string, unknown>;
interface Body {
  model: string; system: string | Json[]; tools?: Json[]; tool_choice?: { type: string };
  messages: { role: string; content: Json[] }[]; output_config?: { effort?: string };
}

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("../../alt-text-editor/node_modules/@tauri-apps/plugin-http", () => ({ fetch: fetchMock }));

const frame = (type: string, data: Json) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

/** A turn as the API streams it: a block opens empty, fills up in deltas, closes. */
function stream(blocks: Json[], stopReason: string): string {
  const parts = blocks.map((block, index) => {
    const delta = (d: Json) => frame("content_block_delta", { index, delta: d });
    const [empty, deltas] =
      block.type === "thinking"
        ? [{ type: "thinking", thinking: "", signature: "" },
           delta({ type: "thinking_delta", thinking: "" }) + delta({ type: "signature_delta", signature: block.signature })]
        : block.type === "tool_use"
          ? [{ ...block, input: {} }, delta({ type: "input_json_delta", partial_json: JSON.stringify(block.input) })]
          : [{ type: "text", text: "" }, delta({ type: "text_delta", text: block.text })];
    return frame("content_block_start", { index, content_block: empty }) + deltas + frame("content_block_stop", { index });
  });
  return frame("message_start", { message: {} }) + parts.join("") +
    frame("message_delta", { delta: { stop_reason: stopReason } }) + frame("message_stop", {});
}

/** Answers in pieces that split frames, the way the network does. */
function respond(status: number, body: string) {
  const bytes = new TextEncoder().encode(body);
  return new Response(new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += 37) c.enqueue(bytes.slice(i, i + 37));
      c.close();
    },
  }), { status });
}

const marked = (v: unknown) => JSON.stringify(v).split('"cache_control"').length - 1;

/** Why the current models would refuse this request, or null. */
function refusal(body: Body, sent: Json[][], first: Body | null): string | null {
  const pastTurns = (first ?? body).messages.filter((m) => m.role === "assistant").length;
  if (!CLAUDE_MODELS.some((m) => m.id === body.model)) return `unknown model ${body.model}`;
  if (["temperature", "top_p", "top_k"].some((k) => k in body)) return "sampling parameters";
  if (body.tool_choice && !body.tools?.length) return "tool_choice without tools";
  if (body.tool_choice && !["auto", "none"].includes(body.tool_choice.type)) return "forced tool use";
  if (body.messages.some((m) => !m.content.length)) return "a message with no content";
  if (marked(body) > 4) return "more than 4 cache marks";
  if (body.messages.some((m) => m.content.some((b) => b.type === "text" && !String(b.text).trim()))) return "blank text block";
  // Past exchanges come first, as plain text; after them, the turns of this run.
  const turns = body.messages.filter((m) => m.role === "assistant").map((m) => m.content).slice(pastTurns);
  // Thinking blocks hold only while everything before them stays as it was.
  if (JSON.stringify(turns) !== JSON.stringify(sent)) return "an earlier turn was changed";
  if (first && turns.length && JSON.stringify([body.system, body.tools]) !== JSON.stringify([first.system, first.tools])) {
    return "system or tools were changed";
  }
  return null;
}

/** Plays Claude: one scripted turn per request. */
function api(turns: { blocks: Json[]; stop: string }[]) {
  const requests: Body[] = [];
  const sent: Json[][] = [];
  fetchMock.mockImplementation(async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Body;
    const why = refusal(body, sent, requests[0] ?? null);
    requests.push(body);
    if (why) return respond(400, JSON.stringify({ error: { message: why } }));
    const turn = turns[requests.length - 1];
    sent.push(turn.blocks);
    return respond(200, stream(turn.blocks, turn.stop));
  });
  return requests;
}

const thinking = (n: number) => ({ type: "thinking", thinking: "", signature: `sig-${n}==` });
const call = (n: number, name: string, input: Json) => ({ type: "tool_use", id: `t${n}`, name, input });

const vault = {
  files: new Map([["/v/Plan.md", "Buy milk"], ["/v/Trip.md", "Lisbon in May"]]),
  vaultPath: "/v", skipFolders: [], limits: DEFAULT_LIMITS,
};
const ask = (model: string, more: Partial<Parameters<typeof runAgentLoop>[0]> = {}) => runAgentLoop({
  provider: createAnthropicProvider(() => "test-key"),
  model, ...more,
  system: ASSISTANT_SYSTEM,
  question: "Where do I go?",
  tools: VAULT_TOOL_DEFS,
  runTool: (c) => runVaultTool(vault, c.name, c.input),
});

// In braces: a function returned from here is run as the test's cleanup.
beforeEach(() => { fetchMock.mockReset(); });

describe("[crit] a question to the vault, through the models' own rules", () => {
  it.each(CLAUDE_MODELS.map((m) => m.id))("%s: searches, reads and answers", async (model) => {
    const requests = api([
      { blocks: [thinking(1), call(1, "search_vault", { query: "май" })], stop: "tool_use" },
      { blocks: [thinking(2), { type: "text", text: "Reading." }, call(2, "read_note", { path: "Trip.md" })], stop: "tool_use" },
      { blocks: [thinking(3), { type: "text", text: "To Lisbon — [[Trip]]" }], stop: "end_turn" },
    ]);
    const shown: string[] = [];
    const out = await ask(model, { onText: (d) => shown.push(d) });

    expect(out.text).toBe("To Lisbon — [[Trip]]");
    expect(shown.join("")).toBe("Reading.To Lisbon — [[Trip]]");
    expect(requests).toHaveLength(3);
    expect(requests.every((r) => r.model === model && r.output_config?.effort === "medium")).toBe(true);
    // The note's text reached the model as the result of its own call.
    expect(JSON.stringify(requests[2].messages.at(-1))).toContain("Lisbon in May");
  });

  it("answers after the step limit without the request being refused", async () => {
    const requests = api([
      { blocks: [thinking(1), call(1, "list_notes", {})], stop: "tool_use" },
      { blocks: [thinking(2), { type: "text", text: "What I have so far" }], stop: "end_turn" },
    ]);
    const out = await ask("claude-opus-5-6", { maxSteps: 1 });
    expect(out).toMatchObject({ text: "What I have so far", hitStepLimit: true });
    expect(requests.map((r) => r.tool_choice?.type)).toEqual([undefined, "none"]);
  });

  it("takes the next question after one stopped before its answer began", async () => {
    const requests = api([{ blocks: [{ type: "text", text: "To Lisbon" }], stop: "end_turn" }]);
    const history = pastExchanges([
      { sent: "What do I buy?", answer: "Milk — [[Plan]]", status: "done" },
      { sent: "Anything else?", answer: "", status: "done" },
      { sent: "And now?", answer: "\n", status: "done" },
      { sent: "Hello?", answer: "", status: "error" },
    ]);
    expect((await ask("claude-opus-5-6", { history })).text).toBe("To Lisbon");
    expect(requests[0].messages.map((m) => m.content[0].text)).toEqual(["What do I buy?", "Milk — [[Plan]]", "Where do I go?"]);
  });

  it("marks for the cache what the next step sends again: the system, our last two turns", async () => {
    const requests = api([
      { blocks: [thinking(1), call(1, "list_notes", {}), call(2, "read_note", { path: "Plan.md" })], stop: "tool_use" },
      { blocks: [thinking(2), call(3, "read_note", { path: "Trip.md" })], stop: "tool_use" },
      { blocks: [thinking(3), { type: "text", text: "Milk and Lisbon" }], stop: "end_turn" },
    ]);
    await ask("claude-sonnet-5-6");
    const ends = requests.map((r) => r.messages.map((m) => [marked(m.content.slice(0, -1)), marked(m.content.at(-1))]));
    expect(requests.map((r) => marked(r.system))).toEqual([1, 1, 1]);
    expect(ends).toEqual([
      [[0, 1]],
      [[0, 1], [0, 0], [0, 1]],
      [[0, 0], [0, 0], [0, 1], [0, 0], [0, 1]],
    ]);
    // An edit is sent once: a mark would only cost.
    api([{ blocks: [{ type: "text", text: "Shorter" }], stop: "end_turn" }]);
    fetchMock.mock.calls.length = 0;
    await createAnthropicProvider(() => "k").send({ model: "claude-opus-5-6", system: "s", messages: [{ role: "user", text: "Long" }], maxTokens: 100, effort: "low" });
    expect(marked(JSON.parse(fetchMock.mock.calls[0][1].body))).toBe(0);
  });

  it("tells which tool is being called before its input has come", async () => {
    api([
      { blocks: [thinking(1), call(1, "read_note", { path: "Plan.md" })], stop: "tool_use" },
      { blocks: [thinking(2), { type: "text", text: "Milk" }], stop: "end_turn" },
    ]);
    const seen: string[] = [];
    await ask("claude-opus-5-6", { onToolStart: (n) => seen.push(`start ${n}`), onToolCall: (c) => seen.push(`run ${c.name}`), onText: (d) => seen.push(d) });
    expect(seen).toEqual(["start read_note", "run read_note", "Milk"]);
  });

  it("says what went wrong in words, not in JSON", async () => {
    const failed = async (status: number, body: string) => {
      fetchMock.mockImplementation(async () => respond(status, body));
      return ask("claude-opus-5-6").then(() => "", (e: Error) => e.message);
    };
    const json = (message: string) => JSON.stringify({ type: "error", error: { type: "x", message } });
    expect(await failed(400, json("Your credit balance is too low"))).toBe("Claude API 400: Your credit balance is too low");
    expect(await failed(529, json("Overloaded"))).toBe("Claude is overloaded or down right now (529) — try again shortly.");
    expect(await failed(502, "<html>")).toMatch(/overloaded or down right now \(502\)/);
    expect(await failed(404, "nope")).toBe("Claude API 404: nope");
    expect(await failed(401, json("bad key"))).toMatch(/rejected the API key \(401\)/);
  });

  it("says so when Claude declines, even halfway through an answer", async () => {
    api([{ blocks: [{ type: "text", text: "Well," }], stop: "refusal" }]);
    await expect(ask("claude-haiku-5-5")).rejects.toThrow("Claude declined this request.");
  });
});

describe("how long an answer may take", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  // The AI node rewrites whole notes: with one limit for every size a long note never made it.
  it.each([[4_000, 120], [32_000, 640]])("%i tokens: gives up after %i s, not before", async (maxTokens, seconds) => {
    fetchMock.mockImplementation((_url: string, init: { signal: AbortSignal }) => new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(new Error("cancelled")));
    }));
    const gaveUp = vi.fn();
    const asked = createAnthropicProvider(() => "test-key").send({
      model: "claude-opus-5-6", system: "", messages: [{ role: "user", text: "Rewrite this" }], maxTokens, effort: "low",
    }).catch(gaveUp);

    await vi.advanceTimersByTimeAsync((seconds - 1) * 1000);
    expect(gaveUp).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    await asked;
    expect(gaveUp).toHaveBeenCalledWith(expect.objectContaining({ message: `Claude did not answer within ${seconds}s.` }));
  });
});
