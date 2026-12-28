/**
 * Directed, text-derived evidence for proposal ranking, NOT a rules engine.
 * Sources emit events, payoffs observe them, amplifiers require another event.
 * A link expresses compatibility, not proof a threshold or cost was met.
 */
import type { CardRecord } from "./types";
import { axisLinks, buildSynergyProfile, type CardSynergyProfile, type MechanicAxis } from "./generator/synergyModel";

export type SemanticAxis = MechanicAxis | "lifeloss";
export interface SemanticEvent {
  axis: SemanticAxis;
  role: "source" | "payoff" | "amplifier";
  basis: "amount" | "count" | "currentLife" | "presence";
  beneficiary: "self" | "opponent" | "either";
  amount?: number;
  threshold?: number;
  repeatable: boolean;
  conditional: boolean;
  requires?: SemanticAxis;
  triggerDoubler?: boolean;
  /** An optional alternative to another effect, never resolve both modes. */
  alternative?: boolean;
  maxPower?: number;
  trigger?: "etb" | "combat" | "cast" | "lifeGain" | "lifeLoss" | "death" | "endStep" | "other";
}
export interface CardSemantics {
  events: SemanticEvent[];
  profile: CardSynergyProfile;
  access?: { types: string[]; maxManaValue: number };
}

const cache = new WeakMap<CardRecord, CardSemantics>();
const numbers: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
function quantity(word?: string): number | undefined {
  if (!word) return undefined;
  return /^\d+$/.test(word) ? Number(word) : numbers[word];
}

function context(line: string): Partial<SemanticEvent> {
  const when = /(?:when(?:ever)?|each time) ([^,]+),/.exec(line)?.[1] ?? "";
  const requires: SemanticAxis | undefined =
    /you gain life/.test(when) || /life you (?:have )?gained|gained (?:\w+ or more )?life this turn/.test(line) ? "lifegain" :
    /(?:opponent|player) loses life|opponents lose life/.test(when) ? "lifeloss" :
    /\bland (?:you control )?enters/.test(when) ? "landfall" :
    /(?:another|a|one or more(?: other)?) creatures?.*enters?/.test(when) && !/opponent/.test(when) ? "etb" :
    /(?:an|another) artifact.*enters/.test(when) ? "artifacts" :
    /sacrifice (?:a|another) (?:creature|permanent)[^:]*:/.test(line) ? "tokens" :
    /sacrifice (?:an|another) artifact[^:]*:/.test(line) ? "artifacts" :
    /you cast/.test(when) ? "spellslinger" :
    /(?:dies|you sacrifice)/.test(when) ? "sacrifice" :
    /you draw/.test(when) ? "draw" : undefined;
  const trigger: SemanticEvent["trigger"] =
    /beginning of (?:your|each|the) end step/.test(line) ? "endStep" :
    /\benters?\b/.test(when) ? "etb" :
    /you gain life/.test(when) ? "lifeGain" :
    requires === "lifeloss" ? "lifeLoss" :
    requires === "spellslinger" ? "cast" :
    requires === "sacrifice" ? "death" :
    /attacks|combat damage/.test(when) ? "combat" :
    when || /at the beginning|:/.test(line) ? "other" : "cast";
  const threshold = quantity(/(?:gained|you have) (\w+) or more life/.exec(line)?.[1]);
  const basis = /your life total|you have \w+ or more life/.test(line) ? "currentLife" :
    threshold !== undefined || /life you (?:have )?gained|that much|that many|for each (?:1 )?life you gain/.test(line) ? "amount" : "count";
  const repeatable = /whenever|each time|at the beginning|:/.test(line);
  const conditional = Boolean(requires || (trigger !== "cast" && trigger !== "etb") || /^whenever\b/.test(line) ||
    /:|\bif\b|\bmay\b|opponent controls|under (?:an?|target) opponent| or attacks/.test(line));
  return { requires, trigger, basis, threshold, repeatable, conditional };
}

