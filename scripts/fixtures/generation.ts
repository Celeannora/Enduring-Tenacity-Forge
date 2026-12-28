import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ManaColor, ScryfallCard } from "../../src/lib/types";

/** Synthetic Oracle rows. No game data, network access or production card names beyond basics. */
export function generationFixture(): ScryfallCard[] {
  const rows: ScryfallCard[] = [];
  function add(color: ManaColor, name: string, overrides: Partial<ScryfallCard>) {
    const number = rows.length + 1;
    rows.push({
      id: `test-${number}`, oracle_id: `identity-${number}`, name, lang: "en", layout: "normal",
      color_identity: [color], colors: [color], type_line: "Instant", cmc: 2, mana_cost: `{1}{${color}}`,
      legalities: { standard: "legal", modern: "legal" }, games: ["arena", "paper"],
      arena_id: number, set: "tst", set_name: "Fixture", collector_number: String(number),
      released_at: "2020-01-01", prices: { usd: "0.50" }, ...overrides,
    });
  }

  const basics = { W: "Plains", U: "Island", B: "Swamp", R: "Mountain", G: "Forest" };
  for (const color of Object.keys(basics) as ManaColor[]) {
    add(color, basics[color], {
      colors: [], produced_mana: [color], type_line: `Basic Land - ${basics[color]}`, cmc: 0, mana_cost: "",
    });
    for (let i = 1; i <= 6; i++) {
      add(color, `Scout ${color}${i}`, {
        type_line: "Creature - Scout", power: "3", toughness: "2",
        oracle_text: i % 2 ? "Haste" : "When this creature enters, draw a card.",
      });
      add(color, `Answer ${color}${i}`, { oracle_text: i % 2 ? "Destroy target creature." : "Counter target spell." });
      add(color, `Insight ${color}${i}`, { oracle_text: "Draw two cards.", type_line: "Sorcery" });
    }
  }
  add("U", "Trial Mage // Trial Reflection", {
    layout: "transform", type_line: "Creature - Wizard // Creature - Spirit", oracle_text: "Flying",
  });
  add("R", "Paper Spark", { arena_id: null, games: ["paper"], oracle_text: "Draw a card." });
  add("R", "Past Spark", { legalities: { standard: "banned", modern: "legal" }, oracle_text: "Draw a card." });
  const scout = rows.find(row => row.name === "Scout R1")!;
  add("R", scout.name, { oracle_id: scout.oracle_id, arena_id: null, games: ["paper"], set: "alt" });
  return rows;
}

export async function withGenerationFixture<T>(run: (path: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "generation-"));
  try {
    const path = join(dir, "oracle.jsonl");
    await writeFile(path, generationFixture().map(row => JSON.stringify(row)).join("\n") + "\n");
    return await run(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
