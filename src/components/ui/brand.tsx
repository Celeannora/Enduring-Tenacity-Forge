import type { ReactNode } from "react";
import type { ManaColor } from "../../lib/types";
import { COLOR_NAMES } from "../../lib/colorNames";

const PIP_FILL: Record<ManaColor | "C", string> = {
  W: "fill-mana-w", U: "fill-mana-u", B: "fill-mana-b", R: "fill-mana-r", G: "fill-mana-g", C: "fill-mana-c",
};

/** Simplified mana symbols, drawn as line icons in a 24×24 viewBox. */
const SYMBOLS: Record<ManaColor | "C", ReactNode> = {
  // Sun: central disc with eight rays.
  W: (
    <>
      <circle cx="12" cy="12" r="4.4" />
      <path d="M12 3v3.4M12 17.6V21M3 12h3.4M17.6 12H21M5.6 5.6l2.4 2.4M16 16l2.4 2.4M18.4 5.6L16 8M8 16l-2.4 2.4" />
    </>
  ),
  // Water droplet.
  U: <path d="M12 3.2C12 3.2 6.4 10.1 6.4 14.4a5.6 5.6 0 0 0 11.2 0C17.6 10.1 12 3.2 12 3.2Z" />,
  // Skull: cranium, jaw, eyes.
  B: (
    <>
      <path d="M7.2 9.2a4.8 4.8 0 0 1 9.6 0V13h-1.3v3.6h-3.3v-2.2h-2.4v2.2H6.5V13H7.2Z" />
      <circle cx="9.6" cy="11" r="1.35" className="fill-on-accent stroke-none" />
      <circle cx="14.4" cy="11" r="1.35" className="fill-on-accent stroke-none" />
    </>
  ),
  // Flame.
  R: <path d="M12 3.2c0 0-5 6-5 10.4a5 5 0 0 0 10 0c0-2-1.1-3.5-2.1-4.7.2 1.8-.7 3-1.9 3.5 1-2-.3-5.5-1-9.2Z" />,
  // Pine tree.
  G: (
    <>
      <path d="M12 3.2 15.9 8.6h-2.4l3.6 4.2h-2.9l4 4.6H5.8l4-4.6h-2.9l3.6-4.2H8.1Z" />
      <path d="M12 17.4v3.4" />
    </>
  ),
  // Colorless diamond.
  C: (
    <>
      <path d="M12 3.6 20.4 12 12 20.4 3.6 12Z" />
      <path d="M12 8.6 15.4 12 12 15.4 8.6 12Z" />
    </>
  ),
};

/** Mana symbol badge. Decorative unless `label` is set. */
export function ManaPip({ color, size = 18, label }: { color: ManaColor | "C"; size?: number; label?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className="shrink-0"
      aria-hidden={label ? undefined : true}
      data-pip={color}
    >
      {label && <title>{color === "C" ? "Colorless" : COLOR_NAMES[color]}</title>}
      <circle cx="12" cy="12" r="11" className={`${PIP_FILL[color]} stroke-black/15`} strokeWidth="1" />
      <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="text-on-accent">
        {SYMBOLS[color]}
      </g>
    </svg>
  );
}

export function BrandMark({ size = 32 }: { size?: number }) {
  return <img src="/icons/mark-96.png" width={size} height={size} alt="" aria-hidden="true" className="rounded-lg" />;
}
