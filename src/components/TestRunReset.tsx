import { useState } from "react";
import { useTestStore } from "../store/testStore";

/** Clears the run on screen. Saved history, card evidence, setup and decks are kept. */
export function TestRunReset() {
  const busy = useTestStore((s) => s.running || s.abort !== null);
  const hasData = useTestStore((s) => s.hasRunData || s.results.length > 0 || s.tested !== null || s.trial !== null || s.error !== null);
  const resetRun = useTestStore((s) => s.resetRun);
  const [asking, setAsking] = useState(false);

  if (asking && hasData && !busy) {
    return (
      <div role="group" aria-label="Reset current run" className="flex flex-wrap items-center gap-2 rounded-lg border border-line-strong bg-surface-2 px-3 py-1.5 text-sm text-ink">
        <span>Clear this run&apos;s results? Your deck, test setup and saved history stay.</span>
        <button type="button" className="btn-danger" onClick={() => { resetRun(); setAsking(false); }}>Clear results</button>
        <button type="button" className="btn-secondary" autoFocus onClick={() => setAsking(false)}>Keep</button>
      </div>
    );
  }
  return (
    <button
      type="button"
      className="btn-secondary"
      disabled={busy || !hasData}
      title={busy ? "Stop the run before resetting it" : hasData ? "Clear the current run's results" : "There are no run results to clear"}
      onClick={() => setAsking(true)}
    >
      Reset run
    </button>
  );
}
