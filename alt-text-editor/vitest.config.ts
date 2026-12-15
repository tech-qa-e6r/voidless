import { defineConfig } from "vitest/config";

// Vitest config for layer 1 of the test plan: pure TypeScript functions, no UI.
// Test files live in the repo-root autotests/ folder, but the runner stays here
// in the app so it can resolve the app's node_modules and tsconfig.
export default defineConfig({
  test: {
    // Test files live one level up, under the shared autotests/ folder.
    include: ["../autotests/unit/**/*.test.ts"],
    // Pure functions only — no DOM needed, keeps the run fast.
    environment: "node",
  },
});
