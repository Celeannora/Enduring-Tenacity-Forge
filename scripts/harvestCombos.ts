/**
 * harvestCombos.ts — build the bundled combo snapshot from Commander Spellbook's
 * published bulk export.
 *
 * The project does not query the combo API at generation time. Instead this
 * script reads the official bulk document once, keeps only the variants legal in
 * one format, and writes a compact snapshot into src/data. Generation then reads
 * that file synchronously and offline.
 *
 * Source: https://json.commanderspellbook.com/variants.json.gz
 * (Commander Spellbook asks integrators to use the bulk export rather than
 * paginating the API; see https://backend.commanderspellbook.com/schema/.)
 *
 * The decompressed document is roughly 770 MB, which exceeds Node's maximum
 * string length, so it is parsed as a stream. Only top-level objects inside the
 * `variants` array are materialised, one at a time.
 *
 * Usage (from the repository root):
 *   npx tsx scripts/harvestCombos.ts
 *   npx tsx scripts/harvestCombos.ts --format commander
 *   npx tsx scripts/harvestCombos.ts --input /tmp/variants.json.gz
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";

const DEFAULT_SOURCE = "https://json.commanderspellbook.com/variants.json.gz";
const DEFAULT_FORMAT = "standard";

interface Args {
  format: string;
  source: string;
  input?: string;
  out?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { format: DEFAULT_FORMAT, source: DEFAULT_SOURCE };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${flag} requires a value`);
      return value;
    };
    switch (flag) {
      case "--format": args.format = next(); break;
      case "--source": args.source = next(); break;
      case "--input": args.input = next(); break;
      case "--out": args.out = next(); break;
      default: throw new Error(`Unknown flag: ${flag}`);
    }
  }
  return args;
}

interface RawCard {
  name?: unknown;
  oracleId?: unknown;
}

interface RawUse {
  card?: RawCard;
  quantity?: unknown;
}

interface RawVariant {
  id?: unknown;
  status?: unknown;
  uses?: unknown;
  description?: unknown;
  easyPrerequisites?: unknown;
  notablePrerequisites?: unknown;
  produces?: unknown;
  legalities?: unknown;
}

/** Compact on-disk shape. Kept small; the loader expands it at runtime. */
interface SnapshotVariant {
  id: string;
  uses: Array<[oracleId: string, name: string, quantity: number]>;
  description: string;
  produces: string[];
  prerequisites?: string;
}

/**
 * Yield every top-level JSON value inside the array that follows the first
 * `"variants"` key. Strings, escapes and nested containers are handled so a
 * brace inside a card name cannot end an object early.
 */
async function* streamVariants(stream: Readable): AsyncGenerator<string> {
  const decoder = new StringDecoder("utf8");
  let buffer = "";
  let started = false;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let current = "";

  for await (const chunk of stream) {
    buffer += decoder.write(chunk as Buffer);
    let index = 0;

    if (!started) {
      const key = buffer.indexOf('"variants"');
      if (key === -1) {
        // Keep a small tail in case the key straddles a chunk boundary.
        buffer = buffer.slice(-32);
        continue;
      }
      const open = buffer.indexOf("[", key);
      if (open === -1) continue;
      index = open + 1;
      buffer = buffer.slice(index);
      started = true;
      index = 0;
    }

    for (; index < buffer.length; index++) {
      const char = buffer[index];
      if (inString) {
        current += char;
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') {
        inString = true;
        current += char;
        continue;
      }
      if (depth === 0) {
        if (char === "]") return;
        if (char === "{") {
          depth = 1;
          current = "{";
        }
        continue;
      }
      current += char;
      if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) {
          yield current;
          current = "";
        }
      }
    }
    buffer = "";
  }
}

function project(raw: RawVariant, format: string): SnapshotVariant | null {
  if (typeof raw.id !== "string") return null;
  // Spellbook marks some entries as not-OK (draft/broken variants); skip them.
  if (typeof raw.status === "string" && raw.status !== "OK") return null;
  const legalities = raw.legalities;
  if (!legalities || typeof legalities !== "object") return null;
  if ((legalities as Record<string, unknown>)[format] !== true) return null;
  if (!Array.isArray(raw.uses) || raw.uses.length < 2) return null;

  const uses: SnapshotVariant["uses"] = [];
  for (const use of raw.uses as RawUse[]) {
    const card = use?.card;
    const oracleId = card?.oracleId;
    const name = card?.name;
    const quantity = use?.quantity ?? 1;
    if (typeof oracleId !== "string" || typeof name !== "string") return null;
    if (!Number.isSafeInteger(quantity as number) || (quantity as number) < 1) return null;
    uses.push([oracleId, name, quantity as number]);
  }

  const produces = Array.isArray(raw.produces)
    ? (raw.produces as Array<{ feature?: { name?: unknown } }>)
        .map((entry) => entry?.feature?.name)
        .filter((name): name is string => typeof name === "string" && name.trim().length > 0)
    : [];

  const prerequisites = [raw.easyPrerequisites, raw.notablePrerequisites]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join(" ")
    .trim();

  return {
    id: raw.id,
    uses,
    description: typeof raw.description === "string" ? raw.description.trim().slice(0, 400) : "",
    produces,
    ...(prerequisites ? { prerequisites: prerequisites.slice(0, 300) } : {}),
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const outPath = args.out ?? path.join("src", "data", `comboSnapshot.${args.format}.json`);
  const input = args.input
    ? fs.createReadStream(args.input).pipe(zlib.createGunzip())
    : Readable.fromWeb(
        (await (await fetch(args.source, { headers: { "User-Agent": "Enduring-Tenacity-Forge" } })).body!) as never,
      ).pipe(zlib.createGunzip());

  const variants: SnapshotVariant[] = [];
  let scanned = 0;
  for await (const text of streamVariants(input)) {
    scanned += 1;
    let raw: RawVariant;
    try {
      raw = JSON.parse(text) as RawVariant;
    } catch {
      continue;
    }
    const projected = project(raw, args.format);
    if (projected) variants.push(projected);
  }

  variants.sort((a, b) => a.id.localeCompare(b.id));
  const payload = {
    source: DEFAULT_SOURCE,
    format: args.format,
    harvestedAt: new Date().toISOString(),
    variantCount: variants.length,
    scannedCount: scanned,
    variants,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(payload)}\n`);
  const bytes = fs.statSync(outPath).size;
  console.error(
    `Scanned ${scanned} variants, kept ${variants.length} legal in ${args.format}, wrote ${outPath} (${(bytes / 1024).toFixed(0)} KB)`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
