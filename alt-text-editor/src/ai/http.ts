// ── A request to a model's API ──
// The way there and back is the same for every service. It goes through Rust (plugin-http),
// so the webview's CORS rules don't apply — each host has its entry in the capabilities. The
// answer is read as a stream where the platform gives us one and in a single piece where it
// doesn't. What's sent, what the events mean and what a refusal means is the service's own.

import { fetch } from "@tauri-apps/plugin-http";
import { t } from "../i18n";
import { AiAuthError, AiError } from "./provider";
import { parseSse, type SseEvent } from "./sse";

/** Floor for the wait; a bigger answer is given proportionally longer to arrive. */
const MIN_TIMEOUT_MS = 120_000;
const MS_PER_TOKEN = 20;

export interface ApiRequest {
  /** The service as a person knows it: Claude, OpenAI. */
  name: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  /** Room for the answer; how long it may take follows from it. */
  maxTokens: number;
  signal?: AbortSignal;
  onEvent: (event: SseEvent) => void;
  /** What an answer other than 200 means. Both services give it as JSON, never as a stream. */
  failure: (status: number, body: string) => AiError;
}

export async function streamRequest(req: ApiRequest): Promise<void> {
  // Stop, pressed while the vault or a tool was being read: a signal that has gone off
  // doesn't do it again, and the request went out all the same — a paid one.
  if (req.signal?.aborted) throw new AiError(t("Stopped."));
  // Its own controller so a timeout can cancel the read, chained to the
  // caller's signal so the panel's Stop button still works.
  const controller = new AbortController();
  const abort = () => controller.abort();
  req.signal?.addEventListener("abort", abort);
  const timeoutMs = Math.max(MIN_TIMEOUT_MS, req.maxTokens * MS_PER_TOKEN);
  const timer = setTimeout(abort, timeoutMs);
  try {
    const res = await fetch(req.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...req.headers },
      body: JSON.stringify(req.body),
      signal: controller.signal,
    });
    if (!res.ok) throw req.failure(res.status, await res.text());
    await readEvents(res, req.onEvent);
  } catch (e) {
    if (controller.signal.aborted) {
      throw new AiError(req.signal?.aborted
        ? t("Stopped.")
        : t("{name} did not answer within {s}s.", { name: req.name, s: Math.round(timeoutMs / 1000) }));
    }
    throw e instanceof AiError ? e : new AiError(String(e));
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener("abort", abort);
  }
}

/** Reads the body as it arrives, or in one piece if this platform can't stream it. */
async function readEvents(res: Response, onEvent: (event: SseEvent) => void): Promise<void> {
  const reader = res.body?.getReader?.();
  if (!reader) {
    parseSse(`${await res.text()}\n\n`).events.forEach(onEvent);
    return;
  }
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const { events, rest } = parseSse(buffer);
    buffer = rest;
    events.forEach(onEvent);
  }
}

/** The key as it's sent; without one the caller sends the person to Settings. */
export function requireKey(saved: string): string {
  const key = saved.trim();
  if (!key) throw new AiAuthError(t("The AI has no API key — add one in Settings."));
  return key;
}

// What goes wrong the same way everywhere, in words.

export const keyRejected = (name: string, status: number) =>
  new AiAuthError(t("{name} rejected the API key ({status}). Check it in Settings.", { name, status }));
export const tooManyRequests = (name: string) =>
  new AiError(t("{name} is rate-limiting this key — try again shortly.", { name }));
export const overloaded = (name: string, status: number | string) =>
  new AiError(t("{name} is overloaded or down right now ({status}) — try again shortly.", { name, status }));
export const declined = (name: string) => new AiError(t("{name} declined this request.", { name }));

/** An error as both APIs write it. */
export interface ApiError { code?: unknown; type?: unknown; message?: unknown }

/** The `error` of a refused request's body; empty when it isn't the API's own JSON. */
export function errorIn(body: string): ApiError {
  try {
    const { error } = JSON.parse(body) as { error?: unknown };
    return error && typeof error === "object" ? error : {};
  } catch {
    return {};
  }
}

/** What's wrong in the API's own words. */
export function inItsWords(name: string, status: number, body: string): AiError {
  const { message } = errorIn(body);
  return new AiError(`${name} API ${status}: ${typeof message === "string" ? message : body.slice(0, 300)}`);
}
