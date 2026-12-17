/** The dialog owns all keys, including commands pressed on its buttons. */
export function ignoreShortcut(e: KeyboardEvent, { allowTyping = false } = {}) {
  return e.defaultPrevented || e.isComposing || e.repeat || e.altKey ||
    !!document.querySelector("dialog[open]") ||
    (!allowTyping && e.target instanceof HTMLElement &&
      (e.target.isContentEditable || e.target.matches("input, textarea, select")));
}
