import { useEffect, useRef, useState } from "react";
import { t } from "./i18n";
import { Lucide } from "./icons";
import { ICON_CHOICES, ICON_COLORS, clampEmoji, formatLineIcon, parseLineIcon } from "./itemIcon";
import type { LucideName } from "./lucideIcons";

const isMac = navigator.platform.toUpperCase().includes("MAC");

interface Props {
  /** The item's name, shown so it's clear what the icon goes on. */
  name: string;
  /** Its own icon now ("" — the standard one). */
  value: string;
  /** null: back to the standard icon. */
  onSave: (icon: string | null) => void;
  onClose: () => void;
}

/** A sidebar item's icon: an emoji, or a Lucide icon in one of the muted colours. */
export function IconPicker({ name, value, onSave, onClose }: Props) {
  const parsed = parseLineIcon(value);
  const saved = parsed === "unknown" ? null : parsed;
  const [emoji, setEmoji] = useState(parsed ? "" : value);
  const [line, setLine] = useState<LucideName | null>(saved?.name ?? null);
  const [color, setColor] = useState<string | undefined>(saved?.color?.toLowerCase());
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);

  const save = () => {
    // Nothing picked over an icon only a newer version knows: it stays.
    if (parsed !== "unknown" || line || emoji.trim()) onSave(line ? formatLineIcon({ name: line, color }) : emoji.trim() || null);
    onClose();
  };
  const saveRef = useRef(save);
  saveRef.current = save;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // On the document: WebKit doesn't focus a clicked button, so after a click on an icon
  // the keys come from <body>.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      // Enter saves after a click on an icon or a colour too (Chromium leaves the focus on
      // it, Space picks); on a button of the window's foot it presses that button.
      if (e.key === "Enter" && document.activeElement?.closest(".icon-picker-foot")) return;
      if (e.key !== "Escape" && e.key !== "Enter") return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Enter") saveRef.current(); else closeRef.current();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);

  return (
    <div className="command-palette-overlay" onClick={onClose}>
      <div className="command-palette icon-picker" role="dialog" aria-label={t("Set icon")} onClick={(e) => e.stopPropagation()}>
        <div className="icon-picker-title">{t("Set icon")} — “{name}”</div>
        <label className="icon-picker-emoji">
          <input
            ref={inputRef}
            placeholder="😀"
            value={emoji}
            onChange={(e) => { setEmoji(clampEmoji(e.target.value)); setLine(null); }}
          />
          {t("An emoji, or an icon below")}
          <span className="icon-picker-keys">
            {t("All emoji")}
            {/* The system's own emoji panel: it types into the focused field. */}
            <kbd className="command-palette-kbd">{isMac ? t("⌃⌘Space") : t("Win + . (period)")}</kbd>
          </span>
        </label>
        <div className="icon-picker-colors">
          {[undefined, ...ICON_COLORS].map((c) => (
            <button
              key={c ?? "none"}
              className={`icon-picker-color${c ? "" : " icon-picker-color--none"}${c === color ? " on" : ""}`}
              style={c ? { background: c } : undefined}
              title={c ?? t("Standard color")}
              aria-label={c ?? t("Standard color")}
              aria-pressed={c === color}
              onClick={() => setColor(c)}
            />
          ))}
        </div>
        <div className="icon-picker-grid" style={color ? { color } : undefined}>
          {ICON_CHOICES.map((n) => (
            <button
              key={n}
              className={n === line ? "on" : ""}
              title={n.replace(/-/g, " ")}
              aria-label={n.replace(/-/g, " ")}
              aria-pressed={n === line}
              onClick={() => { setLine(n); setEmoji(""); }}
              onDoubleClick={save}
            >
              <Lucide name={n} />
            </button>
          ))}
        </div>
        <div className="icon-picker-foot">
          {value && <button className="alarm-btn" onClick={() => { onSave(null); onClose(); }}>{t("Reset icon")}</button>}
          <span style={{ flex: 1 }} />
          <button className="alarm-btn" onClick={onClose}>{t("Cancel")}</button>
          <button className="alarm-btn alarm-btn--primary" onClick={save}>{t("Save")}</button>
        </div>
      </div>
    </div>
  );
}
