interface SetupWizardProgressProps {
  step: "build" | "test";
  onTest: () => void;
  onFinish: () => void;
  isOnTestView: boolean;
}

const steps = [
  { id: 1, label: "Get card data", hint: "Ready" },
  { id: 2, label: "Build a deck", hint: "Choose your path" },
  { id: 3, label: "Test your list", hint: "Check the metagame" },
] as const;

export function SetupWizardProgress({ step, onTest, onFinish, isOnTestView }: SetupWizardProgressProps) {
  const testStep = step === "test";

  return (
    <section className="setup-wizard-progress" aria-label="Initial setup wizard">
      <ol className="first-run-steps setup-wizard-steps" aria-label="Setup steps">
        {steps.map(({ id, label, hint }) => {
          const current = (testStep && id === 3) || (!testStep && id === 2);
          const complete = id === 1 || (testStep && id === 2);
          return (
            <li
              key={id}
              className={`first-run-step${current ? " is-current" : complete ? " is-complete" : ""}`}
              aria-current={current ? "step" : undefined}
            >
              <span className="first-run-step-number">{complete ? "✓" : id}</span>
              <span><strong>{label}</strong><small>{current ? "In progress" : hint}</small></span>
            </li>
          );
        })}
      </ol>
      <div className="setup-wizard-footer">
        <p className="setup-wizard-copy" aria-live="polite">
          {testStep
            ? isOnTestView
              ? "Run your first test below. The guide will finish when the results are ready."
              : "Your deck is ready. Start a test against the current metagame."
            : "Choose a starting path: generate a deck, import a list, or add cards yourself. Testing unlocks when the deck is format-legal."}
        </p>
        <div className="setup-wizard-actions">
          {testStep && !isOnTestView && (
            <button type="button" className="btn-primary min-h-[36px] px-3 text-xs" onClick={onTest}>
              Test this deck
            </button>
          )}
          <button type="button" className="setup-wizard-skip" onClick={onFinish}>
            Skip guide
          </button>
        </div>
      </div>
    </section>
  );
}
