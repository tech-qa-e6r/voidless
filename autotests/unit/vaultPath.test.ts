import { describe, it, expect } from "vitest";
import { foldPath, plainAbsolute, insideVault, resolveInVault } from "../../alt-text-editor/src/vaultPath";
import { resolveVaultPath } from "../../alt-text-editor/src/base/boardState";
import { imageFilePath } from "../../alt-text-editor/src/livePreview";

// livePreview's resolver for `![](src)` before the vault check, kept as the reference:
// every normal picture path must resolve exactly as it did.
function oldResolve(fileDir: string, rel: string): string {
  if (rel.startsWith("/") || /^[A-Za-z]:/.test(rel)) return rel;
  const parts = fileDir.split("/").filter(Boolean);
  for (const part of rel.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  const hasDrive = parts.length > 0 && /^[A-Za-z]:$/.test(parts[0]);
  return hasDrive ? parts.join("/") : "/" + parts.join("/");
}

describe("foldPath", () => {
  it("is the same for what the disk takes for one name: any case, an й kept as one character or as two", () => {
    const finder = "Work/Чай.md".normalize("NFD");
    expect(finder).not.toBe("Work/Чай.md");
    expect(foldPath(finder)).toBe(foldPath("work/чай.MD"));
    expect(foldPath("Чаи.md")).not.toBe(foldPath("Чай.md"));
  });
});

const MAC = "/Users/me/Vault";
const WIN = "C:\\Users\\me\\Vault";

describe("plainAbsolute", () => {
  it.each([
    ["/Users/me/Vault/a/../b/./c.png", "/Users/me/Vault/b/c.png"],
    ["/Users/me/Vault//a.png", "/Users/me/Vault/a.png"],
    ["C:\\Users\\me\\Vault\\x.png", "C:/Users/me/Vault/x.png"],
    ["C:\\Users\\me\\Vault/Work/a.md", "C:/Users/me/Vault/Work/a.md"],
    ["\\\\nas\\share\\Vault\\x.png", "//nas/share/Vault/x.png"],
    ["/", "/"],
    ["C:\\", "C:/"],
  ])("%j → %j", (path, want) => {
    expect(plainAbsolute(path)).toBe(want);
  });

  it.each([
    "pic.png", "./pic.png", "C:pic.png", "C:",
    "\\\\?\\C:\\Users\\me\\Vault\\a.md", "\\\\?\\UNC\\host\\share\\a.md", "\\\\.\\pipe\\x", "//./COM1",
    "file:///etc/hosts", "file://host/share/a.png", "smb://host/share",
    "//host", "\\\\host\\", "/../x", "/a/../../x", "C:/../x",
    "/a/.../b", "/a/. ./b", "/a/.. /b", "/a/ /b",
    "/a\0b",
  ])("%j is not a plain absolute path", (path) => {
    expect(plainAbsolute(path)).toBeNull();
  });
});

describe("insideVault", () => {
  it.each([
    [MAC, MAC],
    [MAC, `${MAC}/a.md`],
    [MAC, `${MAC}/Work/../a.md`],
    [MAC, "/users/me/vault/a.md"], // macOS disks don't tell the case
    [WIN, `${WIN}/Work/a.md`], // the app's own form: the root as picked + "/" + the rest
    [WIN, "c:/users/me/vault/a.md"],
    ["\\\\nas\\share\\Vault", "\\\\nas\\share\\Vault/a.md"], // a vault on a network share
    ["\\\\nas\\share\\Vault", "//nas/share/Vault/a.md"],
  ])("inside %j: %j", (root, path) => {
    expect(insideVault(root, path)).toBe(true);
  });

  it.each([
    [MAC, "/Users/me/Vault2/a.md"], // a sibling with the same start
    [MAC, `${MAC}/../x.md`],
    [MAC, "/etc/hosts"],
    [MAC, "//attacker/share/a.png"],
    [MAC, "a.md"],
    [WIN, "D:\\Users\\me\\Vault\\a.md"],
    [WIN, "//attacker/share/a.png"],
    [WIN, "\\\\attacker\\share\\a.png"],
    [WIN, "\\\\?\\C:\\Users\\me\\Vault\\a.md"],
    [WIN, `${WIN}/.. /x.md`],
    ["\\\\nas\\share\\Vault", "//evil/share/Vault/a.md"],
    ["\\\\nas\\share\\Vault", "//nas/other/Vault/a.md"],
    [null, `${MAC}/a.md`],
    ["", `${MAC}/a.md`],
    ["Vault", "Vault/a.md"], // no relative root
  ])("not inside %j: %j", (root, path) => {
    expect(insideVault(root, path)).toBe(false);
  });

  it("a template's `_fileName` that climbs out of the vault is refused, a subfolder isn't", () => {
    expect(insideVault(MAC, `${MAC}/notes/../../x.md`)).toBe(false);
    expect(insideVault(MAC, `${MAC}/notes/sub/x.md`)).toBe(true);
    expect(insideVault(WIN, `${WIN}/notes/..\\..\\x.md`)).toBe(false);
  });
});

describe("resolveInVault — a picture a note names", () => {
  const macDir = `${MAC}/notes`;
  const winDir = "C:/Users/me/Vault/notes";

  it.each([
    "pic.png", "./pic.png", "_files/shot one.png", "../img/pic.png", "sub/deeper/p.jpg",
    "/Users/me/Vault/abs.png", "notes%20x.png", "Скриншот 1.png",
  ])("macOS: %j resolves exactly as before", (src) => {
    expect(resolveInVault(MAC, macDir, src)).toBe(oldResolve(macDir, src));
  });

  it.each(["pic.png", "./pic.png", "../img/pic.png", "_files/a.png", "C:/Users/me/Vault/abs.png"])(
    "Windows: %j resolves exactly as before",
    (src) => {
      expect(resolveInVault(WIN, winDir, src)).toBe(oldResolve(winDir, src));
    },
  );

  it("a Windows absolute path with backslashes reads the same file, spelled with slashes", () => {
    expect(resolveInVault(WIN, winDir, "C:\\Users\\me\\Vault\\abs.png")).toBe("C:/Users/me/Vault/abs.png");
    expect(resolveInVault(WIN, winDir, "img\\pic.png")).toBe("C:/Users/me/Vault/notes/img/pic.png");
  });

  it("a vault on a network share keeps its host (the old resolver made it a local /nas/…)", () => {
    expect(resolveInVault("\\\\nas\\share\\Vault", "//nas/share/Vault/notes", "pic.png")).toBe("//nas/share/Vault/notes/pic.png");
    expect(resolveInVault("\\\\nas\\share\\Vault", "//nas/share/Vault/notes", "//evil/share/a.png")).toBeNull();
  });

  it.each([
    "//attacker/share/a.png", "\\\\attacker\\share\\a.png", "\\\\?\\UNC\\attacker\\share\\a.png", "\\\\.\\pipe\\x",
    "//?/C:/Users/me/Vault/a.png", "C:pic.png", "file://attacker/share/a.png", "FILE:///Users/me/Vault/a.png",
    "../../outside.png", "../../../../../../etc/x.png", "/etc/passwd", "/Users/me/Vault2/a.png", ".. /x.png", ".../x.png",
  ])("macOS: %j isn't read", (src) => {
    expect(resolveInVault(MAC, macDir, src)).toBeNull();
  });

  it.each([
    "//attacker/share/a.png", "\\\\attacker\\share\\a.png", "\\\\?\\C:\\Users\\me\\Vault\\a.png", "\\\\.\\pipe\\x",
    "D:\\x.png", "C:x.png", "..\\..\\..\\x.png", "file://attacker/share/a.png", ".. \\x.png",
  ])("Windows: %j isn't read", (src) => {
    expect(resolveInVault(WIN, winDir, src)).toBeNull();
  });

  it("no vault open: nothing is read", () => {
    expect(resolveInVault(null, macDir, "pic.png")).toBeNull();
  });
});

describe("imageFilePath — the file an ![](src) picture reads", () => {
  it("relative to the note's folder, a Windows note path with backslashes too", () => {
    expect(imageFilePath(MAC, `${MAC}/notes/n.md`, "pic.png")).toBe(`${MAC}/notes/pic.png`);
    expect(imageFilePath(WIN, `${WIN}\\notes\\n.md`, "pic.png")).toBe("C:/Users/me/Vault/notes/pic.png");
    expect(imageFilePath(WIN, `${WIN}/notes/n.md`, "../_files/p.png")).toBe("C:/Users/me/Vault/_files/p.png");
  });
  it("a picture on another host or outside the vault: null, so nothing touches the disk", () => {
    expect(imageFilePath(WIN, `${WIN}/n.md`, "//attacker/share/a.png")).toBeNull();
    expect(imageFilePath(WIN, `${WIN}/n.md`, "\\\\attacker\\share\\a.png")).toBeNull();
    expect(imageFilePath(MAC, `${MAC}/n.md`, "../secret.png")).toBeNull();
    expect(imageFilePath(null, `${MAC}/n.md`, "pic.png")).toBeNull();
  });
});

describe("a board's folder (resolveVaultPath) checked against the vault", () => {
  it.each([".", "", "./", "Work", "Work/Sub", `${MAC}/Work`, "/Users/me/Vault/"])("%j is read", (folder) => {
    expect(insideVault(MAC, resolveVaultPath(MAC, folder))).toBe(true);
  });
  it.each(["//attacker/share", "//attacker/share/Notes", "../..", "/etc", "Work/../../.."])("%j isn't", (folder) => {
    expect(insideVault(MAC, resolveVaultPath(MAC, folder))).toBe(false);
  });
  it("Windows", () => {
    expect(insideVault(WIN, resolveVaultPath(WIN, "Work"))).toBe(true);
    expect(insideVault(WIN, resolveVaultPath(WIN, "C:\\Users\\me\\Vault\\Work"))).toBe(true);
    expect(insideVault(WIN, resolveVaultPath(WIN, "//attacker/share"))).toBe(false);
    expect(insideVault(WIN, resolveVaultPath(WIN, "D:\\Notes"))).toBe(false);
  });
  it("a backslashed \\\\host\\share is no absolute path to a board: it names a folder of the vault", () => {
    expect(resolveVaultPath(WIN, "\\\\attacker\\share")).toBe(`${WIN}/attacker/share`);
    expect(insideVault(WIN, resolveVaultPath(WIN, "\\\\attacker\\share"))).toBe(true);
  });
});
