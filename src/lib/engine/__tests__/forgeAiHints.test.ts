import { describe, expect, it } from "vitest";
import { addForgeAiHints } from "../forgeAiHints";

const donorSpell = [
  "Name:Test Handoff",
  "ManaCost:2 R",
  "Types:Sorcery",
  "A:SP$ Pump | ValidTgts$ Opponent | SubAbility$ DBGainControl | SpellDescription$ Target opponent gains control of target permanent you control.",
  "SVar:DBGainControl:DB$ GainControl | ValidTgts$ Permanent.YouCtrl | NewController$ ParentTarget",
  "Oracle:Target opponent gains control of target permanent you control.",
].join("\n");

const donorTrigger = [
  "Name:Test Host",
  "Types:Creature Human",
  "PT:2/2",
  "T:Mode$ Phase | Phase$ BeginCombat | ValidPlayer$ You | OptionalDecider$ You | Execute$ TrigPump | TriggerDescription$ Give something away.",
  "SVar:TrigPump:DB$ Pump | ValidTgts$ Opponent | SubAbility$ DBGive",
  "SVar:DBGive:DB$ GainControl | ValidTgts$ Permanent.YouCtrl | Defined$ Targeted | NewController$ ParentTarget | SubAbility$ DBToken",
  "SVar:DBToken:DB$ Token | TokenScript$ w_1_1_ally",
].join("\n");

const losingCharm = [
  "Name:Test Bargain",
  "Types:Enchantment",
  "T:Mode$ Phase | Phase$ Upkeep | ValidPlayer$ You | Execute$ TrigCharm | TriggerZones$ Battlefield",
  "SVar:TrigCharm:DB$ Charm | Choices$ Good,Bad | ChoiceRestriction$ ThisGame",
  "SVar:Good:DB$ Draw | NumCards$ 2",
  "SVar:Bad:DB$ LosesGame | Defined$ You",
  "Oracle:At the beginning of your upkeep, choose one that hasn't been chosen.",
].join("\n");

const taxEnchantment = [
  "Name:Test Tax",
  "Types:Enchantment",
  "T:Mode$ ChangesZone | Origin$ Any | Destination$ Battlefield | ValidCard$ Card.Self | Execute$ TrigDraw",
  "SVar:TrigDraw:DB$ Draw | NumCards$ 3",
  "T:Mode$ Phase | Phase$ End of Turn | ValidPlayer$ You | TriggerZones$ Battlefield | Execute$ TrigDiscard",
  "SVar:TrigDiscard:DB$ Discard | Mode$ TgtChoose | SubAbility$ DBLoseLife",
  "SVar:DBLoseLife:DB$ LoseLife | Defined$ You | LifeAmount$ 2 | SubAbility$ DBSac",
  "SVar:DBSac:DB$ Sacrifice | SacValid$ Creature",
].join("\n");

const strongArtifact = [
  "Name:Test Engine",
  "Types:Legendary Artifact",
  "T:Mode$ Phase | Phase$ Upkeep | ValidPlayer$ You | TriggerZones$ Battlefield | Execute$ TrigLose",
  "SVar:TrigLose:DB$ LoseLife | Defined$ You | LifeAmount$ 1",
  "A:AB$ Draw | Cost$ T | NumCards$ 2",
].join("\n");

const drawbackCreature = taxEnchantment.replace("Types:Enchantment", "Types:Creature Demon\nPT:6/6");

const lootShrine = [
  "Name:Test Shrine",
  "Types:Enchantment",
  "T:Mode$ Phase | Phase$ Main1 | ValidPlayer$ You | Execute$ TrigLoot",
  "SVar:TrigLoot:AB$ Discard | Defined$ You | NumCards$ 1 | Cost$ Draw<1/You>",
].join("\n");

