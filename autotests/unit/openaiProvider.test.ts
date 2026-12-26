import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pastExchanges, runAgentLoop } from "../../alt-text-editor/src/ai/agentLoop";
import { GPT_MODELS } from "../../alt-text-editor/src/ai/models";
import { createOpenAiProvider } from "../../alt-text-editor/src/ai/openai";
import { ASSISTANT_SYSTEM } from "../../alt-text-editor/src/ai/prompts";
import { PROPOSAL_TOOL_DEFS } from "../../alt-text-editor/src/ai/proposals";
import { AiAuthError, isPartialReply, type AiReply } from "../../alt-text-editor/src/ai/provider";
import { createAiProvider } from "../../alt-text-editor/src/ai/services";
import { DEFAULT_LIMITS, VAULT_TOOL_DEFS, runVaultTool } from "../../alt-text-editor/src/ai/vaultTools";

// The whole way of a question to a GPT model: panel's loop → request → stream → loop. OpenAI
// is played by `api`, which refuses what the Responses API refuses (developers.openai.com:
// function calling, reasoning, prompt caching), so a request it would answer 400 to fails
// here rather than in front of the user.

type Json = Record<string, unknown>;
interface Body extends Json {
  model: string; input: Json[]; tools?: Json[]; tool_choice?: unknown; store?: boolean; stream?: boolean;
  reasoning?: { effort?: string }; max_output_tokens?: number; prompt_cache_options?: { mode?: string };
}

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("../../alt-text-editor/node_modules/@tauri-apps/plugin-http", () => ({ fetch: fetchMock }));

const frame = (type: string, data: Json) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

/** A turn as the API streams it: an item is announced, its text or arguments come in deltas,
 *  and it comes once more whole. */
function stream(items: Json[], end: Json = {}): string {
  const parts = items.map((item, output_index) => {
    const at = { output_index, item_id: item.id };
    const pieces = (text: string) => text.match(/[\s\S]{1,7}/g) ?? [];
    const [empty, deltas] =
      item.type === "function_call"
        ? [{ ...item, arguments: "", status: "in_progress" },
           pieces(String(item.arguments)).map((delta) => frame("response.function_call_arguments.delta", { ...at, delta })).join("") +
           frame("response.function_call_arguments.done", { ...at, arguments: item.arguments })]
        : item.type === "message"
          ? [{ ...item, content: [], status: "in_progress" }, (item.content as Json[]).map((part, content_index) =>
              frame("response.content_part.added", { ...at, content_index, part: { ...part, text: "" } }) +
              pieces(String(part.text ?? part.refusal)).map((delta) =>
                frame(part.type === "refusal" ? "response.refusal.delta" : "response.output_text.delta", { ...at, content_index, delta })).join("")).join("")]
          : [item, ""];
    return frame("response.output_item.added", { output_index, item: empty }) + deltas + frame("response.output_item.done", { output_index, item });
  });
  const status = String(end.status ?? "completed");
  return frame("response.created", { response: { status: "in_progress", output: [] } }) + parts.join("") +
    frame(`response.${status}`, { response: { status, error: null, incomplete_details: null, output: items, ...end } });
}

/** Answers in pieces that split frames and letters, the way the network does. */
function respond(status: number, body: string) {
  const bytes = new TextEncoder().encode(body);
  return new Response(new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += 37) c.enqueue(bytes.slice(i, i + 37));
      c.close();
    },
  }), { status });
}

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const KNOWN = new Set(["model", "input", "stream", "store", "max_output_tokens", "reasoning", "tools", "tool_choice", "prompt_cache_options"]);

