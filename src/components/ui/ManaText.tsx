import type { ManaColor } from "../../lib/types";
import { COLOR_NAMES } from "../../lib/colorNames";
import { ManaPip } from "./brand";

const SYMBOL = /(\{[^{}]+\})/g;

function symbolName(code: string): string {
  if (code in COLOR_NAMES) return COLOR_NAMES[code as ManaColor];
  if (code === "C") return "Colorless";
  if (code === "T") return "Tap";
  if (code === "Q") return "Untap";
  return code;
}

function Symbol({ code, size }: { code: string; size: number }) {
  if (code === "C" || code in COLOR_NAMES) {
    return <span className="mx-px inline-block align-[-0.2em]"><ManaPip color={code as ManaColor | "C"} size={size} label /></span>;
  }
  return (
    <span
      role="img"
      aria-label={symbolName(code)}
      title={symbolName(code)}
      style={{ height: size, minWidth: size, fontSize: Math.round(size * 0.65) }}
      className="mx-px inline-flex items-center justify-center rounded-full bg-mana-c px-0.5 align-[-0.2em] font-bold leading-none text-on-accent"
    >
      {code === "T" ? "↷" : code === "Q" ? "↶" : code}
    </span>
  );
}

/** Renders card text or a mana cost, replacing codes like {G} and {T} with symbols. */
export function ManaText({ text, size = 16 }: { text: string; size?: number }) {
  return (
    <>
      {text.split(SYMBOL).map((part, i) =>
        i % 2 === 1 ? <Symbol key={i} code={part.slice(1, -1)} size={size} /> : part
      )}
    </>
  );
}
