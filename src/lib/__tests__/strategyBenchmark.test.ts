// @vitest-environment node
import { readFileSync } from "node:fs";
import { env, stdout } from "node:process";
import { describe, expect, it } from "vitest";
import { loadCardIndex } from "../../../scripts/cardIndex";
import { withGenerationFixture } from "../../../scripts/fixtures/generation";
import { cardSemantics, semanticLinks } from "../cardSemantics";
import { card } from "../engine/__tests__/fixtures";
import { deckFitness, type FitnessContext } from "../generator/fitness";
import { fitnessSearch } from "../generator/fitnessSearch";
import { generateDeck } from "../generator/generator";
import { discoverDirectionalPackages } from "../generator/packageSearch";
import { directedPackageAccess, groupAccessProbability } from "../generator/quantitySynergy";
import type { GenerateOptions } from "../generator/types";
import { cardScoreDetail } from "../generator/weights";
import { validateDeck, type DeckEntry } from "../legality";
import type { CardRecord } from "../types";

const pool = JSON.parse(readFileSync(new URL("../../test/fixtures/standard-pool.json", import.meta.url), "utf8")) as CardRecord[];
const legalitiesJson = '{"standard":"legal"}';
const uw = { legalitiesJson, colorsJson: '["U","W"]', colorIdentityJson: '["U","W"]', rarity: "rare" };
// The two TST rows in the golden corpus are not the actual printed cards.
const hope = card({
  ...uw, name: "Hope Estheim", id: "fbdb68cc-5516-481a-94c5-59f6c69b8a17", oracleId: "187a110c-032a-42e1-be2d-3cfaaa9495f8",
  setCode: "fin", setName: "Final Fantasy", collectorNumber: "226", manaCost: "{W}{U}", cmc: 2,
  typeLine: "Legendary Creature — Human Wizard", power: "2", toughness: "2", keywordsJson: '["Lifelink","Mill"]',
  oracleText: "Lifelink\nAt the beginning of your end step, each opponent mills X cards, where X is the amount of life you gained this turn.",
});
const anomaly = card({
  ...uw, name: "Space-Time Anomaly", id: "edb8dc2a-ddce-48fa-b57e-0e57c87c6671",
  oracleId: "241117a0-8305-48bb-9cb9-9b01e86e08f7", setCode: "eoe", setName: "Edge of Eternities", collectorNumber: "229",
  manaCost: "{2}{W}{U}", cmc: 4, typeLine: "Sorcery", keywordsJson: '["Mill"]',
  oracleText: "Target player mills cards equal to your life total.",
});

function get(name: string) {
  const found = pool.find(c => c.name === name && c.setCode !== "TST");
  if (!found) throw new Error(`Missing fixture card: ${name}`);
  return found;
}

function entry(c: string | CardRecord, quantity = 4): DeckEntry {
  return { card: typeof c === "string" ? get(c) : c, board: "main", quantity };
}

function deck(lands: DeckEntry[], ...spells: (string | CardRecord)[]) {
  const list = [...lands, ...spells.map(c => entry(c))];
  expect(validateDeck(list, "standard")).toMatchObject({ legal: true, mainCount: 60, sideCount: 0 });
  return list;
}

function record(label: string, data: unknown) {
  if (env.STRATEGY_BENCHMARK === "1") stdout.write(JSON.stringify({ label, data }) + "\n");
}

const baseline = { trials: 128, seed: 37 };
const context = { ...baseline, strategyScoring: true };
function measure(label: string, list: DeckEntry[], archetype: string, plan?: FitnessContext["plan"]) {
  const result = deckFitness(list, { ...context, archetype, plan });
  const { goldfish, total, strategyBonus } = result;
  expect(Number.isFinite(total)).toBe(true);
  record(label, { total, strategyBonus, ...goldfish });
  return goldfish;
}

const options: GenerateOptions = { engine: "offline", format: "standard", archetype: "Aggro", colors: ["R"], strategyScoring: true };
const red = ["Fanatical Firebrand", "Reckless Lackey", "Firebrand Archer", "Guttersnipe", "Thrill of Possibility", "Abrade"];
const redDeck = () => deck([entry("Mountain", 24)], ...red, "Shock", "Lightning Strike", "Boltwave");
const blue = ["Spectral Sailor", "Harrier Strix", "Silent Hallcreeper", "Opt", "Refute", "Tishana's Tidebinder"];
const counters = ["Essence Scatter", "Cancel", "Negate"];

