import { useEffect, useRef, useState } from "react";
import { normalizeUrl } from "./webLinks";
import { t } from "./i18n";

interface Props {
  /** "Add link" for a selected word, "Edit link" for an existing one. */
  title: string;
  /** The word being linked — shown so it's clear what the address goes on. */
  text: string;
  initialUrl: string;
  onSubmit: (url: string) => void;
  onClose: () => void;
}

/** One field for a web address, in the command palette's shape. `example.com` is
 *  taken as https://example.com; Enter applies, Esc cancels. */
export function LinkModal({ title, text, initialUrl, onSubmit, onClose }: Props) {
  const [url, setUrl] = useState(initialUrl);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setTimeout(() => { inputRef.current?.focus(); inputRef.current?.select(); }, 10);
  }, []);

  const submit = () => {
    const u = normalizeUrl(url);
    if (u) onSubmit(u);
    onClose();
  };

  return (
    <div className="command-palette-overlay" onClick={onClose}>
      <div className="command-palette" onClick={(e) => e.stopPropagation()}>
        <div className="command-palette-header" style={{ padding: "8px 12px 4px", fontSize: "11px", opacity: 0.5 }}>
          {title} — “{text}”
        </div>
        <input
          ref={inputRef}
          type="text"
          placeholder="https://…"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            // An IME's Enter picks its candidate (WebKit sends it with isComposing already
            // false, hence keyCode 229 too) — it applied the half-typed address.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") { e.preventDefault(); submit(); }
            else if (e.key === "Escape") { e.preventDefault(); onClose(); }
          }}
          className="command-palette-input"
        />
        <div className="command-palette-no-results" style={{ fontSize: "11px" }}>
          {t("Enter to apply, Esc to cancel.")}
        </div>
      </div>
    </div>
  );
}
