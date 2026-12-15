import { describe, it, expect } from "vitest";

// Launch test: confirms the Vitest runner itself starts and executes a spec.
// If this fails, the problem is the setup, not the app code.
describe("vitest sanity", () => {
  it("runs a spec", () => {
    expect(1 + 1).toBe(2);
  });
});