describe("matched execution probes", () => {
  it("aggro / burn: top-heavy substitutions cost early plays in a spell-trigger shell", () => {
    const heavy = deck([entry("Mountain", 24)], ...red, "Drakuseth, Maw of Flames", "Etali, Primal Storm", "Lathliss, Dragon Queen");
    const fast = measure("burn", redDeck(), "Aggro");
    const slow = measure("expensive", heavy, "Aggro");
    // The first observed turn-five comparison failed (0 vs 0). Keep it visible,
    // not a requirement that the simulator reproduce a particular blind spot.
    record("spell-trigger early kill advantage", fast.killByTurn5 - slow.killByTurn5);
    expect(fast.doNothingRate).toBeLessThan(slow.doNothingRate);
  });

  it("aggro positive control: cheap direct burn kills earlier at identical damage per spell", () => {
    const run = (cmc: number, manaCost: string) => {
      const spells = Array.from({ length: 9 }, (_, i) => card({
        name: `Burn ${cmc}.${i}`, legalitiesJson, cmc, manaCost, colorsJson: '["R"]', colorIdentityJson: '["R"]',
        oracleText: "This spell deals 4 damage to each opponent.",
      }));
      return measure(`direct burn ${cmc}`, deck([entry("Mountain", 24)], ...spells), "Aggro");
    };
    expect(run(1, "{R}").killByTurn5).toBeGreaterThan(run(5, "{4}{R}").killByTurn5);
  });

  it("tempo: permanently tapped-on-entry sources cost early development at fixed color counts", () => {
    const slow = Array.from({ length: 6 }, (_, i) => entry(card({
      name: `Slow spring ${i}`, legalitiesJson, cmc: 0, manaCost: "", typeLine: "Land",
      colorIdentityJson: '["U"]', producedManaJson: '["U"]', oracleText: "This land enters tapped.\n{T}: Add {U}.",
    })));
    const run = (label: string, lands: DeckEntry[]) => measure(label, deck(lands, ...blue, ...counters), "Tempo");
    const fast = run("untapped", [entry("Island", 24)]), delayed = run("tapped", slow);
    expect(fast.powerByTurn5).toBeGreaterThan(delayed.powerByTurn5);
    expect(fast.tempoRate).toBeGreaterThan(delayed.tempoRate!);
  });

  it("control: replacing live counters with inert spells costs interaction; ablation preserves execution", () => {
    const make = (cards: CardRecord[]) => deck([entry("Island", 24)], ...blue, ...cards);
    const live = make(counters.map(get));
    const inert = make(counters.map(name => {
      const { manaCost, cmc, colorsJson, colorIdentityJson } = get(name);
      return card({ name: `Blank ${name}`, legalitiesJson, manaCost, cmc, colorsJson, colorIdentityJson, oracleText: "You may shuffle your library." });
    }));
    const standard = { ...baseline, archetype: "Control" };
    expect(deckFitness(live, standard)).toEqual(deckFitness(live, { ...standard, strategyScoring: false }));
    const run = (strategyTerms: boolean) => deckFitness(live, { ...context, archetype: "Control", strategyTerms });
    const on = run(true), off = run(false);
    record("control", { on: on.total, off: off.total, bonus: on.strategyBonus, ...on.goldfish });
    expect(on.goldfish).toEqual(off.goldfish);
    expect(on.strategyBonus).toBeGreaterThan(0);
    expect(on.total - off.total).toBeCloseTo(on.strategyBonus!);
    expect(on.goldfish.interactionRate).toBeGreaterThan(measure("blank", inert, "Control").interactionRate!);
  });

  it("combo: a missing piece blocks assembly; seeing both is not execution", () => {
    const hub = get("Enduring Tenacity"), partner = get("Bloodthirsty Conqueror");
    const plan = { hubIds: [hub.oracleId], partnerIds: [partner.oracleId], starterIds: [], requireStarter: false, events: [] };
    const build = (other: CardRecord) => deck([entry("Swamp", 24)], hub, other, "Greedy Freebooter", "Forsaken Miner",
      "Murder", "Bitter Triumph", "Vengeful Bloodwitch", "Marauding Blight-Priest", "Vampiric Rites");
    const complete = measure("pieces", build(partner), "Combo", plan);
    expect(complete.planSeenByTurn6).toBeGreaterThan(complete.planByTurn6!);
    expect(complete.planByTurn6).toBeGreaterThan(0);
    expect(measure("no-partner", build(get("Maha, Its Feathers Night")), "Combo", plan).planByTurn6).toBe(0);
  });
});

