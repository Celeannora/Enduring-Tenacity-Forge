/// <reference lib="webworker" />

/**
 * generatorWorker.ts
 *
 * Web Worker wrapper around the offline deck generator.
 * Moves CPU-heavy annealing + scoring off the main thread so the UI
 * stays responsive during generation (addresses roadmap Risk R-07).
 *
 * Protocol
 * --------
 * Incoming:  { type: "generate"; requestId: string; options; allCards }
 * Outgoing:  { type: "result"; requestId: string; payload: GenerateMultiResult }
 *          | { type: "error"; requestId: string; message: string }
 *
 * The caller (GeneratorPanel / useGenerator hook) is responsible for:
 *   1. Loading cards from Dexie on the main thread.
 *   2. Posting them here along with GenerateOptions.
 *   3. Receiving the typed result and committing it to the Zustand store.
 *
 * NOTE: generateDecks() is pure — no DB access — so it is safe to run in a
 * Worker. All Dexie/IndexedDB calls happen before the postMessage.
 */

import { generateDecksWithComboContext } from "../lib/combos/comboContext";
import type { GenerateOptions, GenerateMultiResult } from "../lib/generator/types";
import type { CardRecord } from "../lib/types";

// ---------------------------------------------------------------------------
// Typed message shapes
// ---------------------------------------------------------------------------

export interface GeneratorWorkerRequest {
  type: "generate";
  requestId: string;
  options: GenerateOptions;
  allCards: CardRecord[];
}

export interface GeneratorWorkerResultMessage {
  type: "result";
  requestId: string;
  payload: GenerateMultiResult;
}

export interface GeneratorWorkerErrorMessage {
  type: "error";
  requestId: string;
  message: string;
}

export type GeneratorWorkerResponse =
  | GeneratorWorkerResultMessage
  | GeneratorWorkerErrorMessage;

// ---------------------------------------------------------------------------
// Worker entry point
// ---------------------------------------------------------------------------

const ctx: DedicatedWorkerGlobalScope = self as never;

ctx.onmessage = async (event: MessageEvent<GeneratorWorkerRequest>) => {
  const { type, requestId, options, allCards } = event.data;

  if (type !== "generate") {
    ctx.postMessage({
      type: "error",
      message: `generatorWorker: unknown message type "${type}"`,
      requestId,
    } satisfies GeneratorWorkerErrorMessage);
    return;
  }

  try {
    // Resolve Commander Spellbook packages before the synchronous generator
    // runs. When the caller already supplied a combo context this is a no-op;
    // otherwise it is the only place headless generation can learn that the
    // cards it is choosing between form a real package.
    const { result }: { result: GenerateMultiResult } = await generateDecksWithComboContext(
      options,
      allCards,
    );
    ctx.postMessage({
      type: "result",
      payload: result,
      requestId,
    } satisfies GeneratorWorkerResultMessage);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Unknown error in generatorWorker";
    ctx.postMessage({
      type: "error",
      message,
      requestId,
    } satisfies GeneratorWorkerErrorMessage);
  }
};
