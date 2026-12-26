import { describe, it, expect } from "vitest";
import { slashOrder } from "../../alt-text-editor/src/recentCommands";

const cmds = ["checkbox", "list", "table", "code", "callout", "date", "time"].map((id) => ({ id }));
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe('the "/" menu\'s recent commands', () => {
  it("lead, newest first; the rest keep their order without them", () => {
    const { recent, rest } = slashOrder(cmds, ["table", "date"]);
    expect(ids(recent)).toEqual(["table", "date"]);
    expect(ids(rest)).toEqual(["checkbox", "list", "code", "callout", "time"]);
  });
  it("at most n; ids the menu doesn't hold (⌘P-only commands) are skipped", () => {
    const { recent, rest } = slashOrder(cmds, ["settings", "time", "code", "list", "table", "date", "callout"], 3);
    expect(ids(recent)).toEqual(["time", "code", "list"]);
    expect(rest).toHaveLength(cmds.length - 3);
  });
  it("nothing run yet: no group, the list as it is", () => {
    const { recent, rest } = slashOrder(cmds, []);
    expect(recent).toEqual([]);
    expect(ids(rest)).toEqual(ids(cmds));
  });
});
