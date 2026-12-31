import { BulkImporter } from "./BulkImporter";
import { BrandMark } from "./ui/brand";
import { IconCheck, IconLock } from "./ui/icons";

/** Shown instead of an empty card list until the one-time card download has finished. */
export function FirstRun({ onDone }: { onDone: () => void }) {
  return (
    <div className="first-run-page">
      <header className="first-run-header">
        <BrandMark size={48} />
        <div>
          <h1>Enduring Tenacity</h1>
          <p>Build, validate, and test Magic decks on this device.</p>
        </div>
      </header>

      <ol className="first-run-steps" aria-label="Getting started">
        <li className="first-run-step is-current" aria-current="step">
          <span className="first-run-step-number">1</span>
          <span><strong>Get card data</strong><small>One-time setup</small></span>
        </li>
        <li className="first-run-step">
          <span className="first-run-step-number">2</span>
          <span><strong>Build a deck</strong><small>Choose your path</small></span>
        </li>
        <li className="first-run-step">
          <span className="first-run-step-number">3</span>
          <span><strong>Test your list</strong><small>Check the metagame</small></span>
        </li>
      </ol>

      <div className="first-run-content">
        <BulkImporter variant="first-run" onImportDone={onDone} />
        <aside className="first-run-local-note" aria-labelledby="first-run-local-heading">
          <div className="first-run-local-icon" aria-hidden="true"><IconLock size={17} /></div>
          <div>
            <h2 id="first-run-local-heading">Your deck stays here.</h2>
            <p>The library and your deck stay in this browser unless you export a deck or choose an external AI service.</p>
            <div className="first-run-source"><IconCheck size={14} /> No account or upload is needed to get started.</div>
          </div>
        </aside>
      </div>
    </div>
  );
}
