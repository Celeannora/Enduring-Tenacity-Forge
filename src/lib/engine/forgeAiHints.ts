/**
 * Forge AI hints, derived from a card script's own structure.
 *
 * Forge's AI only runs its "give a permanent away" plan for scripts that carry
 * the right markers: `AILogic$ DonateTargetPlayer` on the ability that picks
 * the opponent, `AILogic$ DonateTargetPerm` on the control change, and
 * `SVar:DonateMe:<priority>` on a permanent worth giving away (plus
 * `SVar:PlayMain1:TRUE`, so it is cast before combat-step donors trigger). Many newer
 * scripts ship without them, so the AI never gives anything away and a
 * donation deck loses games it should win.
 *
 * It also marks tutors that route the card through exile ("search your library
 * for a card, exile it, then cast it or put it into your hand"). Forge's AI treats
 * any search that ends in exile as removal and picks its own worst card; with
 * `AILogic$ BestCard` it searches for its best one, and a sorcery of this kind is
 * also cleared to be cast in the first main phase.
 *
 * Cards with bargain get a sacrifice preference (a token, else a cheap
 * noncreature permanent), because without one the AI never pays the bargain.
 *
 * Nothing here names a card. A script gets a marker only because of the
 * abilities it contains.
 */

export interface ForgeAiHintResult {
  /** The script, patched or unchanged. */
  text: string;
  /** One entry per marker added, e.g. "donor:TrigPump", "gift:5". */
  hints: string[];
}

interface ScriptLine {
  /** Index into the script's lines. */
  index: number;
  /** "A" for an ability line, "SVar" for a named sub-ability. */
  kind: "A" | "SVar";
  name: string;
  api: string;
  params: Map<string, string>;
}

const ABILITY_PREFIX = /^(AB|SP|DB)\$\s*/;