// Card records are immutable snapshots. Cache by object, never oracleId: alternate
// faces and imported records can legitimately carry different text for one ID.
export function cardSemantics(card: CardRecord): CardSemantics {
  const cached = cache.get(card);
  if (cached) return cached;
  const profile = buildSynergyProfile(card);
  const text = (card.oracleText ?? "").toLowerCase().replace(/\([^)]*\)/g, " ").replace(/’/g, "'");
  const type = card.typeLine ?? "";
  const events: SemanticEvent[] = [];
  function add(axis: SemanticAxis, role: SemanticEvent["role"], detail: Partial<SemanticEvent> = {}) {
    const beneficiary = axis === "mill" || axis === "lifeloss" || axis === "burn" ? "opponent" : "self";
    events.push({ axis, role, beneficiary, basis: "presence", repeatable: false, conditional: false, ...detail });
  }
  const special = new Set<SemanticAxis>(["lifegain", "mill", "selfMill", "draw", "spellslinger", "landfall", "graveyard", "sacrifice", "discard"]);
  for (const axis of profile.sourceTags) {
    if (special.has(axis) || axis === "typal" || axis === "etb") continue;
    add(axis, "source");
  }
  if (profile.typalSupplies?.size) add("typal", "source");
  for (const axis of profile.payoffTags) {
    if (axis !== "lifegain" && axis !== "draw" && axis !== "mill" && axis !== "discard") add(axis, "payoff", { repeatable: true });
  }
  // The profile's ETB source can also be a noncreature blink target. That
  // alone does not satisfy a watcher for a creature entering.
  if (/\bCreature\b/.test(type)) add("etb", "source");
  if (/\bLand\b/.test(type)) add("landfall", "source");
  if (/\bArtifact\b/.test(type) && !profile.sourceTags.has("artifacts")) add("artifacts", "source");
  if (/\b(?:Instant|Sorcery)\b/.test(type)) add("spellslinger", "source");
  if (/\b(?:flashback|escape|embalm)\b/.test(text) && !profile.payoffTags.has("graveyard")) add("graveyard", "payoff");
  if (/\bdiscard (?:a|\d+|one|two|three|your)\b/.test(text) && !/whenever you discard/.test(text)) {
    add("graveyard", "source");
    add("discard", "source");
  }
  if (/(?:each|target) (?:opponent|player) discards/.test(text)) add("discard", "source", { beneficiary: "opponent" });
  if (/whenever (?:you discard|(?:an opponent|a player) discards)/.test(text)) {
    add("discard", "payoff", { beneficiary: /an opponent discards/.test(text) ? "opponent" : /a player discards/.test(text) ? "either" : "self" });
  }
  if (/creates? [^.\n]*creature tokens?/.test(text)) {
    add("sacrifice", "source", { basis: "count" });
    if (!events.some(e => e.axis === "etb" && e.role === "source")) add("etb", "source");
  }
  if (/sacrifice (?:an?|another|any number of) (?:creature|permanent|artifact)/.test(text) && !/whenever you sacrifice/.test(text)) {
    const requires = /sacrifice (?:an|another) artifact/.test(text) ? "artifacts" : "tokens";
    add("sacrifice", "source", { conditional: true, requires });
    add(requires, "payoff", { conditional: true });
    add("sacrifice", "payoff", { conditional: true });
  }
  if (/creature or artifact you control enters/.test(text) && !profile.payoffTags.has("artifacts")) add("artifacts", "payoff", { trigger: "etb", repeatable: true });
  if (profile.payoffTags.has("mill")) add("mill", "payoff", { repeatable: true });
  if (profile.payoffTags.has("draw")) add("draw", "payoff", { basis: "count", repeatable: true,
    threshold: /you draw your second card/.test(text) ? 2 : undefined });
  if (/whenever (?:an opponent|a player) draws/.test(text)) {
    add("draw", "payoff", { basis: "count", repeatable: true, beneficiary: /an opponent draws/.test(text) ? "opponent" : "either" });
  }
  if (/\blifelink\b/.test(text) || /"lifelink"/i.test(card.keywordsJson ?? "")) {
    add("lifegain", "source", { basis: "amount", conditional: true, trigger: "combat", repeatable: true });
  }
  for (const line of text.split(/[.\n]+/).map(s => s.trim()).filter(Boolean)) {
    const detail = context(line);
    if (profile.payoffTags.has("typal") && /^whenever (?:an?|another) \w+ (?:you control )?(?:enters|dies|attacks),/.test(line)
      && !/^whenever (?:an?|another) (?:creature|artifact|land|permanent|token)\b/.test(line)) {
      detail.requires = "typal";
    }
    if (/triggered ability of a creature you control.*triggers an additional time/.test(line)) {
      add("etb", "amplifier", { triggerDoubler: true, conditional: true, repeatable: true, basis: "count",
        maxPower: quantity(/power (\w+) or less/.exec(line)?.[1]) });
    }
    if (/if you would gain life.*(?:instead|twice|double)/.test(line)) {
      add("lifegain", "amplifier", { conditional: true, requires: "lifegain", repeatable: true, basis: "amount" });
      continue;
    }
    if (/if .*would .*mill.*instead/.test(line)) {
      const axis = /opponent/.test(line) ? "mill" : "selfMill";
      add(axis, "amplifier", { conditional: true, requires: axis, repeatable: true, basis: "amount" });
      continue;
    }
    if (/when(?:ever)? (?:you gain|a player gains) life|each time you gain life|\bgained (?:\w+ or more )?life|life you (?:have )?gained|for each (?:1 )?life you gain|your life total|you have \w+ or more life/.test(line)) {
      add("lifegain", "payoff", { ...detail, requires: undefined, conditional: true });
    }
    if (/when(?:ever)? (?:(?:an opponent|a player) loses life|(?:one or more )?opponents lose life)/.test(line)) {
      add("lifeloss", "payoff", { ...detail, requires: undefined });
    }
    const effect = line.replace(/^(?:when(?:ever)?|each time) [^,]+,\s*/, "");
    const gain = /\b(?:you (?:may )?gain|gain|(?:target|each) player gains) (\d+|one|two|three|four|five|six|seven|eight|nine|ten|x|that much) life\b|\byou gain life equal/.exec(effect);
    if (gain && !/(?:opponents|players|they) (?:may )?gain/.test(effect)) {
      add("lifegain", "source", { ...detail, amount: quantity(gain[1]), basis: "amount",
        beneficiary: /player gains/.test(gain[0]) ? "either" : "self" });
    }
    if (/\b(?:each|target|that) (?:opponent|player) loses (?:\w+ |that much )?life\b|opponents lose (?:\w+ )?life|deals? \d+ damage to (?:each|target) opponent/.test(effect)) {
      add("lifeloss", "source", { ...detail, amount: quantity(/(?:loses?|deals?) (\w+)/.exec(line)?.[1]) });
    }
    const draw = /\bdraws? (?:an additional |(\w+|that many) )cards?\b/.exec(effect);
    if (draw) {
      const beneficiary = /(?:target|each|that) player draws|each draw/.test(effect) ? "either" :
        /opponents? (?:may )?draws?|they draw/.test(effect) ? "opponent" : "self";
      add("draw", "source", { ...detail, beneficiary, amount: quantity(draw[1]) ?? (draw[0].includes("additional") ? 1 : undefined) });
    }
    for (const hit of effect.matchAll(/\b((?:each|target|that|defending) (?:opponent|player)|you|they)?\s*\bmills? (?:(\w+|that many) )?cards?\b/g)) {
      const subject = hit[1];
      if (subject && subject !== "you") add("mill", "source", { ...detail, amount: quantity(hit[2]), beneficiary: subject === "target player" ? "either" : "opponent" });
      if (subject === "target player") add("selfMill", "source", { ...detail, conditional: true, alternative: true, amount: quantity(hit[2]) });
      if (!subject || subject === "you" || subject === "each player") add("selfMill", "source", { ...detail, amount: quantity(hit[2]) });
    }
  }
  // Legacy library-to-graveyard wording without a mill keyword.
  for (const axis of ["mill", "selfMill"] as const) {
    if (profile.sourceTags.has(axis) && !events.some(e => e.axis === axis) && !/\bwould mill\b|whenever [^,]*mills?\b/.test(text)) {
      add(axis, "source", { conditional: /\bsurveil\b/.test(text) });
    }
  }
  const fill = events.find(e => e.axis === "selfMill" && e.role === "source");
  if (fill && !events.some(e => e.axis === "graveyard" && e.role === "source")) add("graveyard", "source", { ...fill, axis: "graveyard" });
  const target = /(?:search your library for|return target|put target) (?:an? )?((?:artifact|creature|enchantment)(?: or (?:artifact|creature|enchantment))?) card with mana value (\d+) or less/.exec(text);
  const result: CardSemantics = { events, profile };
  if (target) result.access = { types: target[1].split(" or "), maxManaValue: Number(target[2]) };
  cache.set(card, result);
  return result;
}

