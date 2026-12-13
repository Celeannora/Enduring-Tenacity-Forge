/**
 * Build a starting deck from proven reference lists of one archetype.
 * Usage: npx tsx scripts/consensus-build.ts --ref a.txt --ref b.txt [--lock "4 Card Name"]
 *        [--name "Deck Name"] [--format standard] [--cards-jsonl oracle_cards.jsonl] [--out deck.txt]
 * The output is a candidate for `championship.ts --deck out.txt --anchor a.txt --anchor b.txt`.
 */
import { createReadStream, readFileSync, writeFileSync } from "node:fs";
import * as readline from "node:readline";
import { parseDecklistText } from "../src/lib/deckParser";
import { buildConsensusDeck, consensusCards, type ReferenceCard } from "../src/lib/generator/consensus";

const argv = process.argv.slice(2);
const refs: string[] = [];
const locks: { name: string; quantity: number }[] = [];
let name = "Consensus Deck";
let format = "standard";
let jsonl = process.env.ETF_CARDS_JSONL;
let out: string | undefined;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const v = () => argv[++i];
  if (a === "--ref") refs.push(v());
  else if (a === "--lock") {
    const m = /^(\d+)\s+(.+)$/.exec(v());
    if (m) locks.push({ quantity: Number(m[1]), name: m[2] });
  } else if (a === "--name") name = v();
  else if (a === "--format") format = v();
  else if (a === "--cards-jsonl") jsonl = v();
  else if (a === "--out") out = v();
}
if (refs.length === 0 || !jsonl) {
  console.error("Usage: consensus-build.ts --ref list.txt [--ref ...] --cards-jsonl oracle_cards.jsonl [--lock \"4 Name\"] [--name X] [--out deck.txt]");
  process.exit(2);
}

interface Info { isLand: boolean; basic: boolean; legal: boolean }
const info = new Map<string, Info>();
const rl = readline.createInterface({ input: createReadStream(jsonl) });
for await (const line of rl) {
  if (!line.trim()) continue;
  const c = JSON.parse(line) as { name: string; type_line?: string; layout?: string; legalities?: Record<string, string> };
  if (c.layout === "token" || c.layout === "art_series") continue;
  const type = (c.type_line ?? "").split(" // ")[0];
  const row: Info = { isLand: type.includes("Land"), basic: type.includes("Basic"), legal: c.legalities?.[format] === "legal" };
  for (const key of [c.name, c.name.split(" // ")[0]]) {
    const prev = info.get(key);
    if (!prev || (!prev.legal && row.legal)) info.set(key, row);
  }
}

const lists: ReferenceCard[][] = refs.map((p) =>
  parseDecklistText(readFileSync(p, "utf8")).mainboard.map((r) => {
    const i = info.get(r.cardName) ?? info.get(r.cardName.split(" // ")[0]);
    return { name: r.cardName, quantity: r.quantity, isLand: i?.isLand ?? false, unlimited: i?.basic ?? false };
  }),
);
const dropped = consensusCards(lists).filter((c) => !info.get(c.name)?.legal).map((c) => c.name);
const deck = buildConsensusDeck(lists, {
  locked: locks.map((l) => ({ ...l, isLand: info.get(l.name)?.isLand })),
  isAllowed: (n) => info.get(n)?.legal === true,
});
const text = ["About", `Name ${name}`, "", "Deck", ...deck.map((c) => `${c.quantity} ${c.name}`)].join("\n") + "\n";
if (out) writeFileSync(out, text, "utf8");
console.log(text);
if (dropped.length) console.error(`Not ${format}-legal, left out: ${dropped.join(", ")}`);
