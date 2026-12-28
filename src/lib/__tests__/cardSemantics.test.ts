// @vitest-environment node
import { describe, expect, it } from "vitest";
import { cardSemantics, matchesAccessTarget, semanticLinks, type SemanticAxis } from "../cardSemantics";
import { feedsEngine, givesOf, needsOf } from "../autoloop/synergy";
import { card } from "../engine/__tests__/fixtures";
import type { CardRecord } from "../types";

const make = (oracleText: string, typeLine = "Creature", power = "2") =>
  card({ name: "Synthetic", oracleText, typeLine, power });
const links = (from: CardRecord, to: CardRecord, axis: SemanticAxis) =>
  semanticLinks(from, to).some(e => e.axis === axis);
const hope = make("Lifelink\nAt the beginning of your end step, each opponent mills X cards, where X is the amount of life you gained this turn.");
const haliya = make("Whenever Haliya or another creature or artifact you control enters, you gain 1 life.\nAt the beginning of your end step, draw a card if you've gained 3 or more life this turn.", "Creature", "3");
const doubler = make("If a triggered ability of a creature you control with power 2 or less triggers, that ability triggers an additional time.");

describe("shared directional semantics", () => {
  it("distinguishes amount, trigger count and life total across generation and tuning", () => {
    expect(cardSemantics(hope).events).toContainEqual(expect.objectContaining({
      role: "source", axis: "mill", basis: "amount", beneficiary: "opponent", trigger: "endStep", requires: "lifegain",
    }));
    const count = make("Whenever you gain life, each opponent mills two cards.");
    expect(cardSemantics(count).events).toContainEqual(expect.objectContaining({ axis: "mill", amount: 2, basis: "count", trigger: "lifeGain" }));
    expect(givesOf(count).has("lifegain")).toBe(false);
    const total = make("Target player mills cards equal to your life total.", "Sorcery");
    expect(cardSemantics(total).events).toContainEqual(expect.objectContaining({ axis: "mill", basis: "currentLife", trigger: "cast", conditional: false }));
    expect(cardSemantics(total).events).toContainEqual(expect.objectContaining({ axis: "selfMill", alternative: true }));
    for (const receiver of [hope, count, total]) {
      expect(feedsEngine(make("You gain 3 life."), [receiver])?.tags).toContain("lifegain");
      expect(feedsEngine(make("Target opponent gains 3 life."), [receiver])).toBeNull();
    }
  });

  it("retains mixed creature/artifact entries and life thresholds without manufacturing artifacts", () => {
    expect(givesOf(haliya).has("artifacts")).toBe(false);
    expect(cardSemantics(haliya).profile.payoffTags.has("artifacts")).toBe(false);
    expect(cardSemantics(haliya).events).toContainEqual(expect.objectContaining({ axis: "lifegain", role: "source", trigger: "etb", requires: "etb", repeatable: true }));
    expect(cardSemantics(haliya).events).toContainEqual(expect.objectContaining({ axis: "lifegain", role: "payoff", threshold: 3, basis: "amount" }));
    expect(links(make("", "Artifact Land"), haliya, "artifacts")).toBe(true);
    expect(links(make(""), haliya, "etb")).toBe(true);
    expect(links(make("Destroy target artifact creature.", "Instant"), haliya, "artifacts")).toBe(false);
    expect(links(make("", "Enchantment"), haliya, "etb")).toBe(false);
  });

  it("limits trigger doubling by card type, printed power, real triggers and ability-level caps", () => {
    const capped = "Whenever another creature enters, draw a card. This ability triggers only once each turn.";
    for (const invalid of [haliya, make("Lifelink"), make(capped), make("When this enters, draw a card.", "Artifact"),
      make("Whenever you gain life, draw a card.", "Creature", "*")]) {
      expect(semanticLinks(invalid, doubler).some(e => e.triggerDoubler)).toBe(false);
    }
    for (const valid of [hope, make(capped + "\nWhen this creature enters, you gain 1 life.")]) {
      expect(semanticLinks(valid, doubler)).toContainEqual(expect.objectContaining({ triggerDoubler: true, conditional: true, maxPower: 2 }));
      expect(feedsEngine(doubler, [valid])?.reason).toContain("conditionally doubles");
    }
  });

  it("distinguishes a replacement from a direct source and a relay", () => {
    const amp = make("If you would gain life, you gain twice that much life instead.", "Artifact");
    expect(givesOf(amp).has("lifegain")).toBe(false);
    expect(semanticLinks(hope, amp)).toContainEqual(expect.objectContaining({ role: "amplifier", requires: "lifegain" }));
    const drain = make("Whenever an opponent loses life, you gain that much life.");
    expect(needsOf(drain)).toEqual(new Set(["lifeloss"]));
    expect(feedsEngine(make("You gain 3 life."), [drain])).toBeNull();
    expect(links(make("Each opponent loses 2 life."), drain, "lifeloss")).toBe(true);
    expect(cardSemantics(drain).events).toContainEqual(expect.objectContaining({ axis: "lifegain", requires: "lifeloss" }));
  });

  it("does not confuse self-mill with an opponent mill amplifier or mill trigger", () => {
    const amp = make("If an opponent would mill one or more cards, they mill that many cards plus four instead.", "Artifact");
    const self = make("Mill three cards.", "Sorcery");
    const other = make("Target opponent mills three cards.", "Instant");
    expect(links(other, amp, "mill")).toBe(true);
    expect(links(self, amp, "mill")).toBe(false);
    expect(givesOf(amp).has("mill")).toBe(false);
    const recursion = make("Return target creature card from your graveyard to your hand.");
    expect(links(self, recursion, "graveyard")).toBe(true);
    expect(links(other, recursion, "graveyard")).toBe(false);
    expect(givesOf(make("Whenever an opponent mills a card, draw a card.")).has("selfMill")).toBe(false);
  });

  it.each([
    ["sacrifice", make("Create two 1/1 white Soldier creature tokens.", "Sorcery"), make("Sacrifice a creature: Draw a card."), make("Create a Treasure token.", "Sorcery")],
    ["spellslinger", make("", "Instant"), make("Whenever you cast an instant or sorcery spell, draw a card."), make("Prowess")],
    ["etb", make(""), make("Whenever another creature you control enters, you gain 1 life."), make("", "Artifact")],
    ["landfall", make("", "Land"), make("Landfall — Whenever a land you control enters, draw a card."), make("{T}: Add {G}.")],
    ["draw", make("Target player draws two cards."), make("Whenever you draw a card, you gain 1 life."), make("Target opponent draws two cards.")],
    ["discard", make("Discard a card."), make("Whenever you discard a card, you gain 1 life."), make("Target opponent discards a card.")],
    ["tokens", make("Create a Treasure token."), make("Tokens you control get +1/+1."), make("Create a copy of target spell.")],
  ] as const)("checks %s direction and decoys through both consumers", (axis, source, payoff, decoy) => {
    expect(links(source, payoff, axis)).toBe(true);
    expect(links(decoy, payoff, axis)).toBe(false);
    expect(feedsEngine(source, [payoff])?.tags).toContain(axis);
    expect(feedsEngine(decoy, [payoff])?.tags ?? []).not.toContain(axis);
  });

  it("checks target type and printed mana value independently from zone access", () => {
    const recover = make("Return target artifact or creature card with mana value 3 or less from your graveyard to the battlefield.");
    expect(matchesAccessTarget(haliya, recover)).toBe(true);
    expect(matchesAccessTarget(make("", "Artifact Land"), recover)).toBe(true);
    expect(matchesAccessTarget({ ...haliya, cmc: 4 }, recover)).toBe(false);
    expect(matchesAccessTarget(make("", "Enchantment"), recover)).toBe(false);
  });

  it("requires a matching creature type, not merely an entering permanent", () => {
    const relay = make("Whenever an Angel you control enters, you gain 4 life.");
    expect(cardSemantics(relay).events).toContainEqual(expect.objectContaining({ role: "source", axis: "lifegain", requires: "typal" }));
    expect(links(make("", "Creature — Angel"), relay, "typal")).toBe(true);
    expect(links(make("", "Creature — Cat"), relay, "typal")).toBe(false);
    expect(links(make("When this artifact enters, draw a card.", "Artifact"), make("Whenever another creature enters, you gain 1 life."), "etb")).toBe(false);
  });
});
