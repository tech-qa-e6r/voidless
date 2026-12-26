// The What's new screen: the tour that used to be written into the vault as a note,
// and — when a newer build is waiting — the place the update is offered. It is
// read-only and touches nothing on disk.

import { useEffect, useRef } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { parseWhatsNew, groupEntries, type Span } from "./whatsNewMarkdown";
import { shotUrl } from "./whatsNewShots";
import { CHANGELOG_URL } from "./whatsNew";
import { formatDisplayVersion } from "./version";
import "./whatsNew.css";
import { t } from "./i18n";

interface Props {
  markdown: string;
  /** A newer build waiting to be installed — turns the footer into the update prompt. */
  update: { version: string } | null;
  installing: boolean;
  /** The install came back with an error; the site is the way out. */
  failed: boolean;
  onInstall: () => void;
  /** "Start writing", or "Skip this release" while an update is on offer. */
  onClose: () => void;
  /** Opened by hand from ⌘P: Esc may close it. Shown on its own (a release, an update
   *  offer) it may not — a stray Esc would throw the offer away. */
  escCloses: boolean;
}

function Spans({ spans }: { spans: Span[] }) {
  return (
    <>
      {spans.map((span, i) => {
        switch (span.kind) {
          case "bold": return <strong key={i}>{span.text}</strong>;
          case "italic": return <em key={i}>{span.text}</em>;
          case "code": return <code key={i}>{span.text}</code>;
          case "link":
            // Out to the system browser: the app has no place to put a web page.
            return (
              <button key={i} className="wn-link" onClick={() => void openUrl(span.href ?? span.text)}>
                {span.text}
              </button>
            );
          default: return <span key={i}>{span.text}</span>;
        }
      })}
    </>
  );
}

export function WhatsNewModal({ markdown, update, installing, failed, onInstall, onClose, escCloses }: Props) {
  const units = groupEntries(parseWhatsNew(markdown));

  // Never mid-install: the buttons are disabled for the same reason, and the failure
  // message has nowhere else to render.
  useEffect(() => {
    if (!escCloses) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !installing) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, installing, escCloses]);

  // The keys are the window's, as a dialog's are: opened from ⌘P, the focus went back to
  // the note under it, so Space and the arrows (to scroll this) and any typing went into
  // the note. On the scrolling part, so they scroll it; focusReturn gives the note the focus
  // back when the window goes.
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => { scrollRef.current?.focus({ preventScroll: true }); }, []);

  const shotRow = (row: { name: string; width: number | null }[], key: number) => (
    <div key={key} className="wn-shots">
      {row.map((shot) => {
        const src = shotUrl(shot.name);
        return src ? (
          // Not lazy: bundled files, about a megabyte in all. Loaded as they came into
          // view, each one pushed the page down mid-scroll.
          <img key={shot.name} src={src} alt="" decoding="async"
            style={{ maxWidth: shot.width ? `min(${shot.width}px, 100%)` : "100%" }} />
        ) : null;
      })}
    </div>
  );

  // The whole window scrolls, as a web page does: its scrollbar runs down the window's
  // edge, not down the middle beside the text. The text keeps to a centred column, the
  // buttons to a bar under it that never scrolls away.
  return (
    <div className="wn-overlay">
      <div className="wn-scroll" ref={scrollRef} tabIndex={-1}>
        <div className="wn-body">
          {units.map((unit, i) => {
            if (unit.kind === "h1") return <h1 key={i} className="wn-h1"><Spans spans={unit.spans} /></h1>;
            if (unit.kind === "h2") return <h2 key={i} className="wn-h2"><Spans spans={unit.spans} /></h2>;
            if (unit.kind === "shots") return shotRow(unit.shots, i);
            if (unit.kind === "entry") {
              // One piece per entry, as on voidless.app/guide: number and title, the
              // text, then every line of its pictures — all from the same edge.
              return (
                <article key={i} className="wn-entry">
                  <h3 className="wn-entry-title">
                    <span className="wn-num">{unit.num}</span>
                    {unit.title}
                  </h3>
                  {unit.spans.length > 0 && <p className="wn-entry-text"><Spans spans={unit.spans} /></p>}
                  {unit.shots.map((row, k) => shotRow(row, k))}
                </article>
              );
            }
            return <p key={i} className="wn-p"><Spans spans={unit.spans} /></p>;
          })}
        </div>
      </div>
      <div className="wn-footer">
        <div className="wn-actions">
          {update ? (
            <>
              <span className="wn-note">
                {failed
                  ? t("The install failed — the new build is on GitHub.")
                  : t("Version {version} is ready to install.", { version: formatDisplayVersion(update.version) })}
              </span>
              <button className="wn-btn wn-btn--flat" onClick={() => void openUrl(CHANGELOG_URL)}>{t("Release notes")}</button>
              <button className="wn-btn wn-btn--flat" onClick={onClose} disabled={installing}>{t("Skip this release")}</button>
              <button className="wn-btn" onClick={onInstall} disabled={installing}>
                {installing ? t("Installing…") : t("Install now")}
              </button>
            </>
          ) : (
            <button className="wn-btn" onClick={onClose}>{t("Start writing")}</button>
          )}
        </div>
      </div>
    </div>
  );
}