/** Why the Responses API would refuse this request, or null. */
function refusal(body: Body, sent: Json[][], first: Body | null): string | null {
  const unknown = Object.keys(body).filter((k) => !KNOWN.has(k));
  if (unknown.length) return `Unknown parameter: '${unknown[0]}'.`;
  if (!GPT_MODELS.some((m) => m.id === body.model)) return `The model '${body.model}' does not exist`;
  if (!EFFORTS.includes(body.reasoning?.effort ?? "")) return "unsupported effort";
  if (!body.input.length) return "empty input";
  if (body.tool_choice !== undefined && !body.tools?.length) return "'tool_choice' is only allowed when 'tools' are specified.";
  for (const tool of body.tools ?? []) {
    const schema = tool.parameters as Json;
    if (tool.type !== "function" || !/^[\w-]{1,64}$/.test(String(tool.name))) return "bad tool";
    if (schema.type !== "object" || !schema.properties) return `Invalid schema for function '${String(tool.name)}'`;
    // Left out, the API would make it strict by itself, and optional fields come as nulls.
    if (tool.strict !== false) return "a schema the API rewrites";
  }
  const calls = new Map<string, boolean>();
  for (const [i, item] of body.input.entries()) {
    if (item.type === "function_call") calls.set(String(item.call_id), false);
    else if (item.type === "function_call_output") {
      if (typeof item.output !== "string") return "output is not text";
      if (!calls.has(String(item.call_id))) return `No tool call found for function call output with call_id ${String(item.call_id)}.`;
      calls.set(String(item.call_id), true);
    } else if (item.type === "reasoning") {
      const next = body.input[i + 1];
      if (!item.encrypted_content) return `Item with id '${String(item.id)}' not found. Items are not persisted when 'store' is set to false.`;
      if (!["reasoning", "message", "function_call"].includes(String(next?.type)) || next?.role === "user") {
        return `Item '${String(item.id)}' of type 'reasoning' was provided without its required following item.`;
      }
    } else if (!["user", "assistant", "developer"].includes(String(item.role)) || !item.content?.toString().length) return "bad message";
  }
  for (const [id, answered] of calls) if (!answered) return `No tool output found for function call ${id}.`;
  // Not a 400, but the reasoning is dropped and the cache missed: what was said so far stays as it was.
  if (first && sent.length) {
    const outputs = body.input.filter((i) => i.type === "function_call_output");
    const expected = [...first.input, ...sent.flatMap((turn) => [
      ...turn, ...outputs.filter((o) => turn.some((t) => t.type === "function_call" && t.call_id === o.call_id)),
    ])];
    if (JSON.stringify(body.input) !== JSON.stringify(expected)) return "an earlier turn was changed";
    if (JSON.stringify(body.tools) !== JSON.stringify(first.tools)) return "the tools were changed";
  }
  return null;
}

/** Plays OpenAI: one scripted turn per request. */
function api(turns: { items: Json[]; end?: Json }[]) {
  const requests: Body[] = [];
  const sent: Json[][] = [];
  fetchMock.mockImplementation(async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Body;
    const why = refusal(body, sent, requests[0] ?? null);
    requests.push(body);
    if (why) return respond(400, JSON.stringify({ error: { message: why, type: "invalid_request_error", param: null, code: null } }));
    const turn = turns[requests.length - 1];
    sent.push(turn.items);
    return respond(200, stream(turn.items, turn.end));
  });
  return requests;
}

const reasoning = (n: number) => ({ id: `rs_${n}`, type: "reasoning", summary: [], encrypted_content: `gAAAA${n}==` });
const call = (n: number, name: string, input: Json | string) => ({
  id: `fc_${n}`, type: "function_call", status: "completed", call_id: `call_${n}`, name,
  arguments: typeof input === "string" ? input : JSON.stringify(input),
});
const says = (text: string, phase = "final_answer") => ({
  id: `msg_${text.length}`, type: "message", status: "completed", role: "assistant", phase,
  content: [{ type: "output_text", text, annotations: [], logprobs: [] }],
});

const vault = {
  files: new Map([["/v/Plan.md", "Buy milk"], ["/v/Trip.md", "Lisbon in May"]]),
  vaultPath: "/v", skipFolders: [], limits: DEFAULT_LIMITS,
};
const provider = createOpenAiProvider(() => " sk-test ");
const ask = (model: string, more: Partial<Parameters<typeof runAgentLoop>[0]> = {}) => runAgentLoop({
  provider, model,
  system: ASSISTANT_SYSTEM,
  question: "Where do I go?",
  // The very tools the window gives it: a schema the API won't take fails here.
  tools: [...VAULT_TOOL_DEFS, ...PROPOSAL_TOOL_DEFS],
  runTool: (c) => runVaultTool(vault, c.name, c.input),
  ...more,
});
const edit = (more: Partial<Parameters<typeof provider.send>[0]> = {}): Promise<AiReply> => provider.send({
  model: "gpt-6.2-sol", system: "Edit.", messages: [{ role: "user", text: "Long text" }], maxTokens: 4_000, effort: "low", ...more,
});

// In braces: a function returned from here is run as the test's cleanup.
beforeEach(() => { fetchMock.mockReset(); });

