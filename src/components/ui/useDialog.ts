import { useEffect, useRef } from "react";
import { focusableIn, keepTabInside } from "./trapFocus";

/** Open dialogs, topmost last. Only the topmost one reacts to keys. */
const open: symbol[] = [];

/**
 * Keyboard behaviour for a modal dialog: focus moves in when it opens
 * ([data-autofocus] first), Tab stays inside, Escape closes it, and focus
 * returns to where it was. Put the returned ref on the dialog element.
 */
export function useDialog(onClose: () => void, isOpen = true) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    const dialog = ref.current;
    if (!isOpen || !dialog) return;
    const id = Symbol("dialog");
    open.push(id);
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    (dialog.querySelector<HTMLElement>("[data-autofocus]") ?? focusableIn(dialog)[0] ?? dialog).focus();
    const onKey = (event: KeyboardEvent) => {
      if (open.at(-1) !== id) return;
      if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); close.current(); }
      else keepTabInside(dialog, event);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      open.splice(open.indexOf(id), 1);
      if (previous?.isConnected) previous.focus();
    };
  }, [isOpen]);
  return ref;
}