describe("addForgeAiHints", () => {
  it("marks a give-away spell and its control change", () => {
    const { text, hints } = addForgeAiHints(donorSpell);
    expect(hints).toEqual(["donor:ability", "give:DBGainControl"]);
    expect(text).toContain("SpellDescription$ Target opponent gains control of target permanent you control. | AILogic$ DonateTargetPlayer");
    expect(text).toContain("NewController$ ParentTarget | AILogic$ DonateTargetPerm");
  });

  it("marks a give-away trigger", () => {
    const { text, hints } = addForgeAiHints(donorTrigger);
    expect(hints).toEqual(["donor:TrigPump", "give:DBGive"]);
    expect(text).toContain("SVar:TrigPump:DB$ Pump | ValidTgts$ Opponent | SubAbility$ DBGive | AILogic$ DonateTargetPlayer");
  });

  it("keeps an existing marker and fills only the missing one", () => {
    const marked = donorSpell.replace("SubAbility$ DBGainControl", "SubAbility$ DBGainControl | AILogic$ DonateTargetPerm");
    expect(addForgeAiHints(marked).hints).toEqual(["give:DBGainControl"]);
  });

  it("marks a permanent that can make its controller lose the game", () => {
    const { text, hints } = addForgeAiHints(losingCharm);
    expect(hints).toEqual(["gift:5"]);
    expect(text.split("\n").slice(-3, -1)).toEqual(["SVar:DonateMe:5", "SVar:PlayMain1:TRUE"]);
    expect(text.split("\n").at(-1)).toMatch(/^Oracle:/);
  });

  it("lets the AI cast a gift that Forge had switched off", () => {
    const flagged = losingCharm.replace("Oracle:", "AI:RemoveDeck:All\nOracle:");
    const { text, hints } = addForgeAiHints(flagged);
    expect(hints).toEqual(["gift:5", "castable"]);
    expect(text).not.toContain("AI:RemoveDeck:All");
  });

  it("marks a permanent whose only lasting effect is a drawback", () => {
    expect(addForgeAiHints(taxEnchantment).hints).toEqual(["gift:4"]);
  });

  it("leaves good permanents with a drawback alone", () => {
    expect(addForgeAiHints(strongArtifact).hints).toEqual([]);
    expect(addForgeAiHints(drawbackCreature).hints).toEqual([]);
    expect(addForgeAiHints(lootShrine).hints).toEqual([]);
  });

  it("is idempotent and leaves unrelated scripts byte-identical", () => {
    const once = addForgeAiHints(donorSpell).text;
    expect(addForgeAiHints(once)).toEqual({ text: once, hints: [] });
    const plain = "Name:Bear\r\nTypes:Creature Bear\r\nPT:2/2\r\n";
    expect(addForgeAiHints(plain).text).toBe(plain);
  });

  it("marks a tutor that routes the card through exile, and nothing else that exiles", () => {
    const tutor = [
      "Name:Test Search",
      "Types:Sorcery",
      "A:SP$ ChangeZone | ChangeNum$ 1 | ChangeType$ Card | SubAbility$ DBPlay | Origin$ Library | Destination$ Exile | RememberChanged$ True",
      "SVar:DBPlay:DB$ Play | Defined$ Remembered | Optional$ True | WithoutManaCost$ True | SubAbility$ DBHand",
      "SVar:DBHand:DB$ ChangeZone | Origin$ Exile | Destination$ Hand | Defined$ Remembered",
    ].join("\n");
    const first = addForgeAiHints(tutor);
    expect(first.hints).toEqual(["tutor:ability", "tutor-timing"]);
    expect(first.text).toMatch(/Destination\$ Exile \| RememberChanged\$ True \| AILogic\$ BestCard \| ActivationPhases\$ Main1,Main2/);
    expect(addForgeAiHints(first.text).hints).toEqual([]);

    const removal = [
      "Name:Test Lobotomy",
      "Types:Sorcery",
      "A:SP$ ChangeZone | ValidTgts$ Opponent | ChangeType$ Card | Origin$ Library | Destination$ Exile | RememberChanged$ True | SubAbility$ DBCleanup",
      "SVar:DBCleanup:DB$ Cleanup | ClearRemembered$ True",
    ].join("\n");
    expect(addForgeAiHints(removal).hints).toEqual([]);
  });

  it("gives a bargain card a sacrifice preference once", () => {
    const bargain = ["Name:Test Deal", "Types:Sorcery", "K:Bargain", "A:SP$ Draw | NumCards$ 2", "Oracle:Bargain. Draw two cards."].join("\n");
    const first = addForgeAiHints(bargain);
    expect(first.hints).toEqual(["bargain"]);
    expect(first.text.split("\n")).toContain("SVar:AIPreference:SacCost$Card.token,Card.nonCreature+cmcLE2");
    expect(first.text.split("\n").at(-1)).toMatch(/^Oracle:/);
    expect(addForgeAiHints(first.text).hints).toEqual([]);
  });
});
