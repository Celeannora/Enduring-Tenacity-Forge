import bo3GauntletJson from "../../data/meta/standard-gauntlet.json";
import bo1GauntletJson from "../../data/meta/standard-bo1-gauntlet.json";
import type { GauntletSnapshot } from "./gauntlet";
import type { TierTable } from "../meta/tierList";

export type GauntletMode = "auto" | "bo1" | "bo3";
export type ResolvedGauntletMode = "bo1" | "bo3";

const BO3_GAUNTLET = bo3GauntletJson as GauntletSnapshot;
const BO1_GAUNTLET = bo1GauntletJson as GauntletSnapshot;
const CACHE_KEY = "etf-gauntlet-snapshots-v1";
const TIER_KEY = "etf-tier-field-v1";
const REMOTE_TIMEOUT_MS = 12_000;
export const GAUNTLET_SNAPSHOT_URLS = {
  bo1: "https://cdn.jsdelivr.net/gh/Celeannora/Enduring-Tenacity-Forge@main/src/data/meta/standard-bo1-gauntlet.json",
  bo3: "https://cdn.jsdelivr.net/gh/Celeannora/Enduring-Tenacity-Forge@main/src/data/meta/standard-gauntlet.json",
} as const;

interface GauntletPair {
  bo1: GauntletSnapshot;
  bo3: GauntletSnapshot;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validate downloaded snapshots before they can replace the bundled lists. */
export function isValidGauntletSnapshot(value: unknown): value is GauntletSnapshot {
  if (!isRecord(value) || value.schemaVersion !== 1 || value.format !== "standard") return false;
  if (typeof value.updatedAt !== "string" || !Number.isFinite(Date.parse(value.updatedAt))) return false;
  if (typeof value.source !== "string" || !Array.isArray(value.archetypes) || value.archetypes.length === 0) return false;

  const ids = new Set<string>();
  for (const item of value.archetypes) {
    if (!isRecord(item) || typeof item.id !== "string" || !item.id.trim() || ids.has(item.id)) return false;
    ids.add(item.id);
    if (typeof item.name !== "string" || !item.name.trim()) return false;
    if (!Array.isArray(item.colors) || !item.colors.every((color) => typeof color === "string" && /^[WUBRG]$/.test(color))) return false;
    if (typeof item.metaShare !== "number" || !Number.isFinite(item.metaShare) || item.metaShare < 0 || item.metaShare > 1) return false;
    if (item.ladderWinRate !== undefined && !(typeof item.ladderWinRate === "number" && item.ladderWinRate >= 0 && item.ladderWinRate <= 1)) return false;
    if (typeof item.sourceUrl !== "string" || !/^https?:\/\//i.test(item.sourceUrl)) return false;
    if (!validBoard(item.main) || !validBoard(item.side)) return false;
    const mainCount = item.main.reduce((sum, card) => sum + card.qty, 0);
    const sideCount = item.side.reduce((sum, card) => sum + card.qty, 0);
    if (mainCount < 60 || mainCount > 100 || sideCount > 15) return false;
  }
  return true;
}

function validBoard(value: unknown): value is { name: string; qty: number }[] {
  return Array.isArray(value) && value.every((card) =>
    isRecord(card) && typeof card.name === "string" && !!card.name.trim() &&
    Number.isInteger(card.qty) && Number(card.qty) > 0 && Number(card.qty) <= 99,
  );
}

function readSavedPair(): GauntletPair | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const stored: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
    if (!isRecord(stored) || !isValidGauntletSnapshot(stored.bo1) || !isValidGauntletSnapshot(stored.bo3)) return null;
    return { bo1: stored.bo1, bo3: stored.bo3 };
  } catch {
    return null;
  }
}

let updatedPair: GauntletPair | null = readSavedPair();

/** A Bo1 field built from a tier list the user pasted, with the rows it came from. */
export interface TierField { table: TierTable; snapshot: GauntletSnapshot }

function readTierField(): TierField | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const stored: unknown = JSON.parse(localStorage.getItem(TIER_KEY) ?? "null");
    if (!isRecord(stored) || !isValidGauntletSnapshot(stored.snapshot) || !isRecord(stored.table)) return null;
    const { rows, totalMatches } = stored.table;
    if (typeof totalMatches !== "number" || !Array.isArray(rows) || !rows.every((r) =>
      isRecord(r) && typeof r.name === "string" && typeof r.winRate === "number" && typeof r.matches === "number")) return null;
    return { table: stored.table as unknown as TierTable, snapshot: stored.snapshot };
  } catch {
    return null;
  }
}

