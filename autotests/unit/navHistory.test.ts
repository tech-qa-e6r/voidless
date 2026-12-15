import { describe, it, expect } from "vitest";
import { emptyNavHistory, recordNav, canNav, stepNav, retargetNav, dropNav, isAtOrUnder } from "../../alt-text-editor/src/navHistory";

describe("recordNav", () => {
  it("appends visits and points at the last one", () => {
    let h = emptyNavHistory();
    h = recordNav(h, "/v/a.md");
    h = recordNav(h, "/v/b.md");
    expect(h.stack).toEqual(["/v/a.md", "/v/b.md"]);
    expect(h.idx).toBe(1);
  });

  it("skips consecutive duplicates", () => {
    let h = recordNav(emptyNavHistory(), "/v/a.md");
    h = recordNav(h, "/v/a.md");
    expect(h.stack).toEqual(["/v/a.md"]);
  });

  it("drops the forward branch after going back", () => {
    let h = emptyNavHistory();
    for (const p of ["a", "b", "c"]) h = recordNav(h, p);
    h = stepNav(stepNav(h, -1), -1); // back to "a"
    h = recordNav(h, "d");
    expect(h.stack).toEqual(["a", "d"]);
    expect(h.idx).toBe(1);
  });

  it("caps the stack length, keeping newest entries", () => {
    let h = emptyNavHistory();
    for (let i = 0; i < 5; i++) h = recordNav(h, `f${i}`, 3);
    expect(h.stack).toEqual(["f2", "f3", "f4"]);
    expect(h.idx).toBe(2);
  });
});

describe("canNav / stepNav", () => {
  it("cannot move in an empty or single-entry history", () => {
    expect(canNav(emptyNavHistory(), -1)).toBe(false);
    const h = recordNav(emptyNavHistory(), "a");
    expect(canNav(h, -1)).toBe(false);
    expect(canNav(h, 1)).toBe(false);
  });

  it("moves back and forward within bounds", () => {
    let h = emptyNavHistory();
    for (const p of ["a", "b"]) h = recordNav(h, p);
    h = stepNav(h, -1);
    expect(h.stack[h.idx]).toBe("a");
    expect(canNav(h, 1)).toBe(true);
    h = stepNav(h, 1);
    expect(h.stack[h.idx]).toBe("b");
  });

  it("returns the same object when the move is impossible", () => {
    const h = recordNav(emptyNavHistory(), "a");
    expect(stepNav(h, 1)).toBe(h);
  });
});

describe("retargetNav", () => {
  it("renamed notes keep their place in the history", () => {
    let h = emptyNavHistory();
    for (const p of ["/v/a.md", "/v/b.md", "/v/a.md"]) h = recordNav(h, p);
    h = retargetNav(h, "/v/b.md", "/v/c.md");
    expect(h).toEqual({ stack: ["/v/a.md", "/v/c.md", "/v/a.md"], idx: 2 });
  });

  it("a moved folder carries the notes inside it", () => {
    let h = emptyNavHistory();
    for (const p of ["/v/F/x.md", "/v/a.md", "/v/Fx.md"]) h = recordNav(h, p);
    h = retargetNav(h, "/v/F", "/v/G");
    expect(h.stack).toEqual(["/v/G/x.md", "/v/a.md", "/v/Fx.md"]);
  });

  it("a rename onto a neighbour's name merges the two entries", () => {
    let h = emptyNavHistory();
    for (const p of ["/v/a.md", "/v/b.md", "/v/c.md"]) h = recordNav(h, p);
    h = retargetNav(h, "/v/b.md", "/v/a.md");
    expect(h).toEqual({ stack: ["/v/a.md", "/v/c.md"], idx: 1 });
  });
});

describe("dropNav", () => {
  it("deleted notes leave the history; back skips over them", () => {
    let h = emptyNavHistory();
    for (const p of ["/v/a.md", "/v/b.md", "/v/c.md"]) h = recordNav(h, p);
    h = dropNav(h, (p) => p === "/v/b.md");
    expect(h).toEqual({ stack: ["/v/a.md", "/v/c.md"], idx: 1 });
    expect(stepNav(h, -1).stack[0]).toBe("/v/a.md");
  });

  it("the entries on both sides of a dropped one merge when they match", () => {
    let h = emptyNavHistory();
    for (const p of ["/v/a.md", "/v/b.md", "/v/a.md", "/v/c.md"]) h = recordNav(h, p);
    h = dropNav(h, (p) => p === "/v/b.md");
    expect(h).toEqual({ stack: ["/v/a.md", "/v/c.md"], idx: 1 });
  });

  it("dropping the current entry makes the one before it current", () => {
    let h = emptyNavHistory();
    for (const p of ["/v/a.md", "/v/b.md", "/v/c.md"]) h = recordNav(h, p);
    h = stepNav(h, -1);
    h = dropNav(h, (p) => p === "/v/b.md");
    expect(h).toEqual({ stack: ["/v/a.md", "/v/c.md"], idx: 0 });
  });

  it("a deleted folder takes everything inside it", () => {
    let h = emptyNavHistory();
    for (const p of ["/v/F/x.md", "/v/a.md", "/v/F/y.md"]) h = recordNav(h, p);
    h = dropNav(h, (p) => isAtOrUnder(p, "/v/F"));
    expect(h).toEqual({ stack: ["/v/a.md"], idx: 0 });
  });

  it("nothing left → empty", () => {
    const h = dropNav(recordNav(emptyNavHistory(), "/v/a.md"), () => true);
    expect(h).toEqual({ stack: [], idx: -1 });
    expect(canNav(h, -1)).toBe(false);
  });
});
