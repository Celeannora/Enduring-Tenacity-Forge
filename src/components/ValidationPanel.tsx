import { useDeckStore } from "../store/deckStore";
import { getFormatRules } from "../lib/formats";

/**
 * Full violation list rendered in the right panel's Validate tab.
 * Also shows mainCount / sideCount readout.
 */
export function ValidationPanel() {
  const { legal, mainCount, sideCount, violations } = useDeckStore(s => s.validation);
  const rules = getFormatRules(useDeckStore(s => s.format));
  const minMain = rules.minMainboardSize;
  const sideMax = rules.sideboardSize ?? 0;

  return (
    <div className="space-y-3 text-sm">
      {/* Counts */}
      <div className="flex items-center gap-4 text-ink-muted">
        <span>
          Mainboard{" "}
          <strong className={mainCount < minMain ? "text-danger-ink" : mainCount > rules.maxMainboardSize ? "text-ember-ink" : "text-flame-light"}>
            {mainCount}
          </strong>
          {" "}/ {minMain}
        </span>
        <span>
          Sideboard{" "}
          <strong
            className={
              sideCount <= sideMax
                ? "text-flame-light"
                : "text-danger-ink"
            }
          >
            {sideCount}
          </strong>
          {" "}/ {sideMax}
        </span>
      </div>

      {/* Overall status */}
      {legal ? (
        <p className="rounded-lg border border-flame-deep bg-flame-deep/30 px-3 py-2 text-flame-light">
          Deck is legal
        </p>
      ) : (
        <div className="space-y-2">
          {violations.map((v, i) => (
            <div
              key={i}
              className="rounded-lg border border-danger/50 bg-danger/15 px-3 py-2 text-danger-ink"
            >
              <span className="mr-2 font-mono text-xs text-danger-ink">[{v.rule}]</span>
              {v.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
