import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function base({ size = 16, ...rest }: IconProps) {
  return {
    width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const,
    "aria-hidden": true, focusable: false, ...rest,
  };
}

export const IconSparkle = (p: IconProps) => <svg {...base(p)}><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6.3 6.3l2.2 2.2M15.5 15.5l2.2 2.2M6.3 17.7l2.2-2.2M15.5 8.5l2.2-2.2" /></svg>;
export const IconRainbowFish = (p: IconProps) => <svg {...base(p)}><path d="M7 4.5a8 8 0 0 1 10 1M8.7 6.5a5.5 5.5 0 0 1 6.6.5M4.2 12c2-2.7 4.7-4.1 8-4.1s5.7 1.4 7.6 4.1c-1.9 2.7-4.3 4.1-7.6 4.1S6.2 14.7 4.2 12Z" /><path d="m4.4 12-2.5-3v6zM10 8.3l1.5-2 1.6 2M10 15.7l1.5 2 1.6-2M16.2 10.6h.01" /><circle cx="16.2" cy="10.6" r=".55" fill="currentColor" /></svg>;
export const IconDeck = (p: IconProps) => <svg {...base(p)}><rect x="6" y="4" width="12" height="16" rx="2" /><path d="M3 7v11a2 2 0 0 0 2 2M21 7v11a2 2 0 0 1-2 2" /></svg>;
export const IconSearch = (p: IconProps) => <svg {...base(p)}><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></svg>;
export const IconPulse = (p: IconProps) => <svg {...base(p)}><path d="M3 12h4l2.5-6 5 12 2.5-6h4" /></svg>;
export const IconFlask = (p: IconProps) => <svg {...base(p)}><path d="M9 3h6M10 3v6L4.5 18.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3" /><path d="M7.5 15h9" /></svg>;
export const IconFolder = (p: IconProps) => <svg {...base(p)}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>;
export const IconHome = (p: IconProps) => <svg {...base(p)}><path d="M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z" /></svg>;
export const IconPlus = (p: IconProps) => <svg {...base(p)}><path d="M12 5v14M5 12h14" /></svg>;
export const IconMinus = (p: IconProps) => <svg {...base(p)}><path d="M5 12h14" /></svg>;
export const IconMore = (p: IconProps) => <svg {...base(p)}><circle cx="5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="19" cy="12" r="1.2" /></svg>;
export const IconChevron = (p: IconProps) => <svg {...base(p)}><path d="m9 6 6 6-6 6" /></svg>;
export const IconArrowRight = (p: IconProps) => <svg {...base(p)}><path d="M5 12h14M13 6l6 6-6 6" /></svg>;
export const IconCheck = (p: IconProps) => <svg {...base(p)}><path d="m5 12.5 4.5 4.5L19 7" /></svg>;
export const IconAlert = (p: IconProps) => <svg {...base(p)}><path d="M12 4 2.8 19.5h18.4z" /><path d="M12 10v4M12 17h.01" /></svg>;
export const IconClose = (p: IconProps) => <svg {...base(p)}><path d="M18 6 6 18M6 6l12 12" /></svg>;
export const IconPin = (p: IconProps) => <svg {...base(p)}><path d="M9 4h6l-1 5 3 3v2H7v-2l3-3zM12 14v6" /></svg>;
export const IconLock = (p: IconProps) => <svg {...base(p)}><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>;
export const IconDownload = (p: IconProps) => <svg {...base(p)}><path d="M12 4v11M7 10l5 5 5-5M4 20h16" /></svg>;
export const IconHelp = (p: IconProps) => <svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="M9.6 9.3a2.5 2.5 0 0 1 4.8 1c0 1.7-2.4 2-2.4 3.7M12 17h.01" /></svg>;
export const IconLog = (p: IconProps) => <svg {...base(p)}><path d="M8 6h12M8 12h12M8 18h12" /><path d="M4 6h.01M4 12h.01M4 18h.01" /></svg>;
export const IconGear = (p: IconProps) => <svg {...base(p)}><circle cx="12" cy="12" r="3.2" /><path d="M12 2.8v2.6M12 18.6v2.6M2.8 12h2.6M18.6 12h2.6M5.5 5.5l1.8 1.8M16.7 16.7l1.8 1.8M18.5 5.5l-1.8 1.8M7.3 16.7l-1.8 1.8" /></svg>;
