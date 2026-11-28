/** One-line verdicts shown in the Deck health category headers. */
import type { ConsistencyReport } from "./consistencyReport";
import type { ArchetypeDetectionResult } from "./archetype";

/** Verdict line for the section header. */
export function manaVerdict(r: ConsistencyReport): { ok: boolean; text: string } {
  const issues: string[] = [];
  if (r.landVerdict === "low") issues.push(`${r.recommendedLands - r.landCount} land${r.recommendedLands - r.landCount === 1 ? "" : "s"} short`);
  if (r.landVerdict === "high") issues.push(`${r.landCount - r.recommendedLands} land${r.landCount - r.recommendedLands === 1 ? "" : "s"} more than needed`);
  const shortColors = r.colorSources.filter((c) => c.have < c.need && !c.landLimited).map((c) => c.color);
  if (shortColors.length) issues.push(`short on ${shortColors.join("")} sources`);
  return issues.length ? { ok: false, text: `Grade ${r.grade}: ${issues.join(", ")}` } : { ok: true, text: `Grade ${r.grade}: mana looks right` };
}

export function gamePlanVerdict(d: ArchetypeDetectionResult): { ok: boolean; text: string } {
  if (d.archetype === "Unknown") return { ok: false, text: "No clear plan yet" };
  return { ok: true, text: `Plays like ${d.archetype}${d.confidence < 0.5 ? " (loosely)" : ""}` };
}

