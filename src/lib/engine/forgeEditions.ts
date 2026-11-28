/**
 * engine/forgeEditions.ts — Derive the Scryfall → Forge edition override table
 * from Forge edition files (forge-gui/res/editions/*.txt). Pure; the CLI
 * wrapper is scripts/buildForgeEditionMap.ts.
 */

export interface ForgeEditionHeader {
  file: string;
  code: string;
  scryfallCode: string;
}

/** Read Code= and ScryfallCode= from an edition file's [metadata] section. */
export function parseForgeEditionHeader(file: string, text: string): ForgeEditionHeader | null {
  let inMeta = false;
  let code = "";
  let scryfallCode = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const header = /^\[(.+)\]$/.exec(line);
    if (header) {
      if (inMeta) break;
      inMeta = header[1].toLowerCase() === "metadata";
      continue;
    }
    if (!inMeta) continue;
    const m = /^([A-Za-z0-9]+)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    if (m[1] === "Code") code = m[2].trim();
    else if (m[1] === "ScryfallCode") scryfallCode = m[2].trim();
  }
  return code ? { file, code, scryfallCode } : null;
}

export interface ForgeEditionMap {
  /** Scryfall code (lower) → Forge code, only where they differ. */
  overrides: Record<string, string>;
  /** Scryfall codes claimed by several Forge editions with no exact match. */
  ambiguous: Record<string, string[]>;
  /** Forge editions without a ScryfallCode. */
  missingScryfallCode: string[];
  total: number;
}

export function buildForgeEditionMap(headers: readonly ForgeEditionHeader[]): ForgeEditionMap {
  const byScry = new Map<string, Set<string>>();
  const missing: string[] = [];
  for (const h of headers) {
    if (!h.scryfallCode) {
      missing.push(h.code);
      continue;
    }
    const key = h.scryfallCode.toLowerCase();
    if (!byScry.has(key)) byScry.set(key, new Set());
    byScry.get(key)!.add(h.code);
  }
  const overrides: Record<string, string> = {};
  const ambiguous: Record<string, string[]> = {};
  for (const [scry, codes] of [...byScry.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const list = [...codes].sort();
    // An edition whose Forge code equals the Scryfall code wins outright.
    if (list.some((c) => c.toLowerCase() === scry)) continue;
    if (list.length === 1) overrides[scry] = list[0];
    else ambiguous[scry] = list;
  }
  return { overrides, ambiguous, missingScryfallCode: missing.sort(), total: headers.length };
}