describe("[crit] a question to the vault, through the Responses API's own rules", () => {
  it.each(GPT_MODELS.map((m) => m.id))("%s: searches, reads and answers", async (model) => {
    const requests = api([
      { items: [reasoning(1), call(1, "search_vault", { query: "май" })] },
      { items: [reasoning(2), says("Reading.", "commentary"), call(2, "read_note", { path: "Trip.md" })] },
      { items: [reasoning(3), says("To Lisbon — [[Trip]]")] },
    ]);
    const shown: string[] = [];
    const out = await ask(model, { onText: (d) => shown.push(d) });

    expect(out).toMatchObject({ text: "To Lisbon — [[Trip]]", cutOff: false, hitStepLimit: false });
    expect(shown.join("")).toBe("Reading.To Lisbon — [[Trip]]");
    expect(requests).toHaveLength(3);
    expect(requests.every((r) => r.model === model && r.reasoning?.effort === "medium")).toBe(true);
    // The note's text reached the model as the result of its own call.
    expect(requests[2].input.at(-1)).toMatchObject({ type: "function_call_output", call_id: "call_2" });
    expect(String(requests[2].input.at(-1)!.output)).toContain("Lisbon in May");
  });

  it("asks with the person's key, and leaves nothing stored there", async () => {
    const requests = api([{ items: [says("Hi")] }]);
    await ask("gpt-6-luna");
    const [url, init] = fetchMock.mock.calls[0] as [string, { headers: Json }];
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(init.headers.authorization).toBe("Bearer sk-test");
    expect(requests[0]).toMatchObject({ store: false, stream: true });
  });

  it("runs several calls of one turn and gives each its result, a failed one said in words", async () => {
    const requests = api([
      { items: [reasoning(1), call(1, "read_note", { path: "Plan.md" }), call(2, "read_note", { path: "Gone.md" })] },
      { items: [says("Milk")] },
    ]);
    expect((await ask("gpt-6.2-sol")).text).toBe("Milk");
    const results = requests[1].input.slice(-2);
    expect(results.map((r) => r.call_id)).toEqual(["call_1", "call_2"]);
    expect(String(results[0].output)).toContain("Buy milk");
    expect(String(results[1].output)).toMatch(/^Error: /);
  });

  it("answers after the step limit: the tools stay, calling them doesn't", async () => {
    const requests = api([
      { items: [reasoning(1), call(1, "list_notes", {})] },
      { items: [reasoning(2), says("What I have so far")] },
    ]);
    expect(await ask("gpt-6.3-astra", { maxSteps: 1 })).toMatchObject({ text: "What I have so far", hitStepLimit: true });
    expect(requests.map((r) => r.tool_choice)).toEqual([undefined, "none"]);
  });

  it("tells the model when its arguments can't be read, and it calls again", async () => {
    const requests = api([
      { items: [reasoning(1), call(1, "read_note", '{"path":"Trip.md"'), call(2, "list_notes", "")] },
      { items: [reasoning(2), call(3, "read_note", { path: "Trip.md" })] },
      { items: [says("Lisbon")] },
    ]);
    const ran: string[] = [];
    const out = await ask("gpt-6.2-sol", { onToolCall: (c) => ran.push(`${c.name} ${JSON.stringify(c.input)}`) });
    expect(out.text).toBe("Lisbon");
    expect(ran).toEqual(["list_notes {}", 'read_note {"path":"Trip.md"}']);
    expect(String(requests[1].input.at(-2)!.output)).toMatch(/^Error: The arguments are not valid JSON/);
  });

  it("takes the next question after a Claude answer: earlier turns travel as text", async () => {
    const requests = api([{ items: [says("To Lisbon")] }]);
    const history = pastExchanges([
      { sent: "What do I buy?", answer: "Milk — [[Plan]]", status: "done" },
      { sent: "Anything else?", answer: "", status: "done" },
    ]);
    expect((await ask("gpt-6.2-sol", { history })).text).toBe("To Lisbon");
    expect(requests[0].input.slice(1)).toEqual([
      { role: "user", content: "What do I buy?" },
      { role: "assistant", content: "Milk — [[Plan]]" },
      { role: "user", content: "Where do I go?" },
    ]);
  });

  it("keeps the fixed beginning in the cache's reach, and an edit out of it", async () => {
    const marked = (v: unknown) => JSON.stringify(v).split('"prompt_cache_breakpoint"').length - 1;
    const questions = api([{ items: [says("Hi")] }]);
    await ask("gpt-6.2-sol");
    // The system text is the first message: as `instructions` it would be paid in full each time.
    expect(questions[0]).not.toHaveProperty("instructions");
    expect(questions[0].input[0]).toMatchObject({ role: "developer", content: [{ type: "input_text", text: ASSISTANT_SYSTEM }] });
    expect([marked(questions[0].input[0]), marked(questions[0])]).toEqual([1, 1]);
    expect(questions[0]).not.toHaveProperty("prompt_cache_options");

    const edits = api([{ items: [says("Shorter")] }]);
    await edit();
    expect(edits[0].prompt_cache_options).toEqual({ mode: "explicit" });
    expect(marked(edits[0])).toBe(0);
  });
});

