// plugin-dialog's ask() with its buttons in the interface language — the native
// dialog labels them "Yes" / "No" in English otherwise.

import { ask as nativeAsk } from "@tauri-apps/plugin-dialog";
import { t } from "./i18n";

export function ask(
  message: string,
  options: { title?: string; kind?: "info" | "warning" | "error"; okLabel?: string; cancelLabel?: string } = {},
): Promise<boolean> {
  return nativeAsk(message, { okLabel: t("Yes"), cancelLabel: t("No"), ...options });
}