let tierField: TierField | null = readTierField();

export function getTierField(): TierField | null { return tierField; }

/** Use (and save) a pasted tier list as the Bo1 field, or pass null to go back to the normal lists. */
export function setTierField(field: TierField | null): void {
  if (field && !isValidGauntletSnapshot(field.snapshot)) throw new Error("This tier list could not be turned into an opponent field.");
  tierField = field;
  try {
    if (field) localStorage.setItem(TIER_KEY, JSON.stringify(field));
    else localStorage.removeItem(TIER_KEY);
  } catch { /* keep it for this session */ }
}

/** The Bo1 lists without a pasted tier list applied. */
export function getBaseBo1Snapshot(): GauntletSnapshot { return updatedPair?.bo1 ?? BO1_GAUNTLET; }

/** The Bo1 field when it differs from the bundled one. Web workers cannot read it themselves, so callers pass it along. */
export function activeBo1Override(): GauntletSnapshot | undefined { return tierField?.snapshot ?? updatedPair?.bo1; }

/**
 * Resolve `auto` to Bo1 without a sideboard, or Bo3 with one. Explicit modes
 * always take precedence.
 */
export function resolveGauntletMode(mode: GauntletMode, hasSideboard: boolean): ResolvedGauntletMode {
  if (mode === "bo1" || mode === "bo3") return mode;
  return hasSideboard ? "bo3" : "bo1";
}

/** Return the pasted tier list (Bo1) or the downloaded-and-cached snapshot when available, otherwise the bundled baseline. */
export function getGauntletSnapshot(mode: ResolvedGauntletMode): GauntletSnapshot {
  return mode === "bo1"
    ? tierField?.snapshot ?? getBaseBo1Snapshot()
    : updatedPair?.bo3 ?? BO3_GAUNTLET;
}

export function hasUpdatedGauntletSnapshots(): boolean {
  return updatedPair !== null;
}

/**
 * Fetch both reviewed snapshots as one update. If either request or validation
 * fails, keep the currently active pair unchanged. Successful updates persist
 * locally and remain available offline on later visits.
 */
export async function updateGauntletSnapshots(fetchImpl: typeof fetch = fetch): Promise<GauntletPair> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REMOTE_TIMEOUT_MS);
  try {
    const fetchSnapshot = async (mode: keyof GauntletPair, baseUrl: string): Promise<GauntletSnapshot> => {
      const url = `${baseUrl}?v=${Date.now()}`;
      const response = await fetchImpl(url, {
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`${mode.toUpperCase()} list request failed (${response.status})`);
      const data: unknown = await response.json();
      if (!isValidGauntletSnapshot(data)) throw new Error(`${mode.toUpperCase()} list has an invalid snapshot format`);
      return data;
    };
    const [bo1, bo3] = await Promise.all([
      fetchSnapshot("bo1", GAUNTLET_SNAPSHOT_URLS.bo1),
      fetchSnapshot("bo3", GAUNTLET_SNAPSHOT_URLS.bo3),
    ]);
    const pair: GauntletPair = { bo1, bo3 };
    updatedPair = pair;
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(pair)); } catch { /* use the refreshed pair for this session */ }
    return pair;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("Updating opponent lists timed out. Check your connection and try again.");
    }
    throw error instanceof Error ? error : new Error("Could not update opponent lists. Check your connection and try again.");
  } finally {
    clearTimeout(timeout);
  }
}

/** Discard the locally saved update and return to the lists bundled with the app. */
export function restoreBundledGauntletSnapshots(): void {
  updatedPair = null;
  try { localStorage.removeItem(CACHE_KEY); } catch { /* in-memory restore still applies */ }
}

/** Deduplicated union of archetype names across both active gauntlets. */
export function allKnownMetaArchetypeNames(): string[] {
  return [...new Set([
    ...getGauntletSnapshot("bo1").archetypes.map((a) => a.name),
    ...getGauntletSnapshot("bo3").archetypes.map((a) => a.name),
  ])];
}
