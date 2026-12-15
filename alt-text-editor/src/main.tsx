import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { installInputTrace } from "./inputTrace";
import { installFocusReturn } from "./focusReturn";
import { applyLangSetting } from "./i18n";
import { STORE_FILE, load } from "./settingsStore";

async function start() {
  // Every t() reads the language, so it has to be known before the first render.
  let saved: unknown;
  try {
    saved = await (await load(STORE_FILE)).get("uiLanguage");
  } catch {
    // No store yet (first run) — follow the system.
  }
  applyLangSetting(saved, navigator.language);

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );

  // Exposes voidlessTraceInput() for diagnosing IME / emoji-picker input.
  installInputTrace();
  // A closed window hands the focus back to the note (focusReturn.ts).
  installFocusReturn();
}

void start();
