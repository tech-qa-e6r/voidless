import js from "@eslint/js";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";

// Minimal, non-strict setup: catch real mistakes, keep the known-intentional
// patterns of this codebase (some `any`, empty catch blocks) as warnings rather
// than hard errors. No type-aware linting (kept fast), no React plugin yet.
export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      "src-tauri/**",
      "examples/**", // sample plugins run in the plugin host with an injected `api` global
      "public/**", // served as is: vendored pdf.js (unmodified, scripts/pdfjs-files.sha256) and copied assets
      "**/*.config.js",
      "**/*.config.ts",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Build/release scripts run under Node — give them the Node globals.
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      globals: { console: "readonly", process: "readonly" },
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "no-empty": ["warn", { allowEmptyCatch: true }],
      // The webview has no fs write grant — writes go through ./vaultFs, which the
      // backend confines to the open vault (src-tauri/src/vault.rs).
      "no-restricted-imports": ["error", {
        paths: [{
          name: "@tauri-apps/plugin-fs",
          importNames: ["writeTextFile", "writeFile", "rename", "mkdir", "remove", "copyFile", "create", "truncate", "open"],
          message: "Disk writes go through src/vaultFs.ts (confined to the vault).",
        }],
      }],
    },
  },
  prettier,
);
