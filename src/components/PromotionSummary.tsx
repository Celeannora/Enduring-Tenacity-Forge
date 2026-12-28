import type { PromotionDecision } from "../lib/autoloop/promotion";

const pct = (rate: number | null) => rate === null ? "n/a" : `${(rate * 100).toFixed(1)}%`;
const points = (value: number) => `${value > 0 ? "+" : ""}${(value * 100).toFixed(1)}`;

/** Only the independent whole-list challenge can establish a verified improvement. */
export function PromotionSummary({ decision }: { decision: PromotionDecision }) {
  const { status, reason, base, variant, diff, ci95, low } = decision;
  return (
    <div className="space-y-1 text-ink">
      <p>
        <strong>{status === "promoted" ? "Verified improvement in Forge." :
          status === "rejected" ? "Final challenge failed." : "Final challenge inconclusive."}</strong>{" "}
        {reason}
      </p>
      <p>
        Fresh meta-weighted results: original {pct(base.rate)} ({base.wins}-{base.losses}),
        finalist {pct(variant.rate)} ({variant.wins}-{variant.losses}).
      </p>
      {diff !== null && ci95 && low !== null && (
        <p className="text-xs text-ink-muted">
          Gain: {points(diff)} percentage points (approximate 95% interval: {points(ci95[0])} to {points(ci95[1])}).
          {" "}One-sided 95% lower bound: {points(low)} points. This tests the whole list, not individual swaps.
        </p>
      )}
    </div>
  );
}
