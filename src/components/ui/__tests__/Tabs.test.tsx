import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Tabs, TabPanel } from "../Tabs";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;

function Harness() {
  const [tab, setTab] = useState<"generate" | "health">("generate");
  return (
    <>
      <Tabs items={[{ id: "generate", label: "Generate" }, { id: "health", label: "Deck health" }]}
        value={tab} onChange={setTab} label="Build tools" idPrefix="right" />
      <TabPanel idPrefix="right" id="generate" active={tab === "generate"}>gen</TabPanel>
      <TabPanel idPrefix="right" id="health" active={tab === "health"}>health</TabPanel>
    </>
  );
}

beforeEach(async () => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe("Tabs", () => {
  it("wires tab and tabpanel roles, ids and selection", () => {
    const tabs = [...host.querySelectorAll('[role="tab"]')];
    expect(host.querySelector('[role="tablist"]')?.getAttribute("aria-label")).toBe("Build tools");
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    expect(tabs.map((t) => t.getAttribute("tabindex"))).toEqual(["0", "-1"]);
    const panel = host.querySelector("#right-panel-generate")!;
    expect(panel.getAttribute("role")).toBe("tabpanel");
    expect(panel.getAttribute("aria-labelledby")).toBe(tabs[0].id);
    expect(tabs[0].getAttribute("aria-controls")).toBe("right-panel-generate");
    expect((host.querySelector("#right-panel-health") as HTMLElement).hidden).toBe(true);
  });

  it("moves selection with the arrow keys and keeps both panels mounted", async () => {
    const first = host.querySelector<HTMLButtonElement>("#right-tab-generate")!;
    first.focus();
    await act(async () => { first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
    const second = host.querySelector<HTMLButtonElement>("#right-tab-health")!;
    expect(second.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(second);
    expect((host.querySelector("#right-panel-generate") as HTMLElement).hidden).toBe(true);
    expect(host.querySelector("#right-panel-generate")?.textContent).toBe("gen");
  });
});
