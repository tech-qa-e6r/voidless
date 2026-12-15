// Interface language. The English text is the key: t("Open vault") returns the entry
// from locales/ru.ts while the UI is in Russian and the key itself otherwise, so a
// missing translation shows English, never a blank.
//
// The language is set once in main.tsx, before the first render, and a switch reloads
// the window. So translate at render/call time — never in a module-level constant,
// which is evaluated on import, before the language is known.

import { createElement, Fragment, type ReactNode } from "react";
import { ru } from "./locales/ru";

export type Lang = "en" | "ru";
/** What Settings stores under `uiLanguage`: a language, or "auto" = follow the system. */
export type LangSetting = "auto" | Lang;

type Vars = Record<string, string | number>;

let current: Lang = "en";
let setting: LangSetting = "auto";

export function getLang(): Lang {
  return current;
}

export function getLangSetting(): LangSetting {
  return setting;
}

export function isLangSetting(v: unknown): v is LangSetting {
  return v === "auto" || v === "en" || v === "ru";
}

/** "auto" (or nothing saved yet) follows the system language, which the webview
 *  reports as navigator.language ("ru", "ru-RU", "en-US"). */
export function resolveLang(saved: unknown, systemLang: string | undefined): Lang {
  if (saved === "en" || saved === "ru") return saved;
  return systemLang?.toLowerCase().startsWith("ru") ? "ru" : "en";
}

export function applyLangSetting(saved: unknown, systemLang: string | undefined): void {
  setting = isLangSetting(saved) ? saved : "auto";
  current = resolveLang(saved, systemLang);
  if (typeof document !== "undefined") document.documentElement.lang = current;
}

function lookup(key: string): string {
  return (current === "ru" && ru[key]) || key;
}

function fill(s: string, vars?: Vars): string {
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/** Translated string; `{name}` placeholders are filled from `vars`. */
export function t(key: string, vars?: Vars): string {
  return fill(lookup(key), vars);
}

/** Index of the Russian plural form, "one|few|many": 1 файл, 2 файла, 5 файлов.
 *  Fractions ("other") read like "few": 1,5 файла. */
export function ruPluralForm(n: number): 0 | 1 | 2 {
  const cat = new Intl.PluralRules("ru").select(n);
  return cat === "one" ? 0 : cat === "many" ? 2 : 1;
}

/** Count-dependent string. The key holds the English forms as "one|other"; the Russian
 *  entry holds three, "one|few|many". `{n}` is the count. */
export function tp(key: string, n: number, vars?: Vars): string {
  const forms = lookup(key).split("|");
  const i = forms.length === 3 ? ruPluralForm(n) : n === 1 ? 0 : 1;
  return fill(forms[i] ?? forms[0], { n, ...vars });
}

/** Marks a key kept in a module-level constant and translated later with t(key) —
 *  so the i18n test sees it. Returns the key unchanged. */
export function tk(key: string): string {
  return key;
}

/** Like t(), for text with elements inside: `{name}` placeholders are replaced with the
 *  given nodes, e.g. tn("Connected as {email}.", { email: <code>{email}</code> }). */
export function tn(key: string, nodes: Record<string, ReactNode>): ReactNode {
  const s = lookup(key);
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of s.matchAll(/\{(\w+)\}/g)) {
    parts.push(s.slice(last, m.index));
    parts.push(m[1] in nodes ? nodes[m[1]] : m[0]);
    last = (m.index ?? 0) + m[0].length;
  }
  parts.push(s.slice(last));
  // Spread as children, not an array — no key warnings.
  return createElement(Fragment, null, ...parts);
}

/** Stand-alone month name in the interface language, capitalized for headings:
 *  "January" / "Январь", short "Jan" / "Янв.". */
export function monthName(month: number, form: "long" | "short" = "long"): string {
  const s = new Intl.DateTimeFormat(current, { month: form }).format(new Date(2000, month, 1));
  return s[0].toUpperCase() + s.slice(1);
}
