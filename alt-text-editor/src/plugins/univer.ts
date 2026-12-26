import { createUniver, defaultTheme, LocaleType, mergeLocales } from "@univerjs/presets";
import { UniverSheetsCorePreset } from "@univerjs/presets/preset-sheets-core";
import sheetsCoreEnUS from "@univerjs/presets/preset-sheets-core/locales/en-US";
import sheetsCoreRuRU from "@univerjs/presets/preset-sheets-core/locales/ru-RU";
import "@univerjs/presets/lib/styles/preset-sheets-core.css";
import { blockCleanupRegistry, blockFlushRegistry } from "./markdownBlocks";
import { getLang, t } from "../i18n";

interface MountedSheet {
  univer: { dispose: () => void };
  saveTimer: ReturnType<typeof setTimeout> | null;
  // Track latest onSave so editor re-dispatches don't lose the callback
  onSaveRef: { current: ((s: string) => void) | undefined };
}

const mounts = new WeakMap<HTMLElement, MountedSheet>();

function parseSnapshot(source: string): object | null {
  if (!source.trim()) return null;
  try {
    return JSON.parse(source);
  } catch {
    return null;
  }
}

function emptyWorkbookData() {
  return {
    id: `wb_${Math.random().toString(36).slice(2, 10)}`,
    sheetOrder: ["sheet-01"],
    name: "Sheet",
    appVersion: "3.0.0-alpha",
    locale: LocaleType.EN_US,
    styles: {},
    sheets: {
      "sheet-01": {
        id: "sheet-01",
        name: "Sheet1",
        rowCount: 50,
        columnCount: 12,
        cellData: {},
      },
    },
  };
}

export function renderUniver(
  source: string,
  el: HTMLElement,
  onSave?: (newSource: string) => void
) {
  const existing = mounts.get(el);
  if (existing) {
    existing.onSaveRef.current = onSave;
    return;
  }

  // Corrupted (non-empty but unparseable) source: don't render an empty sheet that the
  // next autosave would write back over the original data — surface the raw block instead.
  const snapshot = parseSnapshot(source);
  if (source.trim() && snapshot === null) {
    el.textContent = t("⚠ Univer: could not parse block data (invalid JSON). Render and save disabled to prevent data loss.");
    el.style.color = "orange";
    el.style.padding = "12px";
    return;
  }

  el.style.height = "480px";
  el.style.margin = "12px 0";
  el.style.border = "0.5px solid #383530";
  el.style.borderRadius = "var(--radius)";
  el.style.overflow = "hidden";

  const onSaveRef = { current: onSave };
  const mount: MountedSheet = { univer: null as unknown as { dispose: () => void }, saveTimer: null, onSaveRef };
  mounts.set(el, mount);

  try {
    // The sheet's own menus follow the interface language.
    const ru = getLang() === "ru";
    const { univer, univerAPI } = createUniver({
      locale: ru ? LocaleType.RU_RU : LocaleType.EN_US,
      locales: ru
        ? { [LocaleType.RU_RU]: mergeLocales(sheetsCoreRuRU) }
        : { [LocaleType.EN_US]: mergeLocales(sheetsCoreEnUS) },
      theme: defaultTheme,
      presets: [
        UniverSheetsCorePreset({
          container: el,
          footer: false,
        }),
      ],
    });
    mount.univer = univer;

    univerAPI.createWorkbook((snapshot ?? emptyWorkbookData()) as never);

    // Univer fires SheetValueChanged during programmatic createWorkbook / layout, which
    // would write the block back to disk just from OPENING the note (re-serialized JSON
    // ≠ original). Mirror Excalidraw's interactedRef: only persist after a real pointer/
    // key interaction inside the sheet.
    let interacted = false;
    const markInteracted = () => { interacted = true; };
    el.addEventListener("pointerdown", markInteracted, true);
    el.addEventListener("keydown", markInteracted, true);

    const save = () => {
      mount.saveTimer = null;
      const cb = mount.onSaveRef.current;
      if (!cb) return;
      try {
        const wb = univerAPI.getActiveWorkbook();
        if (!wb) return;
        const data = wb.save();
        cb(JSON.stringify(data));
      } catch (e) {
        console.error("Univer save failed:", e);
      }
    };
    const scheduleSave = () => {
      if (!interacted) return;
      if (mount.saveTimer) clearTimeout(mount.saveTimer);
      mount.saveTimer = setTimeout(save, 1000);
    };
    // Leaving the note (a switch, a close, quit) writes a cell edit still in the delay
    // now, while the editor holds this note — the unmount after only cancels it.
    blockFlushRegistry.set(el, () => {
      if (!mount.saveTimer) return;
      clearTimeout(mount.saveTimer);
      save();
    });

    // SheetEditEnded fires when cell edit is confirmed; SheetValueChanged covers paste/formula/etc.
    univerAPI.addEvent(univerAPI.Event.SheetEditEnded, scheduleSave);
    univerAPI.addEvent(univerAPI.Event.SheetValueChanged, scheduleSave);

    blockCleanupRegistry.set(el, () => {
      if (mount.saveTimer) clearTimeout(mount.saveTimer);
      blockFlushRegistry.delete(el);
      el.removeEventListener("pointerdown", markInteracted, true);
      el.removeEventListener("keydown", markInteracted, true);
      univer.dispose();
      mounts.delete(el);
    });
  } catch (e) {
    el.innerText = t("Univer init error: {error}", { error: String(e) });
    el.style.color = "red";
    console.error(e);
  }
}
