// ── One provider for the whole app ──
// The AI window, the tool loop and the AI block of automations ask this one; the model
// chosen says whose API the question goes to, and which key pays for it. A turn's `raw` is
// one service's own, and never meets the other: it lives inside one run of the loop, which
// keeps its model, and earlier questions travel as plain text (`pastExchanges`).

import { createAnthropicProvider } from "./anthropic";
import { serviceOf, type AiService } from "./models";
import { createOpenAiProvider } from "./openai";
import type { LlmProvider } from "./provider";

export function createAiProvider(getKey: (service: AiService) => string): LlmProvider {
  const services: Record<AiService, LlmProvider> = {
    claude: createAnthropicProvider(() => getKey("claude")),
    openai: createOpenAiProvider(() => getKey("openai")),
  };
  return {
    id: "any",
    send: (req, onText, onTool) => services[serviceOf(req.model).id].send(req, onText, onTool),
  };
}
