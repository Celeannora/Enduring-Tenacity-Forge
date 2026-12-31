import type { KeyboardEvent as ReactKeyboardEvent } from "react";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/** Controls Tab can reach, skipping hidden ones and the contents of closed <details>. */
export function focusableIn(dialog: HTMLElement): HTMLElement[] {
  return [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) =>
    !el.closest("[hidden]") && (el.tagName === "SUMMARY" || !el.closest("details:not([open])")));
}

/** Wrap Tab at the ends of the dialog, and bring it back in if focus has left. */
export function keepTabInside(dialog: HTMLElement, event: Pick<KeyboardEvent, "key" | "shiftKey" | "preventDefault">) {
  if (event.key !== "Tab") return;
  const items = focusableIn(dialog);
  const active = document.activeElement;
  const first = items[0] ?? dialog;
  const last = items.at(-1) ?? dialog;
  if (!dialog.contains(active) || active === dialog || active === (event.shiftKey ? first : last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

/** Keep Tab inside the dialog. */
export function trapFocus(event: ReactKeyboardEvent<HTMLDivElement>) {
  keepTabInside(event.currentTarget, event);
}
