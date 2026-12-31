import { useState } from "react";
import { clearLocalAppData } from "../lib/localDataReset";
import { restartApplication } from "../lib/serverLifecycle";
import { useDeckStore } from "../store/deckStore";
import { setAutosaveSuspended } from "../store/autosave";
import { AISettingsForm } from "./AISettingsForm";
import { BulkImporter } from "./BulkImporter";
import { CardDataStatusPanel } from "./CardDataStatusPanel";
import { KeyboardShortcutsPanel } from "./KeyboardShortcutsPanel";

interface Props {
  /** Called after a card-data file import completes. */
  onImported?: () => void;
  onOpenLog?: () => void;
}

/**
 * Settings destination (header on large screens, More menu on small ones). AI / LLM provider
 * configuration and card-data management live here as the single entry
 * point; further sections can be added alongside them.
 */
export function SettingsView({ onImported, onOpenLog }: Props) {
  const [clearingData, setClearingData] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const [restartingApp, setRestartingApp] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);

  const restartApp = async () => {
    if (!window.confirm("Restart Enduring Tenacity now? Your current deck will be saved. Your card library and other app data will be preserved.")) return;
    setRestartingApp(true);
    setRestartError(null);
    try {
      const deck = useDeckStore.getState();
      if (deck.entries.length > 0) await deck.saveCurrentDeck({ silent: true });
      await restartApplication();
    } catch (cause) {
      setRestartError(cause instanceof Error ? cause.message : "Could not restart the application.");
      setRestartingApp(false);
    }
  };

  const resetLocalData = async () => {
    const confirmed = window.confirm(
      "Clear all Enduring Tenacity data stored in this browser? This deletes the card library, current and saved decks, match and test history, settings, activity log, and offline cache. This cannot be undone. The app will reload to first-run setup."
    );
    if (!confirmed) return;

    setClearingData(true);
    setClearError(null);
    setAutosaveSuspended(true);
    try {
      await clearLocalAppData();
      window.location.reload();
    } catch (cause) {
      setAutosaveSuspended(false);
      setClearError(cause instanceof Error ? cause.message : "Could not clear all local app data.");
      setClearingData(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6 p-4 sm:p-8">
      <div>
        <h1 className="text-xl font-semibold text-ink">Settings</h1>
        <p className="mt-1 text-sm text-ink-muted">
          All settings are stored locally in this browser. Nothing is sent anywhere except the
          provider you configure below.
        </p>
        {onOpenLog && <button type="button" className="btn-secondary mt-3" onClick={onOpenLog}>Activity log</button>}
      </div>

      <section aria-label="AI provider" className="rounded-xl border border-line bg-surface-1 p-4 sm:p-6">
        <h2 className="mb-1 text-base font-semibold text-ink">AI provider</h2>
        <p className="mb-4 text-sm text-ink-muted">
          Used for AI-assisted deck generation and input analysis. Choose “None” to stay fully offline.
        </p>
        <AISettingsForm idPrefix="settings-ai" />
      </section>

      <section aria-label="Card data" className="rounded-xl border border-line bg-surface-1 p-4 sm:p-6">
        <h2 className="mb-1 text-base font-semibold text-ink">Card data</h2>
        <p className="mb-4 text-sm text-ink-muted">
          Status, updates, and file import for the local card library. The same status is shown in the header.
        </p>
        <CardDataStatusPanel />
        <div className="mt-6 border-t border-line pt-6">
          <BulkImporter onImportDone={onImported} />
        </div>
      </section>

      <section aria-label="Restart application" className="rounded-xl border border-line bg-surface-1 p-4 sm:p-6">
        <h2 className="mb-1 text-base font-semibold text-ink">Restart application</h2>
        <p className="mb-4 text-sm leading-relaxed text-ink-muted">
          Saves your current deck, then restarts the app. When opened through the Enduring Tenacity launcher, this also restarts its local server; in a regular browser session, it reloads this page. Your card library and saved data are preserved.
        </p>
        <button type="button" className="btn-secondary" onClick={restartApp} disabled={restartingApp}>
          {restartingApp ? "Restarting application…" : "Restart application"}
        </button>
        {restartError && <p className="mt-3 text-sm text-danger-ink" role="alert">{restartError}</p>}
      </section>

      <section id="settings-shortcuts" aria-label="Keyboard shortcuts" className="rounded-xl border border-line bg-surface-1 p-4 sm:p-6">
        <h2 className="mb-1 text-base font-semibold text-ink">Keyboard shortcuts</h2>
        <p className="mb-4 text-sm text-ink-muted">
          Press a key anywhere outside a text field.
        </p>
        <KeyboardShortcutsPanel />
        <p className="mt-4 text-sm text-ink-subtle">Double-click a deck name to rename it inline.</p>
      </section>

      <section aria-label="About" className="rounded-xl border border-line bg-surface-1 p-4 sm:p-6">
        <h2 className="mb-1 text-base font-semibold text-ink">About</h2>
        <p className="text-sm leading-relaxed text-ink-muted">
          Enduring Tenacity Forge is unofficial Fan Content permitted under the{" "}
          <a href="https://company.wizards.com/en/legal/fancontentpolicy" target="_blank" rel="noreferrer" className="text-gold underline hover:text-gold-light">Fan Content Policy</a>.
          Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC.
        </p>
        <p className="mt-3 text-sm leading-relaxed text-ink-muted">
          Derived from Intimidation-Tactics. Free software under the GNU General Public License v3.0.
        </p>
      </section>

      <section aria-label="Reset local app data" className="rounded-xl border border-danger/40 bg-surface-1 p-4 sm:p-6">
        <h2 className="mb-1 text-base font-semibold text-ink">Reset local app data</h2>
        <p className="mb-4 text-sm leading-relaxed text-ink-muted">
          Useful for testing a clean first run. Removes the card library, decks, match and test history,
          preferences, activity log, and offline cache from this browser only. Export anything you want to keep first.
        </p>
        <button type="button" className="btn-danger" onClick={resetLocalData} disabled={clearingData}>
          {clearingData ? "Clearing local data…" : "Clear local app data"}
        </button>
        {clearError && <p className="mt-3 text-sm text-danger-ink" role="alert">Could not finish clearing local data: {clearError}</p>}
      </section>
    </div>
  );
}
