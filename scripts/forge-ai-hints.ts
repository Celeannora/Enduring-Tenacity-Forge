/**
 * Add the AI markers Forge needs to play give-away (donation) cards.
 *
 * Reads <forge folder>/res/cardsfolder/cardsfolder.zip, patches every script
 * that is missing a marker (see src/lib/engine/forgeAiHints.ts), and writes the
 * zip back. The untouched original is kept next to it as cardsfolder.zip.orig
 * and is always the input, so running this twice gives the same result.
 * Restart the Forge bridge afterwards.
 *
 * Usage: npm run engine:forge-ai-hints -- <forge folder> [--dry-run] [--restore]
 */

import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { addForgeAiHints } from "../src/lib/engine/forgeAiHints";

const args = process.argv.slice(2);
const root = args.find((a) => !a.startsWith("--"));
const dryRun = args.includes("--dry-run");
const restore = args.includes("--restore");
if (!root) {
  console.error("Usage: npm run engine:forge-ai-hints -- <forge folder> [--dry-run] [--restore]");
  process.exit(2);
}

const zipPath = join(root, "res", "cardsfolder", "cardsfolder.zip");
const origPath = `${zipPath}.orig`;
if (!existsSync(zipPath)) {
  console.error(`Not found: ${zipPath}`);
  process.exit(2);
}
// A backup left by an interrupted run may be truncated, so never trust it blindly:
// only use it when it actually unzips, otherwise fall back to the live zip.
const readZip = (path: string) => {
  try { return unzipSync(new Uint8Array(readFileSync(path))); } catch { return null; }
};
if (restore) {
  if (existsSync(origPath) && readZip(origPath)) copyFileSync(origPath, zipPath);
  console.log(existsSync(origPath) && readZip(origPath) ? "Restored the original card scripts." : "Nothing to restore.");
  process.exit(0);
}

const fromOrig = existsSync(origPath) ? readZip(origPath) : null;
const entries = fromOrig ?? readZip(zipPath);
if (!entries) {
  console.error(`Unreadable card scripts: neither ${zipPath} nor ${origPath} is a valid zip. Reinstall Forge.`);
  process.exit(1);
}
const counts = new Map<string, number>();
const changed: string[] = [];
for (const [name, bytes] of Object.entries(entries)) {
  if (!name.endsWith(".txt")) continue;
  const result = addForgeAiHints(strFromU8(bytes));
  if (result.hints.length === 0) continue;
  entries[name] = strToU8(result.text);
  changed.push(`${name}: ${result.hints.join(", ")}`);
  for (const hint of result.hints) {
    const kind = hint.split(":")[0];
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
}

for (const line of changed) console.log(line);
console.log(
  `${changed.length} scripts patched (` +
    [...counts.entries()].map(([k, n]) => `${k} ${n}`).join(", ") +
    `)${dryRun ? ", dry run: nothing written" : ""}.`,
);
if (!dryRun) {
  if (!fromOrig) {
    // Save the pristine zip first, atomically, so an interrupted run cannot
    // leave a half-written backup that poisons every later run.
    const tmp = `${origPath}.tmp`;
    copyFileSync(zipPath, tmp);
    renameSync(tmp, origPath);
  }
  writeFileSync(zipPath, zipSync(entries, { level: 6 }));
}
