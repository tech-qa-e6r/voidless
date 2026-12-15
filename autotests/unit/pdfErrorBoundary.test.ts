import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PdfErrorBoundary from "../../alt-text-editor/src/pdf/PdfErrorBoundary";

// The PDF reader sits in an error boundary in App: a reader that throws (a crafted file it
// can't lay out) shows "Couldn't open this file" instead of taking the app down. The
// failure belongs to the file and the version of it that failed: another PDF, or this one
// changed on disk (App's reloadKey), is tried again. No DOM here: React's own static
// hooks and the render are called directly.

const props = (path: string, reloadKey = 0) => ({ path, reloadKey, children: "reader" });

describe("PdfErrorBoundary", () => {
  it("shows the reader until it throws, then the failed state", () => {
    const b = new PdfErrorBoundary(props("/v/a.pdf"));
    expect(b.state.failed).toBe(false);
    expect(b.render()).toBe("reader");
    b.state = { ...b.state, ...PdfErrorBoundary.getDerivedStateFromError() };
    expect(renderToStaticMarkup(b.render())).toContain("Couldn&#x27;t open this file");
  });

  it("stays failed while the same file is shown (React re-derives on every render)", () => {
    const b = new PdfErrorBoundary(props("/v/a.pdf", 3));
    const failed = { ...b.state, failed: true };
    expect(PdfErrorBoundary.getDerivedStateFromProps(props("/v/a.pdf", 3), failed)).toBeNull();
  });

  it("tries again for another file, or this one changed on disk", () => {
    const b = new PdfErrorBoundary(props("/v/a.pdf", 3));
    const failed = { ...b.state, failed: true };
    expect(PdfErrorBoundary.getDerivedStateFromProps(props("/v/b.pdf", 3), failed)).toMatchObject({ failed: false });
    expect(PdfErrorBoundary.getDerivedStateFromProps(props("/v/a.pdf", 4), failed)).toMatchObject({ failed: false });
  });
});