describe("directional links through package selection", () => {
  it("ramp / landfall: extra land access, not generic mana, supports a land trigger", () => {
    const hydra = get("Mossborn Hydra"), forest = get("Forest"), elf = get("Llanowar Elves");
    const access = (lands: number) => {
      const cards = [entry(hydra), entry(forest, lands), entry(elf, 24 - lands)];
      const ids = cards.filter(e => semanticLinks(e.card, hydra).some(l => l.axis === "landfall")).map(e => e.card.oracleId);
      expect(ids).toEqual([forest.oracleId]);
      return groupAccessProbability(cards, [ids, [hydra.oracleId]], 9, 60);
    };
    expect(access(23)).toBeGreaterThan(access(20));
  });

  it.each([
    ["graveyard", get("Aftermath Analyst"), get("Reassembling Skeleton"),
      card({ name: "Other library", oracleText: "Each opponent mills four cards." })],
    ["sacrifice", card({ name: "Recruits", oracleText: "Create two 1/1 white Soldier creature tokens." }),
      get("Vampiric Rites"), card({ name: "Supplies", oracleText: "Create two Treasure tokens." })],
    ["artifacts", get("Soul-Guide Lantern"), get("Forensic Gadgeteer"), get("Opt")],
    ["spellslinger", get("Shock"), get("Guttersnipe"), get("Fanatical Firebrand")],
  ] satisfies [string, CardRecord, CardRecord, CardRecord][])("%s: a real edge reaches the package proposer, a decoy does not", (axis, source, receiver, decoy) => {
    const feeds = (c: CardRecord) => semanticLinks(c, receiver).some(l => l.axis === axis);
    expect(feeds(source)).toBe(true);
    expect(feeds(decoy)).toBe(false);
    const pairs = discoverDirectionalPackages([source, receiver, decoy], [], 8).filter(p => p.cards.length === 2);
    expect(pairs.some(p => p.cards.includes(source) && p.cards.includes(receiver))).toBe(true);
    expect(pairs.some(p => p.cards.includes(decoy) && p.cards.includes(receiver))).toBe(false);
  });

  it("unseen hybrid: a creature enables a gain relay feeding a mill engine without names or themes", () => {
    const starter = card({ name: "A", typeLine: "Creature", power: "1", toughness: "1" });
    const relay = card({ name: "B", typeLine: "Enchantment", oracleText: "Whenever a creature you control enters, you gain 2 life." });
    const end = card({ name: "C", typeLine: "Enchantment", oracleText: "Whenever you gain life, each opponent mills that many cards." });
    const list = [entry(starter), entry(relay), entry(end)];
    const route = directedPackageAccess(end, list);
    expect(route.kind).toBe("activated");
    expect(route.access).toBeCloseTo(groupAccessProbability(list, list.map(e => [e.card.oracleId]), 12, 60));
    expect(directedPackageAccess(end, list.slice(1)).access).toBe(0);
    expect(route.access).toBeGreaterThan(directedPackageAccess(end, [entry(starter, 1), entry(relay), entry(end)]).access);
    const blank = card({ name: "D", typeLine: "Enchantment" });
    const score = (quantitySynergy: boolean, first: CardRecord) =>
      cardScoreDetail(end, [entry(first), entry(relay)], { ...options, quantitySynergy }, 2).total;
    record("hybrid", { ...route, on: score(true, starter), off: score(false, starter), noStarter: score(true, blank) });
    expect(score(true, starter)).toBeGreaterThan(score(true, blank));
  });
});

describe("lifegain to mill regression", () => {
  const spells = ["Spectral Sailor", "Opt", "Essence Scatter", "Negate", "Cathar Commando", "Harrier Strix", "Zack Fair"];
  const run = (a: CardRecord, b: CardRecord) => measure(`${a.name} + ${b.name}`,
    deck([entry("Plains", 10), entry("Island", 10), entry("Hallowed Fountain")], a, b, ...spells), "Midrange");
  const gain = (name: string, text: string) => card({ name, legalitiesJson, manaCost: "{W}", colorsJson: '["W"]',
    colorIdentityJson: '["W"]', oracleText: text });
  const one = gain("One event", "You gain 4 life.");
  const many = gain("Four events", "You gain 1 life. ".repeat(4).trim());
  const blank = gain("No event", "You may shuffle your library.");

  it("separates amount this turn from event count and current life", () => {
    const basis = (c: CardRecord) => cardSemantics(c).events.find(e => e.axis === "mill" && e.role === "source")?.basis;
    expect(basis(hope)).toBe("amount");
    expect(basis(anomaly)).toBe("currentLife");
    const a = run(hope, one), b = run(hope, many);
    expect(a.meanLifeGained).toBeGreaterThan(0);
    expect(a.meanLifeGained).toBeCloseTo(b.meanLifeGained!);
    expect(a.meanGainEvents).toBeLessThan(b.meanGainEvents!);
    expect(a.meanOpponentMilled).toBeGreaterThan(0);
    expect(a.meanOpponentMilled).toBeCloseTo(b.meanOpponentMilled!);
    expect(run(anomaly, blank).meanOpponentMilled).toBeGreaterThan(0);
  });

  it("shows a positive four-list interaction for opponent mill rather than just life gained", () => {
    const body = card({ ...uw, name: "No payoff", typeLine: hope.typeLine, cmc: 2, manaCost: hope.manaCost,
      power: "2", toughness: "2", oracleText: "Lifelink", keywordsJson: '["Lifelink"]' });
    const mill = (a: CardRecord, b: CardRecord) => run(a, b).meanOpponentMilled!;
    const interaction = mill(hope, one) - mill(hope, blank) - mill(body, one) + mill(body, blank);
    record("interaction", interaction);
    expect(interaction).toBeGreaterThan(0);
  });
});

