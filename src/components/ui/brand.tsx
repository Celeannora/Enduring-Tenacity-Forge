import type { ManaColor } from "../../lib/types";
import { COLOR_NAMES } from "../../lib/colorNames";


const PIP_BG: Record<ManaColor | "C", string> = {
  W: "bg-mana-w", U: "bg-mana-u", B: "bg-mana-b", R: "bg-mana-r", G: "bg-mana-g", C: "bg-mana-c",
};

/** Colored identity dot. The WUBRG letter is drawn with CSS (::before) so it never
 *  changes a button's text content or accessible name. Decorative unless `label` is set. */
export function ManaPip({ color, size = 18, label }: { color: ManaColor | "C"; size?: number; label?: boolean }) {
  return (
    <span
      className={`pip-letter inline-flex shrink-0 items-center justify-center rounded-full font-bold text-on-accent ${PIP_BG[color]}`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.55) }}
      aria-hidden={label ? undefined : true}
      title={label ? (color === "C" ? "Colorless" : COLOR_NAMES[color]) : undefined}
      data-pip={color}
    />
  );
}

export function BrandMark({ size = 32 }: { size?: number }) {
  return <img src="/icons/mark-96.png" width={size} height={size} alt="" aria-hidden="true" className="rounded-lg" />;
}
