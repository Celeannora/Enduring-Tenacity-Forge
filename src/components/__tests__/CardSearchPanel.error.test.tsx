import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CardSearchPanel } from "../CardSearchPanel";
import { searchCards } from "../../lib/search";

vi.mock("../../lib/search", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/search")>();
  return { ...actual, searchCards: vi.fn() };
});

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mockedSearchCards = vi.mocked(searchCards);
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  mockedSearchCards.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("CardSearchPanel search failures", () => {
  it("announces a rejected card search and exits the loading state", async () => {
    mockedSearchCards.mockRejectedValue(new Error("card database unavailable"));
    await act(async () => root.render(<CardSearchPanel />));
    await act(async () => new Promise(resolve => setTimeout(resolve, 350)));

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("card database unavailable");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Search failed");
    expect(host.textContent).not.toContain("Loading…");
  });
});
