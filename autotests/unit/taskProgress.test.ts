import { describe, it, expect } from "vitest";
import { taskProgress, autoProgress } from "../../alt-text-editor/src/livePreview";

describe("taskProgress", () => {
  it("counts the tasks nested under a list item", () => {
    const doc = ["- [ ] Проект %%progress%%", "  - [x] a", "  - [ ] b", "- [ ] другое"];
    expect(taskProgress(doc, 0)).toEqual({ done: 1, total: 2 });
  });

  it("counts the whole branch, not just direct children", () => {
    const doc = ["- [ ] Проект %%progress%%", "  - [x] a", "    - [x] a1", "    - [ ] a2"];
    expect(taskProgress(doc, 0)).toEqual({ done: 2, total: 3 });
  });

  it("stops at a sibling of the same depth", () => {
    const doc = ["  - [ ] П %%progress%%", "    - [x] a", "  - [ ] сосед", "    - [ ] его ребёнок"];
    expect(taskProgress(doc, 0)).toEqual({ done: 1, total: 1 });
  });

  it("takes the following list when the line is not a list item", () => {
    const doc = ["Проект %%progress%%", "- [x] a", "- [ ] b", "", "- [ ] уже другой блок"];
    expect(taskProgress(doc, 0)).toEqual({ done: 1, total: 2 });
  });

  it("ignores task-like lines in a code block nested in the item", () => {
    const doc = ["- [ ] П", "  - [x] a", "  ```", "  - [ ] in code", "  ```", "  - [ ] b"];
    expect(taskProgress(doc, 0)).toEqual({ done: 1, total: 2 });
  });

  it("ignores non-task list items", () => {
    const doc = ["- [ ] П %%progress%%", "  - просто пункт", "  - [x] a"];
    expect(taskProgress(doc, 0)).toEqual({ done: 1, total: 1 });
  });

  it("reports nothing when there is nothing nested", () => {
    expect(taskProgress(["- [ ] П %%progress%%", "- [ ] сосед"], 0)).toEqual({ done: 0, total: 0 });
  });
});

describe("autoProgress", () => {
  it("gives a task at the left wall the tally of what is nested under it", () => {
    const doc = ["- [ ] Этап 0", "\t- [x] a", "\t- [ ] b"];
    expect(autoProgress(doc, 0)).toEqual({ done: 1, total: 2 });
  });

  it("counts the whole branch, not just direct children", () => {
    const doc = ["- [ ] Этап 0", "\t- [x] a", "\t\t- [x] a1", "\t\t- [ ] a2"];
    expect(autoProgress(doc, 0)).toEqual({ done: 2, total: 3 });
  });

  it("gives an indented task none of its own — it is a part, not an item", () => {
    const doc = ["- [ ] Этап 0", "\t- [ ] a", "\t\t- [x] a1"];
    expect(autoProgress(doc, 1)).toBeNull();
  });

  it("gives a lone task none", () => {
    expect(autoProgress(["- [ ] один", "- [ ] другой"], 0)).toBeNull();
  });

  it("gives a heading over a flat list none — every box there is its own item", () => {
    expect(autoProgress(["## Этап 1", "- [x] a", "- [ ] b"], 0)).toBeNull();
  });

  it("ignores the legacy token when measuring the indent", () => {
    const doc = ["- [ ] Этап 0 %%progress%%", "\t- [x] a"];
    expect(autoProgress(doc, 0)).toEqual({ done: 1, total: 1 });
  });
});
