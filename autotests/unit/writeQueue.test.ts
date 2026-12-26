import { describe, it, expect } from "vitest";
import { queuedByFolder } from "../../alt-text-editor/src/plugins/anki/writeQueue";

/** A file that takes a moment to read and a moment to write, like the real one. */
function fakeFile(initial: string) {
  const state = { text: initial };
  const tick = () => new Promise((r) => setTimeout(r, 5));
  return {
    state,
    async append(line: string) {
      const text = state.text; // read
      await tick();            // …the window where the other save used to slip in
      state.text = `${text}${line}`; // write the whole thing back
      await tick();
    },
  };
}

describe("queuedByFolder", () => {
  it("keeps both saves when two ratings land a moment apart", async () => {
    const file = fakeFile("");
    await Promise.all([
      queuedByFolder("/deck", () => file.append("A")),
      queuedByFolder("/deck", () => file.append("B")),
    ]);
    expect(file.state.text).toBe("AB"); // unqueued, the second read would have dropped "A"
  });

  it("shows what it is protecting against: unqueued, the first save is lost", async () => {
    const file = fakeFile("");
    await Promise.all([file.append("A"), file.append("B")]);
    expect(file.state.text).toBe("B");
  });

  it("runs saves for different folders without waiting on each other", async () => {
    const one = fakeFile("");
    const two = fakeFile("");
    await Promise.all([
      queuedByFolder("/a", () => one.append("A")),
      queuedByFolder("/b", () => two.append("B")),
    ]);
    expect([one.state.text, two.state.text]).toEqual(["A", "B"]);
  });

  it("a failed save does not strand the ones queued behind it", async () => {
    const file = fakeFile("");
    const failed = queuedByFolder("/deck", async () => { throw new Error("disk full"); });
    const after = queuedByFolder("/deck", () => file.append("A"));
    await expect(failed).rejects.toThrow("disk full");
    await after;
    expect(file.state.text).toBe("A");
  });

  it("hands back what the queued save returned", async () => {
    await expect(queuedByFolder("/deck", async () => 42)).resolves.toBe(42);
  });
});
