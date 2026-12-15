// ── Opt-in input tracing ──
// IME and the Windows emoji picker (Win+.) deliver text through composition and
// beforeinput rather than key events, and the sequence differs per platform and
// webview. This records it on demand: `voidlessTraceInput()` in the devtools
// console starts it, calling it again stops it.
//
// console.warn on purpose — dlog is stripped from production builds, and these
// bugs only reproduce in the installed app on Windows.

const EVENTS = [
  "keydown", "keypress", "keyup",
  "compositionstart", "compositionupdate", "compositionend",
  "beforeinput", "input", "textInput",
] as const;

function describe(e: Event): Record<string, unknown> {
  const k = e as KeyboardEvent;
  const i = e as InputEvent;
  return {
    type: e.type,
    ...(k.key !== undefined ? { key: k.key, code: k.code, isComposing: k.isComposing } : {}),
    ...(i.inputType !== undefined ? { inputType: i.inputType } : {}),
    ...(i.data !== undefined && i.data !== null ? { data: i.data } : {}),
    target: (e.target as HTMLElement | null)?.className || (e.target as HTMLElement | null)?.nodeName,
  };
}

export function installInputTrace(): void {
  let stop: (() => void) | null = null;
  const toggle = () => {
    if (stop) {
      stop();
      stop = null;
      console.warn("[input-trace] off");
      return "off";
    }
    const log = (e: Event) => console.warn("[input-trace]", JSON.stringify(describe(e)));
    for (const type of EVENTS) window.addEventListener(type, log, { capture: true });
    stop = () => { for (const type of EVENTS) window.removeEventListener(type, log, { capture: true }); };
    console.warn("[input-trace] on — reproduce the input, then call voidlessTraceInput() again");
    return "on";
  };
  (window as unknown as { voidlessTraceInput: () => string }).voidlessTraceInput = toggle;
}