function parseParams(body: string): { api: string; params: Map<string, string> } | null {
  const parts = body.split("|").map((p) => p.trim());
  const first = parts[0] ?? "";
  if (!ABILITY_PREFIX.test(first)) return null;
  const api = first.replace(ABILITY_PREFIX, "").trim();
  const params = new Map<string, string>();
  for (const part of parts.slice(1)) {
    const at = part.indexOf("$");
    if (at <= 0) continue;
    params.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  return { api, params };
}

function parseLines(lines: string[]): ScriptLine[] {
  const out: ScriptLine[] = [];
  lines.forEach((line, index) => {
    if (line.startsWith("A:")) {
      const parsed = parseParams(line.slice(2));
      if (parsed) out.push({ index, kind: "A", name: "", ...parsed });
    } else if (line.startsWith("SVar:")) {
      const rest = line.slice(5);
      const colon = rest.indexOf(":");
      if (colon <= 0) return;
      const parsed = parseParams(rest.slice(colon + 1));
      if (parsed) out.push({ index, kind: "SVar", name: rest.slice(0, colon), ...parsed });
    }
  });
  return out;
}

const PLAYER_TARGETS = new Set(["Opponent", "Player", "Player.Opponent"]);

function isGiveAwayStep(step: ScriptLine | undefined): step is ScriptLine {
  if (!step || step.api !== "GainControl") return false;
  const targets = step.params.get("ValidTgts") ?? "";
  return targets.includes("YouCtrl") && step.params.get("NewController") === "ParentTarget";
}

function isSelf(defined: string | undefined): boolean {
  return defined === undefined || defined === "You" || defined === "TriggeredCardController";
}

/** How bad one step is for the permanent's controller: 0 none, 1 a cost, 2 loses the game. */
function harm(step: ScriptLine, byName: Map<string, ScriptLine>): number {
  const p = step.params;
  if (p.has("UnlessCost") || p.has("Cost") || p.has("ValidTgts")) return 0;
  switch (step.api) {
    case "LosesGame":
      return isSelf(p.get("Defined")) ? 2 : 0;
    case "LoseLife":
    case "Discard":
      return isSelf(p.get("Defined")) ? 1 : 0;
    case "Sacrifice": {
      const what = p.get("SacValid") ?? "Self";
      return isSelf(p.get("Defined")) && what !== "Self" && what !== "Card.Self" ? 1 : 0;
    }
    case "Charm": {
      const choices = (p.get("Choices") ?? "").split(",").map((c) => byName.get(c.trim()));
      return choices.some((c) => c && c.api === "LosesGame" && isSelf(c.params.get("Defined"))) ? 2 : 0;
    }
    default:
      return 0;
  }
}

/**
 * Worst harm of a chain of steps when every step hurts the controller, else 0.
 * A chain with any helpful or neutral step is not a pure drawback.
 */
function chainHarm(start: string, byName: Map<string, ScriptLine>): number {
  let worst = 0;
  const seen = new Set<string>();
  let name: string | undefined = start;
  while (name && !seen.has(name)) {
    seen.add(name);
    const step = byName.get(name);
    if (!step) return 0;
    const h = harm(step, byName);
    if (h === 0) return 0;
    worst = Math.max(worst, h);
    name = step.params.get("SubAbility");
  }
  return worst;
}

/** True when the chain starting at `start` casts or returns to hand the card a search remembered. */
function usesRememberedCard(start: string | undefined, byName: Map<string, ScriptLine>): boolean {
  const seen = new Set<string>();
  let name = start;
  while (name && !seen.has(name)) {
    seen.add(name);
    const step = byName.get(name);
    if (!step) return false;
    const p = step.params;
    if ((p.get("Defined") ?? "").includes("Remembered")) {
      if (step.api === "Play") return true;
      if (step.api === "ChangeZone" && p.get("Origin") === "Exile" && p.get("Destination") === "Hand") return true;
    }
    name = p.get("SubAbility");
  }
  return false;
}

function withParam(line: string, key: string, value: string): string {
  return `${line.trimEnd()} | ${key}$ ${value}`;
}

/** Add the AI markers a Forge card script is missing. Idempotent. */
export function addForgeAiHints(script: string): ForgeAiHintResult {
  const eol = script.includes("\r\n") ? "\r\n" : "\n";
  const lines = script.split(/\r?\n/);
  const steps = parseLines(lines);
  const byName = new Map<string, ScriptLine>();
  for (const s of steps) if (s.kind === "SVar") byName.set(s.name, s);
  const hints: string[] = [];

  // Donor: "target opponent gains control of target permanent you control".
  for (const step of steps) {
    if (step.api !== "Pump" || !PLAYER_TARGETS.has(step.params.get("ValidTgts") ?? "")) continue;
    const give = byName.get(step.params.get("SubAbility") ?? "");
    if (!isGiveAwayStep(give)) continue;
    if (!step.params.has("AILogic")) {
      lines[step.index] = withParam(lines[step.index], "AILogic", "DonateTargetPlayer");
      hints.push(`donor:${step.name || "ability"}`);
    }
    if (!give.params.has("AILogic")) {
      lines[give.index] = withParam(lines[give.index], "AILogic", "DonateTargetPerm");
      hints.push(`give:${give.name}`);
    }
  }

  // Tutor through exile: the searched card is cast or returned to hand afterwards.
  for (const step of steps) {
    const p = step.params;
    if (step.api !== "ChangeZone" || p.has("AILogic")) continue;
    if (p.get("Origin") !== "Library" || p.get("Destination") !== "Exile") continue;
    if (!p.has("ChangeType") || p.get("RememberChanged") !== "True") continue;
    if (p.has("ValidTgts") || p.has("DefinedPlayer") || (p.get("Defined") ?? "You") !== "You") continue;
    if (!usesRememberedCard(p.get("SubAbility"), byName)) continue;
    lines[step.index] = withParam(lines[step.index], "AILogic", "BestCard");
    hints.push(`tutor:${step.name || "ability"}`);
    // Forge's AI also holds such a search until its second main phase, when the mana
    // is usually spent. Naming both main phases lifts that; for a sorcery it changes
    // nothing about when the card may legally be cast.
    const sorcery = /^Types:.*\bSorcery\b/m.test(script);
    if (sorcery && lines[step.index].startsWith("A:SP$") && !p.has("ActivationPhases")) {
      lines[step.index] = withParam(lines[step.index], "ActivationPhases", "Main1,Main2");
      hints.push("tutor-timing");
    }
  }

  // Bargain: say what is cheap enough to sacrifice. Without a preference Forge's AI
  // accepts no sacrifice at all and never bargains.
  if (lines.some((l) => l.trim() === "K:Bargain") && !lines.some((l) => l.startsWith("SVar:AIPreference:"))) {
    let last = lines.length - 1;
    while (last > 0 && (lines[last] === "" || lines[last].startsWith("Oracle:"))) last -= 1;
    lines.splice(last + 1, 0, "SVar:AIPreference:SacCost$Card.token,Card.nonCreature+cmcLE2");
    hints.push("bargain");
  }

  // Gift: a permanent whose recurring trigger on its controller's turn is a pure drawback.
  // A drawback short of losing the game only counts when the permanent does nothing
  // else while it stays in play; otherwise the drawback is the price of a good card.
  const types = lines.find((l) => l.startsWith("Types:")) ?? "";
  const isPermanent = /\b(Artifact|Battle|Creature|Enchantment|Land|Planeswalker)\b/.test(types);
  if (isPermanent && !lines.some((l) => l.startsWith("SVar:DonateMe:"))) {
    let worst = 0;
    let otherWork = /\bCreature\b/.test(types) || lines.some((l) => /^(A|S|K|R):/.test(l));
    for (const line of lines) {
      if (!line.startsWith("T:")) continue;
      const execute = /Execute\$\s*([A-Za-z0-9_]+)/.exec(line)?.[1];
      const recurring = /Mode\$\s*Phase\b/.test(line) && /ValidPlayer\$\s*You\b/.test(line);
      const h = recurring && execute ? chainHarm(execute, byName) : 0;
      if (h > 0) worst = Math.max(worst, h);
      else if (!(/Mode\$\s*ChangesZone\b/.test(line) && /ValidCard\$\s*Card\.Self\b/.test(line))) otherWork = true;
    }
    if (worst === 2 || (worst === 1 && !otherWork)) {
      const priority = worst === 2 ? 5 : 4;
      let last = lines.length - 1;
      while (last > 0 && (lines[last] === "" || lines[last].startsWith("Oracle:"))) last -= 1;
      const added = [`SVar:DonateMe:${priority}`];
      // Cast before combat, so a combat-step donor can give it away the same turn.
      if (!lines.some((l) => l.startsWith("SVar:PlayMain1:"))) added.push("SVar:PlayMain1:TRUE");
      lines.splice(last + 1, 0, ...added);
      hints.push(`gift:${priority}`);
      // Forge's AI never casts a card flagged "AI:RemoveDeck:All". With the give-away
      // plan in place the card is playable, so the flag goes.
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        if (lines[i].trim() === "AI:RemoveDeck:All") {
          lines.splice(i, 1);
          hints.push("castable");
        }
      }
    }
  }

  return { text: hints.length ? lines.join(eol) : script, hints };
}
