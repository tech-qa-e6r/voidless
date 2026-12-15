import React from "react";
import { t } from "../i18n";

interface PdfErrorBoundaryProps {
  /** The PDF shown, and App's reload counter: another file, or this one changed on disk,
   *  is tried again. */
  path: string;
  reloadKey: number;
  children: React.ReactNode;
  /** Beside the notes: a Close under the message (no reader, no toolbar, no ⌘W in it). */
  onClose?: () => void;
}

interface PdfErrorBoundaryState {
  failed: boolean;
  /** The path and reload counter the state is for. */
  shown: string;
}

const shownOf = (p: Pick<PdfErrorBoundaryProps, "path" | "reloadKey">) => `${p.reloadKey}\n${p.path}`;

/** The reader's "Couldn't open this file" when it throws while rendering (a crafted file
 *  it can't lay out, a bug) or its chunk can't load: the rest of the app stays up.
 *  Styled inline like App's "loading…": the reader's stylesheet comes with its chunk. No
 *  `.pdfv` root, so App keeps the keys (pdfKeys.ts). */
export default class PdfErrorBoundary extends React.Component<PdfErrorBoundaryProps, PdfErrorBoundaryState> {
  state: PdfErrorBoundaryState = { failed: false, shown: shownOf(this.props) };

  static getDerivedStateFromProps(props: PdfErrorBoundaryProps, state: PdfErrorBoundaryState): Partial<PdfErrorBoundaryState> | null {
    const shown = shownOf(props);
    return shown === state.shown ? null : { failed: false, shown };
  }

  static getDerivedStateFromError(): Partial<PdfErrorBoundaryState> {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.warn("PDF: the reader failed on", this.props.path, error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "12px", backgroundColor: "#1b1916" }}>
        <span style={{ color: "#555", fontFamily: "monospace", fontSize: "13px" }}>{t("Couldn't open this file")}</span>
        {this.props.onClose && (
          <button
            onClick={this.props.onClose}
            style={{ background: "transparent", border: "0.5px solid #383530", borderRadius: "var(--radius)", color: "#999", cursor: "pointer", padding: "3px 12px", fontSize: "12px" }}
          >
            {t("Close")}
          </button>
        )}
      </div>
    );
  }
}