describe("the end of a turn", () => {
  it("leaves room for the thinking, whatever the answer's own size", async () => {
    const requests = api([{ items: [says("a")] }]);
    await edit({ maxTokens: 4_000 });
    api([{ items: [says("a")] }]);
    await edit({ maxTokens: 32_000 });
    expect(requests[0].max_output_tokens).toBe(25_000);
    expect((JSON.parse(fetchMock.mock.calls[1][1].body) as Body).max_output_tokens).toBe(32_000);
  });

  it("an answer cut off is a fragment, with what it had said", async () => {
    api([{ items: [{ ...says("Half of the"), status: "incomplete" }], end: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } } }]);
    const reply = await edit();
    expect(reply.text).toBe("Half of the");
    expect(isPartialReply(reply.stopReason)).toBe(true);
  });

  it("a lost connection too", async () => {
    const whole = stream([says("The first half, and then the second")]);
    fetchMock.mockImplementation(async () => respond(200, whole.slice(0, whole.indexOf("the sec"))));
    const reply = await edit();
    expect(reply.text).toMatch(/^The first half/);
    expect(isPartialReply(reply.stopReason)).toBe(true);
  });

  it("goes on after a call it was cut off in, without that call or the thinking before it", async () => {
    const requests = api([
      {
        items: [reasoning(1), call(1, "read_note", { path: "Plan.md" }), reasoning(2), { ...call(2, "read_note", '{"pa'), status: "incomplete" }],
        end: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } },
      },
      { items: [says("Milk")] },
    ]);
    // The leftovers are missing from what came: the stand-in says so, being strict about it.
    const out = await ask("gpt-6.2-sol").catch((e: Error) => e.message);
    expect(requests[1].input.map((i) => i.id ?? i.type ?? i.role)).toEqual(["developer", "user", "rs_1", "fc_1", "function_call_output"]);
    expect(out).toBe("OpenAI API 400: an earlier turn was changed");
  });

  it("takes the answer without the remarks made on the way", async () => {
    api([{ items: [says("Let me shorten it.", "commentary"), says("Short text")] }]);
    const shown: string[] = [];
    const reply = await provider.send({ model: "gpt-6-luna", system: "", messages: [{ role: "user", text: "x" }], maxTokens: 100, effort: "low" }, (d) => shown.push(d));
    expect(reply.text).toBe("Short text");
    // As it's written they are two paragraphs, not one word run into another.
    expect(shown.join("")).toBe("Let me shorten it.\n\nShort text");
  });

  it("tells which tool is being called before its input has come", async () => {
    api([{ items: [reasoning(1), call(1, "read_note", { path: "Plan.md" })] }, { items: [says("Milk")] }]);
    const seen: string[] = [];
    await ask("gpt-6.2-sol", { onToolStart: (n) => seen.push(`start ${n}`), onToolCall: (c) => seen.push(`run ${c.name}`), onText: (d) => seen.push(d) });
    expect(seen).toEqual(["start read_note", "run read_note", "Milk"]);
  });

  it.each([
    ["in its own words", [{ ...says(""), content: [{ type: "refusal", refusal: "I can't help with that." }] }], {}],
    ["stopped by a filter", [says("Well,")], { status: "incomplete", incomplete_details: { reason: "content_filter" } }],
  ])("a refusal, %s, is not an answer", async (_how, items, end) => {
    api([{ items: items as Json[], end }]);
    await expect(edit()).rejects.toThrow("OpenAI declined this request.");
  });
});