/** Eligibility only: the required card may not yet be in the specified zone. */
export function matchesAccessTarget(candidate: CardRecord, receiver: CardRecord): boolean {
  const access = cardSemantics(receiver).access;
  if (!access || candidate.cmc > access.maxManaValue || !Number.isFinite(candidate.cmc)) return false;
  const types = (candidate.typeLine ?? "").toLowerCase().split(" // ")[0].split(" — ")[0].split(/\s+/);
  return access.types.some(t => types.includes(t));
}

/** Only a genuine triggered ability of a creature in range qualifies.
 * Unknown or variable power is not positive evidence for a power cap.
 */
function eligibleTrigger(card: CardRecord, max?: number): boolean {
  if (!/\bCreature\b/.test(card.typeLine ?? "")) return false;
  const abilities = (card.oracleText ?? "").replace(/\([^)]*\)/g, "").split("\n");
  if (!abilities.some(s => /\b(?:when(?:ever)?|at the beginning)\b[^.]*,/i.test(s) &&
    !/triggers only once|triggers? (?:no more than|only) one time/i.test(s))) return false;
  return max === undefined || (card.power != null && /^-?\d+$/.test(card.power) && Number(card.power) <= max);
}

/** Return the receiving events, never a second score or an invented source.
 * In particular a replacement effect cannot start an engine by itself.
 */
export function semanticLinks(source: CardRecord, payoff: CardRecord): SemanticEvent[] {
  const a = cardSemantics(source), b = cardSemantics(payoff);
  return b.events.filter(event => {
    if (event.role === "source") return false;
    if (event.triggerDoubler) return eligibleTrigger(source, event.maxPower);
    if (event.axis !== "lifeloss" && !axisLinks(event.axis, a.profile, b.profile)) return false;
    return a.events.some(s => {
      if (s.role !== "source" || s.axis !== event.axis) return false;
      if (s.beneficiary !== event.beneficiary && s.beneficiary !== "either" && event.beneficiary !== "either") return false;
      if (s.axis === "sacrifice" && s.basis === "count") return /sacrifice (?:a|another|any number of) (?:creature|permanent)/i.test(payoff.oracleText ?? "");
      if (s.axis === "sacrifice" && event.conditional) return false;
      if (s.axis === "tokens" && event.conditional && /sacrifice (?:a|another) creature/i.test(payoff.oracleText ?? "")) {
        return /creates? [^.\n]*creature tokens?/i.test(source.oracleText ?? "");
      }
      return true;
    });
  });
}
