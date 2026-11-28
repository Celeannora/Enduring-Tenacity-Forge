/**
 * Print the Scryfall → Forge edition override table used by
 * src/lib/engine/identity.ts, derived from a Forge checkout.
 *
 * Usage: npm run engine:forge-editions -- /path/to/forge
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildForgeEditionMap, parseForgeEditionHeader, type ForgeEditionHeader } from "../src/lib/engine/forgeEditions";

const root = process.argv[2];
if (!root) {
  console.error("Usage: npm run engine:forge-editions -- <path to Card-Forge/forge checkout>");
  process.exit(2);
}
const dir = join(root, "forge-gui", "res", "editions");
const headers: ForgeEditionHeader[] = [];
for (const file of readdirSync(dir).filter((f) => f.endsWith(".txt")).sort()) {
  const h = parseForgeEditionHeader(file, readFileSync(join(dir, file), "utf8"));
  if (h) headers.push(h);
}
const map = buildForgeEditionMap(headers);
console.log(JSON.stringify(map, null, 2));
console.error(
  `${map.total} editions; ${Object.keys(map.overrides).length} overrides, ` +
    `${Object.keys(map.ambiguous).length} ambiguous, ${map.missingScryfallCode.length} without ScryfallCode.`,
);
