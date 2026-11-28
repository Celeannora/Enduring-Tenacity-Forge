import type { DeckScenarioCoverage } from "../lib/generator/types";

interface Props {
  coverage: DeckScenarioCoverage;
}

/** Color-code a 0–100 value: red < 45, yellow 45–65, green >= 65. */
function textColor(value: number): string {
  if (value >= 65) return "text-flame-light";
  if (value >= 45) return "text-ember-ink";
  return "text-danger-ink";
}

export function ScenarioCoveragePanel({ coverage }: Props) {
  return (
    <div className="rounded-md border border-line-strong bg-surface-1/60 p-2 text-xs space-y-2" data-testid="panel-scenario-coverage">
      <div className="flex items-center justify-between">
        <span className="font-semibold uppercase tracking-wide text-ink">Scenario coverage</span>
        <span className={`text-sm font-bold tabular-nums ${textColor(coverage.consistencyScore)}`}>
          {coverage.consistencyScore}
          <span className="text-xs text-ink-subtle">/100</span>
        </span>
      </div>

      <p className="text-ink-muted" data-testid="text-scenario-coverage-summary">
        {coverage.coveredCount}/{coverage.totalScenarios} opponent scenarios covered
      </p>

      <div className="space-y-1">
        {coverage.scenarios.map((scenario) => (
          <div key={scenario.scenarioId} className="rounded border border-line bg-abyss/30 px-2 py-1">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
              <span className="font-medium text-ink">{scenario.scenarioName}</span>
              <span
                className={[
                  "rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide",
                  scenario.covered
                    ? "bg-flame-deep/30 text-flame-light"
                    : "bg-danger/15 text-danger-ink",
                ].join(" ")}
              >
                {scenario.covered ? "✓ Covered" : "⚠ Gap"}
              </span>
              {scenario.sourceArchetypeNames.length > 0 && (
                <span className="text-[11px] text-ink-subtle">
                  vs {scenario.sourceArchetypeNames.join(", ")}
                </span>
              )}
            </div>
            {scenario.covered && scenario.answeringCards.length > 0 && (
              <p className="mt-0.5 text-[11px] text-ink-subtle">
                Answered by: {scenario.answeringCards.slice(0, 3).join(", ")}
              </p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