describe("what went wrong, in words", () => {
  const failed = (status: number, error: Json | string) => {
    fetchMock.mockImplementation(async () => respond(status, typeof error === "string" ? error : JSON.stringify({ error })));
    return edit().then(() => null, (e: Error) => e);
  };
  const EMPTY = /API balance is empty — top it up at platform\.openai\.com\. A ChatGPT subscription is separate/;

  it("a wrong key leads to Settings, and isn't repeated back", async () => {
    const e = await failed(401, { message: "Incorrect API key provided: sk-pr***abcd.", type: "invalid_request_error", code: "invalid_api_key" });
    expect(e).toBeInstanceOf(AiAuthError);
    expect(e!.message).toBe("OpenAI rejected the API key (401). Check it in Settings.");
  });

  it("no money is not \"too many requests\"", async () => {
    const quota = { message: "You exceeded your current quota", type: "insufficient_quota", param: null };
    expect((await failed(429, { ...quota, code: "insufficient_quota" }))!.message).toMatch(EMPTY);
    expect((await failed(429, { ...quota, code: "credit_balance_exhausted" }))!.message).toMatch(EMPTY);
    for (const code of ["organization_spend_limit_exceeded", "project_spend_limit_exceeded", "api_key_spend_limit_exceeded", "organization_usage_limit_exceeded"]) {
      expect((await failed(429, { ...quota, code }))!.message).toMatch(/has reached its spending limit/);
    }
    expect((await failed(429, { message: "Rate limit reached", type: "requests", code: "rate_limit_exceeded" }))!.message)
      .toBe("OpenAI is rate-limiting this key — try again shortly.");
  });

  it("the rest: down, a country, a model, not JSON", async () => {
    expect((await failed(503, { code: "server_is_overloaded" }))!.message).toBe("OpenAI is overloaded or down right now (503) — try again shortly.");
    expect((await failed(403, { message: "Country, region, or territory not supported" }))!.message).toBe("OpenAI API 403: Country, region, or territory not supported");
    expect((await failed(404, { message: "The model does not exist", code: "model_not_found" }))!.message).toBe("OpenAI API 404: The model does not exist");
    expect((await failed(400, "nope"))!.message).toBe("OpenAI API 400: nope");
  });

  it("in the middle of an answer", async () => {
    const broke = async (last: string) => {
      const whole = stream([says("Once upon")]);
      fetchMock.mockImplementation(async () => respond(200, whole.slice(0, whole.indexOf("event: response.output_item.done")) + last));
      return edit().then(() => "", (e: Error) => e.message);
    };
    const gone = (error: Json) => frame("response.failed", { response: { status: "failed", error } });
    expect(await broke(gone({ code: "server_error", message: "x" }))).toBe("OpenAI is overloaded or down right now (server_error) — try again shortly.");
    expect(await broke(gone({ code: "rate_limit_exceeded", message: "x" }))).toBe("OpenAI is rate-limiting this key — try again shortly.");
    expect(await broke(gone({ code: "invalid_prompt", message: "Invalid prompt" }))).toBe("OpenAI: Invalid prompt");
    // The two shapes this event has been seen in.
    expect(await broke(frame("error", { code: "insufficient_quota", message: "x", param: null }))).toMatch(EMPTY);
    expect(await broke(frame("error", { error: { type: "insufficient_quota", code: "insufficient_quota", message: "x" } }))).toMatch(EMPTY);
  });
});

describe("which service a question goes to", () => {
  const keys = { claude: "sk-ant", openai: "sk-proj" };
  const both = createAiProvider((service) => keys[service]);
  const send = (model: string, signal?: AbortSignal) => both.send({ model, system: "", messages: [{ role: "user", text: "Hi" }], maxTokens: 100, effort: "low", signal });

  it("the model's own, with that service's key only", async () => {
    fetchMock.mockImplementation(async () => respond(500, ""));
    await send("claude-opus-5-6").catch(() => {});
    await send("gpt-6-luna").catch(() => {});
    const [claude, gpt] = fetchMock.mock.calls as [string, { headers: Json }][];
    expect([new URL(claude[0]).host, new URL(gpt[0]).host]).toEqual(["api.anthropic.com", "api.openai.com"]);
    expect(claude[1].headers["x-api-key"]).toBe("sk-ant");
    expect(JSON.stringify(claude)).not.toContain("sk-proj");
    expect(JSON.stringify(gpt)).not.toContain("sk-ant");
    // Both addresses are let out: plugin-http refuses any other, and only the real app shows it.
    const { permissions } = JSON.parse(readFileSync(new URL("../../alt-text-editor/src-tauri/capabilities/default.json", import.meta.url), "utf8")) as { permissions: (string | { identifier: string; allow?: { url: string }[] })[] };
    const allowed = permissions.flatMap((p) => (typeof p === "object" && p.identifier === "http:default" ? p.allow!.map((a) => a.url) : []));
    for (const [url] of [claude, gpt]) {
      expect(allowed.some((a) => (a.endsWith("*") ? url.startsWith(a.slice(0, -1)) : url === a)), url).toBe(true);
    }
  });

  it.each(["claude-opus-5-6", "gpt-6.2-sol"])("%s: nothing is sent once Stop was pressed", async (model) => {
    // Pressed while the vault was being read, before the request: it went out all the same.
    const controller = new AbortController();
    controller.abort();
    await expect(send(model, controller.signal)).rejects.toThrow("Stopped.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("without a key it asks for one, and sends nothing", async () => {
    const none = createAiProvider(() => " ");
    await expect(none.send({ model: "gpt-6-luna", system: "", messages: [], maxTokens: 1, effort: "low" })).rejects.toThrow(AiAuthError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
