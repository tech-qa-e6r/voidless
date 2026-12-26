// Right-click menus from the keyboard, as native menus are: ↑ / ↓ move a highlight over
// the items (round the ends), Home / End jump to the first / last, Enter picks the
// highlighted one. The highlight is a class on the item's element — the menus are
// short-lived DOM, and the pointer moving onto an item takes the highlight off.

export const KBD_CLASS = "context-menu-item--kbd";

/** The item to highlight after `key`, given `count` items and the highlighted `index`
 *  (-1: none yet). Null for other keys. Pure — see tests. */
export function menuStep(key: string, count: number, index: number): number | null {
  if (count === 0) return null;
  if (key === "ArrowDown") return index < 0 ? 0 : (index + 1) % count;
  if (key === "ArrowUp") return index < 0 ? count - 1 : (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/** Handle `e` in the open menu `menu`: true when it was a menu key (and is spent). */
export function menuKeydown(e: KeyboardEvent, menu: Element, close: () => void): boolean {
  if (!["ArrowDown", "ArrowUp", "Home", "End", "Enter"].includes(e.key)) return false;
  const items = [...menu.querySelectorAll<HTMLElement>(".context-menu-item")].filter((el) => el.offsetParent !== null && !el.classList.contains("disabled"));
  e.preventDefault();
  e.stopPropagation();
  const index = items.findIndex((el) => el.classList.contains(KBD_CLASS));
  if (e.key === "Enter") {
    if (index >= 0) items[index].click();
    else close();
    return true;
  }
  const next = menuStep(e.key, items.length, index);
  if (next === null) return true;
  for (const el of items) el.classList.remove(KBD_CLASS);
  items[next].classList.add(KBD_CLASS);
  keepInView(items[next], menu);
  return true;
}

/** A menu taller than the window scrolls: the highlighted item stays in sight. By hand —
 *  `scrollIntoView` may scroll the page too. Offsets are CSS px, as `scrollTop` is. */
function keepInView(item: HTMLElement, menu: Element) {
  if (!(menu instanceof HTMLElement) || menu.scrollHeight <= menu.clientHeight) return;
  let top = 0;
  for (let n: HTMLElement | null = item; n && n !== menu; n = n.offsetParent as HTMLElement | null) top += n.offsetTop;
  if (top < menu.scrollTop) menu.scrollTop = top;
  else if (top + item.offsetHeight > menu.scrollTop + menu.clientHeight) menu.scrollTop = top + item.offsetHeight - menu.clientHeight;
}

/** The pointer onto an item takes the keyboard's highlight off (one highlight at a time). */
export function installMenuPointerReset(doc: Document = document): () => void {
  const onOver = (e: MouseEvent) => {
    const item = (e.target as Element | null)?.closest?.(".context-menu-item");
    if (!item) return;
    for (const el of doc.querySelectorAll(`.${KBD_CLASS}`)) if (el !== item) el.classList.remove(KBD_CLASS);
  };
  doc.addEventListener("mouseover", onOver);
  return () => doc.removeEventListener("mouseover", onOver);
}
