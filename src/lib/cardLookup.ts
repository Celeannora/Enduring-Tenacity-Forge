import { db } from "./db";
import type { CardRecord } from "./types";

/** Card lookup for decklists by name: exact names, then "Front // Back" for front-face names. */
export async function lookupCards(names: string[]): Promise<CardRecord[]> {
  const exact = await db.cards.where("name").anyOf(names).toArray();
  const have = new Set(exact.map((c) => c.name));
  const missing = names.filter((n) => !have.has(n));
  const faces = await Promise.all(missing.map((n) => db.cards.where("name").startsWith(`${n} // `).limit(4).toArray()));
  return [...exact, ...faces.flat()].filter((c) => c.lang === "en" || !c.lang);
}

const TYPE_ORDER = ["Creature", "Planeswalker", "Battle", "Instant", "Sorcery", "Artifact", "Enchantment", "Land"] as const;
export type CardGroup = (typeof TYPE_ORDER)[number] | "Other";
export const GROUP_ORDER: readonly CardGroup[] = [...TYPE_ORDER, "Other"];

/** Group heading for a type line: creatures first, so "Artifact Creature" is a creature and "Artifact Land" is a land. */
export function groupOf(typeLine: string | undefined): CardGroup {
  const front = (typeLine ?? "").split(" // ")[0];
  if (/\bCreature\b/.test(front)) return "Creature";
  if (/\bLand\b/.test(front)) return "Land";
  return TYPE_ORDER.find((t) => new RegExp(`\\b${t}\\b`).test(front)) ?? "Other";
}
