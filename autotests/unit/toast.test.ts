import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { showToast, dismissToast, subscribeToasts, type ToastItem } from "../../alt-text-editor/src/toast";

describe("toast bus", () => {
  let seen: ToastItem[] = [];
  let unsub: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    seen = [];
    unsub = subscribeToasts((t) => { seen = t; });
  });

  afterEach(() => {
    // The bus is module-level state; clear leftovers (sticky toasts have no timer)
    // so tests don't leak into each other.
    for (const t of [...seen]) dismissToast(t.id);
    unsub();
    vi.useRealTimers();
  });

  it("delivers a new toast to subscribers", () => {
    showToast("hello", "info");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ msg: "hello", type: "info" });
  });

  it("assigns unique ids and stacks multiple toasts", () => {
    showToast("a", "info");
    showToast("b", "error");
    expect(seen).toHaveLength(2);
    expect(seen[0].id).not.toBe(seen[1].id);
  });

  it("auto-dismisses after its TTL", () => {
    showToast("temp", "info", 1000);
    expect(seen).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(seen).toHaveLength(0);
  });

  it("errors stick longer than info by default", () => {
    showToast("info", "info");
    showToast("err", "error");
    vi.advanceTimersByTime(3000); // info TTL
    expect(seen.map((t) => t.type)).toEqual(["error"]);
    vi.advanceTimersByTime(3000); // remaining error TTL (6000 total)
    expect(seen).toHaveLength(0);
  });

  it("dismissToast removes by id without touching others", () => {
    showToast("a", "info", 0); // 0 = sticky
    showToast("b", "info", 0);
    const firstId = seen[0].id;
    dismissToast(firstId);
    expect(seen).toHaveLength(1);
    expect(seen[0].msg).toBe("b");
  });

  it("durationMs=0 keeps the toast until dismissed", () => {
    showToast("sticky", "error", 0);
    vi.advanceTimersByTime(60000);
    expect(seen).toHaveLength(1);
  });
});
