/**
 * combos.ts — CLI for the combo search function.
 *
 * Finds every combo contained in a decklist, or among a set of named cards,
 * using Commander Spellbook plus local Oracle-text detection.
 *
 * Usage (from the repository root):
 *   npx tsx scripts/combos.ts --deck mydeck.txt
 *   npx tsx scripts/combos.ts --card "Enduring Tenacity" --card "Bloodthirsty Conqueror"
 *   npx tsx scripts/combos.ts --deck mydeck.txt --offline --json
 *
 * Flags:
 *   --deck <path>        Decklist to scan (Arena, MTGO or plain "N Card" lines).
 *   --card <name>        Repeatable. Cards to scan as a set, one copy each.
 *   --format <id>        Constructed format, default standard.
 *   --cards-jsonl <path> Scryfall Oracle bulk file used to resolve cards.
 *   --offline            Skip the network; heuristic detection only.
 *   --json               Machine-readable output.
 *   --limit <n>          Maximum combos to print, default 50.
 */

import fs from "node:fs";
import readline from "node:readline";
import type { CardRecord, ScryfallCard } from "../src/lib/types";
import type { DeckEntry } from "../src/lib/legality";
import type { ConstructedFormat } from "../src/lib/formats";
import { getFormatRules } from "../src/lib/formats";
import { toCardRecord } from "../src/lib/scryfall";
import { searchCombos, type ComboResult } from "../src/lib/combos/comboSearch";

const DEFAULT_CARDS_JSONL = "/home/user/workspace/etf_runtime/downloads/oracle_cards.jsonl";

interface Args {
  deck?: string;
  cards: string[];
  format: ConstructedFormat;
  cardsJsonl: string;
  offline: boolean;
  json: boolean;
  limit: number;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    cards: [],
    format: "standard",
    cardsJsonl: DEFAULT_CARDS_JSONL,
    offline: false,
    json: false,
    limit: 50,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${flag} requires a value`);
      return value;
    };
    switch (flag) {
      case "--deck": args.deck = next(); break;
      case "--card": args.cards.push(next()); break;
      case "--format": args.format = next() as ConstructedFormat; break;
      case "--cards-jsonl": args.cardsJsonl = next(); break;
      case "--offline": args.offline = true; break;
      case "--json": args.json = true; break;
      case "--limit": args.limit = Number(next()); break;
      default: throw new Error(`Unknown flag: ${flag}`);
    }
  }
  return args;
}

async function loadPool(path: string, format: ConstructedFormat): Promise<CardRecord[]> {
  const legalityKey = getFormatRules(format).scryfallLegalityKey;
  const pool: CardRecord[] = [];
  const rl = readline.createInterface({ input: fs.createReadStream(path), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const raw = JSON.parse(line) as ScryfallCard;
    if (raw.legalities?.[legalityKey as keyof typeof raw.legalities] !== "legal") continue;
    pool.push(toCardRecord(raw, new Date().toISOString()));
  }
  return pool;
}

/** Strip " (SET) 123" and leading quantity, and skip Arena header lines. */
function parseDeckLines(text: string): Array<{ quantity: number; name: string }> {
  const out: Array<{ quantity: number; name: string }> = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || /^(about|deck|sideboard|commander)$/i.test(line) || /^name\s/i.test(line)) continue;
    const match = /^(\d+)\s+(.+?)(?:\s+\([A-Za-z0-9]+\)\s+\d+)?$/.exec(line);
    if (!match) continue;
    out.push({ quantity: Number(match[1]), name: match[2].trim() });
  }
  return out;
}

function nameKeys(name: string): string[] {
  const full = name.toLocaleLowerCase();
  const front = full.split(" // ")[0];
  return front === full ? [full] : [full, front];
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.deck && args.cards.length === 0) {
    throw new Error("Provide --deck <path> or at least one --card <name>.");
  }
  const pool = await loadPool(args.cardsJsonl, args.format);
  const byName = new Map<string, CardRecord>();
  for (const card of pool) {
    for (const key of nameKeys(card.name)) if (!byName.has(key)) byName.set(key, card);
  }

  const entries: DeckEntry[] = [];
  const unresolved: string[] = [];
  const push = (name: string, quantity: number) => {
    const card = nameKeys(name).map((key) => byName.get(key)).find(Boolean);
    if (!card) {
      unresolved.push(name);
      return;
    }
    entries.push({ card, quantity, board: "main" });
  };

  if (args.deck) {
    const source = fs.readFileSync(args.deck, "utf8");
    for (const line of parseDeckLines(source)) push(line.name, line.quantity);
  }
  for (const name of args.cards) push(name, 1);

  const report = await searchCombos(entries, {
    format: args.format,
    allowNetwork: !args.offline,
    limit: args.limit,
  });

  if (args.json) {
    process.stdout.write(`${JSON.stringify({ ...report, unresolved }, null, 2)}\n`);
    return;
  }

  const lines: string[] = [];
  lines.push(`Format: ${getFormatRules(args.format).label}`);
  lines.push(`Cards scanned: ${entries.length} distinct, ${entries.reduce((sum, e) => sum + e.quantity, 0)} copies`);
  lines.push(`Source status: ${report.status}`);
  for (const warning of report.warnings) lines.push(`Warning: ${warning}`);
  if (unresolved.length > 0) lines.push(`Unresolved (skipped): ${unresolved.join(", ")}`);
  lines.push("");
  if (report.combos.length === 0) {
    lines.push("No combos found.");
  } else {
    report.combos.forEach((combo, index) => {
      lines.push(`${index + 1}. ${describeCombo(combo)}`);
    });
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

function describeCombo(combo: ComboResult): string {
  const pieces = combo.pieces
    .map((piece) => `${piece.required}x ${piece.name}${piece.present >= piece.required ? "" : ` (have ${piece.present})`}`)
    .join(" + ");
  const flags = [
    `${combo.cardCount}-card`,
    combo.confidence,
    combo.complete ? "complete" : `missing ${combo.missing.join(", ")}`,
  ].join(", ");
  const produces = combo.produces.length > 0 ? ` Produces: ${combo.produces.join(", ")}.` : "";
  return `${pieces} [${flags}] ${combo.description}${produces}`;
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
