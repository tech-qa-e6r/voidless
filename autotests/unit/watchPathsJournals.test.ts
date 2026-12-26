import { describe, it, expect } from "vitest";
import { scanSees } from "../../alt-text-editor/src/watchPaths";

// The marks written after a highlight (and while reading), the dates, the automations'
// journal, the colours: a rescan of the whole vault for each was a hitch after every
// highlight, longer the bigger the vault.
describe("scanSees — the app's own files in the vault's root are no reason to rescan", () => {
  it("each of them, and the hidden temp file its atomic write goes through", () => {
    for (const name of ["_pdf-marks.json", "_vault-dates.json", "_vault-meta.json"]) {
      expect(scanSees("/vault", `/vault/${name}`)).toBe(false);
    }
    expect(scanSees("/vault", "/vault/._pdf-marks.json.tmp-18f3a2b-0abc")).toBe(false);
  });

  it("Windows paths with backslashes", () => {
    expect(scanSees("C:\\Users\\me\\Vault", "C:\\Users\\me\\Vault\\_pdf-marks.json")).toBe(false);
    expect(scanSees("C:\\Users\\me\\Vault", "C:\\Users\\me\\Vault\\Notes\\a.md")).toBe(true);
  });

  it("a file of that name in a folder, a conflict copy, a note: the scan sees them", () => {
    expect(scanSees("/vault", "/vault/Books/_pdf-marks.json")).toBe(true);
    expect(scanSees("/vault", "/vault/_pdf-marks (conflicted copy).json")).toBe(true);
    expect(scanSees("/vault", "/vault/Notes/a.md")).toBe(true);
  });
});

