/**
 * Cross-screen requests that do not belong in a store, e.g. "open Generate and
 * keep the current deck". The flag survives until the target screen reads it,
 * so it works whether or not that screen is mounted yet.
 */
export const OPEN_GENERATE_EVENT = "etf:open-generate";
let keepDeckRequested = false;

/** Ask the app to open Build > Generate set to keep the current deck and fill the open slots. */
export function requestFillWithGenerator(): void {
  keepDeckRequested = true;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(OPEN_GENERATE_EVENT));
}

/** Returns true once per request. */
export function consumeKeepDeckRequest(): boolean {
  const v = keepDeckRequested;
  keepDeckRequested = false;
  return v;
}
