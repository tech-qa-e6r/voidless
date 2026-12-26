// The models of a <select>, by service. Settings shows all of them, one without a key greyed
// out and saying so; the AI window (`brief`) — only what can answer, by the short name.

import { AI_SERVICES, type AiService } from "./ai/models";
import { t } from "./i18n";

export function AiModelOptions({ ready, brief = false }: { ready: readonly AiService[]; brief?: boolean }) {
  const shown = brief ? AI_SERVICES.filter((s) => ready.includes(s.id)) : AI_SERVICES;
  return shown.map((s) => {
    const options = s.models.map((m) => (
      <option key={m.id} value={m.id}>{brief ? t(m.label).split(" — ")[0] : t(m.label)}</option>
    ));
    if (shown.length === 1) return options;
    const off = !ready.includes(s.id);
    return <optgroup key={s.id} label={off ? t("{name} — needs a key", { name: s.name }) : s.name} disabled={off}>{options}</optgroup>;
  });
}
