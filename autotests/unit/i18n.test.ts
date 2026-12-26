import { describe, it, expect, afterEach } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, resolve } from "path";
import {
  applyLangSetting,
  getLang,
  getLangSetting,
  resolveLang,
  ruPluralForm,
  t,
  tp,
} from "../../alt-text-editor/src/i18n";
import { ru } from "../../alt-text-editor/src/locales/ru";

const SRC = resolve(__dirname, "../../alt-text-editor/src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === "locales" ? [] : sourceFiles(p);
    return /\.tsx?$/.test(name) ? [p] : [];
  });
}

// Every double-quoted literal passed to t / tp / tn / tk, with a file that uses it.
function usedKeys(): Map<string, string> {
  const keys = new Map<string, string>();
  const call = /\b(?:t|tp|tn|tk)\(\s*("(?:[^"\\\n]|\\.)*")/g;
  for (const file of sourceFiles(SRC)) {
    for (const m of readFileSync(file, "utf-8").matchAll(call)) {
      keys.set(JSON.parse(m[1]) as string, file.slice(SRC.length + 1));
    }
  }
  return keys;
}

const placeholders = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();

afterEach(() => applyLangSetting("en", undefined));

describe("resolveLang", () => {
  it("a saved language wins over the system", () => {
    expect(resolveLang("en", "ru-RU")).toBe("en");
    expect(resolveLang("ru", "en-US")).toBe("ru");
  });

  it("auto, nothing saved or junk follows the system", () => {
    expect(resolveLang("auto", "ru-RU")).toBe("ru");
    expect(resolveLang("auto", "ru")).toBe("ru");
    expect(resolveLang(undefined, "RU")).toBe("ru");
    expect(resolveLang("de", "en-US")).toBe("en");
    expect(resolveLang("auto", "de-DE")).toBe("en");
    expect(resolveLang("auto", undefined)).toBe("en");
  });

  it("applyLangSetting keeps the setting and the resolved language apart", () => {
    applyLangSetting("auto", "ru-RS");
    expect(getLangSetting()).toBe("auto");
    expect(getLang()).toBe("ru");
    applyLangSetting(42, "ru-RS");
    expect(getLangSetting()).toBe("auto");
  });
});

describe("t / tp", () => {
  it("English returns the key, with placeholders filled", () => {
    expect(t("No such string {x}", { x: 1 })).toBe("No such string 1");
    expect(t("Keeps {unknown} as is")).toBe("Keeps {unknown} as is");
  });

  it("a key with no Russian entry falls back to English", () => {
    applyLangSetting("ru", undefined);
    expect(t("No such string")).toBe("No such string");
    expect(tp("{n} thing|{n} things", 5)).toBe("5 things");
    expect(tp("{n} thing|{n} things", 1)).toBe("1 thing");
  });

  it("Russian plural forms: one / few / many", () => {
    expect([1, 21, 101].map(ruPluralForm)).toEqual([0, 0, 0]);
    expect([2, 3, 4, 22, 1.5].map(ruPluralForm)).toEqual([1, 1, 1, 1, 1]);
    expect([0, 5, 11, 12, 14, 25, 111].map(ruPluralForm)).toEqual([2, 2, 2, 2, 2, 2, 2]);
  });

  it("tp picks the Russian form from a real entry", () => {
    const key = Object.keys(ru).find((k) => k.includes("|") && k.includes("{n}"));
    expect(key, "no plural entry in ru.ts").toBeTruthy();
    applyLangSetting("ru", undefined);
    const [one, few, many] = ru[key!].split("|");
    expect(tp(key!, 1)).toBe(one.replace("{n}", "1"));
    expect(tp(key!, 3)).toBe(few.replace("{n}", "3"));
    expect(tp(key!, 7)).toBe(many.replace("{n}", "7"));
  });

  it("day counts read as Russian says them (the node day lists show 1…365)", () => {
    applyLangSetting("ru", undefined);
    const say = (key: string) => [1, 2, 5, 21, 365].map((n) => `${n} ${tp(key, n)}`);
    expect(say("day|days")).toEqual(["1 день", "2 дня", "5 дней", "21 день", "365 дней"]);
    expect(say("day ago|days ago")).toEqual(["1 день назад", "2 дня назад", "5 дней назад", "21 день назад", "365 дней назад"]);
    expect(say("day after the run|days after the run")).toEqual(
      ["1 день после запуска", "2 дня после запуска", "5 дней после запуска", "21 день после запуска", "365 дней после запуска"]);
  });
});

describe("ru dictionary", () => {
  const used = usedKeys();

  it("has an entry for every key the UI uses", () => {
    const missing = [...used].filter(([k]) => !(k in ru)).map(([k, file]) => `${file}: ${k}`);
    expect(missing).toEqual([]);
  });

  it("has no entries that nothing uses", () => {
    expect(Object.keys(ru).filter((k) => !used.has(k))).toEqual([]);
  });

  it("keeps each key's placeholders and plural shape", () => {
    for (const [key, value] of Object.entries(ru)) {
      expect(value.trim(), key).not.toBe("");
      expect(placeholders(value), key).toEqual(placeholders(key));
      const plural = key.includes("|");
      expect(value.split("|").length, key).toBe(plural ? 3 : 1);
    }
  });
});
