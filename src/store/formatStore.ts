import { useDeckStore, type DeckState } from "./deckStore";
import type { ConstructedFormat } from "../lib/formats";

/**
 * Compatibility facade for the former format store. Format now belongs to the
 * active deck so selectors, validation, imports, and generation cannot diverge.
 */
export interface FormatState {
  format: ConstructedFormat;
  setFormat: (format: ConstructedFormat) => void;
}

function selectFormat(state: DeckState): FormatState {
  return { format: state.format, setFormat: state.setFormat };
}

interface FormatStoreHook {
  <T = FormatState>(selector?: (state: FormatState) => T): T;
  getState: () => FormatState;
  setState: (partial: Partial<FormatState>) => void;
}

export const useFormatStore: FormatStoreHook = Object.assign(
  <T = FormatState>(selector: (state: FormatState) => T = ((state) => state as T)): T =>
    useDeckStore((state) => selector(selectFormat(state))),
  {
    getState: (): FormatState => selectFormat(useDeckStore.getState()),
    setState: (partial: Partial<FormatState>) => {
      if (partial.format !== undefined) useDeckStore.getState().setFormat(partial.format);
    },
  },
);
