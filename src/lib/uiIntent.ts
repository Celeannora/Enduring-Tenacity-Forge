/**
 * Cross-screen requests that do not belong in a store, e.g. "open Generate and
 * keep the current deck". The flag survives until the target screen reads it,
 * so it works whether or not that screen is mounted yet.
 */
export const OPEN_GENERATE_EVENT = "etf:open-generate";
export const RAINBOW_FISH_PIPELINE_EVENT = "etf:rainbow-fish-pipeline";
let keepDeckRequested = false;
let rainbowFishPipelineRequested = false;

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

/** Ask the Test view to run the complete Rainbow Fish AI pipeline when ready. */
export function requestRainbowFishPipeline(): void {
  rainbowFishPipelineRequested = true;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(RAINBOW_FISH_PIPELINE_EVENT));
}

/** Returns true once per request; the pending flag also covers lazy-mounted Test views. */
export function consumeRainbowFishPipelineRequest(): boolean {
  const v = rainbowFishPipelineRequested;
  rainbowFishPipelineRequested = false;
  if (v && typeof window !== "undefined") window.dispatchEvent(new CustomEvent(RAINBOW_FISH_PIPELINE_EVENT));
  return v;
}

/** Read without clearing so the Test view can show a queued request while Forge starts. */
export function hasRainbowFishPipelineRequest(): boolean {
  return rainbowFishPipelineRequested;
}
