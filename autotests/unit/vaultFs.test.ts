import { describe, it, expect, afterEach } from "vitest";
import { vaultErrorText } from "../../alt-text-editor/src/vaultFs";
import { applyLangSetting } from "../../alt-text-editor/src/i18n";

afterEach(() => applyLangSetting("en", undefined));

describe("vaultErrorText (a backend refusal as the user reads it)", () => {
  // vault.rs `windows_name_refusal` writes it so (its test checks the same text).
  const refusal = `forbidden: Windows can't use the name "con.md"`;

  it("a name Windows can't hold is said without the tag, in the UI's language", () => {
    // Review: "Не удалось создать: forbidden: Windows can't use the name …" in the Russian UI.
    expect(vaultErrorText(refusal)).toBe("Windows can't use the name “con.md”");
    applyLangSetting("ru", undefined);
    expect(vaultErrorText(refusal)).toBe("Windows не допускает имя «con.md»");
    expect(vaultErrorText(new Error(`forbidden: Windows can't use the name "Misc."`))).toBe("Windows не допускает имя «Misc.»");
    // A quote in the name stays in it.
    expect(vaultErrorText(`forbidden: Windows can't use the name "a "b" ."`)).toBe("Windows не допускает имя «a \"b\" .»");
  });

  it("anything else goes as it is", () => {
    expect(vaultErrorText("Access is denied. (os error 5)")).toBe("Access is denied. (os error 5)");
    expect(vaultErrorText("forbidden: path is outside the vault")).toBe("forbidden: path is outside the vault");
    expect(vaultErrorText(`${refusal} and more`)).toBe(`${refusal} and more`);
    expect(vaultErrorText(new Error("No space left on device (os error 28)"))).toBe("No space left on device (os error 28)");
  });
});
