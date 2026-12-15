// A confirm button that a click brought up under the pointer ("Turn on" → "Run its
// code") would take the rest of that click: the second press of a double-click landed on
// it and ran a plugin's code. It counts clicks only once it has been there a moment.

/** How long a just-shown confirm button ignores clicks — longer than a double-click. */
export const CONFIRM_ARM_MS = 500;

/** Is a click at `now` on a confirm shown at `shownAt` (ms, performance.now()) too soon
 *  to be meant? A clock that went back counts as late enough: the button never stays dead. */
export function tooSoonToConfirm(shownAt: number, now: number, armMs = CONFIRM_ARM_MS): boolean {
  const since = now - shownAt;
  return since >= 0 && since < armMs;
}
