import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AISettingsForm } from "../AISettingsForm";
import { loadAISettings } from "../../lib/ai/provider";
import { listModelsFor } from "../../lib/ai/models";

vi.mock("../../lib/ai/provider", () => ({
  loadAISettings: vi.fn(),
  saveAISettings: vi.fn(),
}));
vi.mock("../../lib/ai/factory", () => ({ makeProvider: vi.fn() }));
vi.mock("../../lib/ai/models", () => ({ listModelsFor: vi.fn() }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.mocked(loadAISettings).mockReturnValue({
    providerId: "ollama",
    ollamaBaseUrl: "http://localhost:11434",
    ollamaModel: "initial-model",
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

it("keeps a model typed while the initial model list request is pending", async () => {
  let finish!: (models: string[]) => void;
  vi.mocked(listModelsFor).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));

  await act(async () => root.render(<AISettingsForm />));
  const model = container.querySelector<HTMLInputElement>("#ai-settings-ollama-model")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(model, "my-custom-model");
    model.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => finish(["available-model"]));

  expect(container.querySelector<HTMLInputElement>("#ai-settings-ollama-model")?.value).toBe("my-custom-model");
});

it("associates AI settings labels with their form controls", async () => {
  vi.mocked(listModelsFor).mockResolvedValue([]);
  await act(async () => root.render(<AISettingsForm />));

  for (const id of ["ai-settings-provider", "ai-settings-ollama-base-url", "ai-settings-ollama-model"]) {
    expect(container.querySelector(`label[for="${id}"]`)).not.toBeNull();
  }
});
