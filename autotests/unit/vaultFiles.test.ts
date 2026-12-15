import { describe, it, expect, beforeEach } from "vitest";
import {
  vaultFileContents,
  beginVaultScan,
  endVaultScan,
  vaultContentsReady,
  resetVaultContents,
  movedOutside,
  moveVaultContents,
  settleUnlisted,
  unreadVaultFolders,
  inUnreadFolder,
} from "../../alt-text-editor/src/vaultFiles";

const VAULT = "/vault";
const OTHER = "/other-vault";

/** What App.tsx's loadFiles does: open a scan, read what it walked, close it. */
function scan(root: string, files: Record<string, string>) {
  beginVaultScan(root);
  for (const [path, content] of Object.entries(files)) vaultFileContents.set(path, content);
  endVaultScan(new Set(Object.keys(files)));
}

describe("vault contents map", () => {
  beforeEach(() => resetVaultContents());

  it("is not ready until the first scan has landed", () => {
    expect(vaultContentsReady()).toBe(false);
    beginVaultScan(VAULT);
    vaultFileContents.set(`${VAULT}/a.md`, "@⏰[2026-09-01 09:00]");
    // Reads still in flight — a diff here would call the unread notes deleted.
    expect(vaultContentsReady()).toBe(false);
    endVaultScan(new Set([`${VAULT}/a.md`, `${VAULT}/b.md`]));
    expect(vaultContentsReady()).toBe(true);
  });

  it("forgets a note the scan no longer sees", () => {
    scan(VAULT, { [`${VAULT}/a.md`]: "alarm", [`${VAULT}/b.md`]: "other" });
    scan(VAULT, { [`${VAULT}/b.md`]: "other" });
    expect([...vaultFileContents.keys()]).toEqual([`${VAULT}/b.md`]);
  });

  it("keeps a renamed note under its new path only", () => {
    scan(VAULT, { [`${VAULT}/old.md`]: "alarm" });
    scan(VAULT, { [`${VAULT}/new.md`]: "alarm" });
    expect([...vaultFileContents.keys()]).toEqual([`${VAULT}/new.md`]);
  });

  it("drops the previous vault's notes the moment the new scan starts", () => {
    scan(VAULT, { [`${VAULT}/a.md`]: "alarm" });
    beginVaultScan(OTHER);
    expect(vaultFileContents.size).toBe(0);
    expect(vaultContentsReady()).toBe(false);
  });

  it("leaves the map alone while re-scanning the same vault", () => {
    scan(VAULT, { [`${VAULT}/a.md`]: "alarm" });
    beginVaultScan(VAULT);
    expect(vaultFileContents.get(`${VAULT}/a.md`)).toBe("alarm");
    expect(vaultContentsReady()).toBe(true);
  });

  it("a rename or move made in the app takes the text along at once (a folder, all in it)", () => {
    scan(VAULT, { [`${VAULT}/Plan.md`]: "budget", [`${VAULT}/Work/a.md`]: "a", [`${VAULT}/Work/Sub/b.md`]: "b", [`${VAULT}/Work2/c.md`]: "c" });
    moveVaultContents(`${VAULT}/Plan.md`, `${VAULT}/Plan 2.md`);
    moveVaultContents(`${VAULT}/Work`, `${VAULT}/Archive/Work`);
    expect(Object.fromEntries(vaultFileContents)).toEqual({
      [`${VAULT}/Plan 2.md`]: "budget", [`${VAULT}/Archive/Work/a.md`]: "a", [`${VAULT}/Archive/Work/Sub/b.md`]: "b", [`${VAULT}/Work2/c.md`]: "c",
    });
    // Case only: the one entry under its new spelling.
    moveVaultContents(`${VAULT}/Plan 2.md`, `${VAULT}/plan 2.md`);
    expect(vaultFileContents.has(`${VAULT}/Plan 2.md`)).toBe(false);
    expect(vaultFileContents.get(`${VAULT}/plan 2.md`)).toBe("budget");
  });

  it("keeps content written mid-scan by a save", () => {
    beginVaultScan(VAULT);
    vaultFileContents.set(`${VAULT}/a.md`, "from disk");
    vaultFileContents.set(`${VAULT}/a.md`, "saved in the editor");
    endVaultScan(new Set([`${VAULT}/a.md`]));
    expect(vaultFileContents.get(`${VAULT}/a.md`)).toBe("saved in the editor");
  });

  it("knows the folders a whole scan left out, until the next whole scan or another vault", () => {
    beginVaultScan(VAULT);
    endVaultScan(new Set(), [`${VAULT}/Locked`]);
    expect(vaultContentsReady()).toBe(true);
    expect(unreadVaultFolders()).toEqual([`${VAULT}/Locked`]);
    // A note there, or an alarm key (which starts with its note's path).
    expect(inUnreadFolder(`${VAULT}/Locked/Plan.md`)).toBe(true);
    expect(inUnreadFolder(`${VAULT}/Locked/Sub/Plan.md|@⏰[2099-01-01 10:00]|Call`)).toBe(true);
    // Not the folder's neighbour with a longer name, nor the rest of the vault.
    expect(inUnreadFolder(`${VAULT}/Locked notes/a.md`)).toBe(false);
    expect(inUnreadFolder(`${VAULT}/a.md`)).toBe(false);
    endVaultScan(new Set());
    expect(unreadVaultFolders()).toEqual([]);
    endVaultScan(new Set(), [`${VAULT}/Locked`]);
    beginVaultScan(OTHER);
    expect(inUnreadFolder(`${VAULT}/Locked/Plan.md`)).toBe(false);
  });
});

