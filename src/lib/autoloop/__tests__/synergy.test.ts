import { describe, expect, it } from "vitest";
import { feedsEngine, givesOf, needsOf } from "../synergy";
import { synergySummary } from "../autoloop";
import type { CardRecord } from "../../types";

const card = (name: string, oracleText: string) => ({ name, oracleText, oracleId: name } as unknown as CardRecord);
const tenacity = card("Enduring Tenacity", "Whenever you gain life, target opponent loses that much life.");
const conqueror = card("Bloodthirsty Conqueror", "Flying, deathtouch\nWhenever an opponent loses life, you gain that much life.");

describe("synergy tags", () => {
  it("reads needs from payoff text", () => {
    expect([...needsOf(tenacity)]).toEqual(["lifegain"]);
    expect([...needsOf(conqueror)]).toEqual(["lifeloss"]);
  });
  it("reads what a card supplies", () => {
    expect(givesOf(card("Lifelinker", "Lifelink")).has("lifegain")).toBe(true);
    expect(givesOf(card("Drainer", "Each opponent loses 2 life and you gain 2 life.")).size).toBe(2);
    expect(givesOf(card("Bear", "")).size).toBe(0);
  });
  it("ignores reminder text", () => {
    expect(givesOf(card("X", "Flying (This creature can gain life if you like.)")).size).toBe(0);
  });
  it("matches a card only to the seed that needs it, with a reason", () => {
    const m = feedsEngine(card("Healer", "You gain 3 life."), [tenacity, conqueror]);
    expect(m?.tags).toEqual(["lifegain"]);
    expect(m?.reason).toContain("Enduring Tenacity");
    expect(feedsEngine(card("Bear", "Vigilance"), [tenacity, conqueror])).toBeNull();
    expect(feedsEngine(card("Healer", "You gain 3 life."), [conqueror])).toBeNull();
  });
});

describe("synergySummary", () => {
  it("waits for both groups", () => {
    expect(synergySummary([{ synergy: true, diff: 0.1 }])).toBeNull();
  });
  it("reports both averages", () => {
    const s = (synergy: boolean, diff: number) => ({ synergy, diff });
    const t = synergySummary([s(true, 0.1), s(true, 0.1), s(true, 0.1), s(false, 0), s(false, 0), s(false, -0.06)]);
    expect(t).toContain("+10.0");
    expect(t).toContain("-2.0");
  });
});