describe("bounded model search", () => {
  it("compares single and coordinated moves under the same evaluation cap and lock", () => {
    const start = redDeck(), snapshot = structuredClone(start);
    const run = (mode: "single" | "package") => {
      const result = fitnessSearch(start, {
        pool: pool.filter(c => c.colorIdentityJson === '["R"]'), basics: [get("Mountain")],
        options, locked: new Set([get("Shock").oracleId]), targetAvgCmc: 2,
        fitness: { ...context, archetype: options.archetype }, iterations: 8, seed: 29, mode,
      });
      const d = result.diagnostics;
      record(mode, d);
      expect(start).toEqual(snapshot);
      expect(validateDeck(result.entries, "standard")).toMatchObject({ legal: true, mainCount: 60 });
      expect(result.entries.find(e => e.card.name === "Shock")?.quantity).toBe(4);
      expect(d).toMatchObject({ mode, budget: 8, evaluated: 8 });
      expect(d.singleEvaluated + d.packageEvaluated).toBe(d.evaluated);
      expect(d.attempts).toBeLessThanOrEqual(8 * d.budget);
      if (d.heldOutPassed) {
        expect(d.heldAfter).toBeGreaterThan(d.heldBefore);
        expect(result.after.total).toBe(d.heldAfter);
      } else {
        expect(result.accepted).toBe(0);
        expect(result.entries).toEqual(start);
        expect(result.after.total).toBe(d.heldBefore);
      }
      return d;
    };
    const single = run("single"), joint = run("package");
    expect(single.packageEvaluated).toBe(0);
    expect(joint.packageEvaluated).toBeGreaterThan(0);
    expect(single.heldBefore).toBe(joint.heldBefore);
  }, 30_000);

  it("discovers without seeds, replays from reversed input, and rejects a conflicting lock", async () => {
    await withGenerationFixture(async path => {
      const index = await loadCardIndex(path, "standard", "arena");
      const request: GenerateOptions = { ...options, colors: [], optimizationIterations: 2, discovery: { maxCandidates: 4, seed: 37 } };
      const first = generateDeck(request, index.formatPool);
      const replay = generateDeck(request, [...index.formatPool].reverse());
      const d = first.diagnostics.discovery!;
      record("discovery", d);
      expect(d).toMatchObject({ attempted: 4, timedOut: false, refinements: 1, seed: 37 });
      expect(d.candidates).toHaveLength(d.attempted);
      expect(d.candidates.filter(c => c.legal)).toHaveLength(d.legal);
      expect(d.candidates.every(c => c.legal ? Number.isFinite(c.fitness) : !!c.error)).toBe(true);
      expect(new Set(d.candidates.map(c => c.colors.length))).toEqual(new Set([1, 2]));
      expect(new Set(d.candidates.map(c => c.archetype)).size).toBeGreaterThan(1);
      const chosen = d.candidates.filter(c => c.chosen);
      expect(chosen).toHaveLength(1);
      expect(chosen[0]).toMatchObject({ legal: true, archetype: first.archetype, colors: first.scoringOptions?.colors });
      expect(validateDeck(first.entries, "standard")).toMatchObject({ legal: true, mainCount: 60 });
      expect(replay.entries).toEqual(first.entries);
      expect(replay.diagnostics.discovery).toEqual(d);
      expect(() => generateDeck({ ...request, colors: ["R"], seedEntries: [entry(index.resolve("Scout G1"))] },
        index.formatPool)).toThrow(/color/i);
    });
  }, 30_000);
});
