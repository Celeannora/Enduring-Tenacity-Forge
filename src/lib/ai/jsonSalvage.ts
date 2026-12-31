function matchTopLevelString(text: string, key: string): string | undefined {
  const re = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, "i");
  const match = re.exec(text);
  return match ? match[1].replace(/\\"/g, '"').replace(/\\n/g, " ") : undefined;
}

/** Best-effort recovery of a truncated/malformed deck JSON response. */
export function salvageDeckJSON(text: string): {
  main: { name: string; qty: number; reason?: string }[];
  side: { name: string; qty: number; reason?: string }[];
  summary?: string;
  game_plan?: string;
} {
  const summary = matchTopLevelString(text, "summary");
  const game_plan = matchTopLevelString(text, "game_plan");

  const findSection = (key: string): string => {
    const re = new RegExp(`"${key}"\\s*:\\s*\\[`, "i");
    const match = re.exec(text);
    if (!match) return "";
    const start = match.index + match[0].length;
    let depth = 1;
    let i = start;
    let inStr = false;
    let escaped = false;
    for (; i < text.length; i++) {
      const char = text[i];
      if (inStr) {
        if (escaped) escaped = false;
        else if (char === String.fromCharCode(92)) escaped = true;
        else if (char === '"') inStr = false;
        continue;
      }
      if (char === '"') { inStr = true; continue; }
      if (char === "[") depth++;
      else if (char === "]") { depth--; if (depth === 0) break; }
    }
    return text.slice(start, i);
  };

  const parseEntries = (section: string): { name: string; qty: number; reason?: string }[] => {
    const out: { name: string; qty: number; reason?: string }[] = [];
    // Tolerate one nested object level (for optional metadata in card entries).
    const objectPattern = /\{(?:[^{}]|\{[^{}]*\})*\}/g;
    let match: RegExpExecArray | null;
    while ((match = objectPattern.exec(section)) !== null) {
      const object = match[0];
      const nameMatch = /"name"\s*:\s*"((?:[^"\\]|\\.)*)"/i.exec(object);
      const quantityMatch = /"(?:qty|quantity)"\s*:\s*(\d+)/i.exec(object);
      const reasonMatch = /"reason"\s*:\s*"((?:[^"\\]|\\.)*)"/i.exec(object);
      if (nameMatch && quantityMatch) {
        out.push({
          name: nameMatch[1].replace(/\\"/g, '"'),
          qty: Number(quantityMatch[1]),
          reason: reasonMatch ? reasonMatch[1].replace(/\\"/g, '"') : undefined,
        });
      }
    }
    return out;
  };

  const mainSection = findSection("main") || findSection("mainboard");
  const sideSection = findSection("side") || findSection("sideboard");
  return {
    main: parseEntries(mainSection),
    side: parseEntries(sideSection),
    summary,
    game_plan,
  };
}
