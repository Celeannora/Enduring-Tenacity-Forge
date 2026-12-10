import bo3GauntletJson from "../../data/meta/standard-gauntlet.json";
import bo1GauntletJson from "../../data/meta/standard-bo1-gauntlet.json";
import type { GauntletSnapshot } from "./gauntlet";

export type GauntletMode = "auto" | "bo1" | "bo3";
export type ResolvedGauntletMode = "bo1" | "bo3";

const BO3_GAUNTLET = bo3GauntletJson as GauntletSnapshot;
const BO1_GAUNTLET = bo1GauntletJson as GauntletSnapshot;

/**
 * Resolve `"auto"` into `"bo1"` when the player's deck has no sideboard cards,
 * or `"bo3"` when sideboard cards are present. Explicit `"bo1"` / `"bo3"`
 * selections always take precedence.
 */
export function resolveGauntletMode(mode: GauntletMode, hasSideboard: boolean): ResolvedGauntletMode {
  if (mode === "bo1" || mode === "bo3") return mode;
  return hasSideboard ? "bo3" : "bo1";
}

/** Return the committed Standard metagame gauntlet for Best-of-One or Best-of-Three. */
export function getGauntletSnapshot(mode: ResolvedGauntletMode): GauntletSnapshot {
  return mode === "bo1" ? BO1_GAUNTLET : BO3_GAUNTLET;
}

/** Deduplicated union of opponent archetype names across both Bo1 and Bo3 gauntlets. */
export function allKnownMetaArchetypeNames(): string[] {
  return [
    ...new Set([
      ...BO1_GAUNTLET.archetypes.map((a) => a.name),
      ...BO3_GAUNTLET.archetypes.map((a) => a.name),
    ]),
  ];
}
