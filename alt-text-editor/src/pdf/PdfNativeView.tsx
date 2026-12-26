import React from "react";
import { readFile } from "@tauri-apps/plugin-fs";
import { t } from "../i18n";

/** A PDF in the webview's own viewer (WebKit's on macOS, Edge's on Windows): its bytes as a
 *  blob in a frame — the CSP lets frames load blob: and nothing else. A link clicked in the
 *  PDF can still try to take the whole window (Chromium does): nav_guard.rs keeps it on the
 *  app and opens the link in the browser. The reader's fallback when pdf.js can't run here
 *  (PdfViewer.tsx). */
export default function PdfNativeView({ path }: { path: string }) {
  const [src, setSrc] = React.useState("");
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    let cancelled = false;
    let objectUrl = "";
    setSrc("");
    setFailed(false);
    readFile(path).then(data => {
      if (cancelled) return;
      objectUrl = URL.createObjectURL(new Blob([data], { type: "application/pdf" }));
      setSrc(objectUrl);
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [path]);

  return (
    <div style={{ flex: 1, display: "flex", backgroundColor: "#1b1916" }}>
      {src
        ? <iframe src={src} title={path.split("/").pop()} style={{ flex: 1, width: "100%", height: "100%", border: 0 }} />
        : <span style={{ margin: "auto", color: "#555", fontFamily: "monospace", fontSize: "13px" }}>{failed ? t("Couldn't open this file") : t("loading…")}</span>
      }
    </div>
  );
}
