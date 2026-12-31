import { describe, expect, it } from "vitest";
import { resolveInitialSetupStep } from "../setupWizard";

describe("resolveInitialSetupStep", () => {
  it("starts at the card library when no data is ready", () => {
    expect(resolveInitialSetupStep(false, null, "pending")).toBe("library");
  });

  it("keeps partial imports in step one until the import timestamp exists", () => {
    expect(resolveInitialSetupStep(true, null, "pending")).toBe("library");
  });

  it("takes an existing library to deck building when no wizard state was saved", () => {
    expect(resolveInitialSetupStep(true, "2026-01-01T00:00:00.000Z", "pending")).toBe("build");
  });

  it("resumes a saved step and does not reopen a completed guide", () => {
    expect(resolveInitialSetupStep(true, "2026-01-01T00:00:00.000Z", "test")).toBe("test");
    expect(resolveInitialSetupStep(true, "2026-01-01T00:00:00.000Z", "complete")).toBe("complete");
  });
});
