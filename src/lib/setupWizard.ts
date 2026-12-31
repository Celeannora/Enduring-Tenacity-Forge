export type SetupWizardStep = "pending" | "library" | "build" | "test" | "complete";

/** Resolve the persisted wizard stage only once the initial library status has been read. */
export function resolveInitialSetupStep(
  isReady: boolean,
  lastImportedAt: string | null,
  current: SetupWizardStep,
): SetupWizardStep {
  if (!isReady || !lastImportedAt) return "library";
  if (current === "pending" || current === "library") return "build";
  return current;
}
