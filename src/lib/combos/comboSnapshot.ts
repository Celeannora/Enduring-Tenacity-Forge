/**
 * comboSnapshot.ts — the bundled combo dataset.
 *
 * Commander Spellbook publishes its full variant list as a bulk JSON document
 * (https://json.commanderspellbook.com/variants.json.gz) and asks integrators to
 * read that instead of paginating the API. `scripts/harvestCombos.ts` projects it
 * down to the variants legal in one format and writes the result here, so combo
 * discovery is a synchronous local read with no third-party dependency at
 * runtime.
 *
 * Refresh with `npm run refresh-combos`. The harvested timestamp is recorded so
 * callers can tell how stale the data is rather than assuming it is current.
 */

import raw from "../../data/comboSnapshot.standard.json";
import type { ConstructedFormat } from "../formats";
import type { SpellbookVariant } from "./comboSearch";

interface SnapshotVariant {
  id: string;
  uses: Array<[oracleId: string, name: string, quantity: number]>;
  description: string;
  produces: string[];
  prerequisites?: string;
}

interface SnapshotFile {
  source: string;
  format: string;
  harvestedAt: string;
  variantCount: number;
  scannedCount: number;
  variants: SnapshotVariant[];
}

export interface ComboSnapshotMeta {
  source: string;
  format: string;
  harvestedAt: string;
  variantCount: number;
}

const SNAPSHOTS: Partial<Record<ConstructedFormat, SnapshotFile>> = {
  standard: raw as SnapshotFile,
};

const expansionCache = new Map<ConstructedFormat, SpellbookVariant[]>();

/** Provenance for the bundled dataset, or null when no snapshot ships for a format. */
export function comboSnapshotMeta(format: ConstructedFormat): ComboSnapshotMeta | null {
  const file = SNAPSHOTS[format];
  if (!file) return null;
  return {
    source: file.source,
    format: file.format,
    harvestedAt: file.harvestedAt,
    variantCount: file.variantCount,
  };
}

/**
 * Bundled variants for a format, expanded into the same shape the live API
 * parser produces so both sources flow through identical ranking and matching.
 * Legality is stamped from the snapshot's own format, since the file only
 * contains variants legal there.
 */
export function snapshotVariantsForFormat(format: ConstructedFormat): SpellbookVariant[] {
  const cached = expansionCache.get(format);
  if (cached) return cached;
  const file = SNAPSHOTS[format];
  if (!file) return [];
  const legalities: Record<string, boolean> = { [format]: true };
  const expanded: SpellbookVariant[] = file.variants.map((variant) => ({
    id: variant.id,
    uses: variant.uses.map(([oracleId, name, quantity]) => ({ name, oracleId, quantity })),
    description: variant.description,
    prerequisites: variant.prerequisites ?? "",
    produces: variant.produces,
    legalities,
  }));
  expansionCache.set(format, expanded);
  return expanded;
}
