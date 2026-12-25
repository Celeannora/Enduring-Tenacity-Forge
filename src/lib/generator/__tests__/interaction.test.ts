import { describe, expect, it } from "vitest";
import { classifyInteraction, countInteraction, hasSelfDrain, interactionScoreTerm, interactionTarget, interactionValue, isCheapInteraction, type MetaProfile } from "../interaction";
import { buildMetaProfile } from "../../meta/metaProfile";
import type { CardRecord } from "../../types";

const card = (name: string, oracleText: string, cmc: number, typeLine = "Instant", extra: Partial<CardRecord> = {}): CardRecord =>
  ({ id: name, oracleId: `${name}-o`, name, oracleText, cmc, typeLine, ...extra } as unknown as CardRecord);

const profile: MetaProfile = { pressure: 0.8, protectedShare: 0.2, lowToughnessShare: 0.6, resolvedShare: 1 };

describe("interaction model", () => {
  it("classifies removal kinds from oracle text only", () => {
    expect(classifyInteraction(card("A", "Destroy target creature.", 2)).kind).toBe("spot");
    expect(classifyInteraction(card("B", "Target creature gets -3/-3 until end of turn.", 2)).kind).toBe("spot");
    expect(classifyInteraction(card("C", "Target opponent sacrifices a creature.", 2, "Sorcery")).kind).toBe("edict");
    expect(classifyInteraction(card("D", "Creatures your opponents control get -2/-2 until end of turn.", 3)).kind).toBe("sweeper");
    expect(classifyInteraction(card("E", "Draw a card.", 1)).kind).toBe("none");
  });

  it("ranks cheap instant spot removal above a slow sorcery edict", () => {
    const fast = interactionValue(card("F", "Destroy target creature.", 2), profile);
    const slow = interactionValue(card("G", "Target opponent sacrifices a creature.", 4, "Sorcery"), profile);
    expect(fast).toBeGreaterThan(slow * 2);
    expect(isCheapInteraction(card("F", "Destroy target creature.", 2))).toBe(true);
    expect(isCheapInteraction(card("G", "Target opponent sacrifices a creature.", 4, "Sorcery"))).toBe(false);
  });

  it("scores answers only when the field pressures the deck and penalises self-drain", () => {
    const removal = card("H", "Destroy target creature.", 2);
    expect(interactionScoreTerm(removal, undefined)).toBe(0);
    expect(interactionScoreTerm(removal, { ...profile, resolvedShare: 0.2 })).toBe(0);
    expect(interactionScoreTerm(removal, profile)).toBeGreaterThan(15);
    const drain = card("I", "At the beginning of your upkeep, you lose 2 life.", 3, "Enchantment");
    expect(hasSelfDrain(drain)).toBe(true);
    expect(interactionScoreTerm(drain, profile)).toBeLessThan(0);
  });

  it("derives floors from pressure and counts deck interaction", () => {
    expect(interactionTarget(undefined)).toBeNull();
    expect(interactionTarget({ ...profile, pressure: 0.05 })).toBeNull();
    expect(interactionTarget(profile)?.total).toBe(13);
    const entries = [
      { card: card("J", "Destroy target creature.", 2), quantity: 3, board: "main" as const },
      { card: card("K", "Target opponent sacrifices a creature.", 4, "Sorcery"), quantity: 2, board: "main" as const },
    ];
    expect(countInteraction(entries)).toEqual({ total: 5, cheap: 3, instant: 3, sweeper: 0 });
    expect(interactionTarget(profile)).toMatchObject({ instant: 5, sweeper: 2 });
    expect(interactionTarget({ ...profile, lowToughnessShare: 0.3 })?.sweeper).toBe(0);
  });

  it("builds a field profile from gauntlet lists and ignores unresolved fields", () => {
    const cards = [
      card("Fast Hero", "Ward {2}", 1, "Creature — Human", { toughness: "1" }),
      card("Big Hero", "", 5, "Creature — Giant", { toughness: "5" }),
    ];
    const gauntlet = { archetypes: [{ metaShare: 1, main: [{ name: "Fast Hero", qty: 16 }, { name: "Big Hero", qty: 4 }, { name: "Plains", qty: 20 }] }] };
    const p = buildMetaProfile(gauntlet, cards);
    expect(p?.pressure).toBe(1);
    expect(p?.protectedShare).toBeCloseTo(0.8);
    expect(buildMetaProfile({ archetypes: [{ metaShare: 1, main: [{ name: "Unknown", qty: 40 }] }] }, cards)).toBeNull();
  });
});

describe("speed classes", () => {
  it("separates instant-speed answers, edicts and early sweepers by oracle text", async () => {
    const { isInstantInteraction, isEarlySweeper } = await import("../interaction");
    expect(isInstantInteraction(card("L", "Destroy target creature.", 2))).toBe(true);
    expect(isInstantInteraction(card("M", "Destroy target creature.", 2, "Sorcery"))).toBe(false);
    expect(isInstantInteraction(card("N", "Target opponent sacrifices a creature.", 2, "Instant"))).toBe(false);
    expect(isEarlySweeper(card("O", "Creatures your opponents control get -2/-2 until end of turn.", 3))).toBe(true);
    expect(isEarlySweeper(card("P", "Destroy all creatures.", 5, "Sorcery"))).toBe(false);
  });
});

describe("taxonomy corrections", () => {
  it("counts counterspells, ignores -1/-1 tricks and own-creature targets, keeps wraths up to MV6", () => {
    expect(classifyInteraction(card("Q", "Counter target spell.", 2)).kind).toBe("counter");
    expect(classifyInteraction(card("R", "Target creature gets -1/-1 until end of turn.", 1)).kind).toBe("none");
    expect(classifyInteraction(card("S", "Exile target creature you control, then return it.", 2)).kind).toBe("none");
    expect(interactionValue(card("T", "Destroy all creatures.", 5, "Sorcery"), profile)).toBeGreaterThan(0);
  });
  it("does not give an Adventure creature the instant timing of its other half", () => {
    const c = card("U", "Target creature gets -3/-3 until end of turn.", 3, "Creature — Human // Instant — Adventure");
    expect(classifyInteraction(c).instant).toBe(false);
  });
});

describe("archetype and size scaling", () => {
  it("asks aggro for fewer answers than control, and larger decks for more", () => {
    const aggro = interactionTarget(profile, "Aggro")!;
    const control = interactionTarget(profile, "Control")!;
    expect(aggro.total).toBeLessThan(interactionTarget(profile, "Midrange")!.total);
    expect(control.total).toBeGreaterThan(interactionTarget(profile, "Midrange")!.total);
    expect(aggro.sweeper).toBe(0);
    expect(interactionTarget(profile, "Midrange", 100)!.total).toBeGreaterThan(20);
  });
});