describe("settleUnlisted (folders a scan couldn't list)", () => {
  const none = new Set<string>();
  const W = `${VAULT}/Work`;
  const L = `${VAULT}/Locked`;

  it("a scan that listed every folder is whole", () => {
    expect(settleUnlisted(none, none, true)).toEqual({ whole: true, unreadable: new Set(), newly: [] });
  });

  it("a folder failing for the first time makes the scan partial while retries are left", () => {
    expect(settleUnlisted(none, new Set([W]), true)).toEqual({ whole: false, unreadable: new Set(), newly: [] });
  });

  it("one still failing once the retries are over is left out, said once", () => {
    const step = settleUnlisted(none, new Set([L]), false);
    expect(step).toEqual({ whole: true, unreadable: new Set([L]), newly: [L] });
    // The next scans: whole without it, nothing new to say, no retries needed.
    expect(settleUnlisted(step.unreadable, new Set([L]), true)).toEqual({ whole: true, unreadable: new Set([L]), newly: [] });
  });

  it("another folder failing beside one left out makes the scan partial again", () => {
    expect(settleUnlisted(new Set([L]), new Set([L, W]), true)).toEqual({ whole: false, unreadable: new Set([L]), newly: [] });
  });

  it("a folder that lists again isn't left out any more", () => {
    expect(settleUnlisted(new Set([L]), none, false)).toEqual({ whole: true, unreadable: new Set(), newly: [] });
    // ...and failing later, it's a passing failure first again.
    expect(settleUnlisted(new Set(), new Set([L]), true).whole).toBe(false);
  });
});

describe("movedOutside (an open note renamed in Finder or on the other computer)", () => {
  const text: Record<string, string> = {
    "/vault/Ideas.md": "# Ideas\n\nGo hiking",
    "/vault/Ideas renamed.md": "# Ideas\n\nGo hiking",
    "/vault/Welcome.md": "# Welcome",
  };
  const textOf = (p: string) => text[p];
  const before = new Set(["/vault/Ideas.md", "/vault/Welcome.md"]);

  it("pairs the open note the scan lost with the one new file holding its text", () => {
    const seen = new Set(["/vault/Ideas renamed.md", "/vault/Welcome.md"]);
    expect(movedOutside(["/vault/Ideas.md", "/vault/Welcome.md"], before, seen, "/vault", textOf))
      .toEqual([{ from: "/vault/Ideas.md", to: "/vault/Ideas renamed.md" }]);
  });

  it("leaves it alone when the note is still there, was deleted, or came back edited", () => {
    expect(movedOutside(["/vault/Ideas.md"], before, new Set([...before, "/vault/Ideas renamed.md"]), "/vault", textOf)).toEqual([]);
    expect(movedOutside(["/vault/Ideas.md"], before, new Set(["/vault/Welcome.md"]), "/vault", textOf)).toEqual([]);
    const edited = (p: string) => (p === "/vault/Ideas renamed.md" ? "# Ideas\n\nGo hiking. Edited there" : text[p]);
    expect(movedOutside(["/vault/Ideas.md"], before, new Set(["/vault/Ideas renamed.md"]), "/vault", edited)).toEqual([]);
  });

  it("doesn't guess between two copies, follow an empty note, or one open already", () => {
    const two = (p: string) => (p === "/vault/Copy.md" ? text["/vault/Ideas.md"] : text[p]);
    expect(movedOutside(["/vault/Ideas.md"], before, new Set(["/vault/Ideas renamed.md", "/vault/Copy.md"]), "/vault", two)).toEqual([]);
    const empty = (p: string) => (p.includes("Ideas") ? "\n" : text[p]);
    expect(movedOutside(["/vault/Ideas.md"], before, new Set(["/vault/Ideas renamed.md"]), "/vault", empty)).toEqual([]);
    // The new path is open already (the app's own rename got there first): nothing to follow.
    expect(movedOutside(["/vault/Ideas.md", "/vault/Ideas renamed.md"], before, new Set(["/vault/Ideas renamed.md"]), "/vault", textOf)).toEqual([]);
    // A tab of another vault (just switched away from) isn't this scan's.
    expect(movedOutside(["/vault/Ideas.md"], before, new Set(["/vault/Ideas renamed.md"]), "/other", textOf)).toEqual([]);
  });

  it("pairs a Windows path as the tree holds it (the root with backslashes, then /)", () => {
    const root = "C:\\Users\\me\\Vault";
    const same = (p: string) => (p.endsWith(".md") ? "same text" : undefined);
    expect(movedOutside([`${root}/a.md`], new Set([`${root}/a.md`]), new Set([`${root}/Sub/a.md`]), root, same))
      .toEqual([{ from: `${root}/a.md`, to: `${root}/Sub/a.md` }]);
  });
});
